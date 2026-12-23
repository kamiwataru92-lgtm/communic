import * as auth from "./auth";
import { HttpError } from "./http";
import * as items from "./items";

async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  if (!url.pathname.startsWith("/api/")) return new Response("Not found", { status: 404 });
  const origin = req.headers.get("origin");
  if (req.method !== "GET" && origin && origin !== url.origin) throw new HttpError(403, "この画面からは操作できません");

  const [resource, id, action, number] = url.pathname.slice("/api/".length).split("/");
  const at = (pattern: string) =>
    pattern === [req.method, resource, id && ":id", action, number && ":n"].filter(Boolean).join(" ");

  if (at("POST setup")) return auth.setup(req, env);
  if (at("POST join")) return auth.join(req, env);

  const member = await auth.requireMember(req, env);
  if (at("GET me")) return auth.me(req, member);
  if (at("POST logout")) return auth.logout(req, env);

  if (at("GET items")) return items.listItems(env, member);
  if (at("POST items")) return items.createItem(req, env, member);
  if (at("DELETE items :id")) return items.deleteItem(env, member, id);
  if (at("GET items :id file")) return items.getFile(req, env, id);
  if (at("PUT items :id parts :n")) return items.putPart(req, env, member, id, Number(number));
  if (at("POST items :id complete")) return items.completeItem(env, member, id);

  if (resource === "invites" || resource === "members") auth.requireAdmin(member);
  if (at("POST invites")) return auth.createInvite(req, env);
  if (at("GET members")) return auth.listMembers(env);
  if (at("DELETE members :id")) return auth.removeMember(env, member, id);

  throw new HttpError(404, "見つかりません");
}

export default {
  async fetch(req, env) {
    let res: Response;
    try {
      res = await route(req, env);
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      res = Response.json(
        { error: e instanceof HttpError ? e.message : "うまくいきませんでした。少し待ってからやり直してください" },
        { status: e instanceof HttpError ? e.status : 500 },
      );
    }
    // 消えたあとに端末のキャッシュから見えないようにする
    res.headers.set("cache-control", "private, no-store");
    res.headers.set("x-content-type-options", "nosniff");
    return res;
  },

  async scheduled(_event, env) {
    await items.purgeExpired(env);
  },
} satisfies ExportedHandler<Env>;
