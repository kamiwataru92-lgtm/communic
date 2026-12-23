import { api } from "./api.js";

const RETRIES = 4;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function send(url, blob, signal, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    signal.addEventListener("abort", abort);
    xhr.open("PUT", url);
    xhr.timeout = 10 * 60_000;
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onloadend = () => {
      signal.removeEventListener("abort", abort);
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      let message = "通信が切れました。電波のよいところで送り直してください";
      try {
        message = JSON.parse(xhr.responseText).error;
      } catch {}
      // 4xxはやり直しても変わらない
      reject(Object.assign(new Error(message), { final: xhr.status >= 400 && xhr.status < 500 }));
    };
    xhr.send(blob);
  });
}

async function retrying(signal, job) {
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await job();
    } catch (e) {
      if (signal.aborted || e.final || attempt === RETRIES) throw e;
      await wait(1000 * 2 ** attempt);
    }
  }
}

/** 分割して送る。onProgress には送れた割合 (0〜1) を渡す */
export async function upload(file, signal, onProgress) {
  const { id, partSize, partCount } = await api("POST", "/api/items", {
    name: file.name,
    type: file.type,
    size: file.size,
  });
  try {
    for (let n = 1; n <= partCount; n++) {
      const start = (n - 1) * partSize;
      const part = file.slice(start, start + partSize);
      await retrying(signal, () =>
        send(`/api/items/${id}/parts/${n}`, part, signal, (sent) => onProgress((start + sent) / file.size)),
      );
    }
    await retrying(signal, () => api("POST", `/api/items/${id}/complete`));
  } catch (e) {
    api("DELETE", `/api/items/${id}`).catch(() => {}); // 失敗しても6時間後に自動で片付く
    throw e;
  }
}
