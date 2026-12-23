import { observeProcessPromise } from '../../../platform/core/ports/RuntimeOperations.port.js';
// Runs a repo's configured deploy command in the worktree via `execFile` (no
// shell) — same posture as ChildProcessVerificationRunner: running a repo's
// own script is arbitrary code execution in the orchestrator, accepted as an
// MVP/dev posture (P8-D3; restated for `_rogo/deploy.yaml` in the
// preview-deploy plan). The command must print `PREVIEW_URL=<url>` on its
// last stdout line; a missing line is reported as `previewUrl: null` — no
// sniffing, no default host. Paths derive from server-issued worktree roots
// and the binary is repo/operator-configured, not user input — the
// security/os-command lints are noise here.
//
// Ownership (box-disk-maintenance Phase 5.2/5.3): every run also gets
// ROGO_STACK and the CR's own ids (ROGO_CR_ID, ROGO_REPO_ID) beside
// ROGO_CR_NUMBER — the values a preview labels its Docker objects with, so the
// leftover reaper can prove whose an object is. They are set AFTER the repo's
// `_rogo/deploy.yaml` env, so a repo can never relabel its preview as another
// stack's or another CR's. The ids are resolved here, from this stack's own
// `change_requests` row for the worktree, because the port's callers carry no
// UUIDs; an unresolved owner runs with no id labels at all, never invented ones.
//
// Pass-through (second-prod-instance-and-demo-repo Phase 5): the run also gets
// ROGO_PREVIEW_REPO_ENV, the space-separated keys of the repo's `deploy.yaml`
// `env`, set after that env too. The command's env is the worker's whole env,
// so a deploy script that hands names into the container (`deploy-local.sh`'s
// PREVIEW_PASS_ENV) checks each against this list — a name the repo did not
// set itself is never passed, and the repo cannot widen the list.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tail } from '@rogo/api-schemas/primitives';

import { getLogger } from '../../../logger.js';
import { failureEvidence } from '../../../shared/core/domain/failure-evidence.js';
import type {
  AfterMergeResult,
  IPreviewDeployer,
  PreviewDeployOptions,
  PreviewDeployResult,
  PreviewStopResult,
} from '../../core/ports/PreviewDeployer.port.js';

const execFileAsync = promisify(execFile);

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const OUTPUT_TAIL_CHARS = 2000;
const MAX_BUFFER = 10 * 1024 * 1024;

// The command's LAST `PREVIEW_URL=<url>` stdout line wins — a script may log
// other lines before it.
function lastPreviewUrl(stdout: string): string | null {
  const lines = stdout.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    // eslint-disable-next-line security/detect-object-injection -- bounded loop index, not user input
    const line = lines[i]?.trim();
    if (line?.startsWith('PREVIEW_URL=')) return line.slice('PREVIEW_URL='.length);
  }
  return null;
}

// The CR a worktree belongs to, by this stack's database.
export interface PreviewOwner {
  crId: string;
  repoId: string;
}

export interface ChildProcessPreviewDeployerOptions {
  // This stack's compose project (`env.ROGO_STACK`).
  stack: string;
  // `worktreePath` → the CR that owns it, or null when no row has that path.
  resolveOwner: (worktreePath: string) => Promise<PreviewOwner | null>;
}

interface Run {
  command: string;
  exitCode: number;
  stdout: string;
  outputTail: string;
}

// The keys of the repo's `deploy.yaml` `env`, space-separated. A key holding
// whitespace (or an empty one) cannot be a name in a space-separated list, and
// splitting it would put names in the list the repo never set — it is left out.
function repoEnvKeys(env: Record<string, string> | undefined): string {
  return Object.keys(env ?? {})
    .filter((key) => /^\S+$/.test(key))
    .join(' ');
}

// The env a run gets: the worker's, the CR facts and the slot, the repo's
// overrides — then the ownership values and the repo's own keys, last, so
// nothing before them wins.
// With no owner, ROGO_CR_ID / ROGO_REPO_ID are removed rather than left to
// whatever the worker's or the repo's env happened to carry.
export function previewRunEnv(
  opts: PreviewDeployOptions,
  stack: string,
  owner: PreviewOwner | null,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...base,
    ROGO_CR_SLUG: opts.crFacts.crSlug,
    ROGO_BRANCH: opts.crFacts.branch,
    ROGO_REPO_NAME: opts.crFacts.repoName,
    ROGO_PREVIEW_PORT: String(opts.slot.port),
    ROGO_PREVIEW_CONTAINER: opts.slot.containerName,
    ...opts.env,
    ROGO_STACK: stack,
    ROGO_CR_NUMBER: String(opts.crFacts.crNumber),
    ROGO_PREVIEW_REPO_ENV: repoEnvKeys(opts.env),
  };
  if (owner === null) {
    delete env['ROGO_CR_ID'];
    delete env['ROGO_REPO_ID'];
  } else {
    env['ROGO_CR_ID'] = owner.crId;
    env['ROGO_REPO_ID'] = owner.repoId;
  }
  return env;
}

// One run of a repo's argv in the worktree with `previewRunEnv`'s env. A
// non-zero exit or a timeout is reported, never thrown.
async function run(
  worktreePath: string,
  opts: PreviewDeployOptions,
  env: NodeJS.ProcessEnv,
): Promise<Run> {
  const [file, ...args] = opts.command;
  if (file === undefined) throw new Error('PreviewDeployOptions.command must not be empty');
  const command = opts.command.join(' ');
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const startedAt = Date.now();

  try {
    const { stdout, stderr } = await observeProcessPromise('preview.command', () =>
      execFileAsync(file, args, {
        cwd: worktreePath,
        timeout: timeoutMs,
        maxBuffer: MAX_BUFFER,
        env,
      }),
    );
    getLogger().info(
      { command, exitCode: 0, durationMs: Date.now() - startedAt },
      'preview.command',
    );
    return {
      command,
      exitCode: 0,
      stdout,
      outputTail: tail(`${stdout}${stderr}`, OUTPUT_TAIL_CHARS),
    };
  } catch (error) {
    const e = error as {
      code?: number | string;
      stdout?: string;
      stderr?: string;
      killed?: boolean;
      message?: string;
    };
    const exitCode = typeof e.code === 'number' ? e.code : 1;
    const timedOut = e.killed === true ? `\n[timed out after ${String(timeoutMs)}ms]` : '';
    // A command that never ran (ENOENT, EACCES) printed nothing: its error is the evidence.
    const spawnFailure =
      typeof e.code === 'string' && typeof e.message === 'string' ? `\n${e.message}` : '';
    const stdout = e.stdout ?? '';
    const out = `${stdout}${e.stderr ?? ''}${timedOut}${spawnFailure}`;
    // The command's outcome is the step's to judge; it is reported, never thrown.
    getLogger().info(
      {
        command,
        exitCode,
        durationMs: Date.now() - startedAt,
        ...(e.killed === true && { killed: true }),
        ...(typeof e.code === 'string' && { spawnErrorCode: e.code }),
        evidence: failureEvidence(tail(out, OUTPUT_TAIL_CHARS)),
      },
      'preview.command',
    );
    return { command, exitCode, stdout, outputTail: tail(out, OUTPUT_TAIL_CHARS) };
  }
}

export class ChildProcessPreviewDeployer implements IPreviewDeployer {
  constructor(private readonly options: ChildProcessPreviewDeployerOptions) {}

  async deploy(worktreePath: string, opts: PreviewDeployOptions): Promise<PreviewDeployResult> {
    const env = await this.envFor(worktreePath, opts);
    const { command, exitCode, stdout, outputTail } = await run(worktreePath, opts, env);
    return { previewUrl: lastPreviewUrl(stdout), command, exitCode, outputTail };
  }

  stop(worktreePath: string, opts: PreviewDeployOptions): Promise<PreviewStopResult> {
    return this.runForFacts(worktreePath, opts);
  }

  afterMerge(worktreePath: string, opts: PreviewDeployOptions): Promise<AfterMergeResult> {
    return this.runForFacts(worktreePath, opts);
  }

  private async runForFacts(
    worktreePath: string,
    opts: PreviewDeployOptions,
  ): Promise<{ command: string; exitCode: number; outputTail: string }> {
    const env = await this.envFor(worktreePath, opts);
    const { command, exitCode, outputTail } = await run(worktreePath, opts, env);
    return { command, exitCode, outputTail };
  }

  // A lookup that fails or finds no row still runs the command — a preview
  // without id labels is one the reaper never touches, which is the safe side.
  private async envFor(
    worktreePath: string,
    opts: PreviewDeployOptions,
  ): Promise<NodeJS.ProcessEnv> {
    const fields = { worktreePath, crNumber: opts.crFacts.crNumber };
    let owner: PreviewOwner | null;
    try {
      owner = await this.options.resolveOwner(worktreePath);
      if (owner === null) {
        getLogger().warn(
          fields,
          'preview.owner.unresolved: no change request has this worktree; running without rogo.cr-id / rogo.repo-id labels',
        );
      }
    } catch (error) {
      owner = null;
      getLogger().warn(
        { ...fields, err: error },
        'preview.owner.lookup_failed: running without rogo.cr-id / rogo.repo-id labels',
      );
    }
    return previewRunEnv(opts, this.options.stack, owner);
  }
}
