import { parseArgs } from "node:util";
import postgres from "postgres";
import { maintain } from "./workspace.ts";

async function main() {
  const { values } = parseArgs({
    options: { apply: { type: "boolean" }, days: { type: "string", default: "30" } },
  });
  const { DATABASE_URL, NAVI_DATA_DIR } = process.env;
  if (!DATABASE_URL || !NAVI_DATA_DIR || !/^postgres(ql)?:\/\//.test(DATABASE_URL))
    throw new Error("Missing configuration");
  const db = postgres(DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    console.log(
      JSON.stringify(await maintain(db, NAVI_DATA_DIR, Number(values.days), values.apply), null, 2),
    );
  } finally {
    await db.end();
  }
}

main().catch(() => {
  console.error(
    "Workspace maintenance stopped. Verify DATABASE_URL, absolute NAVI_DATA_DIR, permissions, database schema and arguments [--days 1..36500] [--apply]. Inspect any .prune-* directories before retrying.",
  );
  process.exitCode = 1;
});
