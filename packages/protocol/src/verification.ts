import type { Run, Step } from "./public.ts";

// A Bash step captures one exit code. Never assign that code to an individual
// command in a pipeline, a general script, or a command with a fallback.
const checks = {
  test: /^(?:(?:pnpm|yarn|npm|bun)(?: run)? test|(?:pnpm exec |npx )?vitest run|node --test|go test \.\/\.\.\.|cargo test|make test)$/,
  build:
    /^(?:(?:pnpm|yarn|bun)(?: run)? build|npm run build|(?:pnpm exec |npx )?vite build|go build \.\/\.\.\.|cargo build|make build)$/,
};

function checkKind(command: string) {
  const script = command.replace(/^cd (?:repo|\/work|\/work\/repo|\/mnt\/data\/repo) && /, "");
  if (/^(?:python3? -m )?pytest(?: -q)?(?: (?:[\w-]+\/)*[\w][\w.-]*\.py)?$/.test(script))
    return "test";
  if (/^python3? -m unittest(?: discover)?(?: -[vq])?$/.test(script)) return "test";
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

// Never forward an entire step object. Tool arguments, paths and output are untrusted.
function excerpt(value = "") {
  const clean = value
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*/gi, "[已隐藏]")
    .replace(
      /^(?:.*(?:authorization|cookie|password|secret|token|api[_-]?key|bearer\s|sk-[\w-]{12}|https?:\/\/[^\s/]+@).*)$/gim,
      "[已隐藏]",
    );
  return clean.length <= 600 ? clean : `${clean.slice(0, 300)}…[截断]…${clean.slice(-300)}`;
}

export function reviewLogs(steps: Step[]) {
  const bash = steps.filter((s) => s.tool === "bash");
  const entries = bash.slice(-6).map(({ id, command, stdout, stderr }) => ({
    stepId: id,
    command: excerpt(command),
    stdout: excerpt(stdout),
    stderr: excerpt(stderr),
  }));
  return { omitted: bash.length - entries.length, entries };
}
