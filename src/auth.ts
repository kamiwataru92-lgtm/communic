import { HttpError, readJson } from "./http";

export interface Member {
  id: string;
  name: string;
  isAdmin: boolean;
}

const INVITE_TTL = 7 * 24 * 3600_000;
const COOKIE = "session";
const COOKIE_MAX_AGE = 400 * 24 * 3600; // ブラウザーが許す上限

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const newToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const hash = async (s: string) =>
  hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));

function parseName(value: unknown): string {
  const name = typeof value === "string" ? value.replace(/\p{Cc}/gu, "").trim() : "";
  if (!name) throw new HttpError(400, "名前を入れてください");
  if (name.length > 30) throw new HttpError(400, "名前は30文字までです");
  return name;
}

function sessionToken(req: Request): string | undefined {
  for (const pair of (req.headers.get("cookie") ?? "").split(";")) {
    const [key, value] = pair.trim().split("=");
    if (key === COOKIE) return value;
  }
}

function setCookie(req: Request, value: string, maxAge: number): HeadersInit {
  const secure = new URL(req.url).protocol === "https:" ? "; Secure" : "";
  return { "set-cookie": `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}` };
}

async function startSession(req: Request, env: Env, memberId: string): Promise<Response> {
  const token = newToken();
  await env.DB.prepare("INSERT INTO sessions (token_hash, member_id, created_at) VALUES (?, ?, ?)")
    .bind(await hash(token), memberId, Date.now())
    .run();
  return Response.json({ ok: true }, { headers: setCookie(req, token, COOKIE_MAX_AGE) });
}

export async function requireMember(req: Request, env: Env): Promise<Member> {
  const token = sessionToken(req);
  const row =
    token &&
    (await env.DB.prepare(
      `SELECT m.id, m.name, m.is_admin FROM sessions s JOIN members m ON m.id = s.member_id
       WHERE s.token_hash = ? AND m.removed_at IS NULL`,
    )
      .bind(await hash(token))
      .first<{ id: string; name: string; is_admin: number }>());
  if (!row) throw new HttpError(401, "招待リンクから入り直してください");
  return { id: row.id, name: row.name, isAdmin: row.is_admin === 1 };
}

export function requireAdmin(member: Member) {
  if (!member.isAdmin) throw new HttpError(403, "この操作は管理者だけができます");
}

/** 最初の1回は管理者を作る。2回目以降は同じ管理者としてログインする。 */
export async function setup(req: Request, env: Env): Promise<Response> {
  const body = await readJson(req);
  const expected = env.SETUP_CODE ?? "";
  if (expected.length < 16) throw new HttpError(503, "SETUP_CODE が未設定か、16文字より短いです");
  if (typeof body.code !== "string" || (await hash(body.code)) !== (await hash(expected))) {
    throw new HttpError(403, "合言葉が違います");
  }
  const name = parseName(body.name);
  await env.DB.prepare("INSERT INTO members (id, name, is_admin, created_at) VALUES (?, ?, 1, ?) ON CONFLICT DO NOTHING")
    .bind(crypto.randomUUID(), name, Date.now())
    .run();
  const id = await env.DB.prepare("SELECT id FROM members WHERE is_admin = 1").first<string>("id");
  return startSession(req, env, id!);
}

export async function join(req: Request, env: Env): Promise<Response> {
  const body = await readJson(req);
  const name = parseName(body.name);
  const token = typeof body.token === "string" ? body.token : "";
  const now = Date.now();
  // 同時に開かれても1人だけが通るよう、確認と使用済みの記録を1文で行う
  const claimed = await env.DB.prepare(
    "UPDATE invites SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?",
  )
    .bind(now, await hash(token), now)
    .run();
  if (!claimed.meta.changes) {
    throw new HttpError(410, "この招待リンクは使用済みか期限切れです。管理者に新しいリンクをもらってください");
  }
  const id = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO members (id, name, created_at) VALUES (?, ?, ?)").bind(id, name, now).run();
  return startSession(req, env, id);
}

/** 開くたびにCookieの期限を延ばす */
export function me(req: Request, member: Member): Response {
  return Response.json(member, { headers: setCookie(req, sessionToken(req)!, COOKIE_MAX_AGE) });
}

export async function logout(req: Request, env: Env): Promise<Response> {
  await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?")
    .bind(await hash(sessionToken(req) ?? ""))
    .run();
  return Response.json({ ok: true }, { headers: setCookie(req, "", 0) });
}

export async function createInvite(req: Request, env: Env): Promise<Response> {
  const token = newToken();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM invites WHERE expires_at <= ?").bind(now),
    env.DB.prepare("INSERT INTO invites (token_hash, expires_at) VALUES (?, ?)").bind(await hash(token), now + INVITE_TTL),
  ]);
  // LINE内のブラウザーで参加すると普段のブラウザーでは未ログインになるため、外部ブラウザーで開かせる
  return Response.json({ url: `${new URL(req.url).origin}/?openExternalBrowser=1#join=${token}` });
}

export async function listMembers(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(
    "SELECT id, name, is_admin FROM members WHERE removed_at IS NULL ORDER BY created_at",
  ).all<{ id: string; name: string; is_admin: number }>();
  return Response.json({ members: results.map((r) => ({ id: r.id, name: r.name, isAdmin: r.is_admin === 1 })) });
}

export async function removeMember(env: Env, admin: Member, id: string): Promise<Response> {
  if (id === admin.id) throw new HttpError(400, "管理者自身は外せません");
  await env.DB.batch([
    env.DB.prepare("UPDATE members SET removed_at = ? WHERE id = ? AND removed_at IS NULL").bind(Date.now(), id),
    env.DB.prepare("DELETE FROM sessions WHERE member_id = ?").bind(id),
  ]);
  return Response.json({ ok: true });
}
