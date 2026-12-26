import { createServer, type RequestListener } from "node:http";
import { expect, it } from "vitest";
import { gateway, listen, type Mode } from "./agentgateway.ts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const body = JSON.stringify({
  model: "deepseek-flash",
  stream: true,
  thinking: { type: "enabled", budget_tokens: 1024 },
  tools: [{ name: "lookup", input_schema: { type: "object" } }],
  messages: [{ role: "user", content: "测试" }],
});
const prefix =
  'event: message_start\ndata: {"usage":{"input_tokens":10,"cache_read_input_tokens":5,"cache_creation_input_tokens":2}}\n\n';

async function probe(
  handle: RequestListener,
  verify: (send: (signal?: AbortSignal) => Promise<Response>, host: string) => Promise<void>,
  mode: Mode = "passthrough",
) {
  const server = createServer(handle);
  const upstream = new URL(`http://127.0.0.1:${await listen(server)}/anthropic`);
  try {
    const proxy = await gateway(upstream, "fixture-only", mode);
    try {
      const endpoint = `${proxy.baseURL}/v1/messages?beta=true`;
      const headers = {
        "x-api-key": proxy.key,
        authorization: "Bearer ignored",
        "anthropic-version": "2023-06-01",
        "anthropic-beta": "tools-test,thinking-test",
        "content-type": "application/json",
      };
      expect((await fetch(endpoint, { headers })).status).toBe(404);
      expect((await fetch(`${proxy.baseURL}/other`, { method: "POST", headers })).status).toBe(404);
      await verify(
        (signal) =>
          fetch(endpoint, {
            method: "POST",
            body,
            headers,
            signal: signal ?? AbortSignal.timeout(4000),
          }),
        upstream.host,
      );
    } finally {
      await proxy.close();
    }
  } finally {
    server.closeAllConnections();
    await server[Symbol.asyncDispose]();
  }
}

it.each(["passthrough", "detect"] as const)(
  "preserves Messages bytes, streaming boundaries and usage while replacing credentials (%s)",
  async (mode) => {
    const release = deferred();
    const suffix =
      'event: message_delta\ndata: {"delta":{"stop_reason":"stop_sequence","stop_sequence":"END"},"usage":{"output_tokens":4}}\n\nevent: message_stop\ndata: {}\n\n';
    const received: unknown[] = [];
    await probe(
      async (req, res) => {
        let raw = "";
        for await (const data of req) raw += data;
        received.push([
          req.method,
          req.url,
          req.headers.host,
          req.headers.authorization,
          req.headers["x-api-key"],
          req.headers["anthropic-version"],
          req.headers["anthropic-beta"],
          raw,
        ]);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(prefix);
        await release.promise;
        res.end(suffix);
      },
      async (send, host) => {
        try {
          const response = await send();
          const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
          if (!reader) throw new Error("Missing stream");
          let text = "";
          while (!text.includes("\n\n")) {
            const { value, done } = await reader.read();
            if (done) break;
            text += value;
          }
          expect(text).toBe(prefix);
          release.resolve();
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            text += value;
          }
          expect(text).toBe(prefix + suffix);
          expect(received).toEqual([
            [
              "POST",
              "/anthropic/v1/messages?beta=true",
              host,
              undefined,
              "fixture-only",
              "2023-06-01",
              "tools-test,thinking-test",
              body,
            ],
          ]);
        } finally {
          release.resolve();
        }
      },
      mode,
    );
  },
);

it.each([429, 503, "early", "partial", "cancel", "error"] as const)(
  "does not replay a single HTTP request on %s",
  async (fault) => {
    let count = 0;
    const closed = deferred();
    const event = 'event: error\ndata: {"type":"error","error":{"type":"overloaded_error"}}\n\n';
    await probe(
      (req, res) => {
        count++;
        req.resume();
        res.once("close", () => closed.resolve());
        if (typeof fault === "number") {
          res.writeHead(fault, { "retry-after": "2" }).end("busy");
          return;
        }
        if (fault === "early") {
          res.destroy();
          return;
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(prefix);
        if (fault === "error") res.end(event);
        if (fault === "partial") setTimeout(() => res.destroy(), 100);
      },
      async (send) => {
        const controller = new AbortController();
        const response = await send(
          AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]),
        );
        if (typeof fault === "number") {
          expect(response.status).toBe(fault);
          expect(response.headers.get("retry-after")).toBe("2");
          expect(await response.text()).toBe("busy");
        } else if (fault === "early") expect(response.status).toBeGreaterThanOrEqual(500);
        else if (fault === "error") expect(await response.text()).toBe(prefix + event);
        else {
          const reader = response.body?.getReader();
          if (!reader) throw new Error("Missing stream");
          expect((await reader.read()).done).toBe(false);
          if (fault === "cancel") controller.abort();
          await expect(reader.read()).rejects.toBeDefined();
        }
        await closed.promise;
      },
    );
    expect(count).toBe(1);
  },
  8000,
);
