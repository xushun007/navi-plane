import { runEvent } from "@navi/protocol/events";
import type { Identity } from "@navi/protocol/public";
import { client } from "./database.ts";

type Subscription = { unlisten(): Promise<void> };

export const listenSteering = (notify: (id: string) => void): Promise<Subscription> =>
  client.listen("navi_steering", notify);
export const listenRuns = (notify: (id: string) => void): Promise<Subscription> =>
  client.listen("navi_run_events", notify);
export const eventPage = async (actor: Identity, id: string, after: number) => {
  const rows = await client`SELECT e.run_id AS "runId",e.sequence,e.payload FROM run_events e
 JOIN runs r ON r.id=e.run_id JOIN sessions s ON s.id=r."sessionId"
 WHERE e.run_id=${id} AND s.tenant_id=${actor.tenantId} AND s.owner_id=${actor.ownerId}
 AND e.sequence>${after} ORDER BY e.sequence LIMIT 64`;
  return rows.map((row) =>
    runEvent.parse({ ...row.payload, runId: row.runId, sequence: row.sequence }),
  );
};
