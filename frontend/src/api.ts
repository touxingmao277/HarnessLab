export let token = "";
export async function api(path: string, data?: any, method?: string) {
  const form = data instanceof FormData;
  const r = await fetch("/api/" + path, {
    method: method || (data === undefined ? "GET" : "POST"),
    headers: {
      "X-Local-Token": token,
      ...(form ? {} : { "Content-Type": "application/json" }),
    },
    body: form ? data : JSON.stringify(data),
  });
  const v = await r.json();
  if (!r.ok) throw new Error(v.message || v.detail || r.statusText);
  if (path === "state") token = v.token;
  return v;
}
export const post = (path: string, data: any = {}) => api(path, data);
export const pretty = (v: any) => JSON.stringify(v, null, 2);
export const isActive = (status: string) =>
  ["running", "queued", "waiting_approval"].includes(status);
export const byId = (list: any[], id: string) => list.find((item) => item.id === id);
export const modelName = (m: any) => (m.connection === "fixture" ? "测试模型" : m.model);
