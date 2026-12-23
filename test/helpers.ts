import { applyD1Migrations, env, reset, SELF, type D1Migration } from "cloudflare:test";

const ORIGIN = "https://share.test";

export async function freshStart() {
  await reset();
  const { TEST_MIGRATIONS } = env as unknown as { TEST_MIGRATIONS: D1Migration[] };
  await applyD1Migrations(env.DB, TEST_MIGRATIONS);
}

/** 1台の端末。Cookieを覚えておく。 */
export class Device {
  cookie = "";

  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const raw = body instanceof Uint8Array;
    const res = await SELF.fetch(ORIGIN + path, {
      method,
      headers: { origin: ORIGIN, ...(this.cookie ? { cookie: this.cookie } : {}), ...headers },
      body: raw ? body : body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0];
    return res;
  }

  async json<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.call(method, path, body);
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return res.json();
  }
}

export async function admin(name = "管理者") {
  const d = new Device();
  await d.json("POST", "/api/setup", { code: "test-setup-code-1234", name });
  return d;
}

export async function inviteToken(from: Device) {
  const { url } = await from.json("POST", "/api/invites");
  return new URL(url).hash.replace("#join=", "");
}

export async function member(from: Device, name: string) {
  const d = new Device();
  await d.json("POST", "/api/join", { token: await inviteToken(from), name });
  return d;
}

export async function upload(d: Device, name: string, type: string, data: Uint8Array): Promise<string> {
  const { id, partSize, partCount } = await d.json("POST", "/api/items", { name, type, size: data.length });
  for (let n = 1; n <= partCount; n++) {
    await d.json("PUT", `/api/items/${id}/parts/${n}`, data.slice((n - 1) * partSize, n * partSize));
  }
  await d.json("POST", `/api/items/${id}/complete`);
  return id;
}

export const bytes = (s: string) => new TextEncoder().encode(s);
