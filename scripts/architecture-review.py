"""Record bounded, reproducible evidence for one Shanghai calendar day."""
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo
import html
import os
import re
import subprocess

DOC = Path("loop/ARCHITECTURE.md")
HEADING = "## 每日架构评估"
MARKER = r"<!-- review:(\d{4}-\d\d-\d\d) ([0-9a-f]{40}) -->"
CHECKS = {
    "SETUP": ("依赖安装", "检查 Node、pnpm 版本与锁文件"),
    "BOUNDARIES": ("模块依赖和 Harness 边界", "排查跨层导入及执行器耦合"),
    "BUILD": ("类型与 Web 构建", "核对共享协议与三端调用方"),
    "PERSISTENCE": ("迁移、租户隔离、任务分组和交接", "先排查数据库兼容性与归属，再开放部署"),
}


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


def assess(changes, outcomes):
    labels = {"success": "通过", "failure": "失败", "cancelled": "已取消"}
    summary, concerns = [], []
    for key, (name, advice) in CHECKS.items():
        result = outcomes.get(key)
        summary.append(f"{name} {labels.get(result, '未执行')}")
        if result != "success":
            concerns.append(advice)
    if concerns:
        return summary, "检查未全部通过。" + "。".join(concerns)
    focus = []
    for prefix, advice in [
        ("apps/control-plane/src/infrastructure/postgres/", "核对迁移兼容性与租约失效后的拒写"),
        ("packages/protocol/", "验证新旧节点的协议兼容性"),
        ("apps/agent-server/src/sandbox/", "用隔离账号复查挂载归属和重连"),
        ("apps/web/", "回归刷新、断线和误重放"),
    ]:
        if any(path.startswith(prefix) for path in changes):
            focus.append(advice)
    return summary, "。".join(focus) or "自动检查范围内未发现回归，保留真实云端验收待办"


def render(doc, day, sha, run, repo, base, paths, outcomes):
    summary, conclusion = assess(paths, outcomes)
    entry = f"""<!-- review:{day} {sha} -->
### {day} · [运行记录](https://github.com/{repo}/actions/runs/{run})

- 对比 `{base[:12]}` 至 `{sha[:12]}`，应用、协议、脚本和测试共变动 {len(paths)} 个文件。
- {'，'.join(summary)}。
- 规则检查提示。{conclusion}。
<!-- /review -->
"""
    if doc.count(HEADING + "\n\n") != 1:
        raise ValueError("Missing daily review heading")
    doc = re.sub(rf"<!-- review:{day} [0-9a-f]{{40}} -->.*?<!-- /review -->\n\n?", "", doc, flags=re.S)
    return doc.replace(HEADING + "\n\n", HEADING + "\n\n" + entry + "\n", 1)


def record_codex(doc, day, sha, run, repo, result, report):
    heading = "## Codex 每日架构评审\n\n"
    if doc.count(heading) != 1:
        raise ValueError("Missing Codex review heading")
    if f"<!-- codex-review:{day} " in doc:
        return doc
    if result != "success":
        return doc
    report = report.strip()
    if not 100 <= len(report) <= 3000 or not all(
        re.search("^" + label + r"\s*—\s*\S", report, re.M)
        for label in ("结论", "证据", "风险", "行动")
    ):
        raise ValueError("Missing or invalid Codex review")
    # Store model text as literal content. It must not introduce links or history markers.
    paragraphs = "\n\n".join(f"<p>{html.escape(line.strip())}</p>"
                              for line in report.splitlines() if line.strip())
    entry = f"""<!-- codex-review:{day} {sha} -->
### {day} · `{sha[:12]}` · [Codex 运行记录](https://github.com/{repo}/actions/runs/{run})

{paragraphs}

"""
    return doc.replace(heading, heading + entry, 1)


def main():
    doc = DOC.read_text()
    day = os.getenv("CODEX_DAY") or datetime.now(ZoneInfo("Asia/Shanghai")).date().isoformat()
    sha = git("rev-parse", "HEAD")
    if sha != os.environ["GITHUB_SHA"]:
        raise ValueError("Review SHA does not match checkout")
    base = next((rev for date, rev in re.findall(MARKER, doc) if date < day), None)
    if not base:
        base = git("rev-list", "-1", "--before=24 hours ago", "HEAD") or sha
    paths = git("diff", "--name-only", base, sha, "--", "apps", "packages", "scripts", "tests").splitlines()
    outcomes = {key: os.getenv("REVIEW_" + key) for key in CHECKS}
    run = int(os.environ["GITHUB_RUN_ID"])
    repo = os.environ["GITHUB_REPOSITORY"]
    datetime.strptime(day, "%Y-%m-%d")
    doc = render(doc, day, sha, run, repo, base, paths, outcomes)
    DOC.write_text(record_codex(doc, day, sha, run, repo, os.getenv("CODEX_RESULT"),
                                 os.getenv("CODEX_REPORT", "")))


if __name__ == "__main__":
    main()
