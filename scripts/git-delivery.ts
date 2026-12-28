import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

class Refusal extends Error {}
function requireThat(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Refusal(message);
}

const usage =
  "Usage: pnpm git:delivery review|commit|push|pr --root DIR --base BRANCH [--approve REVIEW_ID] [--title TEXT] [--body TEXT]";
function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      root: { type: "string" },
      base: { type: "string" },
      approve: { type: "string" },
      title: { type: "string" },
      body: { type: "string" },
    },
  });
  const [action] = positionals;
  const { root, base, approve, title, body } = values;
  requireThat(
    root && base && positionals.length === 1 && ["review", "commit", "push", "pr"].includes(action),
    usage,
  );
  requireThat(action === "review" ? !approve : !!approve, usage);
  requireThat(
    action === "commit" || action === "pr"
      ? !!title?.trim() && !/[\r\n]/.test(title)
      : title === undefined,
    usage,
  );
  requireThat(action === "pr" || body === undefined, usage);
  const cwd = realpathSync(root);
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GH_PROMPT_DISABLED: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
  };
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  ]) {
    requireThat(!process.env[key], "Unset Git directory and index overrides before delivery.");
  }
  // Keep credential-helper output and remote errors out of the terminal and CI logs.
  function run(command: "git" | "gh", args: string[], extra: NodeJS.ProcessEnv = {}) {
    return execFileSync(command, args, {
      cwd,
      env: { ...env, ...extra },
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
    }).trimEnd();
  }
  const git = (...args: string[]) => run("git", args);
  requireThat(
    realpathSync(git("rev-parse", "--show-toplevel")) === cwd,
    "Select the exact worktree root.",
  );
  const gitDir = git("rev-parse", "--absolute-git-dir");
  requireThat(
    ![
      "MERGE_HEAD",
      "CHERRY_PICK_HEAD",
      "REVERT_HEAD",
      "rebase-merge",
      "rebase-apply",
      "sequencer",
    ].some((path) => existsSync(resolve(gitDir, path))),
    "Finish the current Git operation before delivery.",
  );
  const refName = git("symbolic-ref", "HEAD");
  requireThat(refName.startsWith("refs/heads/"), "Use a local branch.");
  const branch = refName.slice("refs/heads/".length);
  for (const ref of [branch, base]) {
    requireThat(/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/.test(ref), "Invalid branch.");
    git("check-ref-format", "--branch", ref);
  }
  requireThat(
    branch !== base && !/^(main|master|trunk)$/i.test(branch),
    "Use a separate feature branch.",
  );
  const remote = git("remote", "get-url", "--all", "origin");
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w-]+\/[\w.-]+?)(?:\.git)?$/.exec(
    remote,
  );
  requireThat(
    match && git("remote", "get-url", "--push", "--all", "origin") === remote,
    "Use one matching GitHub origin and push URL without embedded credentials.",
  );
  const repo = match[1];
  requireThat(!/\/(\.|\.\.)$/.test(repo), "Invalid origin.");
  const head = git("rev-parse", "HEAD");
  const pinned = git("for-each-ref", "--format=%(objectname)", "refs/navi/base");
  const from = git("rev-parse", "--verify", `${pinned || `refs/remotes/origin/${base}`}^{commit}`);
  requireThat(git("merge-base", from, head) === from, "The baseline is not an ancestor of HEAD.");
  const tree = git("write-tree");
  const staged = tree !== git("rev-parse", "HEAD^{tree}");
  const review = createHash("sha256")
    .update(JSON.stringify([cwd, remote, base, branch, from, head, tree]))
    .digest("hex");
  const paths = git("diff", "--no-renames", "--name-only", "--diff-filter=ACMRT", "-z", from, tree)
    .split("\0")
    .filter(Boolean);
  const history = git(
    "log",
    "--format=",
    "--name-only",
    "--no-renames",
    "-z",
    "-m",
    `${from}..${head}`,
  ).split("\0");
  requireThat(
    ![...paths, ...history].some(
      (name) =>
        /(^|\/)(?:\.env(?:\..*)?|\.npmrc|\.netrc|id_(rsa|ed25519)|[^/]+\.(pem|key|p12))$/i.test(
          name,
        ) && !name.endsWith(".env.example"),
    ),
    "Sensitive path in delivery. Review and remove secrets from the branch history first.",
  );
  if (action === "review") {
    console.log(JSON.stringify({ repo, base, from, branch, head, tree, staged }));
    const diff = (a: string, b: string) =>
      git("diff", "--no-ext-diff", "--no-textconv", "--no-color", a, b, "--");
    const summary = git("status", "--porcelain=v1");
    const log = git("log", "--format=%h %s", `${from}..${head}`);
    const report = [
      "Worktree status (unstaged and untracked edits excluded from delivery)",
      summary,
      "Outgoing commits",
      log,
      "Delivery diff against base",
      diff(from, tree),
    ];
    if (staged && head !== from) report.push("Staged diff against HEAD", diff(head, tree));
    // Do not let terminal control codes in source text rewrite the displayed review.
    console.log(
      report.join("\n").replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === "\n" || c === "\t" ? c : "�")),
    );
    console.log(`Review ID: ${review}`);
    return;
  }
  requireThat(approve === review, "Review expired or does not match this worktree. Review again.");
  if (action === "commit") {
    requireThat(staged && title, "Stage the intended files before committing.");
    // Freeze the approved tree without consuming later edits to the user's index.
    const dir = mkdtempSync(join(tmpdir(), "navi-delivery-"));
    try {
      const index = { GIT_INDEX_FILE: join(dir, "index") };
      run("git", ["read-tree", tree], index);
      requireThat(
        git("rev-parse", "HEAD") === head && git("symbolic-ref", "HEAD") === refName,
        "HEAD changed. Review again.",
      );
      run("git", ["commit", "-m", title], index);
      requireThat(
        git("rev-parse", "HEAD^{tree}") === tree && git("rev-parse", "HEAD^") === head,
        "Commit differs from approval. Inspect local history.",
      );
      console.log(`Committed ${git("rev-parse", "HEAD")}. Review again before pushing.`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    return;
  }
  requireThat(
    !staged && head !== from,
    "Commit staged changes and review the outgoing branch first.",
  );
  const api = (...args: string[]) => run("gh", ["api", "--hostname", "github.com", ...args]);
  const endpoint = `repos/${repo}`;
  const tip = (name: string) => api(`${endpoint}/git/ref/heads/${name}`, "--jq", ".object.sha");
  const defaultBranch = api(endpoint, "--jq", ".default_branch");
  requireThat(
    defaultBranch && defaultBranch !== branch,
    "Verify the GitHub default branch and choose a separate feature branch.",
  );
  requireThat(tip(base) === from, "Remote base changed. Reconcile the baseline and review again.");
  if (action === "push") {
    git(
      "push",
      "--porcelain",
      "--no-follow-tags",
      "--recurse-submodules=no",
      remote,
      `${head}:refs/heads/${branch}`,
    );
    requireThat(tip(branch) === head, "Push unconfirmed. Check the remote before retrying.");
    console.log(`Pushed ${head} to ${repo} (${branch}).`);
    return;
  }
  requireThat(tip(branch) === head, "Push the reviewed commit before creating a PR.");
  const number = api(
    `${endpoint}/pulls`,
    "--method",
    "POST",
    "-f",
    `head=${branch}`,
    "-f",
    `base=${base}`,
    "-f",
    `title=${title}`,
    "-f",
    `body=${body ?? ""}`,
    "-F",
    "draft=true",
    "--jq",
    `. | select(.head.sha == "${head}" and .base.sha == "${from}") | .number`,
  );
  requireThat(/^[1-9]\d*$/.test(number), "PR unconfirmed. Check GitHub before retrying.");
  console.log(`https://github.com/${repo}/pull/${number}`);
}
try {
  main();
} catch (error) {
  console.error(
    error instanceof Refusal
      ? error.message
      : "Delivery unconfirmed. Inspect local history, the remote branch and existing PRs before retrying.",
  );
  process.exitCode = 1;
}
