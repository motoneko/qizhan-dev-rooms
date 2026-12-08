export type Obj = Record<string, any>;
export async function request(path: string, body?: unknown): Promise<any> {
  const r = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(55000),
  });
  if (r.status === 401) {
    document.documentElement.style.visibility = "hidden";
    document.title = "栖站";
    location.replace("/");
    throw new Error("请先登录栖站");
  }
  let data;
  try {
    data = await r.json();
  } catch {
    throw new Error("服务返回异常，请稍后重试");
  }
  if (!r.ok) throw new Error(data.error || "请求失败");
  return data;
}
export const api = (path: string, body?: unknown) =>
  request("/codex/api/rooms" + path, body);
export async function native(device: string, method: string, params: Obj = {}) {
  const r = await request("/codex/api/rpc", {
    device,
    command: crypto.randomUUID(),
    tab: "qizhan-rooms-browser-read",
    rpc: { method, params },
  });
  if (r.error) throw new Error(r.error.message);
  return r.result || {};
}
