import { workPath } from "@navi/protocol/public";
import { shellState } from "../workspace/work-file.ts";

const maxBytes = 2 * 1024 * 1024;
const maxEntries = 256;
const transient = [".git", "node_modules", ".venv", "__pycache__"];

// Programs are constant. The request, attachment names and file bytes never enter the shell.
// Isolate Python from the guest's working directory, user site and PYTHON* overrides.
function program(body: string) {
  return `python3 -I -S - / user <<'NAVI_TRANSFER'
import base64, json, os, stat, sys
root, user = sys.argv[1:]
work = os.path.join(root, "work")
excluded = ${JSON.stringify(transient)}
limit = ${maxBytes}
${body}
NAVI_TRANSFER`;
}

// Run as root exactly once on a pristine guest before any user process starts.
// Fail closed if either destination already exists, including symbolic links.
export function restoreCommand() {
  return program(String.raw`
import pwd, re, unicodedata
owner = pwd.getpwnam(user)
source = os.path.join(root, "tmp", ".navi-restore.json")
with os.fdopen(os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
    os.unlink(source)
    if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
        raise ValueError()
    state = json.load(stream)

def safe(relative):
    if any(x in ("", ".", "..") for x in relative.split("/")) or "\\" in relative:
        raise ValueError()
    if any(unicodedata.category(c) in ("Cc", "Cs", "Cf") for c in relative):
        raise ValueError()

def destination(path):
    if not path.startswith("/work/") or len(path) > 512:
        raise ValueError()
    relative = path[6:]
    safe(relative)
    if re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", relative):
        raise ValueError()
    return os.path.join(work, relative)

if len(state["files"]) + len(state["directories"]) > ${maxEntries}:
    raise ValueError()
os.umask(0o077)
os.mkdir(work)
folders = [work]
for path in sorted(state["directories"]):
    folder = destination(path)
    if os.path.basename(folder) in excluded:
        raise ValueError()
    os.mkdir(folder)
    folders.append(folder)
for path, encoded in state["files"]:
    data = base64.b64decode(encoded, validate=True)
    limit -= len(data)
    if limit < 0:
        raise ValueError()
    with open(destination(path), "xb") as f:
        f.write(data)
        os.fchown(f.fileno(), owner.pw_uid, owner.pw_gid)
inputs = os.path.join(root, "input")
os.mkdir(inputs)
for name, text in state["attachments"]:
    safe(name)
    if "/" in name:
        raise ValueError()
    with open(os.path.join(inputs, name), "xb") as f:
        f.write(text.encode("utf-8"))
        os.fchmod(f.fileno(), 0o444)
os.chmod(inputs, 0o555)
for folder in reversed(folders):
    os.chown(folder, owner.pw_uid, owner.pw_gid)
`);
}

// Run unprivileged. Open each child relative to its parent's pinned descriptor.
// A background process may still be mutating the tree. Never follow a replacement link.
export function captureCommand() {
  return program(`
files, directories = [], []
flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
def visit(parent, name, path):
    global limit
    before = os.stat(name, dir_fd=parent, follow_symlinks=False)
    folder = stat.S_ISDIR(before.st_mode)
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
            directories.append(path)
            walk(fd, path)
        else:
            if actual.st_nlink != 1 or actual.st_size > limit:
                raise ValueError()
            with os.fdopen(fd, "rb", closefd=False) as stream:
                data = stream.read(limit + 1)
            if len(data) != actual.st_size or os.fstat(fd).st_mtime_ns != actual.st_mtime_ns:
                raise ValueError()
            limit -= len(data)
            files.append([path, base64.b64encode(data).decode("ascii")])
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
print(json.dumps({"files": sorted(files), "directories": sorted(directories)}, ensure_ascii=False))
`);
}

// The guest can forge its response, including bypassing every check in captureCommand.
export function decodeSnapshot(raw: string) {
  try {
    if (Buffer.byteLength(raw) > 4 * 1024 * 1024) throw new Error();
    const state = shellState.strict().parse(JSON.parse(raw));
    const folders = new Set(state.directories);
    const paths = [...state.directories, ...state.files.map(([path]) => path)];
    if (paths.length > maxEntries || new Set(paths).size !== paths.length) throw new Error();
    for (const path of paths) {
      const relative = workPath.parse(path.slice(6));
      const parent = path.slice(0, path.lastIndexOf("/"));
      if (parent !== "/work" && !folders.has(parent)) throw new Error();
      if (folders.has(path) && transient.includes(relative.slice(relative.lastIndexOf("/") + 1)))
        throw new Error();
    }
    let bytes = 0;
    for (const [, encoded] of state.files) {
      bytes += Buffer.byteLength(encoded, "base64");
      if (bytes > maxBytes) throw new Error();
    }
    return state;
  } catch {
    throw new Error("Invalid sandbox snapshot");
  }
}
