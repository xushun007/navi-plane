import { afterEach, expect, it, vi } from "vitest";
import { searchRegistry } from "../../apps/control-plane/src/modules/registry-search.ts";

afterEach(() => vi.unstubAllGlobals());
it("queries only the official endpoint and projects active releases without credentials or executable fields", async () => {
  const item = (status: string) => ({
    server: {
      name: "org/sample",
      version: "1",
      description: "test",
      packages: [{ command: "secret" }],
      remotes: [
        "https://tools.example.org/mcp",
        "https://secret@example.org",
        "https://example.org/?private",
        "http://localhost",
        "https://127.0.0.1",
        "https://{host}/mcp",
      ].map((url) => ({ type: "streamable-http", url })),
    },
    _meta: { "io.modelcontextprotocol.registry/official": { status, isLatest: true } },
  });
  const request = vi.fn().mockResolvedValue(
    Response.json({
      servers: [item("active"), item("deleted")],
      metadata: { nextCursor: "next" },
    }),
  );
  vi.stubGlobal("fetch", request);
  const result = await searchRegistry({ search: "lookup", cursor: "opaque&version=other" });
  expect(result).toEqual({
    servers: [
      {
        name: "org/sample",
        version: "1",
        description: "test",
        endpoints: ["https://tools.example.org/mcp"],
      },
    ],
    next: "next",
  });
  expect(request).toHaveBeenCalledTimes(1);
  const [url, init] = request.mock.calls[0];
  expect(url.origin).toBe("https://registry.modelcontextprotocol.io");
  expect(url.searchParams.getAll("version")).toEqual(["latest"]);
  expect(init).toMatchObject({ credentials: "omit", redirect: "error" });
});
it("rejects oversized discovery responses", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("x".repeat(1048577))));
  await expect(searchRegistry({ search: "test" })).rejects.toThrow();
});
