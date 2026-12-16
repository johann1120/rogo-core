// The I/O half of a governed repo's env file (_plans/governed-repo-secrets.md):
// read `<product>/_local/<repo>/.env`, place it in a worktree at `envPath`, and
// build the environment the repo's checks run with. The policy — which path is
// allowed, which value is a secret — is `core/domain/repo-env.ts`.
//
// Shared by the verification runner (placed before every check run, so a
// worktree made before a token was pasted, or kept across a rotation, still
// gets the current file) and the git service (placed when a worktree is made,
// so a person's own run of the checks sees the same file).
// Paths derive from SOURCE_ROOT and server-issued worktree roots.
/* eslint-disable security/detect-non-literal-fs-filename */

import { chmod, lstat, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { getLogger } from '../../../logger.js';
import {
  type GitExecutionClient,
  processGitExecution,
} from '../../../shared/infrastructure/git/GitExecution.js';
import { gitFallback, noteFsFailure } from '../../../shared/infrastructure/git/git-failure.js';
import { SAFE_BARE } from '../../../shared/infrastructure/git/safe-bare.js';
import { type RepoEnvSource, secretsOf } from '../../core/domain/repo-env.js';
import type { RepoEnvKeyRead } from '../../core/domain/repo-env-keys.js';

// Resolves the env file a worktree's checks use, by the id the caller holds.
// `null`: the repository has none to use (no product folder, no row).
export type RepoEnvResolver = (id: string) => Promise<RepoEnvSource | null>;

// The repo's commands run the way a developer runs them in their own checkout:
// with the repo's own variables and nothing of Rogo's. The worker's environment
// is Rogo's; of it the commands get only what a shell needs to find a binary
// and a home, never a token, a URL or a flag of Rogo's.
const BASE_KEYS = new Set(['PATH', 'HOME', 'TMPDIR', 'LANG', 'LANGUAGE']);
const BASE_PATTERN = /^LC_[A-Z]+$/;

export interface RepoEnvFile {
  state: 'present' | 'missing' | 'unreadable';
  // The file's text, for placing it byte for byte; null when there is none.
  raw: string | null;
  vars: Record<string, string>;
}

// Node 24's parseEnv can retain an `export` prefix after an empty assignment.
// Normalize assignment prefixes before parsing, in source order, so exported
// duplicates obey the same last-assignment rule as ordinary keys. Prefixes in
// quoted multiline values are data and must stay untouched.
export function parseRepoEnv(raw: string): Record<string, string> {
  let quote: string | null = null;
  const normalized = raw
    .split('\n')
    .map((line) => {
      if (quote !== null) {
        if (line.includes(quote)) quote = null;
        return line;
      }
      const assignment = line.replace(/^([ \t]*)export[ \t]+(?=[A-Za-z_]\w*[ \t]*=)/, '$1');
      const opening = /^[ \t]*[A-Za-z_]\w*[ \t]*=[ \t]*(['"`])/.exec(assignment);
      const delimiter = opening?.[1];
      if (
        opening !== null &&
        delimiter !== undefined &&
        !assignment.slice(opening[0].length).includes(delimiter)
      ) {
        quote = delimiter;
      }
      return assignment;
    })
    .join('\n');
  return Object.fromEntries(
    Object.entries(parseEnv(normalized)).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
}

// `ENOENT` is "this repo has no env file" and is silent. Anything else — a
// mode-600 file the container's uid cannot read, above all — is not "no file":
// it is logged, and the run goes on without it (an install then fails as an
// environment failure, which parks the step).
export async function readRepoEnvFile(file: string): Promise<RepoEnvFile> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      getLogger().warn(
        { file, code },
        "worktree.env_unreadable: the repo's env file exists but could not be read — the checks run without it",
      );
    }
    return { state: code === 'ENOENT' ? 'missing' : 'unreadable', raw: null, vars: {} };
  }
  const vars = parseRepoEnv(raw);
  return { state: 'present', raw, vars };
}

// Secret-free view for readiness: neither raw text nor values leave this reader.
export async function readRepoEnvKeys(file: string): Promise<RepoEnvKeyRead> {
  const env = await readRepoEnvFile(file);
  if (env.state !== 'present') return { state: env.state };
  const vars = env.vars;
  return {
    state: 'present',
    keys: Object.keys(vars).toSorted((a, b) => a.localeCompare(b)),
    empty: Object.entries(vars)
      .filter(([, value]) => value.trim() === '')
      .map(([name]) => name)
      .toSorted((a, b) => a.localeCompare(b)),
  };
}

/**
 * The environment a repository's commands run with: the base (PATH, HOME,
 * TMPDIR, locale) of `base`, plus the repo's env file's keys. A key the base
 * holds is not overridden by the file. `secrets` is what the output is masked
 * for, since failure tails become gate comments committed to the repo.
 */
export function repositoryCommandEnv(
  vars: Readonly<Record<string, string>>,
  maskKeys: readonly string[] = [],
  base: NodeJS.ProcessEnv = process.env,
): { env: NodeJS.ProcessEnv; secrets: string[] } {
  const baseEnv = Object.fromEntries(
    Object.entries(base).filter(
      ([name, value]) => value !== undefined && (BASE_KEYS.has(name) || BASE_PATTERN.test(name)),
    ),
  );
  return { env: { ...vars, ...baseEnv }, secrets: secretsOf(vars, maskKeys) };
}

/**
 * Copy the repo's env file into `worktree` at `source.envPath`, mode 0600.
 * Every refusal is logged and leaves the worktree as it was:
 *  - the configured `envPath` was refused when the settings were read;
 *  - a parent of it, or the target itself, is a symlink (it could point out
 *    of the worktree);
 *  - its directory is not in the checkout;
 *  - git does not ignore it — `commitAll` stages the whole tree, so the file
 *    would be committed and pushed.
 */
export async function placeRepoEnv(
  worktree: string,
  source: RepoEnvSource,
  raw: string | null,
  execution: GitExecutionClient = processGitExecution,
): Promise<void> {
  if (raw === null) return;
  const log = getLogger();
  const { envPath } = source;
  if (envPath === null) {
    log.warn(
      { worktree, reason: source.envPathRefused },
      `worktree.env_path_refused: settings.verification.envPath ${source.envPathRefused ?? 'was refused'} — the repo's env file was not placed`,
    );
    return;
  }
  const target = path.join(worktree, envPath);
  const segments = envPath.split('/');
  for (let i = 1; i <= segments.length; i++) {
    const at = path.join(worktree, ...segments.slice(0, i));
    let kind: 'missing' | 'symlink' | 'other';
    try {
      const stats = await lstat(at);
      kind = stats.isSymbolicLink() ? 'symlink' : 'other';
    } catch (error) {
      noteFsFailure(error, { op: 'worktree.env_path.lstat', path: at });
      kind = 'missing';
    }
    if (kind === 'symlink') {
      log.warn(
        { worktree, envPath },
        `worktree.env_path_refused: ${envPath} goes through a symlink — the repo's env file was not placed`,
      );
      return;
    }
    if (kind === 'missing' && i < segments.length) {
      log.warn(
        { worktree, envPath },
        `worktree.env_not_placed: ${path.dirname(envPath)}/ is not in the checkout — the repo's env file was not placed`,
      );
      return;
    }
  }
  if (!(await isIgnored(worktree, envPath, execution))) {
    log.warn(
      { file: source.file, worktree, envPath },
      `worktree.env_refused: the repo's env file was not placed — git does not ignore ${envPath}`,
    );
    return;
  }
  await writeFile(target, raw, { mode: 0o600 });
  // `mode` applies only when the file is created; an existing copy keeps its own.
  await chmod(target, 0o600);
}

async function isIgnored(
  worktree: string,
  relPath: string,
  execution: GitExecutionClient,
): Promise<boolean> {
  try {
    // Exit 0 prints the path; exit 1 (not ignored) prints nothing or rejects.
    const out = await execution.client(worktree, SAFE_BARE).raw(['check-ignore', relPath]);
    return out.trim() === relPath;
  } catch (error) {
    // Exit 1 (not ignored) is the expected answer; anything else is said.
    return gitFallback(false, { op: 'worktree.env_path.check_ignore' })(error);
  }
}

/**
 * Read the repo's env file, place it in `worktree`, and return the environment
 * its checks run with. No source: the base alone.
 */
export async function prepareRepoEnv(
  worktree: string,
  source: RepoEnvSource | null,
  base: NodeJS.ProcessEnv = process.env,
  execution: GitExecutionClient = processGitExecution,
): Promise<{ env: NodeJS.ProcessEnv; secrets: string[] }> {
  if (source === null) return repositoryCommandEnv({}, [], base);
  const file = await readRepoEnvFile(source.file);
  await placeRepoEnv(worktree, source, file.raw, execution);
  return repositoryCommandEnv(file.vars, source.maskKeys, base);
}
