import { previewPort } from "@navi/protocol/public";
import { listeners } from "./listeners.ts";

// Use the guest's service manager for process groups, termination and logs.
// A new unit name for every launch prevents stopping a replacement via a stale PID.
const manager = String.raw`
import hashlib, json, re, secrets, subprocess, stat
from pathlib import Path
action, raw_port, revision, saved = sys.argv[1:]
selected = int(raw_port)
directory = Path("/work/.navi/services")

def finish(state, **data):
    print(json.dumps(dict(state=state, **data)))
    sys.exit(0)

def run(*args):
    return subprocess.run(args, check=True, timeout=6, capture_output=True).stdout.decode("utf8", "replace")

def allowed(port):
    return 1024 <= port <= 65535 and port != 49983

def script(port):
    path = directory / (str(port) + ".sh")
    if path.resolve() != path:
        return None
    try:
        info = path.stat()
        if not stat.S_ISREG(info.st_mode) or info.st_size > 2097152:
            return None
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except FileNotFoundError:
        return None

units = {}
listing = run("/usr/bin/systemctl","list-units","--all","--no-pager","--plain","--no-legend","navi-web-*.service")
for line in listing.splitlines():
    match = re.match(r"^(navi-web-([1-9][0-9]{3,4})-[a-f0-9]{16}\.service)\s+loaded\s+(active|activating|deactivating)\s+\S+\s+NaviPlane web\s*$",line)
    if match:
        port = int(match[2])
        if port in units:
            finish("conflict")
        units[port] = match[1]

def describe(port):
    unit = units.get(port)
    digest = script(port)
    listening = port in apps
    state = "running" if unit else "stopped" if digest else "external"
    key = hashlib.sha256(str((port,unit,digest,listening)).encode()).hexdigest()
    return dict(port=port,listening=listening,state=state,revision=key,pid=None)

if action == "list":
    scripts = {int(p.stem) for p in directory.glob("*.sh") if re.fullmatch(r"[1-9][0-9]{3,4}",p.stem) and script(int(p.stem))}
    ports = sorted(p for p in set(apps)|set(units)|scripts if allowed(p))
    rows = [describe(p) for p in ports[:64]]
    targets = {"socket:["+n+"]":row for row in rows for n in inodes.get(row["port"],())}
    for pid in os.listdir("/proc"):
        if not targets or not pid.isdigit():
            continue
        try:
            path = "/proc/"+pid
            if os.stat(path).st_uid != os.getuid():
                continue
            for fd in os.listdir(path+"/fd"):
                link = os.readlink(path+"/fd/"+fd)
                if link in targets:
                    row = targets.pop(link)
                    row["pid"] = int(pid)
        except OSError:
            continue
    finish("ready",services=rows,truncated=len(ports)>64)

current = describe(selected)
if action == "logs":
    if current["state"]=="external":
        finish("conflict")
    log = run("/usr/bin/sudo","-n","/usr/bin/journalctl","--no-pager","-q","-o","cat","-n","80","-u","navi-web-"+raw_port+"-*.service")
    finish("logs",log=log[-16384:])
if revision!="-" and revision!=current["revision"]:
    finish("conflict")
if action=="start":
    if current["state"]!="stopped" or current["listening"] or (saved!="-" and script(selected)!=saved):
        finish("conflict")
    unit="navi-web-"+raw_port+"-"+secrets.token_hex(8)+".service"
    run("/usr/bin/sudo","-n","/usr/bin/systemd-run","--quiet","--collect","--unit="+unit,
        "--description=NaviPlane web","--uid=user","--gid=user","--working-directory=/work",
        "--property=Type=exec","--property=TimeoutStopSec=4s","--property=NoNewPrivileges=yes",
        "--setenv=PORT="+raw_port,"--setenv=PATH=/usr/local/bin:/usr/bin:/bin",
        "/bin/bash",str(directory/(raw_port+".sh")))
    finish("started")
if action=="stop" and selected in units:
    run("/usr/bin/sudo","-n","/usr/bin/systemctl","stop",units[selected])
    finish("stopped")
finish("conflict")
`;

export function systemdCommand(
  action: "list" | "logs" | "start" | "stop",
  port?: number,
  revision = "-",
  saved = "-",
) {
  for (const value of [revision, saved])
    if (value !== "-" && !/^[a-f0-9]{64}$/.test(value)) throw Error("Invalid revision");
  const number = action === "list" ? 0 : previewPort.parse(port);
  return `/usr/bin/python3 -I -S - ${action} ${number} ${revision} ${saved} <<'NAVI_SYSTEMD'
${listeners}
${manager}
NAVI_SYSTEMD`;
}
