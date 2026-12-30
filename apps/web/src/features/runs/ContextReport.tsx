import type { ContextReport } from "@navi/protocol/public";

const sources = {
  new: "新对话",
  sdk: "沿用会话历史",
  "sdk+postgres": "沿用历史并补入缺失消息",
  postgres: "从已保存的消息恢复",
};
export function ContextDetails({ report }: { report: ContextReport }) {
  const { compaction, lastInputTokens } = report;
  return (
    <section aria-label="本轮上下文" className="context-report">
      <strong>本轮上下文</strong>
      <p>{sources[report.source]}</p>
      <div>
        历史 {report.priorTurns} 轮
        {report.recoveredTurns > 0 && ` · 补入 ${report.recoveredTurns} 轮`}
      </div>
      {report.transcriptMissing && <div>未找到原会话记录，已使用数据库中的文本。</div>}
      {!!report.omittedSteering && (
        <div>受恢复上限影响，未补入 {report.omittedSteering} 条追加指令。</div>
      )}
      {report.omittedTurns > 0 && <div>受恢复上限影响，未补入 {report.omittedTurns} 轮。</div>}
      {report.truncatedAnswers > 0 && <div>{report.truncatedAnswers} 条历史回复未完整补入。</div>}
      {lastInputTokens !== undefined && (
        <div>最近一次调用输入 {lastInputTokens.toLocaleString()} tokens</div>
      )}
      {report.modelContextWindow && (
        <div>模型上下文窗口 {report.modelContextWindow.toLocaleString()} tokens</div>
      )}
      {report.compacted && !compaction && <div>本轮已压缩上下文</div>}
      {compaction && (
        <div>
          最近一次{compaction.trigger === "auto" ? "自动" : "手动"}压缩前{" "}
          {compaction.before.toLocaleString()} tokens
          {compaction.after !== undefined && `，压缩后 ${compaction.after.toLocaleString()} tokens`}
        </div>
      )}
    </section>
  );
}
