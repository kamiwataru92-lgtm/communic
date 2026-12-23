import type { Member } from "./auth";
import { HttpError, readJson } from "./http";

const MB = 1024 * 1024;
const HOUR = 3600_000;
const MAX_SIZE = 500 * MB;
const PART_SIZE = 10 * MB; // Workersの受信上限100MB未満、R2の分割下限5MB以上
const MAX_TOTAL = 9 * 1024 * MB; // R2の無料枠10GBに収める
const ITEM_TTL = 24 * HOUR;
const UPLOAD_TTL = 6 * HOUR;

// ブラウザー内で開いても安全な形式だけ。SVGやHTMLはスクリプトを含められるので入れない
const INLINE = new Set([
  ..."jpeg png gif webp avif heic heif".split(" ").map((t) => `image/${t}`),
  ..."mp4 quicktime webm".split(" ").map((t) => `video/${t}`),
  ..."mpeg mp4 x-m4a aac wav x-wav ogg webm".split(" ").map((t) => `audio/${t}`),
]);

interface ItemRow {
  id: string;
  uploader_id: string;
  name: string;
  type: string;
  size: number;
  upload_id: string;
  ready: number;
  expires_at: number;
}

const partCount = (size: number) => Math.ceil(size / PART_SIZE);

async function ownItem(env: Env, member: Member, id: string): Promise<ItemRow> {
  const row = await env.DB.prepare("SELECT * FROM items WHERE id = ? AND uploader_id = ? AND expires_at > ?")
    .bind(id, member.id, Date.now())
    .first<ItemRow>();
  if (!row) throw new HttpError(404, "見つかりません。すでに消えた可能性があります");
  return row;
}

export async function listItems(env: Env, member: Member): Promise<Response> {
  const now = Date.now();
  const { results } = await env.DB.prepare(
    `SELECT i.*, m.name AS by_name FROM items i JOIN members m ON m.id = i.uploader_id
     WHERE i.ready = 1 AND i.expires_at > ? ORDER BY i.expires_at DESC`,
  )
    .bind(now)
    .all<ItemRow & { by_name: string }>();
  return Response.json({
    now,
    items: results.map((r) => ({
      id: r.id,
      name: r.name,
      size: r.size,
      kind: INLINE.has(r.type) ? r.type.split("/")[0] : "file",
      by: r.by_name,
      mine: r.uploader_id === member.id,
      expiresAt: r.expires_at,
    })),
  });
}

export async function createItem(req: Request, env: Env, member: Member): Promise<Response> {
  const body = await readJson(req);
  const { size } = body;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 1) {
    throw new HttpError(400, "空のファイルは送れません");
  }
  if (size > MAX_SIZE) throw new HttpError(413, "1つ500MBまで送れます");
  const name = String(body.name ?? "").replace(/[\p{Cc}/\\]/gu, "").trim().slice(0, 200).toWellFormed() || "名前なし";
  const type = INLINE.has(String(body.type)) ? String(body.type) : "application/octet-stream";

  const id = crypto.randomUUID();
  const upload = await env.FILES.createMultipartUpload(id);
  const now = Date.now();
  const inserted = await env.DB.prepare(
    `INSERT INTO items (id, uploader_id, name, type, size, upload_id, created_at, expires_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
     WHERE (SELECT coalesce(sum(size), 0) FROM items) + ?5 <= ?9`,
  )
    .bind(id, member.id, name, type, size, upload.uploadId, now, now + UPLOAD_TTL, MAX_TOTAL)
    .run();
  if (!inserted.meta.changes) {
    await upload.abort();
    throw new HttpError(507, "置き場所がいっぱいです。古いものが消えてから送ってください");
  }
  return Response.json({ id, partSize: PART_SIZE, partCount: partCount(size) });
}

export async function putPart(req: Request, env: Env, member: Member, id: string, number: number): Promise<Response> {
  const item = await ownItem(env, member, id);
  const count = partCount(item.size);
  const expected = number === count ? item.size - PART_SIZE * (count - 1) : PART_SIZE;
  if (item.ready || !Number.isInteger(number) || number < 1 || number > count || !req.body || Number(req.headers.get("content-length")) !== expected) {
    throw new HttpError(400, "送られたデータの大きさが合いません");
  }
  const part = await env.FILES.resumeMultipartUpload(id, item.upload_id).uploadPart(number, req.body);
  await env.DB.prepare("INSERT OR REPLACE INTO parts (item_id, number, etag) VALUES (?, ?, ?)")
    .bind(id, number, part.etag)
    .run();
  return Response.json({ ok: true });
}

export async function completeItem(env: Env, member: Member, id: string): Promise<Response> {
  const item = await ownItem(env, member, id);
  if (item.ready) return Response.json({ ok: true });
  const { results } = await env.DB.prepare("SELECT number, etag FROM parts WHERE item_id = ? ORDER BY number")
    .bind(id)
    .all<{ number: number; etag: string }>();
  if (results.length !== partCount(item.size)) throw new HttpError(400, "まだ全部送られていません");
  try {
    await env.FILES.resumeMultipartUpload(id, item.upload_id).complete(
      results.map((p) => ({ partNumber: p.number, etag: p.etag })),
    );
  } catch (e) {
    // 前回の完了処理がR2までは成功していた場合は続行する
    if (!(await env.FILES.head(id))) throw e;
  }
  const done = await env.DB.prepare("UPDATE items SET ready = 1, expires_at = ? WHERE id = ?")
    .bind(Date.now() + ITEM_TTL, id)
    .run();
  if (!done.meta.changes) await env.FILES.delete(id); // 完了処理中に中止された
  return Response.json({ ok: true });
}

export async function deleteItem(env: Env, member: Member, id: string): Promise<Response> {
  await erase(env, await ownItem(env, member, id));
  return Response.json({ ok: true });
}

/** 本体を消せたときだけ記録を消す。失敗したものは次の掃除で再挑戦する。 */
async function erase(env: Env, item: Pick<ItemRow, "id" | "upload_id" | "ready">) {
  if (!item.ready) {
    // すでに完了・中止済みなら失敗するが、続く削除で片付く(残った分割はR2が7日で破棄する)
    await env.FILES.resumeMultipartUpload(item.id, item.upload_id).abort().catch(() => {});
  }
  await env.FILES.delete(item.id);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM parts WHERE item_id = ?").bind(item.id),
    env.DB.prepare("DELETE FROM items WHERE id = ?").bind(item.id),
  ]);
}

export async function purgeExpired(env: Env): Promise<number> {
  const { results } = await env.DB.prepare("SELECT id, upload_id, ready FROM items WHERE expires_at <= ? LIMIT 200")
    .bind(Date.now())
    .all<ItemRow>();
  let erased = 0;
  for (const item of results) {
    try {
      await erase(env, item);
      erased++;
    } catch (e) {
      console.error("期限切れの削除に失敗", item.id, e);
    }
  }
  return erased;
}

/** 解釈できない指定は無視して全体を返す(undefined)。範囲外は null。 */
function parseRange(header: string | null, size: number): { offset: number; length: number } | null | undefined {
  const m = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (!m[1] && !m[2])) return undefined;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (m[1] && m[2] && Number(m[2]) < start) return undefined;
  return start >= size ? null : { offset: start, length: end - start + 1 };
}

export async function getFile(req: Request, env: Env, id: string): Promise<Response> {
  const item = await env.DB.prepare("SELECT * FROM items WHERE id = ? AND ready = 1 AND expires_at > ?")
    .bind(id, Date.now())
    .first<ItemRow>();
  if (!item) throw new HttpError(404, "見つかりません。すでに消えた可能性があります");

  const attach = !INLINE.has(item.type) || new URL(req.url).searchParams.has("download");
  const encoded = encodeURIComponent(item.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const headers = new Headers({
    "content-type": item.type,
    "content-disposition": `${attach ? "attachment" : "inline"}; filename*=UTF-8''${encoded}`,
    "content-security-policy": "default-src 'none'; sandbox",
    "accept-ranges": "bytes",
  });
  const range = parseRange(req.headers.get("range"), item.size);
  if (range === null) {
    headers.set("content-range", `bytes */${item.size}`);
    return new Response(null, { status: 416, headers });
  }
  const object = await env.FILES.get(id, range && { range });
  if (!object) throw new HttpError(404, "見つかりません。すでに消えた可能性があります");
  headers.set("content-length", String(range ? range.length : item.size));
  if (range) headers.set("content-range", `bytes ${range.offset}-${range.offset + range.length - 1}/${item.size}`);
  return new Response(object.body, { status: range ? 206 : 200, headers });
}
