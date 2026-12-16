// Captures the inputs of the code-map baseline (_plans/functional-areas/functional-area-hierarchy.md,
// 0.1; test/unit/governance/code-map-baseline.spec.ts): a repository's tracked file list, a copy of every
// `_rogo/policy.yaml` in it and of the central list `_rogo/functional-area-list.yaml` when it has
// one (_plans/domain-refactor/00-tooling.md, 0.3), all read from ONE commit with git. Never from the working tree,
// which changes whenever anyone edits a policy, and never with a fetch: the source repository is
// only read.
//
//   pnpm --filter @rogo/api exec tsx scripts/code-map-baseline.ts            both, defaults below
//   pnpm --filter @rogo/api exec tsx scripts/code-map-baseline.ts rogo [--repo <path>] [--ref <ref>]
//   pnpm --filter @rogo/api exec tsx scripts/code-map-baseline.ts rig  [--repo <path>] [--ref <ref>]
//
// Defaults: `rogo` is this checkout at HEAD. `rig` is the rogo-mvp-test checkout at
// ~/_source/shyfox/rogo-mvp-test/_repos/rogo-mvp-test, at `origin/develop` — the branch Rogo
// reads; run `git -C <rig> fetch origin develop` first if that ref may be behind.
//
// Replaces test/fixtures/code-map-baseline/<repo>/ (files.txt, policies/, functional-area-list.yaml,
// source.json). It does not touch the expected output: the spec regenerates that (see the
// fixture's README.md).
//
// `readRevision` is the one git read both this capture and the domain-refactor snapshot
// (_plans/domain-refactor/scripts/snapshot.ts) make: a commit's file listing and its blobs.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the fixture folder */

import { mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { processGitExecution } from '../src/shared/infrastructure/git/GitExecution.js';
import {
  BASELINE_DIR,
  type BaselineRepo,
  CAPTURED_REPOS,
  type CapturedRepo,
  FILES_LIST,
  isListFile,
  isPolicyFile,
  LIST_FIXTURE,
  POLICIES_DIR,
  policyFixturePath,
} from '../test/_helpers/code-map-baseline.js';

const DEFAULTS = new Map<CapturedRepo, { repo: string; ref: string }>([
  ['rogo', { repo: fileURLToPath(new URL('../../../', import.meta.url)), ref: 'HEAD' }],
  [
    'rig',
    {
      repo: path.join(os.homedir(), '_source/shyfox/rogo-mvp-test/_repos/rogo-mvp-test'),
      ref: 'origin/develop',
    },
  ],
]);

function usage(message: string): never {
  console.error(message);
  console.error('usage: tsx scripts/code-map-baseline.ts [rogo|rig] [--repo <path>] [--ref <ref>]');
  process.exit(2);
}

async function git(repo: string, args: string[]): Promise<Buffer> {
  const { stdout } = await processGitExecution.execute({
    args,
    cwd: repo,
    maxBuffer: 256 * 1024 * 1024,
  });
  return stdout;
}

async function gitText(repo: string, args: string[]): Promise<string> {
  const stdout = await git(repo, args);
  return stdout.toString('utf8');
}

export interface Revision {
  commit: string;
  committedAt: string;
  // The tracked files at the commit, in git's order.
  files: string[];
  // A file's bytes at the commit, as committed.
  show: (repoPath: string) => Promise<Buffer>;
}

// One commit of a repository, read with git and nothing else: never the working tree, never a
// fetch.
export async function readRevision(repo: string, ref: string): Promise<Revision> {
  const resolved = await gitText(repo, ['rev-parse', '--verify', `${ref}^{commit}`]);
  const commit = resolved.trim();
  const shown = await gitText(repo, ['show', '-s', '--format=%cI', commit]);
  const committedAt = shown.trim();
  const listing = await gitText(repo, ['ls-tree', '-r', '-z', '--name-only', commit]);
  const files = listing.split('\0').filter((file) => file !== '');
  const odd = files.find((file) => file.includes('\n'));
  if (odd !== undefined) throw new Error(`${repo}: a tracked path holds a newline: ${odd}`);
  return {
    commit,
    committedAt,
    files,
    show: (repoPath) => git(repo, ['show', `${commit}:${repoPath}`]),
  };
}

// `baseDir` is the fixture folder; a spec captures into a scratch folder of its own.
export async function capture(
  name: BaselineRepo,
  repo: string,
  ref: string,
  baseDir: string = BASELINE_DIR,
): Promise<void> {
  const { commit, committedAt, files, show } = await readRevision(repo, ref);

  const out = path.join(baseDir, name);
  await rm(path.join(out, POLICIES_DIR), { recursive: true, force: true });
  await rm(path.join(out, LIST_FIXTURE), { force: true });
  await mkdir(out, { recursive: true });
  await writeFile(path.join(out, FILES_LIST), files.map((file) => `${file}\n`).join(''));

  const policies = files.filter((file) => isPolicyFile(file));
  for (const policy of policies) {
    const target = path.join(out, policyFixturePath(policy));
    await mkdir(path.dirname(target), { recursive: true });
    // Byte for byte, as committed.
    await writeFile(target, await show(policy));
  }
  const list = files.find((file) => isListFile(file));
  if (list !== undefined) await writeFile(path.join(out, LIST_FIXTURE), await show(list));
  await writeFile(
    path.join(out, 'source.json'),
    `${JSON.stringify({ ref, commit, committedAt }, null, 2)}\n`,
  );
  console.log(
    `${name}: ${String(files.length)} files, ${String(policies.length)} policy files, ${list === undefined ? 'no central list' : 'the central list'} — ${ref} at ${commit.slice(0, 8)} (${committedAt})`,
  );
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { repo: { type: 'string' }, ref: { type: 'string' } },
  });
  const targets = positionals.length === 0 ? [...CAPTURED_REPOS] : positionals;
  if (targets.length > 1 && (values.repo !== undefined || values.ref !== undefined)) {
    usage('--repo and --ref name one repository: give rogo or rig with them.');
  }
  for (const target of targets) {
    const name = CAPTURED_REPOS.find((repo) => repo === target);
    if (name === undefined) usage(`unknown repository "${target}"`);
    const defaults = DEFAULTS.get(name);
    if (defaults === undefined) usage(`no defaults for "${name}"`);
    await capture(name, values.repo ?? defaults.repo, values.ref ?? defaults.ref);
  }
  console.log(
    'Inputs captured. Regenerate the expected output: pnpm --filter @rogo/api exec vitest run --project default test/unit/governance/code-map-baseline.spec.ts -u',
  );
}

if (process.argv[1]?.endsWith('code-map-baseline.ts') === true) await main();
