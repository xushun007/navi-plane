import { z } from "zod";

const settings = z.strictObject({
  accessPoint: z
    .string()
    .max(96)
    .regex(/^ap-[a-z0-9-]+\.[a-z0-9-]+\.[a-z0-9-]+\.nas\.aliyuncs\.com:\/$/),
  role: z.string().regex(/^acs:ram::[0-9]+:role\/[a-zA-Z0-9_-]+$/),
  vpcId: z.string().regex(/^vpc-[a-z0-9]+$/),
  securityGroupId: z.string().regex(/^sg-[a-z0-9]+$/),
  vSwitchId: z.string().regex(/^vsw-[a-z0-9]+$/),
});
type DynamicStorage = z.infer<typeof settings>;
export type AgenticFS = DynamicStorage | { volume: string; endpointIp?: string };
export const volumeRoot = "/mnt/navi/volume";

export function parseStorage(env: NodeJS.ProcessEnv, domain: string) {
  const input = {
    accessPoint: env.SANDBOX_AGENTICFS_ACCESS_POINT,
    role: env.SANDBOX_ROLE_ARN,
    vpcId: env.SANDBOX_VPC_ID,
    securityGroupId: env.SANDBOX_SECURITY_GROUP_ID,
    vSwitchId: env.SANDBOX_VSWITCH_ID,
  };
  const dynamic = Object.values(input).some(Boolean);
  // Only an operator-supplied, single private storage endpoint may cross
  // the sandbox egress deny rule. Never derive it from user or guest input.
  const ip = env.SANDBOX_AGENTICFS_ENDPOINT_IP;
  if (
    ip &&
    (!env.SANDBOX_AGENTICFS_VOLUME ||
      !z.ipv4().safeParse(ip).success ||
      !/^(10\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.)/.test(ip))
  ) {
    throw new Error("Invalid AgenticFS volume endpoint IPv4 address");
  }
  if (env.SANDBOX_AGENTICFS_VOLUME) {
    const volume = z
      .string()
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/)
      .safeParse(env.SANDBOX_AGENTICFS_VOLUME);
    if (dynamic || !volume.success)
      throw new Error("Invalid AgenticFS volume name or conflicting dynamic mount settings");
    return { volume: volume.data, ...(ip && { endpointIp: ip }) };
  }
  if (!dynamic) return;
  const result = settings.safeParse(input);
  if (!result.success)
    throw new Error(
      "Invalid AgenticFS configuration (" +
        result.error.issues.map((i) => i.path[0]).join(", ") +
        ")",
    );
  const region = result.data.accessPoint.split(".")[2];
  if (domain !== `${region}.sandbox.aliyuncs.com`)
    throw new Error("AgenticFS and sandbox region mismatch");
  return result.data;
}

// The access point is the security boundary. A session path is a data layout
// within that boundary and is never taken from a prompt or a terminal frame.
export function storageMetadata(
  storage: DynamicStorage,
  sessionId: string,
  root: VolumePath = "/work",
) {
  const folder = z.uuid().parse(sessionId).replaceAll("-", "");
  return {
    "fc.sandbox.storage.agenticfs": JSON.stringify({
      userID: 1000,
      groupID: 1000,
      mountPoints: [{ serverAddr: storage.accessPoint + folder, mountDir: root }],
    }),
    "fc.sandbox.network.vpc": JSON.stringify({
      vpcId: storage.vpcId,
      securityGroupId: storage.securityGroupId,
      vSwitchIds: [storage.vSwitchId],
    }),
    "fc.sandbox.auth.role": storage.role,
  };
}

// A named Volume mounts the entire access point. Hide the parent before any
// user command, and expose only the session directory at the public mount.
export type VolumePath = "/work" | "/mnt/data";
export function bindVolume(sessionId: string, root: VolumePath = "/work") {
  const id = z.uuid().parse(sessionId).replaceAll("-", "");
  return `set -eu
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077
test ! -L /mnt/navi
test "$(stat -c %u /mnt/navi)" = 0
test ! -L ${volumeRoot}
mountpoint -q ${volumeRoot}
chmod 700 /mnt/navi
test ! -L ${root}
test ! -e ${root}
mkdir ${root}
dir=${volumeRoot}/${id}
if [ ! -e "$dir" ]; then
  mkdir "$dir"
  if [ "$(stat -c %u "$dir")" != "$(id -u user)" ]; then
    chown -h "$(id -u user):$(id -g user)" "$dir"
  fi
fi
test ! -L "$dir"
test -d "$dir"
mount --bind "$dir" ${root}
mountpoint -q ${root}
test "${root}" -ef "$dir"
test ! "${root}" -ef ${volumeRoot}
# Some kernels report "/" for a bind source. Pin the verified identity
# outside the volume, where only root can replace it.
proof=/.navi-volume-${id}
test ! -L "$proof"
set -C
/usr/bin/stat -c '%d:%i' "$dir" > "$proof"
chmod 444 "$proof"`;
}

// Check from the unprivileged process namespace. A writable local directory
// left by a previous command is never proof of a mounted volume.
export function mountCheck(storage: AgenticFS, root: VolumePath = "/work", sessionId?: string) {
  // A named volume is a bind mount. Both mount records must identify the same
  // device and the visible root must be exactly the current session directory.
  const named = "volume" in storage;
  const folder = named && sessionId ? z.uuid().parse(sessionId).replaceAll("-", "") : "";
  const match = named
    ? `
    $5 == "${volumeRoot}" { parents++; dev=$3; prefix=$4 == "/" ? "" : $4 }
    END {
      if (parents!=1 || roots!=1 || nested || device!=dev || "${folder}"=="") exit 1
      if (path==prefix "/${folder}") print "exact"
      else if (prefix=="" && path=="/") print "opaque"
      else exit 1
    }`
    : 'END { if (roots!=1 || nested) exit 1; print "exact" }';
  const proof = `/.navi-volume-${folder}`;
  const identity = named
    ? `{ test "$layout" = exact || {
      test "$layout" = opaque && test ! -w / &&
      test ! -L ${proof} && test -f ${proof} &&
      test "$(/usr/bin/stat -c '%u:%a' ${proof})" = 0:444 &&
      actual=$(/usr/bin/stat -c '%d:%i' ${root}) &&
      expected=$(/usr/bin/cat ${proof}) && test "$actual" = "$expected"
    }; }`
    : 'test "$layout" = exact';
  return `test ! -L ${root} && ${named ? "test ! -x /mnt/navi && " : ""}layout=$(/usr/bin/awk '
    $5 == "${root}" { roots++; device=$3; path=$4 }
    index($5, "${root}/")==1 { nested++ }
    ${match}' /proc/self/mountinfo) && ${identity} && test -r ${root} && test -w ${root} && test -x ${root}`;
}
