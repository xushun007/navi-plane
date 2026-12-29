import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { Run, Step } from "../../packages/protocol/src/public.ts";
import { reviewLogs, verificationReport } from "../../packages/protocol/src/verification.ts";

function bash(command: string, step: Partial<Step> = {}): Step {
  return { id: randomUUID(), tool: "bash", status: "success", command, exitCode: 0, ...step };
}

function report(steps: Step[], status: Run["status"] = "SUCCEEDED") {
  return verificationReport({
    id: randomUUID(),
    sessionId: randomUUID(),
    status,
    steps,
    files: [],
  });
}

it("keeps every attempt independent from run status and model output", () => {
  const result = report([
    bash("pnpm test", { status: "failed", exitCode: 1, stdout: "all passed" }),
    bash("cd /work/repo && pnpm test"),
    bash("npm run build", { exitCode: 2 }),
    bash("cargo build", { exitCode: undefined }),
    bash("pytest", { status: "failed" }),
    bash("go test ./...", { status: "running", exitCode: undefined }),
  ]);
  expect(result.attempts.map((a) => [a.kind, a.outcome, a.exitCode])).toEqual([
    ["test", "failed", 1],
    ["test", "passed", 0],
    ["build", "failed", 2],
    ["build", "unknown", null],
    ["test", "unknown", 0],
    ["test", "unknown", null],
  ]);
  const running = bash("python3 -m pytest", { status: "running", exitCode: undefined });
  expect(report([running], "RUNNING").attempts[0].outcome).toBe("pending");
  expect(report([running], "INTERRUPTED").attempts[0].outcome).toBe("unknown");
  expect(report([bash("pnpm build")], "CANCELLED").attempts[0].outcome).toBe("passed");
});

it("recognizes quiet pytest runs against one explicit Python file", () => {
  const result = report([
    bash("python3 -m pytest -q test_clamp.py"),
    bash("pytest tests/test_clamp.py", { status: "failed", exitCode: 1 }),
  ]);
  expect(result.attempts.map((a) => a.outcome)).toEqual(["passed", "failed"]);
});

it("never attributes a combined, hidden, or arbitrary command to a specific check", () => {
  const commands = [
    "echo pnpm test",
    "pnpm test || true",
    "pytest | cat",
    "pytest\necho ok",
    "pnpm build && pnpm test",
    "[已隐藏可能包含凭据的内容]",
    "pytest -q test_clamp.py || true",
    "pytest -q --help",
    "pytest -q $(echo test).py",
    "pytest -q test.py;echo ok",
    "pytest … [已截断]",
    "npm test -- --help",
    "cd /work/repo; npm test",
  ];
  const result = report([...commands.map((s) => bash(s)), bash("pnpm test", { tool: "mcp" })]);
  expect(result.unclassifiedBash).toBe(commands.length);
  expect(result.attempts).toEqual([]);
});

it("limits copied evidence to recognized commands and published output references", () => {
  const output = { id: randomUUID(), bytes: 42, sha256: "b".repeat(64) };
  const result = verificationReport({
    id: randomUUID(),
    sessionId: randomUUID(),
    status: "SUCCEEDED",
    steps: [
      bash("cat PRIVATE"),
      bash("pnpm exec vitest run", { stdout: "PRIVATE", stderr: "PRIVATE" }),
    ],
    files: [
      { ...output, name: "PRIVATE", kind: "output" },
      { ...output, id: randomUUID(), name: "PRIVATE", kind: "input" },
    ],
  });
  expect(result.outputs).toEqual([output]);
  expect(result.attempts[0]).toMatchObject({ position: 2, command: "pnpm exec vitest run" });
  expect(JSON.stringify(result)).not.toContain("PRIVATE");
});

it("keeps untrusted snippets bounded, removes common credentials and classifies standalone unittest", () => {
  const steps = Array.from({ length: 7 }, () =>
    bash("python3 -m unittest", {
      stdout: "x".repeat(2000),
      stderr: "Authorization: Bearer fake\nRan 2 tests",
    }),
  );
  expect(report(steps).attempts[0]).toMatchObject({ kind: "test", outcome: "passed" });
  expect(report([bash("cd /work && python3 -m unittest -v")]).attempts[0].kind).toBe("test");
  expect(report([bash("python3 -m unittest || true")]).attempts).toEqual([]);
  const logs = reviewLogs([...steps, bash("ignored", { tool: "save" })]);
  expect(logs.omitted).toBe(1);
  expect(logs.entries).toHaveLength(6);
  expect(logs.entries[0]).toMatchObject({ stepId: steps[1].id, stderr: "[已隐藏]\nRan 2 tests" });
  expect(logs.entries[0].stdout).toContain("[截断]");
  expect(logs.entries[0].stdout.length).toBeLessThan(620);
});
