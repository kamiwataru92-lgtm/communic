import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { admin, Device, freshStart, inviteToken, member } from "./helpers";

beforeEach(freshStart);

it("ログインしていなければ何も見られない", async () => {
  const d = new Device();
  for (const path of ["/api/me", "/api/items", "/api/members", "/api/items/x/file"]) {
    expect((await d.call("GET", path)).status).toBe(401);
  }
});

it("合言葉が違うと管理者になれない", async () => {
  const d = new Device();
  expect((await d.call("POST", "/api/setup", { code: "wrong", name: "x" })).status).toBe(403);
});

it("合言葉で管理者になり、別の端末でも同じ管理者に戻れる", async () => {
  const a = await admin("はは");
  const again = await admin("別名");
  const me = await a.json("GET", "/api/me");
  expect(me).toMatchObject({ name: "はは", isAdmin: true });
  expect(await again.json("GET", "/api/me")).toEqual(me);
});

it("招待リンクで参加でき、2人目は使えない", async () => {
  const token = await inviteToken(await admin());
  const first = new Device();
  expect((await first.call("POST", "/api/join", { token, name: " たろう " })).status).toBe(200);
  expect(await first.json("GET", "/api/me")).toMatchObject({ name: "たろう", isAdmin: false });
  expect((await new Device().call("POST", "/api/join", { token, name: "他人" })).status).toBe(410);
});

it("名前が空なら招待を使い切らない", async () => {
  const token = await inviteToken(await admin());
  const d = new Device();
  expect((await d.call("POST", "/api/join", { token, name: "  " })).status).toBe(400);
  expect((await d.call("POST", "/api/join", { token, name: "たろう" })).status).toBe(200);
});

it("期限切れの招待は使えない", async () => {
  const token = await inviteToken(await admin());
  await env.DB.prepare("UPDATE invites SET expires_at = ?").bind(Date.now() - 1).run();
  expect((await new Device().call("POST", "/api/join", { token, name: "x" })).status).toBe(410);
});

it("管理者以外は招待もメンバー削除もできない", async () => {
  const a = await admin();
  const m = await member(a, "たろう");
  const { id } = await a.json("GET", "/api/me");
  expect((await m.call("POST", "/api/invites")).status).toBe(403);
  expect((await m.call("GET", "/api/members")).status).toBe(403);
  expect((await m.call("DELETE", `/api/members/${id}`)).status).toBe(403);
});

it("外したメンバーはすぐ入れなくなり、管理者自身は外せない", async () => {
  const a = await admin();
  const m = await member(a, "たろう");
  const { id } = await m.json("GET", "/api/me");
  expect((await a.json("GET", "/api/members")).members).toHaveLength(2);
  await a.json("DELETE", `/api/members/${id}`);
  expect((await m.call("GET", "/api/me")).status).toBe(401);
  expect((await a.json("GET", "/api/members")).members).toHaveLength(1);
  const me = await a.json("GET", "/api/me");
  expect((await a.call("DELETE", `/api/members/${me.id}`)).status).toBe(400);
});

it("ログアウトするとCookieは無効になる", async () => {
  const a = await admin();
  const old = a.cookie;
  await a.json("POST", "/api/logout");
  a.cookie = old;
  expect((await a.call("GET", "/api/me")).status).toBe(401);
});

it("他サイトからの操作と壊れた入力を拒否する", async () => {
  const a = await admin();
  expect((await a.call("POST", "/api/invites", {}, { origin: "https://evil.test" })).status).toBe(403);
  expect((await a.call("POST", "/api/items", null)).status).toBe(400);
});

it("トークンそのものは保存しない", async () => {
  const a = await admin();
  const token = await inviteToken(a);
  const rows = JSON.stringify([
    (await env.DB.prepare("SELECT * FROM sessions").all()).results,
    (await env.DB.prepare("SELECT * FROM invites").all()).results,
  ]);
  expect(rows).not.toContain(token);
  expect(rows).not.toContain(a.cookie.split("=")[1]);
});
