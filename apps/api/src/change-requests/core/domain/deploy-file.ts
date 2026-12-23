// `_rogo/deploy.yaml` — the commands a repo commits for its preview
// (config-as-code, same convention as `_rogo/policy.yaml`: versioned with the
// code, reviewable in a PR, discoverable without an API call). Pure: the caller
// reads the file, this parses it and builds what a deployer runs. Two readers:
// `preview_deploy` runs `command`, and the CR's worktree cleanup runs `stop`
// (_plans/repo-targets-and-rogo-preview.md, Phase 3) — each repo owns how its
// preview comes up and goes away; Rogo runs the argv and reads one line back.
//
//   command: [argv]        optional — the preview; prints `PREVIEW_URL=<url>` last
//   stop: [argv]           optional — takes the preview down; run when the CR
//                          completes or is cancelled; needs `command`
//   afterMerge: [argv]     optional — run once, after the closer has merged the change
//   timeoutMs: number      optional — per run of any, at most MAX_DEPLOY_TIMEOUT_MS
//   env: {k: v}            optional — handed to all
//
// A file names `command`, `afterMerge` or both.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { parse as parseYaml } from 'yaml';

import type { PreviewDeployOptions } from '../ports/PreviewDeployer.port.js';

import { derivePreviewSlot } from './preview-slot.js';

export const DEPLOY_FILE = '_rogo/deploy.yaml';

// Below the activity's own attempt timeout (`executeActivityFn`'s
// `startToCloseTimeout`, `maximumAttempts: 1`): below the minimum of the setting
// `workflow.agentStep.startToCloseTimeoutMs` (30 minutes), so a slow child can
// never outlive its attempt.
export const MAX_DEPLOY_TIMEOUT_MS = 25 * 60 * 1000;
const DEFAULT_PORT_BASE = 5180;

export interface DeploySettings {
  command?: string[];
  stop?: string[];
  afterMerge?: string[];
  timeoutMs?: number;
  env?: Record<string, string>;
}

export type DeployFile =
  | { kind: 'absent' }
  | { kind: 'invalid'; reason: string }
  | { kind: 'ok'; settings: DeploySettings };

function isArgv(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((c): c is string => typeof c === 'string')
  );
}

const invalid = (why: string): DeployFile => ({
  kind: 'invalid',
  reason: `${DEPLOY_FILE}: ${why}`,
});

interface RawArgvs {
  command: unknown;
  stop: unknown;
  afterMerge: unknown;
}

function argvProblem({ command, stop, afterMerge }: RawArgvs): string | null {
  if (command !== undefined && !isArgv(command))
    return 'command must be a non-empty array of strings';
  if (stop !== undefined && !isArgv(stop)) return 'stop must be a non-empty array of strings';
  if (afterMerge !== undefined && !isArgv(afterMerge))
    return 'afterMerge must be a non-empty array of strings';
  if (command === undefined && afterMerge === undefined) return 'command or afterMerge must be set';
  if (stop !== undefined && command === undefined) return 'stop needs command';
  return null;
}

function argvsOf({
  command,
  stop,
  afterMerge,
}: RawArgvs): Pick<DeploySettings, 'command' | 'stop' | 'afterMerge'> {
  return {
    ...(isArgv(command) && { command }),
    ...(isArgv(stop) && { stop }),
    ...(isArgv(afterMerge) && { afterMerge }),
  };
}

// The mapping's keys, checked one by one.
function settingsOf(obj: Record<string, unknown>): DeployFile {
  const { command, stop, afterMerge, timeoutMs, env } = obj;
  const problem = argvProblem({ command, stop, afterMerge });
  if (problem !== null) return invalid(problem);
  if (
    timeoutMs !== undefined &&
    (typeof timeoutMs !== 'number' || timeoutMs > MAX_DEPLOY_TIMEOUT_MS)
  ) {
    return invalid(`timeoutMs must be a number no greater than ${String(MAX_DEPLOY_TIMEOUT_MS)}ms`);
  }
  if (
    env !== undefined &&
    (env === null ||
      typeof env !== 'object' ||
      Array.isArray(env) ||
      !Object.values(env).every((v) => typeof v === 'string'))
  ) {
    return invalid('env must be a mapping of strings');
  }
  return {
    kind: 'ok',
    settings: {
      ...argvsOf({ command, stop, afterMerge }),
      ...(timeoutMs !== undefined && { timeoutMs }),
      ...(env !== undefined && { env: env as Record<string, string> }),
    },
  };
}

// A repo-authored file — read defensively, fail loud on a malformed shape
// rather than silently skipping. A missing file (`raw` null) or an empty one
// ("a folder with nothing to say", same as `policy.yaml`) both read as absent.
export function parseDeployFile(raw: string | null): DeployFile {
  if (raw === null) return { kind: 'absent' };

  let value: unknown;
  try {
    value = parseYaml(raw);
  } catch (error) {
    return {
      kind: 'invalid',
      reason: `${DEPLOY_FILE}: invalid YAML — ${errorMessage(error)}`,
    };
  }
  if (value === null || value === undefined) return { kind: 'absent' };
  if (typeof value !== 'object' || Array.isArray(value)) {
    return { kind: 'invalid', reason: `${DEPLOY_FILE} must be a YAML mapping` };
  }

  return settingsOf(value as Record<string, unknown>);
}

function portBaseFrom(env: Record<string, string> | undefined): number {
  const raw = env?.['PREVIEW_PORT_BASE'];
  const n = raw === undefined ? Number.NaN : Number(raw);
  return Number.isFinite(n) ? n : DEFAULT_PORT_BASE;
}

// What a deployer runs for one CR: `argv` (the file's `command`, `stop` or `afterMerge`) at
// the CR's slot, with the file's env and the CR facts every command receives.
export function previewOptionsOf(
  settings: DeploySettings,
  argv: string[],
  crFacts: PreviewDeployOptions['crFacts'],
): PreviewDeployOptions {
  return {
    slot: derivePreviewSlot(crFacts.repoName, crFacts.crNumber, portBaseFrom(settings.env)),
    command: argv,
    ...(settings.timeoutMs !== undefined && { timeoutMs: settings.timeoutMs }),
    ...(settings.env !== undefined && { env: settings.env }),
    crFacts,
  };
}
