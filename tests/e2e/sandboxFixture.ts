import { expect, type Page } from "@playwright/test";

export const guest = {
  state: "running",
  id: "sbx-00000000-1234-4567-abcd-111111111111",
  cpu: 2,
  memoryMB: 4096,
  startedAt: Date.now() - 120000,
  lastUsedAt: Date.now(),
  activeMs: 120000,
  estimatedCny: 0.0104,
  busy: false,
  unconfirmed: false,
  idleSeconds: 1800,
  retentionSeconds: 86400,
};

export async function visit(page: Page, initial = guest) {
  const sessionId = crypto.randomUUID();
  const local = crypto.randomUUID();
  const target = {
    model: "test",
    ref: "a".repeat(64),
    sandbox: true,
    cloud: { allowInternet: false },
  };
  let next = initial;
  let failure = 0;
  let reads = 0;
  const posts: unknown[] = [];
  await page.route("**/v1/**", (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    if (path === "/v1/me") return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
    if (path === "/v1/capabilities") return route.fulfill({ json: { target } });
    if (path === "/v1/sessions")
      return route.fulfill({
        json: [
          { id: sessionId, title: "测试沙箱", target },
          { id: local, title: "本地", target: null },
        ],
      });
    if (path.endsWith("/runs")) return route.fulfill({ json: [] });
    if (path === `/v1/sessions/${sessionId}/sandbox`) {
      if (req.method() === "POST") {
        const body = req.postDataJSON();
        posts.push(body);
        if (!failure)
          next = {
            ...next,
            unconfirmed: body.action === "destroy" ? false : next.unconfirmed,
            state:
              body.action === "pause"
                ? "paused"
                : body.action === "destroy"
                  ? "released"
                  : "running",
          };
      } else reads++;
      if (failure) return route.fulfill({ status: failure });
      return route.fulfill({ json: next });
    }
    return route.abort();
  });
  await page.goto(`/#${sessionId}`);
  const trigger = page.getByRole("button", { name: "云沙箱资源" });
  await trigger.click();
  const panel = page.getByRole("dialog", { name: "云沙箱资源" });
  await expect(panel).toBeVisible();
  return {
    sessionId,
    posts,
    panel,
    trigger,
    local,
    refresh: panel.getByRole("button", { name: "刷新沙箱状态" }),
    fail: (status: number) => {
      failure = status;
    },
    update: (value: typeof guest) => {
      next = value;
    },
    reads: () => reads,
  };
}
