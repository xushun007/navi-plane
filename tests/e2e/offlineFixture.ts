import { expect, type Page } from "@playwright/test";

// These tests need deterministic delays, files and retries without sending model requests.
// Only the fixture translates its dedicated target into the offline API's null binding.
export async function offlineFixture(page: Page) {
  const target = { ref: "f".repeat(64), model: "fixture" };
  await page.route("**/v1/capabilities", (route) => route.fulfill({ json: { target } }));
  await page.route("**/v1/runs", async (route) => {
    const body = route.request().postDataJSON();
    expect(body.ref).toBe(target.ref);
    await route.fallback({ postData: JSON.stringify({ ...body, ref: null }) });
  });
}
