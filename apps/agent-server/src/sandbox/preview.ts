import type { PreviewEndpoint, PreviewLookup } from "@navi/protocol/internal";
import { previewPort } from "@navi/protocol/public";
import type { WebSocket } from "ws";
import type { E2BConfig } from "./config.ts";
import { previewGuest } from "./e2b.ts";
import type { Guest } from "./session.ts";

type Stream = {
  write(data: Buffer): Promise<void>;
  wait(): Promise<unknown>;
  stop(): Promise<void>;
};
type PreviewGuest = Pick<Guest, "run"> & {
  stream(command: string, output: (data: string) => void, signal: AbortSignal): Promise<Stream>;
};
type Lookup = (
  config: E2BConfig,
  sessionId: string,
  id: string,
) => Promise<PreviewGuest | "paused" | "released" | undefined>;

const defaults = [5173, 3000, 4173, 8080, 8000, 5174, 3001, 4200, 4321, 5000, 8501, 7860];

// Probe the invoking user's listening sockets. Repeat inside the tunnel command
// to avoid a second RPC and refuse a listener that changed owners after lookup.
const listeners = `
import os, sys
apps = {}
uid = str(os.getuid())
for name, address, allowed in (
    ("tcp", "127.0.0.1", ("00000000", "0100007F")),
    ("tcp6", "::1", ("0"*32, "0"*24+"01000000"))):
    path = "/proc/net/" + name
    if name == "tcp6" and not os.path.exists(path):
        continue
    with open(path) as stream:
        for line in stream:
            row = line.split()
            if len(row) < 10 or row[3] != "0A" or row[7] != uid:
                continue
            addr, raw = row[1].split(":")
            if addr in allowed:
                apps.setdefault(int(raw,16), address)
port = next((int(p) for p in sys.argv[1:] if int(p) in apps), None)
`;

// Aliyun forwards traffic credentials to applications on public HTTP tunnels.
// Use the authenticated command stream instead. Stdin accepts bytes while
// stdout is decoded as text by the SDK, so frame it before UTF-8 decoding.
const tunnel = `
import base64, socket, select
# An interrupted command start can leave a process with no client or handle.
# Only the initial HTTP request is timed. Idle WebSockets remain connected.
if port is None or not select.select([0], [], [], 15)[0]:
    raise SystemExit(1)
with socket.create_connection((apps[port], port), timeout=4) as app:
    app.settimeout(None)
    while True:
        ready, _, _ = select.select([0, app], [], [])
        if app in ready:
            data = app.recv(65536)
            if not data:
                break
            print(base64.b64encode(data).decode("ascii"))
        if 0 in ready:
            data = os.read(0, 65536)
            if not data:
                break
            app.sendall(data)
`;

function command(ports: number[], stream = false) {
  return `/usr/bin/python3 -I -S -u -c '${listeners}${stream ? tunnel : "print(port or 0)"}' ${ports.map((port) => previewPort.parse(port)).join(" ")}`;
}

export async function lookupPreview(
  config: E2BConfig,
  request: PreviewLookup,
  lookup: Lookup = previewGuest,
): Promise<PreviewEndpoint> {
  try {
    const ports = request.port === undefined ? defaults : [previewPort.parse(request.port)];
    const guest = await lookup(config, request.sessionId, request.id);
    if (guest === "paused") return { state: "paused" };
    if (!guest || guest === "released") return { state: "unavailable" };
    const result = await guest.run(command(ports), {
      user: "user",
      cwd: "/",
      limit: 4096,
      timeoutMs: 4000,
      signal: AbortSignal.timeout(5000),
    });
    if (result.exitCode !== 0) return { state: "unavailable" };
    const selected = result.stdout.trim();
    if (selected === "0") return { state: "idle" };
    const port = ports.find((candidate) => String(candidate) === selected);
    if (!port) return { state: "unavailable" };
    return { state: "ready", port };
  } catch {
    return { state: "unavailable" };
  }
}

export function previewSocket(
  socket: WebSocket,
  config: E2BConfig,
  request: PreviewLookup,
  lookup: Lookup = previewGuest,
) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let active: Stream | undefined;
  let pending = 0;
  let buffer = "";
  let size = 0;
  function close(failed = true) {
    if (signal.aborted) return;
    lifetime.abort();
    if (active) void active.stop().catch(() => {});
    socket.close(failed ? 1011 : 1000);
  }
  function output(chunk: string) {
    // E2B CommandHandle retains stdout until exit. Bound retained output as
    // well as unflushed socket writes; never silently drop protocol bytes.
    size += chunk.length;
    if (size > 64 * 1024 * 1024) return close();
    const lines = (buffer + chunk).split("\n");
    buffer = lines.pop() ?? "";
    if (buffer.length > 90000) return close();
    for (const line of lines) {
      if (signal.aborted) return;
      if (
        line.length > 90000 ||
        line.length % 4 !== 0 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(line) ||
        socket.bufferedAmount > 4194304
      )
        return close();
      socket.send(Buffer.from(line, "base64"));
    }
  }
  socket.on("close", () => close());
  socket.on("error", () => close());
  async function open() {
    const port = previewPort.parse(request.port);
    const guest = await lookup(config, request.sessionId, request.id);
    if (signal.aborted || !guest || typeof guest === "string") throw Error("Guest unavailable");
    const stream = await guest.stream(command([port], true), output, signal);
    if (signal.aborted) {
      await stream.stop();
      return;
    }
    active = stream;
    void stream
      .wait()
      .then(() => {
        active = undefined;
        close(buffer !== "");
      })
      .catch(() => close());
  }
  let queue = open().catch(() => close());
  socket.on("message", (data, binary) => {
    if (!binary || !Buffer.isBuffer(data) || signal.aborted) return close();
    pending += data.byteLength;
    if (pending > 1048576) return close();
    queue = queue
      .then(async () => {
        if (!signal.aborted) await active?.write(data);
        pending -= data.byteLength;
      })
      .catch(() => close());
  });
}
