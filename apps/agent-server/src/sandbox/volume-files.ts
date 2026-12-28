import { volumeReply } from "@navi/protocol/internal";
import { workPath, workspaceLimits } from "@navi/protocol/public";
import { type AgenticFS, mountCheck, type VolumePath } from "./agenticfs.ts";
import { type E2BConfig, volumePath } from "./config.ts";
import { previewGuest } from "./e2b.ts";

// Keep the mount and every ancestor pinned. Read a requested file only from
// the traversal that computed its revision. Never pass a user path to a shell.
export function volumeCommand(
  storage: AgenticFS,
  path?: string,
  root: VolumePath = "/work",
  single = false,
) {
  const wanted = path === undefined ? "" : Buffer.from(workPath.parse(path)).toString("base64");
  return `${mountCheck(storage, root)} || exit 1
/usr/bin/python3 -I -S - <<'NAVI_VOLUME'
import base64, hashlib, json, os, stat, sys
wanted = base64.b64decode("${wanted}").decode()
entries, content, skipped = [], None, 0
digest = hashlib.sha256()
flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
def walk(fd, prefix):
    global content, skipped
    for name in ([wanted[len(prefix):].split("/")[0]] if ${single ? "True" : "False"} else sorted(os.listdir(fd))):
        if name in (".git", ".navi-git", "node_modules", "__pycache__", ".venv") or name.startswith(".navi-setup."):
            continue
        path = prefix + name
        info = os.stat(name, dir_fd=fd, follow_symlinks=False)
        folder = stat.S_ISDIR(info.st_mode)
        if info.st_dev != device or (not folder and (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > ${workspaceLimits.maxFileBytes})):
            skipped += 1
            continue
        if len(entries) >= ${workspaceLimits.maxEntries} or len(path) > 506:
            print('{"state":"overflow"}')
            sys.exit(0)
        digest.update(json.dumps([path,info.st_mode,info.st_ino,info.st_mtime_ns,info.st_ctime_ns,info.st_size]).encode())
        entry = dict(path=path,kind="directory" if folder else "file",bytes=0 if folder else info.st_size,text=False)
        entries.append(entry)
        if folder and path!=wanted:
            child = os.open(name,flags,dir_fd=fd)
            try:
                if not os.path.samestat(info,os.fstat(child)):
                    raise ValueError()
                walk(child,path+"/")
            finally:
                os.close(child)
        elif not folder and (not wanted or path == wanted):
            handle = os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fd)
            with os.fdopen(handle,"rb") as f:
                if not os.path.samestat(info,os.fstat(handle)):
                    raise ValueError()
                data = f.read(info.st_size+1 if wanted else 4096)
                after = os.fstat(handle)
                if after.st_nlink != 1 or after.st_mtime_ns != info.st_mtime_ns or after.st_ctime_ns != info.st_ctime_ns:
                    raise ValueError()
                if wanted:
                    if len(data) != info.st_size:
                        raise ValueError()
                    content = base64.b64encode(data).decode()
                else:
                    entry["text"] = 0 not in data
root = os.open("${root}",flags)
device = os.fstat(root).st_dev
walk(root,"")
if not wanted:
    print(json.dumps(dict(state="list",entries=entries,skipped=skipped,revision=digest.hexdigest()),ensure_ascii=False))
elif content is None:
    print('{"state":"missing"}')
else:
    print(json.dumps(dict(state="file",content=content,revision=digest.hexdigest())))
NAVI_VOLUME`;
}

export async function browseVolume(
  config: E2BConfig,
  request: { sessionId: string; id: string; path?: string },
) {
  if (!config.agenticFS) return { state: "unavailable" } as const;
  const guest = await previewGuest(config, request.sessionId, request.id);
  if (!guest || typeof guest === "string") return { state: "unavailable" } as const;
  const output = await guest.run(
    volumeCommand(config.agenticFS, request.path, volumePath(config)),
    {
      user: "user",
      cwd: "/",
      timeoutMs: 20000,
      signal: AbortSignal.timeout(22000),
      limit: 32 * 1024 * 1024,
    },
  );
  if (output.exitCode !== 0) return { state: "unavailable" } as const;
  return volumeReply.parse(JSON.parse(output.stdout));
}
