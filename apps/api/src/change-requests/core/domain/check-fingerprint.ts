// Repo checks run once per tree (developer-loop-speed-and-judge-convergence Phase 2). A quick-check
// run that passed is kept under a fingerprint of everything its outcome can depend on, and a later
// run on the same fingerprint — the developer's next completion round, or `local_verification` on
// the tree the developer delivered — reports that result instead of running the commands again.
//
// The fingerprint (2.1) is a digest of:
//   - the working tree (tracked and untracked, not ignored, files), minus the paths Rogo's own
//     records take (`deliveryArtifactPaths`): the CR docs folder, whole;
//   - the worktree's identity (its `.git` entry): a recreated worktree never matches;
//   - the resolved quick-command list after the required-script exclusions, the package manager and
//     whether an install may run;
//   - the repository's env file (its state and bytes, where it is placed, what is masked);
//   - the repository's `settings.verification`, whole: any settings change drops what was kept;
//   - the Node version and OS/arch, as `scripts/gate-inputs.sh` keys them;
//   - the ignored inputs the repository declares (`settings.verification.fingerprintInputs`, globs;
//     none by default), path and content.
//
// Kept (2.2) only for a run whose every quick command ran and passed: never a skipped run (no
// package.json), and never one with a command not run, timed out or failed on the environment.
// Pure: the I/O that takes the parts is the runner's and the git service's.

import { commandKey } from '../../../shared/core/domain/command-key.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import type {
  VerificationCheck,
  VerificationDrift,
  VerificationResult,
} from '../ports/VerificationRunner.port.js';
import { verificationPathExclusions } from './worktree-path-policy.js';

export type { VerificationFingerprintParts as CheckFingerprintParts } from '../ports/VerificationRunner.port.js';

import type { VerificationFingerprintParts as CheckFingerprintParts } from '../ports/VerificationRunner.port.js';

export type { VerificationDrift } from '../ports/VerificationRunner.port.js';

const categories = {
  tree: 'content',
  declared: 'content',
  worktree: 'environment',
  env: 'environment',
  node: 'environment',
  platform: 'environment',
  quickCommands: 'policy',
  packageManager: 'policy',
  install: 'policy',
  settings: 'policy',
} as const satisfies Record<keyof CheckFingerprintParts, VerificationDrift['kind']>;

export function fingerprintDigests(parts: CheckFingerprintParts): Record<string, string> {
  return Object.fromEntries(
    Object.entries(parts).map(([field, value]) => [field, sha256(canonical(value))]),
  );
}

interface ComparisonInput {
  key: string;
  digests?: Record<string, string>;
}

export function compareVerificationInputs(
  before: ComparisonInput,
  after: ComparisonInput | null,
): VerificationDrift | undefined {
  if (before.key && before.key === after?.key) return undefined;
  const unknown: VerificationDrift = {
    kind: 'unknown',
    fields: [],
    before: before.key,
    after: after?.key ?? null,
  };
  const left = new Map(Object.entries(before.digests ?? {}));
  const right = new Map(Object.entries(after?.digests ?? {}));
  const entries = Object.entries(categories);
  if (left.size !== entries.length || right.size !== entries.length) return unknown;
  const fields: string[] = [];
  const kinds = new Set<VerificationDrift['kind']>();
  for (const [field, kind] of entries) {
    const oldValue = left.get(field);
    const newValue = right.get(field);
    if (!oldValue || !newValue) return unknown;
    if (oldValue !== newValue) {
      fields.push(field);
      kinds.add(kind);
    }
  }
  if (fields.length === 0) return unknown;
  if (kinds.has('content')) return { ...unknown, fields, kind: 'content' };
  const kind = kinds.has('policy') ? 'policy' : 'environment';
  return { ...unknown, fields, kind };
}

export function describeDrift(drift: VerificationDrift): string {
  if (drift.kind === 'unknown')
    return drift.after === null
      ? 'The current verification inputs could not be read'
      : 'Verification inputs differ, but the changed fields are unknown';
  return `Verification inputs changed: ${drift.fields.join(', ')}`;
}

export const CHECK_FINGERPRINT_EXCLUSION = 'delivery-artifacts@2';

// One quick command a kept run passed.
export interface KeptCheck {
  name: string;
  command: string;
}

// A quick-check run that passed, kept with the CR (`ChangeRequest.metadata.keptChecks`).
export interface KeptChecks {
  key: string;
  // When the run that passed finished, ISO.
  at: string;
  // How long it took.
  seconds: number;
  packageManager: string;
  checks: KeptCheck[];
}

/** The digest of every part, in a fixed order. */
export function checkFingerprintKey(parts: CheckFingerprintParts): string {
  return sha256(canonical(parts));
}

/** A digest of the repository's `settings.verification`, key order aside. */
export function verificationSettingsDigest(settings: Record<string, unknown>): string {
  return sha256(canonical(settings['verification'] ?? null));
}

/** `settings.verification.fingerprintInputs`: repo-root-relative globs; none by default. */
export function readFingerprintInputs(settings: Record<string, unknown>): string[] {
  const raw = settings['verification'];
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const inputs = (raw as Record<string, unknown>)['fingerprintInputs'];
  if (!Array.isArray(inputs)) return [];
  return inputs.filter(
    (glob): glob is string =>
      typeof glob === 'string' &&
      glob.trim() !== '' &&
      !glob.startsWith('/') &&
      !glob.split('/').includes('..'),
  );
}

/**
 * The paths Rogo's own records take in a worktree, relative to it: the CR docs folder, whole — the
 * developer's `implementation/changes.md`, the step trail (`steps/`), the reviewers' documents and
 * the plan file the committer updates. Empty when the CR docs folder is not inside the worktree.
 */
export function deliveryArtifactPaths(worktreePath: string, crDocsDir: string): string[] {
  return verificationPathExclusions(worktreePath, crDocsDir);
}

/** Whether a check ran to its own exit 0: not skipped, not refused, not cut off. */
function passedRun(check: VerificationCheck): boolean {
  return (
    check.ok &&
    check.exitCode === 0 &&
    check.notRun === undefined &&
    check.timedOut !== true &&
    check.environmentFailure === undefined
  );
}

/**
 * What a run keeps (2.2): every quick command ran and passed, and an install, when one ran,
 * passed. Null for anything else — a skipped run, a missing command, a failure of any kind.
 */
export function keptChecksOf(input: {
  key: string;
  quickCommands: readonly string[];
  result: VerificationResult;
  at: Date;
  seconds: number;
}): KeptChecks | null {
  const { result } = input;
  if (result.verificationDrift || result.skipped !== undefined || result.packageManager === null)
    return null;
  const install = result.checks.find((check) => check.name === 'install');
  if (install !== undefined && !passedRun(install)) return null;
  const checks: KeptCheck[] = [];
  for (const command of input.quickCommands) {
    const ran = result.checks.find((check) => commandKey(check.command) === commandKey(command));
    if (ran === undefined || !passedRun(ran)) return null;
    checks.push({ name: ran.name, command: ran.command });
  }
  return {
    key: input.key,
    at: input.at.toISOString(),
    seconds: input.seconds,
    packageManager: result.packageManager,
    checks,
  };
}

/** The kept run's quick commands as checks, each marked as reused from it. */
export function reusedChecksOf(kept: KeptChecks): VerificationCheck[] {
  return kept.checks.map((check) => ({
    name: check.name,
    command: check.command,
    exitCode: 0,
    ok: true,
    outputTail: '',
    reusedFrom: kept.at,
  }));
}

/** A run's result made from what was kept: nothing ran. */
export function reusedResultOf(kept: KeptChecks): VerificationResult {
  return {
    packageManager: kept.packageManager,
    checks: reusedChecksOf(kept),
    reused: { key: kept.key, at: kept.at },
  };
}

/** A stored value read back, or null when it is not one. */
export function parseKeptChecks(raw: unknown): KeptChecks | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const { key, at, seconds, packageManager, checks } = value;
  if (
    typeof key !== 'string' ||
    typeof at !== 'string' ||
    typeof seconds !== 'number' ||
    typeof packageManager !== 'string' ||
    !Array.isArray(checks)
  )
    return null;
  const parsed: KeptCheck[] = [];
  for (const check of checks) {
    if (check === null || typeof check !== 'object') return null;
    const { name, command } = check as Record<string, unknown>;
    if (typeof name !== 'string' || typeof command !== 'string') return null;
    parsed.push({ name, command });
  }
  return { key, at, seconds, packageManager, checks: parsed };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => canonical(v)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}
