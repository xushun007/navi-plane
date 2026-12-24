import { expect, it } from "vitest";
import { errorFields, serviceLogger } from "../../packages/protocol/src/logging.ts";

it("keeps only known error categories and diagnostic codes", () => {
  const cause = Object.assign(new Error("private SQL"), { code: "23505" });
  const error = new TypeError("private prompt", { cause });
  expect(errorFields(error)).toEqual({ kind: "TypeError", code: "23505" });
  cause.code = "private key";
  cause.name = "private name";
  expect(serviceLogger("test").logger.serializers.err(error)).toEqual({
    type: "TypeError",
    message: "TypeError",
    stack: "",
  });
});
