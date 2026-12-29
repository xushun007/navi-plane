import { createReadStream, createWriteStream } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { x } from "tar";
import { z } from "zod";
import { chunks, DownloadError, github } from "../github.ts";

const slug = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9_.-]{0,99}$/i;
const MiB = 1024 * 1024;
export function requestedRepos(text: string) {
  const found = new Set<string>();
  for (const match of text.matchAll(
    /(?<![\w./:@-])(?:https:\/\/github\.com\/)?([a-z0-9-]+\/[a-z0-9_.-]+)(?![\w./@-])/gi,
  )) {
    const repo = match[1].replace(/\.git$/i, "");
    if (slug.test(repo) && !repo.includes("..")) found.add(repo.toLowerCase());
  }
  return found;
}
function bounded(limit: number, received?: () => void) {
  let total = 0;
  return new Transform({
    transform(chunk, _encoding, done) {
      total += chunk.length;
      received?.();
      if (total > limit) done(Error("Archive exceeds limit"));
      else done(null, chunk);
    },
  });
}

export async function extractRepo(
  file: string,
  destination: string,
  signal: AbortSignal,
  commit?: string,
) {
  const temp = await mkdtemp(`${destination}-`);
  let count = 0;
  let over = false;
  try {
    await pipeline(
      createReadStream(file),
      createGunzip(),
      bounded(320 * MiB),
      createWriteStream(`${temp}.tar`, { mode: 0o600, flags: "wx" }),
      { signal },
    );
    await x({
      file: `${temp}.tar`,
      cwd: temp,
      strip: 1,
      strict: true,
      preserveOwner: false,
      noMtime: true,
      maxDepth: 40,
      filter(path, entry) {
        if (++count > 30000) {
          over = true;
          return false;
        }
        const parts = path.split("/");
        if (commit && !parts[0].endsWith(`-${commit}`)) {
          over = true;
          return false;
        }
        if (
          parts.length < 2 ||
          parts.length > 40 ||
          path.length > 512 ||
          path.includes("\\") ||
          parts.some((p) => !p || p === ".." || p === "." || p === ".git")
        )
          return false;
        return entry.type === "File" && entry.size <= 2 * MiB;
      },
    });
    signal.throwIfAborted();
    if (over || !(await readdir(temp)).length) throw Error("Invalid repository archive");
    await rename(temp, destination);
  } finally {
    await rm(`${temp}.tar`, { force: true });
    await rm(temp, { recursive: true, force: true });
  }
}

const failure = (stderr: string) => ({ exitCode: 1, stdout: "", stderr });
const validSha = (sha: string) => /^[a-f0-9]{40}$/.test(sha);
// Never restore a previous session download or fetch a moving branch for a pinned task.
export async function mountSource(
  cwd: string,
  source: { repo: string; commit: string },
  signal: AbortSignal,
) {
  const { repo, commit } = source;
  if (!slug.test(repo) || repo.includes("..") || !validSha(commit)) throw Error("Invalid source");
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(45000)]);
  const root = await mkdtemp(join(cwd, "..", "pinned-"));
  const file = join(root, "archive");
  const mount = join(root, "repos");
  const dest = join(mount, repo);
  const body = await github(
    `https://codeload.github.com/${repo}/tar.gz/${commit}`,
    deadline,
    "*/*",
  );
  await pipeline(
    chunks(body),
    bounded(96 * MiB),
    createWriteStream(file, { mode: 0o600, flags: "wx" }),
    { signal: deadline },
  );
  await mkdir(join(dest, ".."), { recursive: true, mode: 0o700 });
  await extractRepo(file, dest, deadline, commit);
  await writeFile(`${dest}.revision`, `${commit}\n`, { mode: 0o600 });
  return mount;
}

export function repositories(
  cwd: string,
  text: string,
  signal: AbortSignal,
  autonomous = false,
  received?: () => void,
) {
  const allowed = requestedRepos(text);
  // Persist only bounded archives or individually requested files. Unpack into
  // the private attempt, outside the SDK working directory and its snapshots.
  const storage = join(cwd, ".navi-downloads");
  const mount = join(cwd, "..", "sources");
  let initialized = false;
  async function ready() {
    if (initialized) return mount;
    await mkdir(storage, { recursive: true, mode: 0o700 });
    await mkdir(mount, { recursive: true, mode: 0o700 });
    for (const name of await readdir(storage)) {
      const repo = name.replace("+", "/");
      if (!slug.test(repo) || repo.includes("..")) throw Error("Invalid repository reference");
      const dir = join(storage, name);
      const dest = join(mount, repo);
      const sha = await readFile(join(dir, "revision"), "utf8");
      if (!validSha(sha)) throw Error("Invalid revision");
      await mkdir(join(dest, ".."), { recursive: true, mode: 0o700 });
      if ((await readdir(dir)).includes("archive"))
        await extractRepo(join(dir, "archive"), dest, signal);
      else await cp(join(dir, "files"), dest, { recursive: true });
      await writeFile(`${dest}.revision`, `${sha}\n`, { mode: 0o600 });
    }
    initialized = true;
    return mount;
  }
  async function download(arg: string, list = false) {
    const [address, path, ...rest] = arg.trim().split(/\s+/);
    const repo = address
      .toLowerCase()
      .replace(/^https:\/\/github\.com\//, "")
      .replace(/\.git$/, "");
    if (!slug.test(repo) || repo.includes("..") || (!autonomous && !allowed.has(repo)))
      return failure("Include a public GitHub owner/repo in the current user message first.");
    if (
      rest.length ||
      (path &&
        (path.length > 256 || path.split("/").some((p) => !/^[-a-z0-9_][a-z0-9._-]*$/i.test(p))))
    )
      return failure("Expected one relative source file path");
    await ready();
    const name = repo.replace("/", "+");
    const names = await readdir(storage);
    const exists = names.includes(name);
    if (!exists && names.length >= 3) return failure("Session limit reached (3 repositories).");
    const dir = join(storage, name);
    const dest = join(mount, repo);
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(45000)]);
    const scratch = await mkdtemp(join(cwd, "..", "download-"));
    try {
      const sha = exists
        ? await readFile(join(dir, "revision"), "utf8")
        : (
            await new Response(
              await github(`https://api.github.com/repos/${repo}/commits/HEAD`, deadline),
            ).text()
          ).trim();
      if (!validSha(sha)) return failure("GitHub did not provide a commit.");
      if (list) {
        const body = await github(
          `https://api.github.com/repos/${repo}/contents/${path ?? ""}?ref=${sha}`,
          deadline,
          "application/vnd.github+json",
        );
        const entries = z
          .array(z.object({ name: z.string(), type: z.string() }))
          .parse(await new Response(body).json());
        const output = entries.map((e) => e.name + (e.type === "dir" ? "/" : "")).join("\n");
        return {
          exitCode: 0,
          stdout: `${sha}\n${output.slice(0, 8000)}${output.length > 8000 ? "\n[truncated]" : ""}`,
          stderr: "",
        };
      }
      const success = {
        exitCode: 0,
        stdout: `/repos/${repo}${path ? `/${path}` : ""} @ ${sha} (read-only GitHub snapshot)`,
        stderr: "",
      };
      if (exists) {
        if ((await readdir(dir)).includes("archive"))
          return path ? failure("Already downloaded. Read the file directly.") : success;
        if (!path)
          return failure(
            "Individual files already selected. Request another file or start a new session for the full archive.",
          );
        const files = await readdir(join(dir, "files"), { recursive: true });
        if (files.includes(path)) return success;
        if (files.length >= 32) return failure("Individual file limit reached.");
      }
      const file = join(scratch, "source");
      const url = path
        ? `https://raw.githubusercontent.com/${repo}/${sha}/${path}`
        : `https://codeload.github.com/${repo}/tar.gz/${sha}`;
      const body = await github(url, signal, "*/*");
      await pipeline(
        chunks(body),
        bounded((path ? 2 : 96) * MiB, received),
        createWriteStream(file, { mode: 0o600, flags: "wx" }),
        { signal },
      );
      const staging = exists ? dir : join(scratch, "repo");
      await mkdir(staging, { recursive: true, mode: 0o700 });
      if (!exists) await writeFile(join(staging, "revision"), sha, { mode: 0o600 });
      await mkdir(join(dest, ".."), { recursive: true, mode: 0o700 });
      if (path) {
        const saved = join(staging, "files", path);
        await mkdir(join(saved, ".."), { recursive: true, mode: 0o700 });
        await mkdir(join(dest, path, ".."), { recursive: true, mode: 0o700 });
        await cp(file, join(dest, path));
        await rename(file, saved);
      } else {
        await extractRepo(file, dest, signal);
        await rename(file, join(staging, "archive"));
      }
      if (!exists) await rename(staging, dir);
      await writeFile(`${dest}.revision`, `${sha}\n`, { mode: 0o600 });
      return success;
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof DownloadError) return failure(error.message);
      return failure(
        deadline.aborted
          ? "GitHub download timed out. Request a specific source file."
          : "Cannot download public source. Check repository, path, rate or archive limits.",
      );
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
  return { ready, download };
}
