import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";

const database = process.env.NAVI_TEST_DATABASE_URL?.trim();
if (!database) throw Error("Set NAVI_TEST_DATABASE_URL to a dedicated PostgreSQL test database");
if (!URL.canParse(database)) throw Error("Invalid NAVI_TEST_DATABASE_URL");
const url = new URL(database);
if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.pathname.slice(1)) {
  throw Error("Provide a PostgreSQL test URL with an explicit database name");
}

const suites = [
  "apps/control-plane/src/infrastructure/postgres/leases.test.ts",
  "apps/control-plane/src/infrastructure/postgres/events.test.ts",
  "tests/unit/run-timeouts.test.ts",
  "tests/unit/sandbox-access.test.ts",
  "tests/provider/offline-probe.test.ts",
  ...[
    "acceptance",
    "context",
    "fencing",
    "sandbox",
    "workspace-handoff",
    "task-events",
    "stream-revocation",
    "terminal",
    "continuation",
    "delta-batch",
    "drain",
    "governance",
    "execution-authorization",
    "token-quota",
    "schema-migrations",
    "runtime-admission",
    "dashboard",
    "identity",
    "incident-diagnostics",
  ].map((name) => `tests/integration/${name}.test.ts`),
];

// A renamed file may otherwise silently disappear from Vitest's filters.
const sdk = "tests/gateway/sdk.test.ts";
const capacity = process.argv[2] === "--capacity";
const load = capacity || process.argv[2] === "--load";
const groups = load
  ? [["tests/load/scheduler.test.ts"]]
  : [[sdk, "-t", "direct-disconnect"], suites];
await Promise.all(
  groups
    .flat()
    .filter((file) => file.endsWith(".ts"))
    .map((file) => access(file)),
);

// Background workers claim any eligible queued run. Keep even repeated runs of
// the suite separate, and never inherit model credentials or a live agent pool.
const schema = `reliability_${randomUUID().replaceAll("-", "")}`;
url.searchParams.set("search_path", schema);
const sql = postgres(url.href, { max: 1, onnotice: () => {} });
const root = await mkdtemp(join(tmpdir(), "navi-reliability-"));
try {
  await sql`CREATE SCHEMA ${sql(schema)}`;
  try {
    const [row] = await sql`SELECT current_schema() AS name`;
    if (row.name !== schema) throw Error("The test database does not honor search_path");
    // The direct fault fixture uses the real SDK with a loopback Messages API.
    // Its sibling gateway scenarios require an optional gateway binary.
    for (const filters of groups) {
      const child = spawnSync(
        "vitest",
        [
          "run",
          "--exclude",
          "**/.local/**",
          "--no-file-parallelism",
          "--no-fsModuleCache",
          ...filters,
        ],
        {
          stdio: "inherit",
          env: {
            PATH: process.env.PATH,
            HOME: root,
            NAVI_ARTIFACT_DIR: join(root, "artifacts"),
            NAVI_DATA_DIR: join(root, "sessions"),
            NAVI_TEST_DATABASE_URL: url.href,
            // T09 fills all four worker slots with one owner.
            RUN_GLOBAL_CONCURRENCY: "0",
            RUN_OWNER_CONCURRENCY: "0",
            RUN_OWNER_DAILY_TOKENS: "0",
            RUN_TENANT_DAILY_TOKENS: "0",
            RUN_TOKEN_RESERVATION: "0",
            NAVI_USERS: "",
            NAVI_USERS_FILE: "",
            ...(capacity && { NAVI_CAPACITY_TEST: "1" }),
            LOG_LEVEL: "silent",
          },
        },
      );
      if (child.error) throw child.error;
      if (child.status !== 0) {
        process.exitCode = child.status ?? 1;
        break;
      }
    }
  } finally {
    await sql`DROP SCHEMA ${sql(schema)} CASCADE`;
  }
} finally {
  await sql.end();
  await rm(root, { recursive: true, force: true });
}
