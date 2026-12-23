import { createExecutionContext, createScheduledController, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import worker from "../src/index";
import { admin, bytes, Device, freshStart, member, upload } from "./helpers";

const MB = 1024 * 1024;
const HOUR = 3600_000;
let a: Device;
let m: Device;

beforeEach(async () => {
  await freshStart();
  a = await admin("はは");
  m = await member(a, "たろう");
});

async function cron() {
  const ctx = createExecutionContext();
  await (worker as ExportedHandler<Env>).scheduled!(createScheduledController(), env, ctx);
  await waitOnExecutionContext(ctx);
}
const expireAll = () => env.DB.prepare("UPDATE items SET expires_at = ?").bind(Date.now() - 1).run();

it("送ったものが全員に見え、期限は24時間後", async () => {
  await upload(a, "予定表.pdf", "application/pdf", bytes("hello"));
  const { now, items } = await m.json("GET", "/api/items");
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ name: "予定表.pdf", size: 5, by: "はは", mine: false, kind: "file" });
  expect(Math.abs(items[0].expiresAt - now - 24 * HOUR)).toBeLessThan(60_000);
  expect((await a.json("GET", "/api/items")).items[0].mine).toBe(true);
});

it("分割した大きなファイルが元どおりになる", async () => {
  const data = new Uint8Array(11 * MB).map((_, i) => (i * 31) >> 8);
  const id = await upload(a, "旅行.mp4", "video/mp4", data);
  const got = new Uint8Array(await (await m.call("GET", `/api/items/${id}/file`)).arrayBuffer());
  expect(got.length).toBe(data.length);
  const hash = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource)).join();
  expect(await hash(got)).toBe(await hash(data));
});

it("動画は途中から再生できる", async () => {
  const id = await upload(a, "v.mp4", "video/mp4", bytes("0123456789"));
  const range = async (r: string) => {
    const res = await m.call("GET", `/api/items/${id}/file`, undefined, { range: r });
    return [res.status, res.headers.get("content-range"), res.headers.get("content-length"), res.status === 206 ? await res.text() : (await res.text(), "")];
  };
  expect(await range("bytes=0-1")).toEqual([206, "bytes 0-1/10", "2", "01"]);
  expect(await range("bytes=7-")).toEqual([206, "bytes 7-9/10", "3", "789"]);
  expect(await range("bytes=-2")).toEqual([206, "bytes 8-9/10", "2", "89"]);
  expect(await range("bytes=5-999")).toEqual([206, "bytes 5-9/10", "5", "56789"]);
  expect((await range("bytes=10-"))[0]).toBe(416);
  expect((await range("bytes=5-2"))[0]).toBe(200);
});

it("HTMLやSVGは画面内で開かず、必ずダウンロードになる", async () => {
  for (const type of ["text/html", "image/svg+xml", "video/mp4; x=<script>"]) {
    const id = await upload(a, "x", type, bytes("<script>1</script>"));
    const res = await m.call("GET", `/api/items/${id}/file`);
    await res.text();
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment/);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  }
});

it("日本語や記号の名前のまま保存でき、キャッシュに残さない", async () => {
  const name = "家族 '写真' (1)\"\r\n.jpg";
  const id = await upload(a, name, "image/jpeg", bytes("x"));
  const res = await m.call("GET", `/api/items/${id}/file?download=1`);
  await res.text();
  const cd = res.headers.get("content-disposition")!;
  expect(cd).toMatch(/^attachment/);
  expect(decodeURIComponent(cd.split("filename*=UTF-8''")[1])).toBe("家族 '写真' (1)\".jpg");
  expect(res.headers.get("cache-control")).toContain("no-store");
});

it("大きさの上限を守る", async () => {
  const post = async (size: unknown) => (await a.call("POST", "/api/items", { name: "x", type: "", size })).status;
  expect(await post(500 * MB)).toBe(200);
  expect(await post(500 * MB + 1)).toBe(413);
  expect(await post(0)).toBe(400);
  expect(await post(1.5)).toBe(400);
  expect(await post("5")).toBe(400);
});

it("全体で9GBを超える分は受け付けない", async () => {
  await a.json("POST", "/api/items", { name: "x", type: "", size: 1 });
  await env.DB.prepare("UPDATE items SET size = ?").bind(9 * 1024 * MB - 10).run();
  expect((await a.call("POST", "/api/items", { name: "y", type: "", size: 11 })).status).toBe(507);
  expect((await a.call("POST", "/api/items", { name: "y", type: "", size: 10 })).status).toBe(200);
});

it("申告と違う大きさや、そろっていない分割は拒否する", async () => {
  const { id } = await a.json("POST", "/api/items", { name: "x", type: "", size: 5 });
  expect((await a.call("PUT", `/api/items/${id}/parts/1`, bytes("123456"))).status).toBe(400);
  expect((await a.call("PUT", `/api/items/${id}/parts/2`, bytes("12345"))).status).toBe(400);
  expect((await a.call("POST", `/api/items/${id}/complete`)).status).toBe(400);
  expect((await m.call("PUT", `/api/items/${id}/parts/1`, bytes("12345"))).status).toBe(404);
});

it("途中のものは見えず、完了の再送は成功扱い", async () => {
  const { id } = await a.json("POST", "/api/items", { name: "x", type: "", size: 5 });
  await a.json("PUT", `/api/items/${id}/parts/1`, bytes("12345"));
  expect((await m.json("GET", "/api/items")).items).toHaveLength(0);
  expect((await m.call("GET", `/api/items/${id}/file`)).status).toBe(404);
  await a.json("POST", `/api/items/${id}/complete`);
  await a.json("POST", `/api/items/${id}/complete`);
  expect((await m.json("GET", "/api/items")).items).toHaveLength(1);
});

it("消せるのは送った本人だけで、本体も消える", async () => {
  const id = await upload(m, "x", "", bytes("x"));
  expect((await a.call("DELETE", `/api/items/${id}`)).status).toBe(404);
  await m.json("DELETE", `/api/items/${id}`);
  expect((await m.call("GET", `/api/items/${id}/file`)).status).toBe(404);
  expect((await env.FILES.list()).objects).toHaveLength(0);
});

it("期限が来たら掃除の前でも見られず、掃除で本体も消える", async () => {
  const id = await upload(a, "x", "", bytes("x"));
  await expireAll();
  expect((await a.json("GET", "/api/items")).items).toHaveLength(0);
  expect((await a.call("GET", `/api/items/${id}/file`)).status).toBe(404);
  await cron();
  expect((await env.FILES.list()).objects).toHaveLength(0);
  expect(await env.DB.prepare("SELECT count(*) n FROM items").first("n")).toBe(0);
});

it("掃除は期限内のものを残し、中断したアップロードを片付ける", async () => {
  const { id } = await a.json("POST", "/api/items", { name: "途中", type: "", size: 5 });
  await a.json("PUT", `/api/items/${id}/parts/1`, bytes("12345"));
  await expireAll();
  const keep = await upload(a, "残る", "", bytes("x"));
  await cron();
  const { results } = await env.DB.prepare("SELECT id FROM items").all();
  expect(results).toEqual([{ id: keep }]);
  expect(await env.DB.prepare("SELECT count(*) n FROM parts WHERE item_id = ?").bind(id).first("n")).toBe(0);
  expect((await env.FILES.list()).objects).toHaveLength(1);
});
