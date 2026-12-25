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
export type AgenticFS = z.infer<typeof settings>;

export function parseStorage(env: NodeJS.ProcessEnv, domain: string) {
  const input = {
    accessPoint: env.SANDBOX_AGENTICFS_ACCESS_POINT,
    role: env.SANDBOX_ROLE_ARN,
    vpcId: env.SANDBOX_VPC_ID,
    securityGroupId: env.SANDBOX_SECURITY_GROUP_ID,
    vSwitchId: env.SANDBOX_VSWITCH_ID,
  };
  if (!Object.values(input).some(Boolean)) return;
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
export function storageMetadata(storage: AgenticFS, sessionId: string) {
  const folder = z.uuid().parse(sessionId).replaceAll("-", "");
  return {
    "fc.sandbox.storage.agenticfs": JSON.stringify({
      userID: 1000,
      groupID: 1000,
      mountPoints: [{ serverAddr: storage.accessPoint + folder, mountDir: "/mnt/data" }],
    }),
    "fc.sandbox.network.vpc": JSON.stringify({
      vpcId: storage.vpcId,
      securityGroupId: storage.securityGroupId,
      vSwitchIds: [storage.vSwitchId],
    }),
    "fc.sandbox.auth.role": storage.role,
  };
}
