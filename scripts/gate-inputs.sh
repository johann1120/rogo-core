#!/usr/bin/env bash
# The inputs key of a `pnpm check` stage: what must be unchanged for an earlier pass of it to stand.
#
#   scripts/gate-inputs.sh                 # `<stage> <key>` for every stage in scripts/gate-stages.json
#   scripts/gate-inputs.sh lint test:web   # the same for the stages named
#
# The first line is `tree <hash>`: the working tree the keys were taken from (the admin keeps it
# beside each pass it records, _plans/faster-check-gates.md 8.1).
#
# The working tree is written as a git tree — tracked and untracked files, not ignored ones —
# through a temporary index seeded from the real one, as `workingTreeOf()` does
# (apps/api/src/shared/infrastructure/git/SimpleGitService.ts): only changed files are hashed
# again, it works in a worktree, and the real index, branch and files are left as they were. A
# stage's key is a hash of: its name; that tree (or, for a stage gate-stages.json narrows with
# `inputs`, the tree's entries at those paths plus the root config); the Node version; OS and
# arch; and the gitignored files that stage is known to read (`reads` in gate-stages.json). Keyed by content, not by commit: a
# rebase landing on the same files keeps the key, an uncommitted edit changes it.
# _plans/faster-check-gates.md, Phase 5.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
cd "$here/.."

real_index=$(git rev-parse --path-format=absolute --git-path index)
dir=$(mktemp -d "${TMPDIR:-/tmp}/rogo-gate-inputs.XXXXXX")
trap 'rm -rf "$dir"' EXIT
cp "$real_index" "$dir/index" 2>/dev/null || true
GIT_INDEX_FILE="$dir/index" git add -A
tree=$(GIT_INDEX_FILE="$dir/index" git write-tree)

node - "$here/gate-stages.json" "$tree" "$(node --version)" "$(uname -sm)" "$@" <<'JS'
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const [specPath, tree, node, system, ...wanted] = process.argv.slice(2);
const spec = JSON.parse(readFileSync(specPath, 'utf8'));
const stages = { ...spec.stages, ...(spec.variants ?? {}) };

// A gitignored file a stage reads is not in the tree, so the stage names it (`reads` in
// gate-stages.json) and its content joins that stage's key alone. Every local clone has a
// docker-compose.override.yml and the build box has none: a stage that does not read it must not
// be keyed on it, or no local run could ever match a pass the build box recorded (Phase 8).
// What every narrowed stage also depends on: the root config and the packages.
const ROOT_CONFIG = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.nvmrc', 'tsconfig.json',
  'tsconfig.depcruise.json', 'eslint.config.js', 'biome.json',
  '.dependency-cruiser.cjs', 'knip.json', '.gitignore', 'packages'];

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const entry = (path) => {
  try {
    return execFileSync('git', ['rev-parse', '--verify', '--quiet', `${tree}:${path}`],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || 'missing';
  } catch {
    return 'missing';
  }
};
const fileHash = (path) => {
  try {
    return sha256(readFileSync(path));
  } catch (error) {
    if (error.code === 'ENOENT') return 'missing';
    throw error;
  }
};

console.log(`tree ${tree}`);
for (const name of wanted.length > 0 ? wanted : Object.keys(stages)) {
  if (!Object.hasOwn(stages, name)) {
    console.error(`gate-inputs: no stage ${name}`);
    process.exitCode = 2;
    break;
  }
  const inputs = stages[name].inputs;
  const content = !inputs?.length ? `tree ${tree}` :
    [...new Set([...inputs, ...ROOT_CONFIG])].sort().map((p) => `${p}=${entry(p)}`).join(' ');
  const ignored = (stages[name].reads ?? []).map((p) => `${p}=${fileHash(p)}`).join(' ');
  const key = sha256([name, content, node, system, ignored].join('\n')).slice(0, 32);
  console.log(`${name} ${key}`);
}
JS
