import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { describe as describeProvider } from "../../apps/agent-server/src/bootstrap/config.ts";
import { claude } from "../../apps/agent-server/src/harness/claude/claude.ts";
import { localPrincipal } from "../../apps/control-plane/src/http/identity.ts";
import type { Publication } from "../../packages/protocol/src/internal.ts";
import { messagesFixture } from "../fixtures/messages.ts";

const database = process.env.NAVI_TEST_DATABASE_URL;
it.skipIf(!database)(
  "T08 ignores late SDK results and writes from an expired attempt",
  async () => {
    if (!database) throw new Error("Use an isolated test database");
    const root = await mkdtemp(join(tmpdir(), "navi-fence-"));
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("NAVI_DATA_DIR", root);
    vi.stubEnv("NAVI_USERS", "");
    const store = await import("../../apps/control-plane/src/infrastructure/postgres/store.ts");
    const { server, requests } = messagesFixture();
    const controllers: AbortController[] = [];
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No local port");
      const provider = {
        key: "fixture-only",
        model: "deepseek-flash",
        baseURL: `http://127.0.0.1:${address.port}`,
      };
      const target = describeProvider(provider);
      const session = await store.createSession(localPrincipal, target);
      const attempts = join(root, session.id, "attempts");
      async function start(text: string) {
        const result = await store.submit(localPrincipal, session.id, text, randomUUID());
        if (!result || typeof result === "string") throw new Error("Missing Run");
        const lease = await store.claim(result.data.id);
        if (!lease) throw new Error("Missing lease");
        const input = await store.loadInput(lease);
        const node = {
          runtimeId: randomUUID(),
          endpoint: "http://localhost",
          capacity: 1,
          active: 0,
          target,
        };
        if (!input || !(await store.dispatch(lease, [node]))) throw new Error("Missing dispatch");
        const controller = new AbortController();
        controllers.push(controller);
        const existing: string[] = await readdir(attempts).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return [];
          throw error;
        });
        const stream = claude(input, controller, provider);
        expect((await stream.next()).done).toBe(false);
        const created = (await readdir(attempts)).filter((name) => !existing.includes(name));
        expect(created).toHaveLength(1);
        const cwd = join(attempts, created[0], "workspace");
        const finish = async () => {
          let publication: Publication | null = null;
          for await (const event of stream) {
            if (event.type === "done") publication = event.publication;
          }
          if (!publication) throw new Error("Missing SDK result");
          return { publication, published: await store.succeed(lease, publication) };
        };
        return {
          lease,
          cwd,
          marker: join(cwd, "state"),
          finish,
          resume: { workspaceVersion: input.workspaceVersion, harnessState: input.harnessState },
        };
      }
      const first = await start("original-819");
      await writeFile(first.marker, "original");
      const committed = await first.finish();
      expect(committed.published).toBe(true);

      const stale = await start("expired-243");
      // Keep a separate writer alive with a writable descriptor from BEFORE lease expiry.
      const writer = spawn(
        process.execPath,
        [
          "-e",
          `
      const fs = require("node:fs");
      const fd = fs.openSync("state", "r+");
      process.stdout.write("ready");
      process.stdin.once("data", () => { fs.writeSync(fd,"poisoned"); fs.closeSync(fd) });
    `,
        ],
        { cwd: stale.cwd, env: {} },
      );
      try {
        await once(writer.stdout, "data");
        // Deliberately do not renew. PostgreSQL decides when the old lease expires.
        await expect
          .poll(
            async () => {
              await store.reconcile();
              return (await store.getRun(localPrincipal, stale.lease.id))?.status;
            },
            { timeout: 25000, interval: 500 },
          )
          .toBe("INTERRUPTED");
        const current = await start("recover-621");
        expect(current.resume).toEqual(committed.publication);
        expect(await readFile(current.marker, "utf8")).toBe("original");
        await writeFile(current.marker, "accepted");
        const accepted = await current.finish();
        expect(accepted.published).toBe(true);

        const closed = once(writer, "exit");
        writer.stdin.end("write");
        expect((await closed)[0]).toBe(0);
        expect(await readFile(stale.marker, "utf8")).toBe("poisoned");
        expect((await stale.finish()).published).toBe(false);
        const next = await start("verify-732");
        expect(next.resume).toEqual(accepted.publication);
        expect(await readFile(next.marker, "utf8")).toBe("accepted");
        expect((await next.finish()).published).toBe(true);
        expect(requests.at(-1)).toContain("recover-621");
      } finally {
        if (writer.exitCode === null) writer.kill("SIGKILL");
      }
    } finally {
      for (const controller of controllers) controller.abort();
      await store.closeStore();
      vi.unstubAllEnvs();
      server.close();
      server.closeAllConnections();
      await rm(root, { recursive: true, force: true });
    }
  },
  45000,
);
