import { expect, it } from "vitest";
import { parseProvider, describe as publicTarget } from "../../apps/agent-server/src/config.ts";

const env = {
  MODEL_BASE_URL: "https://example.org/anthropic/",
  MODEL_API_KEY: "test-key",
  MODEL_NAME: "model-a",
};
it("keeps credentials server-side and allows rotation without changing the session target", () => {
  const config = parseProvider(env);
  expect(config?.baseURL).toBe("https://example.org/anthropic");
  const target = publicTarget(config);
  expect(target).toEqual({ model: "model-a", ref: expect.any(String) });
  expect(publicTarget(parseProvider({ ...env, MODEL_API_KEY: "replacement" }))).toEqual(target);
  expect(
    publicTarget(parseProvider({ ...env, MODEL_BASE_URL: "https://other.example.org" })),
  ).not.toEqual(target);
});
it("rejects incomplete configurations and plaintext remote endpoints", () => {
  expect(parseProvider({ ...env, MODEL_API_KEY: "" })).toBeNull();
  expect(parseProvider({ ...env, MODEL_BASE_URL: "http://example.org" })).toBeNull();
  expect(parseProvider({ ...env, MODEL_BASE_URL: "https://example.org?key=test" })).toBeNull();
});
