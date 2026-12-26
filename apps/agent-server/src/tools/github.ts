export class DownloadError extends Error {}
export async function* chunks(body: NonNullable<Response["body"]>) {
  const reader = body.getReader();
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return;
      yield chunk.value;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function github(
  url: string,
  signal: AbortSignal,
  accept = "application/vnd.github.sha",
) {
  const res = await fetch(url, {
    headers: { "User-Agent": "navi-plane", Accept: accept },
    signal,
    redirect: "error",
    credentials: "omit",
  });
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    throw new DownloadError(`GitHub returned HTTP ${res.status}.`);
  }
  return res.body;
}
