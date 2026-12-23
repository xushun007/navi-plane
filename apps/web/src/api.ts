import { capabilities, type Run, run, session, type Upload } from "@navi/protocol";

async function request(path: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(`/v1/${path}`, init);
  if (!response.ok)
    throw new Error(
      response.status === 409 ? "该会话正在执行，请刷新后重试" : "请求失败，请检查本地服务",
    );
  return response.json();
}
export const api = {
  list: async () => session.array().parse(await request("sessions")),
  capabilities: async () => capabilities.parse(await request("capabilities")),
  create: async (ref: string | null) =>
    session.parse(
      await request("sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ref }),
      }),
    ),
  history: async (id: string) => run.array().parse(await request(`sessions/${id}/runs`)),
  send: async (id: string, text: string, files: Upload[]) =>
    run.parse(
      await request(`sessions/${id}/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ text, files }),
      }),
    ),
  feedback: async (id: string, value: Run["feedback"]) =>
    run.parse(
      await request(`runs/${id}/feedback`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value }),
      }),
    ),
  cancel: (id: string) => request(`runs/${id}/cancel`, { method: "POST" }),
};
