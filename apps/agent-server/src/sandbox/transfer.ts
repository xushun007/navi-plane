import { workPath, workspaceLimits } from "@navi/protocol/public";
import { maxSnapshotBytes, shellState } from "../workspace/work-file.ts";

const { maxEntries, maxBytes, maxFileBytes } = workspaceLimits;
const transient = [".git", "node_modules", ".venv", "__pycache__"];

// Programs are constant. The request, attachment names and file bytes never enter the shell.
// Isolate Python from the guest's working directory, user site and PYTHON* overrides.
function program(body: string, absolute = false) {
  return `${absolute ? "/usr/bin/python3" : "python3"} -I -S - / user <<'NAVI_TRANSFER'
import base64, json, os, stat, sys
root, user = sys.argv[1:]
work = os.path.join(root, "work")
excluded = ${JSON.stringify(transient)}
limit = ${maxBytes}
${body}
NAVI_TRANSFER`;
}

// Reusing a guest requires a fresh, unpredictable upload path. Never forward
// tool arguments or a user-supplied filename as part of the program.
export function reconcileCommand(stagingPath: string) {
  if (!/^\/tmp\/navi-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json$/.test(stagingPath))
    throw new Error("Invalid sandbox staging path");
  return restore(stagingPath.slice(5), true);
}

export function restoreCommand() {
  return restore(".navi-restore.json", false);
}

// Use root only for the staged payload and the read-only attachment directory.
// Processes left running by the previous turn can still change the user-owned
// tree. Drop privileges before reconciling it and never follow links.
export function syncInputsCommand(staging?: string) {
  const path = staging ?? "/tmp/.navi-restore.json";
  if (staging && !/^\/tmp\/navi-[0-9a-f-]{36}\.json$/.test(staging))
    throw Error("Invalid staging path");
  return restore(path.slice(5), !!staging, true);
}

function restore(filename: string, reuse: boolean, inputsOnly = false) {
  const payload = String.raw`
import pwd, re, shutil, unicodedata
owner = pwd.getpwnam(user)
reuse = ${reuse ? "True" : "False"}
flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
tmp = os.open(os.path.join(root, "tmp"), flags | os.O_DIRECTORY)
source = ${JSON.stringify(filename)}
with os.fdopen(os.open(source, flags, dir_fd=tmp), "rb") as stream:
    actual = os.fstat(stream.fileno())
    if not stat.S_ISREG(actual.st_mode) or actual.st_uid != os.geteuid() or actual.st_nlink != 1:
        raise ValueError()
    os.unlink(source, dir_fd=tmp)
    if stream.peek(6).startswith(b"NAVI2\n"):
        stream.readline()
        state = {"attachments":json.loads(stream.readline()), "directories":[], "files":[]}
        for line in stream:
            if line == b"END\n":
                break
            record = json.loads(line)
            if isinstance(record, str):
                state["directories"].append(record)
            else:
                state["files"].append((record[0],base64.b64decode(record[1],validate=True)))
        else:
            raise ValueError()
        if stream.read(1):
            raise ValueError()
    else:
        state = json.load(stream)
os.close(tmp)

def safe(name):
    if name in ("", ".", "..") or "/" in name or "\\" in name:
        raise ValueError()
    if any(unicodedata.category(c) in ("Cc", "Cs", "Cf") for c in name):
        raise ValueError()

`;
  const inputs = `for name, text, *encoding in state["attachments"]:
    safe(name)
    if encoding and encoding != ["base64"]:
        raise ValueError()

os.umask(0o077)
inputs = os.path.join(root, "input")
if not reuse:
    os.mkdir(inputs)
fd = os.open(inputs, flags | os.O_DIRECTORY)
meta = os.fstat(fd)
if meta.st_uid != os.geteuid() or meta.st_mode & 0o022:
    raise ValueError()
os.fchmod(fd, 0o700)
try:
    for name in os.listdir(fd):
        os.unlink(name, dir_fd=fd)
    for name, text, *encoding in state["attachments"]:
        with os.fdopen(os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=fd), "wb") as f:
            f.write(base64.b64decode(text,validate=True) if encoding else text.encode("utf-8"))
            os.fchmod(f.fileno(), 0o444)
finally:
    os.fchmod(fd, 0o555)
    os.close(fd)

`;
  // No reconciliation, ownership changes or deletion code is sent for mounted workspaces.
  if (inputsOnly) return program(payload + inputs, true);
  const tree = `tree = {}
def add(path, value):
    if not path.startswith("/work/") or len(path) > 512:
        raise ValueError()
    relative = path[6:]
    if re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", relative):
        raise ValueError()
    *parents, name = relative.split("/")
    safe(name)
    node = tree
    for part in parents:
        node = node[part]
    if name in node or (isinstance(value, dict) and name in excluded):
        raise ValueError()
    node[name] = value

if len(state["files"]) + len(state["directories"]) > ${maxEntries}:
    raise ValueError()
for path in sorted(state["directories"]):
    add(path, {})
for path, encoded in state["files"]:
    data = encoded if isinstance(encoded,bytes) else base64.b64decode(encoded, validate=True)
    limit -= len(data)
    if limit < 0 or len(data) > ${maxFileBytes}:
        raise ValueError()
    add(path, data)
`;
  const reconcile = `
if not reuse:
    os.mkdir(work)
    os.chown(work, owner.pw_uid, owner.pw_gid)
if os.geteuid() == 0:
    os.setgroups([])
    os.setgid(owner.pw_gid)
    os.setuid(owner.pw_uid)
if os.geteuid() != owner.pw_uid:
    raise ValueError()

def replace(parent, name, data, mode):
    temp = ".navi-" + os.urandom(16).hex()
    with os.fdopen(os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode, dir_fd=parent), "wb") as f:
        f.write(data)
    os.replace(temp, name, src_dir_fd=parent, dst_dir_fd=parent)

def merge(parent, wanted):
    for name in os.listdir(parent):
        current = os.stat(name, dir_fd=parent, follow_symlinks=False)
        target = wanted.get(name)
        if current.st_dev != device:
            raise ValueError()
        if stat.S_ISDIR(current.st_mode):
            if name in excluded:
                if target is not None:
                    raise ValueError()
                continue
            if isinstance(target, dict):
                continue
            if not shutil.rmtree.avoids_symlink_attacks:
                raise ValueError()
            os.fchdir(parent)
            shutil.rmtree(name)
        elif stat.S_ISREG(current.st_mode) and current.st_nlink == 1:
            if not isinstance(target, bytes):
                os.unlink(name, dir_fd=parent)
                continue
            with os.fdopen(os.open(name, flags, dir_fd=parent), "rb") as f:
                if not os.path.samestat(current, os.fstat(f.fileno())):
                    raise ValueError()
                if f.read(len(target) + 1) != target:
                    replace(parent, name, target, 0o600 | (current.st_mode & 0o100))
            del wanted[name]
        else:
            raise ValueError()
    for name, target in wanted.items():
        if isinstance(target, bytes):
            replace(parent, name, target, 0o600)
            continue
        try:
            os.mkdir(name, dir_fd=parent)
        except FileExistsError:
            pass
        child = os.open(name, flags | os.O_DIRECTORY, dir_fd=parent)
        try:
            if os.fstat(child).st_dev != device:
                raise ValueError()
            merge(child, target)
        finally:
            os.close(child)

fd = os.open(work, flags | os.O_DIRECTORY)
device = os.fstat(fd).st_dev
try:
    merge(fd, tree)
finally:
    os.close(fd)
`;
  return program(payload + tree + inputs + reconcile, reuse);
}

// Run unprivileged. Open each child relative to its parent's pinned descriptor.
// A background process may still be mutating the tree. Never follow a replacement link.
export function captureCommand(stage?: string, volume = false) {
  if (stage && !/^\/tmp\/navi-[0-9a-f-]{36}\.snapshot$/.test(stage))
    throw Error("Invalid capture path");
  return program(`
files, directories = [], []
stage = ${stage ? JSON.stringify(stage) : "None"}
if stage:
    output = os.fdopen(os.open(os.path.join(root,"tmp",stage[5:]),os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600),"w",encoding="utf-8")
    print("NAVI2",file=output)
def record(items, value):
    if stage:
        print(json.dumps(value, ensure_ascii=False, separators=(",",":")),file=output)
        items.append(None)
    else:
        items.append(value)
flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
def visit(parent, name, path):
    global limit
    before = os.stat(name, dir_fd=parent, follow_symlinks=False)
    folder = stat.S_ISDIR(before.st_mode)
    ${volume ? 'if name in (".navi-git", ".git") or name.startswith(".navi-setup."): return' : ""}
    if folder and name in excluded:
        return
    if len(files) + len(directories) >= ${maxEntries} or len(path) > 512:
        raise ValueError()
    if not folder and not stat.S_ISREG(before.st_mode):
        raise ValueError()
    fd = os.open(name, flags | (os.O_DIRECTORY if folder else 0), dir_fd=parent)
    try:
        actual = os.fstat(fd)
        if not os.path.samestat(before, actual) or actual.st_dev != device:
            raise ValueError()
        if folder:
            record(directories, path)
            walk(fd, path)
        else:
            if actual.st_nlink != 1 or actual.st_size > min(limit, ${maxFileBytes}):
                raise ValueError()
            with os.fdopen(fd, "rb", closefd=False) as stream:
                data = stream.read(actual.st_size + 1)
            if len(data) != actual.st_size or os.fstat(fd).st_mtime_ns != actual.st_mtime_ns:
                raise ValueError()
            limit -= len(data)
            record(files, [path, base64.b64encode(data).decode("ascii")])
    finally:
        os.close(fd)

def walk(fd, path):
    with os.scandir(fd) as entries:
        for item in entries:
            visit(fd, item.name, path + "/" + item.name)

fd = os.open(work, flags | os.O_DIRECTORY)
device = os.fstat(fd).st_dev
try:
    walk(fd, "/work")
finally:
    os.close(fd)
if stage:
    print("END",file=output)
    output.close()
else:
    print(json.dumps({"files": sorted(files), "directories": sorted(directories)}, ensure_ascii=False))
`);
}

// The guest can forge its response, including bypassing every check in captureCommand.
export function decodeSnapshot(raw: string) {
  try {
    if (Buffer.byteLength(raw) > maxSnapshotBytes) throw new Error();
    // A byte limit alone allows millions of tiny JSON values. Bound allocations
    // before JSON.parse and Zod. A file costs one array and up to two commas.
    let budget = 4 + 3 * maxEntries;
    let quoted = false;
    for (const [token] of raw.matchAll(/\\.|"|,|\[|\{/g)) {
      if (token === '"') quoted = !quoted;
      else if (!quoted && --budget < 0) throw new Error();
    }
    const state = shellState.strict().parse(JSON.parse(raw));
    return validateTree(state);
  } catch {
    throw new Error("Invalid sandbox snapshot");
  }
}
export function validateTree(state: ReturnType<typeof shellState.parse>) {
  try {
    const folders = new Set(state.directories);
    const paths = [...state.directories, ...state.files.map(([path]) => path)];
    if (new Set(paths).size !== paths.length) throw new Error();
    for (const path of paths) {
      const relative = workPath.parse(path.slice(6));
      const parent = path.slice(0, path.lastIndexOf("/"));
      if (parent !== "/work" && !folders.has(parent)) throw new Error();
      if (folders.has(path) && transient.includes(relative.slice(relative.lastIndexOf("/") + 1)))
        throw new Error();
    }
    return state;
  } catch {
    throw new Error("Invalid sandbox snapshot");
  }
}
