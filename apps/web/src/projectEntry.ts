import type { FileInfo } from "@navi/protocol";

export function reactEntries(names: string[]) {
  const components = names.filter((name) => /\.[jt]sx$/i.test(name));
  const main = components.filter((name) => /^main\.[jt]sx$/i.test(name));
  if (main.length) return main;
  const app = components.filter((name) => /^app\.[jt]sx$/i.test(name));
  return app.length ? app : components;
}

export function webProject(files: FileInfo[], sessionId: string) {
  const project = files.filter(
    (f) => f.kind === "output" && /\.(html|css|js|jsx|tsx|ts|mjs|json)$/i.test(f.name),
  );
  const [react] = reactEntries(project.map((file) => file.name));
  const file =
    project.find((f) => f.name === react) ??
    project.find((f) => /^index\.html$/i.test(f.name)) ??
    project.find((f) => /\.html$/i.test(f.name));
  if (!file || (!react && !project.some((f) => /\.(css|m?js)$/i.test(f.name)))) return;
  return { file, href: `/v1/sessions/${sessionId}/files/${file.id}`, project };
}

export type WebProject = NonNullable<ReturnType<typeof webProject>>;
