import { api } from "./api.js";
import { drawCoil } from "./coil.js";
import { upload } from "./upload.js";

const DAY = 24 * 3600_000;
const $ = (id) => document.getElementById(id);

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function notify(message) {
  $("notice").textContent = message;
  $("notice").hidden = !message;
}

/* ---------- 入口 ---------- */

function showGate() {
  const token = location.hash.match(/^#join=(\w+)/)?.[1];
  const isSetup = location.hash === "#setup";
  $("app").hidden = true;
  $("gate").hidden = false;
  $("gate-form").hidden = !token && !isSetup;
  $("code-field").hidden = !isSetup;
  $("setup-link").hidden = Boolean(token) || isSetup;
  $("gate-error").textContent = "";
  $("gate-text").textContent = token
    ? "招待が届いています。みんなに見せる名前を入れてください。"
    : isSetup
      ? "設定した合言葉を入れてください。2回目からは、最初に決めた名前のまま入ります。"
      : "身内だけの場所です。管理者からもらった招待リンクを開いてください。";
  drawCoil($("gate-coil"), 0.8);

  $("gate-form").onsubmit = async (e) => {
    e.preventDefault();
    const form = new FormData(e.target);
    const button = e.target.querySelector("button");
    button.disabled = true;
    try {
      const name = form.get("name");
      if (isSetup) await api("POST", "/api/setup", { code: form.get("code"), name });
      else await api("POST", "/api/join", { token, name });
      history.replaceState(null, "", "/");
      await start();
    } catch (err) {
      $("gate-error").textContent = err.message;
    } finally {
      button.disabled = false;
    }
  };
}

/* ---------- 一覧 ---------- */

const shown = new Map(); // id → { node, item }。再生中の動画を止めないよう使い回す
let clockOffset = 0;

const formatSize = (n) =>
  n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))}KB` : `${(n / 1024 / 1024).toFixed(1)}MB`;

function formatLeft(ms) {
  if (ms >= 3600_000) return `あと${Math.round(ms / 3600_000)}時間`;
  return `あと${Math.max(1, Math.floor(ms / 60_000))}分`;
}

function preview(item) {
  const src = `/api/items/${item.id}/file`;
  let media;
  if (item.kind === "image") media = el("img", { loading: "lazy", alt: item.name, src });
  else if (item.kind === "video") media = el("video", { controls: true, playsInline: true, preload: "metadata", src: src + "#t=0.1" });
  else if (item.kind === "audio") media = el("audio", { controls: true, preload: "none", src });
  else return [];
  // この端末で表示できない形式は、保存ボタンだけにする
  media.onerror = () => media.remove();
  return [media];
}

function buildItem(item) {
  const coil = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  coil.setAttribute("class", "coil");
  coil.setAttribute("aria-hidden", "true");
  const actions = el("div", { className: "actions" }, el("a", { href: `/api/items/${item.id}/file?download=1`, textContent: "保存" }));
  if (item.mine) {
    const button = el("button", { className: "quiet", textContent: "いま消す" });
    button.onclick = async () => {
      if (!confirm(`「${item.name}」を全員の画面から消しますか？`)) return;
      button.disabled = true;
      try {
        await api("DELETE", `/api/items/${item.id}`);
        remove(item.id);
      } catch (e) {
        button.disabled = false;
        notify(e.message);
      }
    };
    actions.append(button);
  }
  return el(
    "li",
    { className: "item" },
    ...preview(item),
    el(
      "div",
      { className: "info" },
      el("p", { className: "name", textContent: item.name }),
      el("p", { className: "meta", textContent: `${item.mine ? "自分" : item.by}から、${formatSize(item.size)}` }),
      el("div", { className: "time" }, coil, el("span")),
      actions,
    ),
  );
}

function remove(id) {
  const { node } = shown.get(id) ?? {};
  node?.querySelector("video, audio")?.pause();
  node?.remove();
  shown.delete(id);
  $("empty").hidden = shown.size > 0;
}

function tick() {
  const now = Date.now() + clockOffset;
  for (const [id, { node, item }] of shown) {
    const left = item.expiresAt - now;
    if (left <= 0) {
      remove(id);
      continue;
    }
    drawCoil(node.querySelector(".coil"), left / DAY);
    node.querySelector(".time span").textContent = formatLeft(left);
  }
}

async function refresh() {
  try {
    const { now, items } = await api("GET", "/api/items");
    clockOffset = now - Date.now();
    const alive = new Set(items.map((i) => i.id));
    for (const id of [...shown.keys()]) if (!alive.has(id)) remove(id);
    // 新しい順に届く。古いほうから先頭へ足すと順番がそろう
    for (const item of items.reverse()) {
      if (shown.has(item.id)) continue;
      const node = buildItem(item);
      shown.set(item.id, { node, item });
      $("items").prepend(node);
    }
    $("empty").hidden = shown.size > 0;
    tick();
  } catch (e) {
    if (e.status === 401) {
      for (const id of [...shown.keys()]) remove(id);
      stop();
      showGate();
    } else notify(e.message);
  }
}

/* ---------- 送る ---------- */

let sending = 0;
let queue = Promise.resolve();

async function sendOne(file, row, bar, abort) {
  let lock;
  sending++;
  try {
    abort.signal.throwIfAborted();
    // 画面が消えると送信が止まるため、送っている間は点けておく
    lock = await navigator.wakeLock?.request("screen").catch(() => undefined);
    await upload(file, abort.signal, (ratio) => (bar.value = ratio));
    await refresh();
  } catch (e) {
    if (!abort.signal.aborted) notify(`「${file.name}」を送れませんでした。${e.message}`);
  } finally {
    sending--;
    lock?.release();
    row.remove();
  }
}

function sendFiles(files) {
  notify("");
  for (const file of files) {
    const abort = new AbortController();
    const bar = el("progress", { max: 1, value: 0 });
    bar.setAttribute("aria-label", `${file.name}の進み具合`);
    const cancel = el("button", { className: "quiet", textContent: "中止" });
    const row = el("li", { className: "upload" }, el("span", { className: "name", textContent: `${file.name}を送っています` }), cancel, bar);
    cancel.onclick = () => {
      abort.abort();
      row.remove();
    };
    $("uploads").append(row);
    queue = queue.then(() => sendOne(file, row, bar, abort));
  }
}

$("picker").onchange = (e) => {
  sendFiles([...e.target.files]);
  e.target.value = "";
};
addEventListener("dragover", (e) => {
  e.preventDefault();
  document.body.classList.add("dropping");
});
addEventListener("dragleave", (e) => {
  if (!e.relatedTarget) document.body.classList.remove("dropping");
});
addEventListener("drop", (e) => {
  e.preventDefault();
  document.body.classList.remove("dropping");
  if (!$("app").hidden) sendFiles([...e.dataTransfer.files]);
});
addEventListener("beforeunload", (e) => {
  if (sending) e.preventDefault();
});

/* ---------- メンバー ---------- */

async function menuAction(job) {
  $("menu-error").textContent = "";
  try {
    await job();
  } catch (e) {
    $("menu-error").textContent = e.message;
  }
}

async function loadMembers() {
  const { members } = await api("GET", "/api/members");
  $("members").replaceChildren(
    ...members.map((m) => {
      const row = el("li", {}, el("span", { textContent: m.isAdmin ? `${m.name}（管理者）` : m.name }));
      if (!m.isAdmin) {
        const button = el("button", { className: "quiet", textContent: "外す" });
        button.onclick = () =>
          confirm(`${m.name}さんを外しますか？ すぐに見られなくなります。`) &&
          menuAction(async () => {
            await api("DELETE", `/api/members/${m.id}`);
            await loadMembers();
          });
        row.append(button);
      }
      return row;
    }),
  );
}

$("open-menu").onclick = () => {
  $("invite-result").hidden = true;
  $("menu").showModal();
  if (!$("admin").hidden) menuAction(loadMembers);
};
$("close-menu").onclick = () => $("menu").close();
$("invite").onclick = () =>
  menuAction(async () => {
    const { url } = await api("POST", "/api/invites");
    $("invite-url").value = url;
    $("invite-share").textContent = navigator.share ? "リンクを送る" : "リンクをコピー";
    $("invite-result").hidden = false;
  });
$("invite-share").onclick = () =>
  menuAction(async () => {
    const url = $("invite-url").value;
    if (navigator.share) {
      await navigator.share({ url }).catch((e) => {
        if (e.name !== "AbortError") throw e;
      });
    } else {
      await navigator.clipboard.writeText(url);
      $("invite-share").textContent = "コピーしました";
    }
  });
$("logout").onclick = () =>
  confirm("ログアウトしますか？ もう一度入るには、新しい招待リンク（管理者は合言葉）が必要です。") &&
  menuAction(async () => {
    await api("POST", "/api/logout");
    location.replace("/");
  });

/* ---------- 起動 ---------- */

let timers = [];
function stop() {
  timers.forEach(clearInterval);
  timers = [];
  if ($("menu").open) $("menu").close();
}

async function start() {
  let me;
  try {
    me = await api("GET", "/api/me");
  } catch (e) {
    showGate();
    if (e.status !== 401) $("gate-error").textContent = e.message;
    return;
  }
  $("gate").hidden = true;
  $("app").hidden = false;
  $("open-menu").textContent = me.name;
  $("open-menu").setAttribute("aria-label", `${me.name}、メニューを開く`);
  $("menu-title").textContent = me.isAdmin ? "メンバー" : me.name;
  $("admin").hidden = !me.isAdmin;
  drawCoil($("empty-coil"), 0.8);
  stop();
  timers = [setInterval(() => document.hidden || refresh(), 30_000), setInterval(tick, 10_000)];
  await refresh();
}

addEventListener("visibilitychange", () => {
  if (!document.hidden && !$("app").hidden) refresh();
});
addEventListener("hashchange", () => $("app").hidden && showGate());
start();
