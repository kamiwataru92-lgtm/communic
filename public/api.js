export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, { method, body: body && JSON.stringify(body) });
  } catch {
    throw new Error("つながりません。電波を確かめてください");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(data.error ?? "うまくいきませんでした"), {
      status: res.status,
      final: res.status < 500,
    });
  }
  return data;
}
