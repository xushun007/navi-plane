import { type Capabilities, type SkillRecord, skillSource } from "@navi/protocol/public";
import { useState } from "react";
import { api } from "../../shared/api/api";
import { Button } from "../../shared/ui/Button";

type Preview = Awaited<ReturnType<typeof api.inspectSkill>>;
export function PersonalSkills({
  config,
  refresh,
}: {
  config: Capabilities;
  refresh: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [local, setLocal] = useState(false);
  const [file, setFile] = useState<File>();
  const [expected, setExpected] = useState<string>();
  const [repo, setRepo] = useState("");
  const [path, setPath] = useState("");
  const [commit, setCommit] = useState("");
  const [preview, setPreview] = useState<{ data: Preview; previous: string | null }>();
  const [history, setHistory] = useState<SkillRecord[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const active = config.personalSkills ?? [];
  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (e) {
      setError(
        e instanceof Error && e.name === "Error" ? e.message : "请求未完成，请刷新并核对版本。",
      );
    } finally {
      setBusy(false);
    }
  }
  function prepare(skill?: SkillRecord, upload = false) {
    setFile(undefined);
    setExpected(skill?.profile.name);
    setLocal(upload || skill?.repo === "local");
    setRepo(skill?.repo ?? "");
    setPath(skill?.path ?? "");
    setCommit("");
    setPreview(undefined);
    setError("");
    setNotice("");
    setOpen(true);
  }
  function check(data: Preview) {
    if (expected && expected !== data.profile.name)
      throw new Error("更新文件中的技能名与原版本不一致。");
    const current = active.find((s) => s.profile.name === data.profile.name);
    if (current && (current.repo !== data.repo || current.path !== data.path))
      throw new Error("已安装其他来源的同名技能。");
    if (current?.commit === data.commit) throw new Error("当前已使用此版本。");
    setPreview({ data, previous: current?.id ?? null });
  }
  function inspect() {
    if (local) {
      if (file?.name !== "SKILL.md" || file.size > 65536 || !file.size) {
        setError("请选择不超过 64 KiB 的非空 SKILL.md 文件。");
        return;
      }
      void perform(async () => {
        const content = new TextDecoder("utf8", { fatal: true }).decode(await file.arrayBuffer());
        check(await api.inspectSkill({ repo: "local", path: "SKILL.md", content }));
      });
      return;
    }
    const result = skillSource.safeParse({
      repo: repo.trim(),
      path: path.trim(),
      commit: commit.trim().toLowerCase() || undefined,
    });
    if (!result.success) {
      setError("请填写 owner/repo、以 SKILL.md 结尾的相对路径，提交可留空或填写完整的 40 位 SHA。");
      return;
    }
    void perform(async () => {
      check(await api.inspectSkill(result.data));
    });
  }
  async function updated(record: SkillRecord) {
    setPreview(undefined);
    setHistory(undefined);
    setOpen(false);
    await refresh();
    setNotice(
      `/${record.profile.name} 已切换到 ${record.commit.slice(0, 10)}，请新建通用助手会话使用。`,
    );
  }
  return (
    <section className="personal-skills">
      <div className="cap-line">
        <strong>个人技能</strong>
        {!open && (
          <Button variant="outline" disabled={busy} onClick={() => prepare(undefined, true)}>
            从文件安装
          </Button>
        )}
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => (open ? setOpen(false) : prepare())}
        >
          {open ? "取消" : "从 GitHub 安装"}
        </Button>
      </div>
      {open && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            inspect();
          }}
        >
          <fieldset disabled={busy || !!preview}>
            {local ? (
              <label>
                本地 SKILL.md（UTF-8，最多 64 KiB）
                <input
                  type="file"
                  required
                  accept=".md"
                  onChange={(e) => setFile(e.target.files?.[0])}
                />
                <span>仅上传所选文件进行检查，确认后保存。请勿上传凭据或私密信息。</span>
              </label>
            ) : (
              <>
                <label>
                  公开仓库
                  <input
                    required
                    placeholder="owner/repo"
                    value={repo}
                    onChange={(e) => setRepo(e.target.value)}
                  />
                </label>
                <label>
                  技能路径
                  <input
                    required
                    placeholder="skills/example/SKILL.md"
                    value={path}
                    onChange={(e) => setPath(e.target.value)}
                  />
                </label>
                <label>
                  提交 SHA（留空读取默认分支）
                  <input
                    placeholder="40 位提交哈希"
                    value={commit}
                    onChange={(e) => setCommit(e.target.value)}
                  />
                </label>
              </>
            )}
            {!preview && (
              <Button type="submit" disabled={busy}>
                检查并预览
              </Button>
            )}
          </fieldset>
          {preview && (
            <>
              <strong>/{preview.data.profile.name} · 静态检查通过</strong>
              <p>
                {local ? "内容 SHA-256" : "固定提交"} <code>{preview.data.commit}</code>
              </p>
              <pre>{preview.data.content}</pre>
              <p>
                仅保存上方文本，不安装脚本或授予权限。外部指令可能诱导模型使用已有工具，请读完并确认信任来源。仅在新通用助手会话中通过斜杠调用。
              </p>
              <div className="cap-line">
                <Button variant="ghost" disabled={busy} onClick={() => setPreview(undefined)}>
                  返回修改
                </Button>
                <Button
                  disabled={busy}
                  onClick={() =>
                    perform(async () => {
                      const { content, ...revision } = preview.data;
                      await updated(
                        await api.installSkill({
                          ...revision,
                          ...(local && { content }),
                          previous: preview.previous,
                        }),
                      );
                    })
                  }
                >
                  {preview.previous ? "确认升级" : "确认安装"}
                </Button>
              </div>
            </>
          )}
        </form>
      )}
      {!open &&
        active.map((skill) => (
          <details key={skill.id}>
            <summary>
              /{skill.profile.name} · {skill.commit.slice(0, 10)}
            </summary>
            <p>
              {skill.repo === "local" ? "本地文件" : skill.repo} / {skill.path}
            </p>
            <code>{skill.commit}</code>
            <div className="cap-line">
              <Button variant="outline" disabled={busy} onClick={() => prepare(skill)}>
                {skill.repo === "local" ? "上传新版本" : "检查更新"}
              </Button>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => perform(async () => setHistory(await api.skills()))}
              >
                版本历史
              </Button>
            </div>
            {history
              ?.filter((r) => r.profile.name === skill.profile.name && !r.active)
              .map((r) => (
                <div className="cap-line" key={r.id}>
                  <code>{r.commit}</code>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      if (
                        window.confirm(
                          `将新会话的 /${r.profile.name} 切换到 ${r.commit}？已有会话保持原版本。`,
                        )
                      )
                        void perform(async () => updated(await api.activateSkill(r.id, skill.id)));
                    }}
                  >
                    回滚
                  </Button>
                </div>
              ))}
            {history &&
              !history.some((r) => r.profile.name === skill.profile.name && !r.active) && (
                <p>暂无其他版本</p>
              )}
          </details>
        ))}
      {busy && <p role="status">正在处理…</p>}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
