import type { Identity, Session } from "@navi/protocol/public";
import { CircleAlert, CircleDot, LoaderCircle, MessageSquare } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";

// Browser-local, per principal. Never persist prompts or titles.
const markers = z.record(z.uuid(), z.uuid());
type Seen = Record<string, string>;
function read(key: string): Seen | undefined {
  try {
    return markers.safeParse(JSON.parse(localStorage.getItem(key) ?? "null")).data;
  } catch {
    // Private browsing may disable storage.
  }
}

function write(key: string, seen: Seen) {
  try {
    localStorage.setItem(key, JSON.stringify(seen));
  } catch {
    // Retain the in-memory state for this page.
  }
}

export function useAttention(actor: Identity) {
  const key = `navi:seen:${JSON.stringify([actor.tenantId, actor.ownerId])}`;
  const [seen, setSeen] = useState(() => read(key));
  const initialized = useRef(Boolean(seen));
  const initialize = useCallback(
    (sessions: Session[]) => {
      if (initialized.current) return;
      initialized.current = true;
      // Avoid flagging the entire historical archive on the first visit.
      const initial =
        read(key) ??
        Object.fromEntries(
          sessions.flatMap(({ id, latest }) =>
            latest && latest.status !== "RUNNING" ? [[id, latest.id]] : [],
          ),
        );
      write(key, initial);
      setSeen(initial);
    },
    [key],
  );
  useEffect(() => {
    function changed(event: StorageEvent) {
      if (event.key === key) setSeen(read(key) ?? {});
    }
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [key]);
  const onDisplayed = useCallback(
    (sessionId: string, id: string) => {
      if (!seen || seen[sessionId] === id) return;
      const next = { ...(read(key) ?? seen), [sessionId]: id };
      write(key, next);
      setSeen(next);
    },
    [key, seen],
  );
  return { seen, initialize, onDisplayed };
}

export function SessionIcon({
  latest,
  seen,
  online,
}: {
  latest: Session["latest"];
  seen?: string;
  online?: boolean;
}) {
  if (latest && seen === latest.id) return <MessageSquare size={16} />;
  if (latest && online && latest.status === "RUNNING")
    return <LoaderCircle role="img" aria-label="执行中" size={16} className="spin" />;
  if (latest) {
    if (latest.status === "SUCCEEDED")
      return <CircleDot role="img" aria-label="已完成，未读" size={16} color="var(--blue)" />;
    if (latest.status === "FAILED" || latest.status === "INTERRUPTED")
      return <CircleAlert role="img" aria-label="需处理" size={16} color="#b45309" />;
  }
  return <MessageSquare size={16} />;
}
