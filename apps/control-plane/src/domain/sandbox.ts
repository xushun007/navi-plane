import {
  defaultSandboxRetentionSeconds,
  type SandboxInfo,
  sandboxInfo,
} from "@navi/protocol/internal";
import { sandboxAction, sandboxResource } from "@navi/protocol/public";
import { z } from "zod";

export const binding = sandboxInfo.extend({
  pending: z
    .object({
      action: sandboxAction.shape.action.or(z.enum(["terminal", "service"])),
      token: z.uuid(),
    })
    .optional(),
  lastUsedAt: z.number(),
  observedAt: z.number(),
  activeMs: z.number(),
});
export type Binding = z.infer<typeof binding>;

function elapsed(value: Binding, now: number) {
  return value.activeMs + (value.state === "running" ? Math.max(0, now - value.observedAt) : 0);
}
export function observe(previous: Binding | null, info: SandboxInfo, now: number, used: boolean) {
  const prior = previous?.id === info.id ? previous : undefined;
  return binding.parse({
    ...prior,
    ...info,
    pending: undefined,
    observedAt: now,
    activeMs: prior ? elapsed(prior, now) : Math.max(0, now - (info.startedAt ?? now)),
    lastUsedAt: used || !prior ? now : prior.lastUsedAt,
  });
}

export function resource(
  saved: Binding | null,
  now: number,
  busy: boolean,
  unknown = false,
  unconfirmed = false,
) {
  if (!saved)
    return sandboxResource.parse({
      state: "empty",
      busy,
      unconfirmed,
      idleSeconds: 1800,
      retentionSeconds: defaultSandboxRetentionSeconds,
      activeMs: 0,
    });
  const { observedAt, pending, sandboxScope, ...data } = saved;
  const activeMs = elapsed(saved, unknown ? observedAt : now);
  // Mainland default compute reference rate. Excludes storage, traffic and discounts.
  const estimatedCny =
    data.cpu && data.memoryMB
      ? (activeMs / 3600000) * (0.078 * data.cpu + (0.039 * data.memoryMB) / 1024)
      : undefined;
  return sandboxResource.parse({
    ...data,
    state: unknown ? "unknown" : data.state,
    activeMs,
    busy,
    unconfirmed: unconfirmed || (!!pending && !busy),
    estimatedCny,
  });
}
