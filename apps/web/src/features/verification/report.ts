import type { Run, Step } from "@navi/protocol/public";

// A Bash step captures one exit code. Never assign that code to an individual
// command in a pipeline, a general script, or a command with a fallback.
const checks = {
  test: /^(?:(?:pnpm|yarn|npm|bun)(?: run)? test|(?:pnpm exec |npx )?vitest run|node --test|go test \.\/\.\.\.|cargo test|make test)$/,
  build:
    /^(?:(?:pnpm|yarn|bun)(?: run)? build|npm run build|(?:pnpm exec |npx )?vite build|go build \.\/\.\.\.|cargo build|make build)$/,
};

function checkKind(command: string) {
  const script = command.replace(/^cd (?:repo|\/work\/repo|\/mnt\/data\/repo) && /, "");
  if (/^(?:python3? -m )?pytest(?: -q)?(?: (?:[\w-]+\/)*[\w][\w.-]*\.py)?$/.test(script))
    return "test";
  if (checks.test.test(script)) return "test";
  if (checks.build.test(script)) return "build";
}

function outcome(step: Step, status: Run["status"]): "passed" | "failed" | "pending" | "unknown" {
  if (step.status === "running") return status === "RUNNING" ? "pending" : "unknown";
  if (step.exitCode === undefined) return "unknown";
  if (step.exitCode !== 0) return "failed";
  return step.status === "success" ? "passed" : "unknown";
}

export function verificationReport(
  run: Pick<Run, "id" | "sessionId" | "status" | "steps" | "files">,
) {
  let unclassifiedBash = 0;
  const attempts = run.steps.flatMap((step, index) => {
    if (step.tool !== "bash") return [];
    const command = step.command?.trim().replace(/[ \t]+/g, " ") ?? "";
    const kind = checkKind(command);
    if (!kind) {
      unclassifiedBash++;
      return [];
    }
    return [
      {
        stepId: step.id,
        position: index + 1,
        kind,
        command,
        toolStatus: step.status,
        exitCode: step.exitCode ?? null,
        outcome: outcome(step, run.status),
      },
    ];
  });
  return {
    runId: run.id,
    sessionId: run.sessionId,
    runStatus: run.status,
    attempts,
    unclassifiedBash,
    outputs: run.files
      .filter((file) => file.kind === "output")
      .map(({ id, bytes, sha256 }) => ({
        id,
        bytes,
        sha256: /^[a-f0-9]{64}$/i.test(sha256) ? sha256 : null,
      })),
  };
}
