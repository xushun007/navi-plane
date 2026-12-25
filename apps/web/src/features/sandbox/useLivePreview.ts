import { type PreviewResult, previewResult } from "@navi/protocol/public";
import { useEffect, useEffectEvent, useRef, useState } from "react";

type Preview = PreviewResult | { state: "loading" | "expired" | "error" };

function isolated(url: string) {
  return (
    /^http:\/\/[a-f0-9]{48}\.localhost:4321\/$/.test(url) &&
    new URL(url).hostname !== location.hostname
  );
}

export function useLivePreview(session: string, step?: string) {
  const [result, update] = useState<Preview>();
  const request = useRef<AbortController | null>(null);
  const [port, select] = useState<number>();

  async function check(port?: number) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    select(port);
    update({ state: "loading" });
    try {
      const response = await fetch(`/v1/sessions/${session}/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ port }),
        cache: "no-store",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
      });
      if (!response.ok) throw new Error();
      const next = previewResult.parse(await response.json());
      if (controller.signal.aborted) return;
      if (next.state === "ready") {
        if (!isolated(next.url) || (port && port !== next.port)) throw new Error();
        if (next.expiresAt <= Date.now()) return update({ state: "expired" });
      }
      update(next);
    } catch {
      if (!controller.signal.aborted) update({ state: "error" });
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  const discover = useEffectEvent(() => {
    if (
      !request.current &&
      result?.state !== "ready" &&
      result?.state !== "expired" &&
      result?.state !== "disabled"
    )
      void check(port);
  });
  useEffect(() => {
    if (!step) return;
    const timer = setTimeout(discover, 600);
    return () => clearTimeout(timer);
  }, [step]);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (result?.state !== "ready") return;
    const expire = () => {
      if (Date.now() >= result.expiresAt)
        update((current) => (current === result ? { state: "expired" } : current));
    };
    const timer = setTimeout(expire, Math.max(0, result.expiresAt - Date.now()));
    document.addEventListener("visibilitychange", expire);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", expire);
    };
  }, [result]);
  return { result, check, port };
}
