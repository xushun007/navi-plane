import { type SandboxResource, type sandboxAction, sandboxResource } from "@navi/protocol/public";
import { useCallback, useEffect, useRef, useState } from "react";

type Operation = ReturnType<typeof sandboxAction.parse>;

export function useSandbox(sessionId: string) {
  const [resource, update] = useState<SandboxResource>();
  const [error, fail] = useState("");
  const [pending, setPending] = useState<Operation["action"] | "read">();
  const request = useRef<AbortController | null>(null);

  const load = useCallback(
    async (operation?: Operation) => {
      if (request.current) return;
      const controller = new AbortController();
      request.current = controller;
      setPending(operation?.action ?? "read");
      try {
        const response = await fetch(`/v1/sessions/${sessionId}/sandbox`, {
          cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]),
          ...(operation && {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(operation),
          }),
        });
        if (response.status === 409) {
          fail("任务正在执行或沙箱已变更，请刷新后核对状态。");
          return;
        }
        if (!response.ok) throw new Error();
        const next = sandboxResource.parse(await response.json());
        if (!controller.signal.aborted) {
          update(next);
          fail("");
        }
      } catch {
        if (!controller.signal.aborted)
          fail(
            operation
              ? "操作结果未确认，请刷新状态。系统不会自动重试操作。"
              : "暂时无法读取云沙箱状态，请稍后刷新。",
          );
      } finally {
        if (request.current === controller) {
          request.current = null;
          setPending(undefined);
        }
      }
    },
    [sessionId],
  );
  useEffect(() => {
    function poll() {
      if (!document.hidden) void load();
    }
    void load();
    const timer = setInterval(poll, 10000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
      request.current?.abort();
      request.current = null;
    };
  }, [load]);

  return { resource, pending, error, load };
}
