import { boundTools, type Option } from "./targets";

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
  const tools = boundTools(target, history, project);
  const { skills = [], mcp = [] } = target.agent ?? target.extensions ?? {};
  return (
    <section className="agent-capabilities" aria-label="绑定能力">
      <h3>绑定能力</h3>
      {tools.length > 0 && (
        <div>
          <strong>内置工具</strong>
          <ToolNames tools={tools} />
        </div>
      )}
      {!tools.length && !skills.length && !mcp.length && <div>仅文本回复</div>}
      {skills.map((skill) => (
        <div key={`skill-${skill.name}`}>
          <strong>
            技能 · <bdi>{skill.name}</bdi>
          </strong>
          <Version version={skill.version} />
          <div>{skill.description}</div>
          <code>/{skill.name}</code>
        </div>
      ))}
      {mcp.map((server) => (
        <div key={`mcp-${server.name}`}>
          <strong>
            MCP · <bdi>{server.name}</bdi>
          </strong>
          <Version version={server.version} />
          <ToolNames tools={server.tools} />
        </div>
      ))}
    </section>
  );
}
