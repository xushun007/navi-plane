import { isIP } from "node:net";
import { type RegistryPage, registryPage, type registryQuery } from "@navi/protocol/public";
import { z } from "zod";

const official = "io.modelcontextprotocol.registry/official";
const entry = z.object({
  server: z.object({
    name: z.string().min(1).max(255),
    version: z.string().min(1).max(128),
    description: z.string().default(""),
    remotes: z
      .array(
        z.object({ type: z.string(), url: z.string(), headers: z.array(z.unknown()).optional() }),
      )
      .default([]),
  }),
  _meta: z.object({
    [official]: z.object({ status: z.literal("active"), isLatest: z.literal(true) }),
  }),
});
const page = z.object({
  servers: z.array(z.unknown()).max(10),
  metadata: z.object({ nextCursor: z.string().nullish() }),
});
function endpoint(remote: z.infer<typeof entry>["server"]["remotes"][number]) {
  if (
    remote.type !== "streamable-http" ||
    remote.headers?.length ||
    remote.url.length > 2048 ||
    /[{}\\\s?#]/.test(remote.url)
  )
    return [];
  const url = URL.parse(remote.url);
  if (
    url?.protocol !== "https:" ||
    url.username ||
    url.password ||
    !url.hostname.includes(".") ||
    isIP(url.hostname) ||
    /\.(localhost|local|internal)\.?$/.test(url.hostname)
  )
    return [];
  return [url.href];
}

// Never contact a listed server. Only the fixed registry receives the explicit search.
export async function searchRegistry(query: z.infer<typeof registryQuery>) {
  const url = new URL("https://registry.modelcontextprotocol.io/v0.1/servers");
  url.search = new URLSearchParams({
    search: query.search,
    limit: "10",
    version: "latest",
    ...(query.cursor && { cursor: query.cursor }),
  }).toString();
  const response = await fetch(url, {
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(15000),
    headers: { Accept: "application/json" },
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > 1024 * 1024) throw new Error();
      chunks.push(part.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const data = page.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  const servers: RegistryPage["servers"] = [];
  for (const raw of data.servers) {
    const { data: parsed } = entry.safeParse(raw);
    if (!parsed) continue;
    const { name, version, description, remotes } = parsed.server;
    if (/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name + version + description)) continue;
    servers.push({
      name,
      version,
      description: description.slice(0, 600),
      endpoints: [...new Set(remotes.flatMap(endpoint))].slice(0, 8),
    });
  }
  const next = data.metadata.nextCursor;
  return registryPage.parse({ servers, ...(next && next !== query.cursor && { next }) });
}
