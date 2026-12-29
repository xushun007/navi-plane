import type { Run } from "@navi/protocol/public";
import { verificationReport } from "@navi/protocol/public";
import { CopyText } from "../../shared/ui/CopyText";
import "./verification.css";

const labels = { test: "测试", build: "构建" };
const outcomes = { passed: "命令成功", failed: "命令失败", pending: "执行中", unknown: "结果未知" };

export function RunVerification({ run }: { run: Run }) {
  const report = verificationReport(run);
  return (
    <details className="run-verification">
      <summary>
        交付验证 · {report.attempts.length} 条检查记录 · {report.outputs.length} 个产物
      </summary>
      <p>仅核对本轮已记录的命令退出码。请另行确认测试覆盖范围和最终交付版本。</p>
      {(["test", "build"] as const).map((kind) => {
        const attempts = report.attempts.filter((item) => item.kind === kind);
        return (
          <div key={kind}>
            <strong>{labels[kind]}</strong>
            {!attempts.length && <span> · 未找到可核对的命令</span>}
            {attempts.map((attempt) => (
              <div key={attempt.stepId} className="verification-attempt">
                <span>步骤 {attempt.position}</span>
                <code>{attempt.command}</code>
                <span data-result={attempt.outcome}>
                  {outcomes[attempt.outcome]}
                  {attempt.exitCode !== null && ` · 退出码 ${attempt.exitCode}`}
                </span>
              </div>
            ))}
          </div>
        );
      })}
      {report.unclassifiedBash > 0 && (
        <p>另有 {report.unclassifiedBash} 条 Bash 记录未归类，请在会话中核对。</p>
      )}
      <CopyText text={JSON.stringify(report, null, 2)} label="复制验证报告（JSON）" />
    </details>
  );
}
