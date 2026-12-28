import { type WorkspaceGit, workspaceGit } from "@navi/protocol/public";
import type { VolumePath } from "./agenticfs.ts";
import type { E2BConfig } from "./config.ts";

export function supportsGit(config?: E2BConfig) {
  return (
    !!config?.agenticFS && (config.allowInternet || config.allowedDomains?.includes("github.com"))
  );
}

// Runs only as the guest user. Bootstrap from an empty, credential-free Git
// environment. On reconnect never fetch, reset, or repair a partial checkout.
export function prepareGit(input: WorkspaceGit, root: VolumePath = "/work") {
  const { repo, branch, baseCommit } = workspaceGit.parse(input);
  return `/usr/bin/env -i PATH=/usr/bin:/bin HOME=/nonexistent GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0 GIT_ALLOW_PROTOCOL=https GIT_NO_REPLACE_OBJECTS=1 /bin/sh <<'NAVI_GIT'
set -eu
umask 077
repo='${repo}'
branch='${branch}'
base='${baseCommit}'
store=${root}/.navi-git
tree=${root}/repo
git_safe() {
  git -c core.hooksPath=/dev/null -c credential.helper= -c http.followRedirects=false -c submodule.recurse=false "$@"
}
git_safe check-ref-format --branch "$branch" >/dev/null
test ! -L "$store"
test ! -L "$tree"
if [ ! -e "$store" ] && [ ! -e "$tree" ]; then
  stage=$(mktemp -d ${root}/.navi-setup.XXXXXXXX)
  trap 'rm -rf "$stage"' EXIT
  git_safe init --bare --template= "$stage"
  git_safe -C "$stage" remote add origin "$repo"
  git_safe -C "$stage" fetch --progress --depth=1 --no-tags --no-recurse-submodules origin "$base"
  test "$(git_safe -C "$stage" rev-parse FETCH_HEAD^{commit})" = "$base"
  mv "$stage" "$store"
  trap - EXIT
  git_safe -C "$store" worktree add -b "$branch" "$tree" "$base"
  git_safe -C "$store" update-ref refs/navi/base "$base"
fi
test -d "$store"
test -f "$tree/.git"
test ! -L "$tree/.git"
cd "$tree"
test "$(git_safe rev-parse --show-toplevel)" = "$tree"
test "$(git_safe rev-parse --git-common-dir)" = "$store"
test "$(git_safe config --local --get remote.origin.url)" = "$repo"
test "$(git_safe rev-parse refs/navi/base)" = "$base"
test "$(git_safe symbolic-ref HEAD)" = "refs/heads/$branch"
git_safe merge-base --is-ancestor "$base" HEAD
NAVI_GIT`;
}
