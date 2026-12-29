import { createServer } from "node:http";
export function messagesFixture(
  beforeReply?: (index: number) => Promise<void>,
  cache?: { cache_read_input_tokens: number; cache_creation_input_tokens: number },
  saveTool = "mcp__navi__save_file",
  reply?: (raw: string) => string[],
  output?: (raw: string) => { name: string; content: string } | undefined,
) {
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (!req.url?.startsWith("/v1/messages?") && req.url !== "/v1/messages") {
      res.writeHead(404).end();
      return;
    }
    requests.push(raw);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    function event(type: string, data: object) {
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    }
    event("message_start", {
      message: {
        id: `msg_test_${requests.length}`,
        type: "message",
        role: "assistant",
        content: [],
        model: "deepseek-flash",
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 0, ...cache },
      },
    });
    if (beforeReply) await beforeReply(requests.length - 1);
    const planCall = raw.includes("plan-regression")
      ? [false, true]
          .map((done) => ({
            id: done ? "toolu_plan_done" : "toolu_plan_start",
            name: "TodoWrite",
            input: {
              todos: [
                {
                  content: "检查数据",
                  status: done ? "completed" : "in_progress",
                  activeForm: "private-form",
                },
                {
                  content: "验证结果",
                  status: done ? "completed" : "pending",
                  activeForm: "验证中",
                },
              ],
            },
          }))
          .find((tool) => !raw.includes(tool.id))
      : undefined;
    const projectCall = raw.includes("project-edit-regression")
      ? [
          { id: "toolu_project_list", name: "mcp__project__list_files", input: {} },
          { id: "toolu_project_read", name: "mcp__project__read_file", input: { name: "App.tsx" } },
          {
            id: "toolu_project_edit",
            name: "mcp__project__edit_file",
            input: { name: "App.tsx", old_string: "light", new_string: "dark" },
          },
        ].find((tool) => !raw.includes(tool.id))
      : undefined;
    const withBash = raw.includes("bash-file-request") && !raw.includes("toolu_001");
    const capabilityCall =
      raw.includes("package-regression") && !raw.includes("toolu_asset")
        ? {
            id: "toolu_asset",
            name: "mcp__skills__read_asset",
            input: { path: "references/check.md" },
          }
        : raw.includes("discovery-regression")
          ? [
              {
                id: "toolu_search",
                name: "ToolSearch",
                input: { query: "select:mcp__sample__lookup" },
              },
              { id: "toolu_query", name: "mcp__sample__lookup", input: { term: "Navi" } },
            ].find((tool) => !raw.includes(tool.id))
          : raw.includes("capability-regression")
            ? [
                { id: "toolu_skill", name: "Skill", input: { skill: "review-guide" } },
                { id: "toolu_mcp", name: "mcp__sample__lookup", input: { term: "Navi" } },
              ].find((tool) => !raw.includes(tool.id))
            : undefined;
    const runtimeCall = raw.includes("runtime-regression")
      ? [
          { id: "toolu_skill", name: "Skill", input: { skill: "review-guide" } },
          { id: "toolu_bash", name: "bash", input: { command: "echo hello > /work/report.md" } },
          { id: "toolu_mcp", name: "ext__sample__lookup", input: { term: "Navi" } },
          {
            id: "toolu_save",
            name: "save_file",
            input: { name: "report.md", sourcePath: "/work/report.md" },
          },
        ].find((t) => !raw.includes(t.id))
      : undefined;
    const scripted =
      withBash && planCall?.id === "toolu_plan_done"
        ? undefined
        : (planCall ?? projectCall ?? capabilityCall ?? runtimeCall);
    const revising = raw.includes("html-revision-request");
    const shell =
      !raw.includes("restore-file-request") &&
      raw.includes("bash-file-request") &&
      !raw.includes("toolu_bash");
    const review = raw.includes("review-record-request");
    const custom = output?.(raw);
    const toolId =
      scripted?.id ??
      (review ? "toolu_review" : shell ? "toolu_bash" : revising ? "toolu_002" : "toolu_001");
    if (
      (custom || scripted || review || revising || raw.includes("file-request")) &&
      !raw.includes(toolId)
    ) {
      event("content_block_start", {
        index: 0,
        content_block: {
          type: "tool_use",
          name:
            scripted?.name ??
            (review ? "mcp__history__review_run" : shell ? "mcp__shell__bash" : saveTool),
          id: toolId,
          input: {},
        },
      });
      event("content_block_delta", {
        index: 0,
        delta: {
          type: "input_json_delta",
          partial_json: JSON.stringify(
            custom ??
              scripted?.input ??
              (review
                ? { turn: 4 }
                : shell
                  ? { command: "seq 1 100 | awk '{s+=$1} END{print s}' | tee /work/amount.js" }
                  : raw.includes("restore-file-request") || raw.includes("bash-file-request")
                    ? { name: "amount.js", sourcePath: "/work/amount.js" }
                    : revising
                      ? { name: "report.html", content: "<!doctype html><h1>月报 43</h1>" }
                      : raw.includes("html-file-request")
                        ? { name: "report.html", content: "<!doctype html><h1>月报 42</h1>" }
                        : { name: "report.md", content: "hello world" }),
          ),
        },
      });
      event("content_block_stop", { index: 0 });
      event("message_delta", {
        delta: { stop_reason: "tool_use", stop_sequence: null },
        usage: { output_tokens: 8 },
      });
      event("message_stop", {});
      res.end();
      return;
    }
    event("content_block_start", { index: 0, content_block: { type: "thinking", thinking: "" } });
    event("content_block_delta", {
      index: 0,
      delta: {
        type: "thinking_delta",
        thinking: raw.includes("long-stream-regression") ? "测".repeat(128010) : "provider-summary",
      },
    });
    event("content_block_delta", {
      index: 0,
      delta: { type: "signature_delta", signature: "not-for-ui" },
    });
    event("content_block_stop", { index: 0 });
    event("content_block_start", { index: 1, content_block: { type: "text", text: "" } });
    for (const text of reply?.(raw) ?? ["hello", " world"])
      event("content_block_delta", { index: 1, delta: { type: "text_delta", text } });
    event("content_block_stop", { index: 1 });
    event("message_delta", {
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 2 },
    });
    event("message_stop", {});
    res.end();
  });
  return { server, requests };
}
