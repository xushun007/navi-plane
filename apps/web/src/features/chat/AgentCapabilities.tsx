import { harnessCapabilities } from "@navi/protocol/public";
import { boundTools, interactionSummary, type Option } from "./targets";

type Props = { target: Option; history?: boolean; project?: boolean };

function ToolNames({ tools }: { tools: string[] }) {
  return (
    <div className="bound-tools">
      {tools.map((tool) => (
        <code key={tool}>{tool}</code>
      ))}
    </div>
  );
}

function Version({ version }: { version: string }) {
  return (
    <details className="bound-version">
      <summary>版本 {version.slice(0, 8)}</summary>
      <span>{version}</span>
    </details>
  );
}

export function AgentCapabilities({ target, history = false, project = false }: Props) {
  const interactions = interactionSummary(target);
  const tools = boundTools(target, history, project);
  const { skills = [], mcp = [] } = target.agent ?? target.extensions ?? {};
  return (
    <section className="agent-capabilities" aria-label="绑定能力">
      <h3>绑定能力</h3>
      {interactions && <div>引擎支持 · {interactions}</div>}
      {tools.length > 0 && (
        <div>
          <strong>内置工具</strong>
          <ToolNames tools={tools} />
        </div>
      )}
      {!tools.length && !skills.length && !mcp.length && <div>仅文本回复</div>}
      {harnessCapabilities(target).sdkTools && <div>任务计划 · TodoWrite</div>}
      {skills.map((skill) => {
        const personal = target.personalSkills?.find((r) => r.profile.name === skill.name);
        return (
          <div key={`skill-${skill.name}`}>
            <strong>
              技能 · <bdi>{skill.name}</bdi>
            </strong>
            <Version version={skill.version} />
            <div>{skill.description}</div>
            <code>/{skill.name}</code>
            <div>
              {personal ? "仅在本轮手动选择时加载" : "可手动选择，也可由模型通过 Skill 加载"}
            </div>
            {personal?.hasAssets && <div>选中后可用 read_asset 读取技能包资源</div>}
            {personal && personal.hasAssets === undefined && (
              <div>若技能包包含资源，选中后可用 read_asset 读取</div>
            )}
          </div>
        );
      })}
      {mcp.some((s) => s.toolSearch) && <div>ToolSearch 按需查找 MCP 工具，调用权限单独校验。</div>}
      {mcp.map((server) => (
        <div key={`mcp-${server.name}`}>
          <strong>
            MCP · <bdi>{server.name}</bdi>
          </strong>
          <Version version={server.version} />
          {server.tools.map((name) => (
            <div key={name} className="bound-tools">
              <code>{name}</code>
              <span>{server.requireApproval?.includes(name) ? "逐次确认" : "直接调用"}</span>
            </div>
          ))}
        </div>
      ))}
    </section>
  );
}
