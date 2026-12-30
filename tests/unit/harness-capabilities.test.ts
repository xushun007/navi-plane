import { expect, it } from "vitest";
import {
  codexHarness,
  defaultHarness,
  externalHarness,
  harnessCapabilities,
} from "../../packages/protocol/src/public.ts";

const binding = { model: "fixture", ref: "a".repeat(64) };

it("distinguishes native recovery and reasoning text from injected history and status", () => {
  const claude = harnessCapabilities({ ...binding, harness: defaultHarness });
  expect(harnessCapabilities(binding)).toEqual(claude);
  expect(claude).toEqual({
    steering: true,
    resume: "native",
    reasoning: "text",
    usage: true,
    rewindConversation: false,
    sdkTools: true,
  });
  expect(harnessCapabilities({ ...binding, harness: codexHarness })).toEqual({
    ...claude,
    resume: "history",
    reasoning: "status",
    sdkTools: false,
  });
});

it("does not infer steering from a model, external usage or untrusted flags", () => {
  const disabled = harnessCapabilities(null);
  expect(disabled).toEqual({
    steering: false,
    resume: "none",
    reasoning: "none",
    usage: false,
    rewindConversation: false,
    sdkTools: false,
  });
  const forged = { ...binding, harness: "unknown", steering: true };
  expect(harnessCapabilities(forged)).toEqual(disabled);
  expect(harnessCapabilities(undefined)).toEqual(disabled);
  expect(harnessCapabilities({ ...binding, harness: externalHarness })).toEqual({
    ...disabled,
    usage: true,
  });
});
