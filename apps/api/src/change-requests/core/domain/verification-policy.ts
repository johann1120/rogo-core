// Command placement and evidence interpretation. Runtime adapters collect facts and execute;
// neither diagnostics nor a timeout grants permission to repair unrelated work.
import { isRecord } from '@rogo/api-schemas/primitives';

import type { HeadlessRunCaps } from '../../../agent-execution/core/domain/agent.js';
import { defaultHeadlessRunCaps } from '../../../platform/core/domain/settings/headless-limits.js';
import { commandKey } from '../../../shared/core/domain/command-key.js';
import type {
  VerificationBaseEvidence,
  VerificationCheck,
  VerificationInvocation,
  VerificationLimits,
  VerificationRepeat,
  VerificationResult,
  VerifyOptions,
} from '../ports/VerificationRunner.port.js';
import { describeDrift } from './check-fingerprint.js';

export type {
  VerificationEvidence,
  VerificationLimits,
} from '../ports/VerificationRunner.port.js';

import {
  type RequiredVerificationScript,
  readRequiredVerificationScripts,
  readVerificationScripts,
  type VerificationScript,
} from './verification-settings.js';

export type VerificationPlacement = 'completion' | 'phase' | 'managed';
export type VerificationPackageManager = 'npm' | 'pnpm' | 'yarn';

export interface ResolvedVerificationPolicy {
  options: VerifyOptions;
  quickOptions: VerifyOptions;
  requiredScripts: RequiredVerificationScript[];
  error?: string;
}

// What a repository's `settings.verification` says of a run: its commands, its install rule and
// its per-command limit. The limit is not handed to the runner as is: `resolveVerificationPolicy`
// folds it into the run's `VerificationLimits`.
export type RepositoryVerifyOptions = Pick<VerifyOptions, 'commands' | 'install'> & {
  timeoutMs?: number;
};

// Only operator verification settings cross this boundary; run provenance is never accepted here.
export function readVerifyOptions(settings: Record<string, unknown>): RepositoryVerifyOptions {
  const raw = settings['verification'];
  if (!isRecord(raw)) return {};
  const options: RepositoryVerifyOptions = {};
  if (Array.isArray(raw['commands']))
    options.commands = raw['commands'].filter(
      (value): value is string => typeof value === 'string',
    );
  if (typeof raw['install'] === 'boolean') options.install = raw['install'];
  if (typeof raw['timeoutMs'] === 'number') options.timeoutMs = raw['timeoutMs'];
  return options;
}

function validLimit(limit: number): boolean {
  return Number.isFinite(limit) && limit > 0 && limit <= 2_147_483_647;
}

// What the limits are read from: the run's frozen caps (`headlessRunCapsOf`). Absent fields read
// their settings' defaults — a caller without a change request, or a run frozen before them.
type VerificationCaps = Pick<
  HeadlessRunCaps,
  'verificationLintTimeoutMs' | 'verificationCommandTimeoutMs' | 'requiredVerificationTimeoutMs'
>;

function capsOf(caps: VerificationCaps | undefined): Required<VerificationCaps> {
  const defaults = defaultHeadlessRunCaps();
  return {
    verificationLintTimeoutMs:
      caps?.verificationLintTimeoutMs ?? defaults.verificationLintTimeoutMs,
    verificationCommandTimeoutMs:
      caps?.verificationCommandTimeoutMs ?? defaults.verificationCommandTimeoutMs,
    requiredVerificationTimeoutMs:
      caps?.requiredVerificationTimeoutMs ?? defaults.requiredVerificationTimeoutMs,
  };
}

/**
 * The limits of a run whose plain commands get `commandMs` — the caller's own (a document
 * script's declared limit, the completion check's), else the command setting. Lint gets its own
 * setting, and never less than a plain command.
 */
export function verificationLimitsOf(
  caps?: VerificationCaps,
  commandMs?: number,
): VerificationLimits {
  const read = capsOf(caps);
  const plain = commandMs ?? read.verificationCommandTimeoutMs;
  return {
    installMs: plain,
    lintMs: Math.max(read.verificationLintTimeoutMs, plain),
    commandMs: plain,
    requiredScriptMs: read.requiredVerificationTimeoutMs,
  };
}

const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn']);

// The repository's lint: the `lint` script by name, or a command that runs it through a package
// manager (`pnpm lint`, `pnpm run lint`, `npm run lint -- --fix`).
function isLintCommand(command: { name: string; file: string; args: readonly string[] }): boolean {
  if (command.name === 'lint') return true;
  if (!PACKAGE_MANAGERS.has(command.file)) return false;
  const [first, second] = command.args;
  return first === 'lint' || (first === 'run' && second === 'lint');
}

/** The one rule for a command's limit (standard item 7): the install's, lint's, or a plain one. */
export function commandTimeoutMs(
  command: { name: string; file: string; args: readonly string[] },
  limits: VerificationLimits,
): number {
  if (command.name === 'install') return limits.installMs;
  // The repository's `check` runs its lint among everything else: lint's limit, not a command's.
  if (command.name === 'check' || (command.args[0] === 'run' && command.args[1] === 'check'))
    return limits.lintMs;
  return isLintCommand(command) ? limits.lintMs : limits.commandMs;
}

// What the bound and the start check add to the commands' own limits: setup, recording, shutdown.
export const VERIFICATION_BUDGET_MARGIN_MS = 60_000;

/**
 * The whole run's budget (early-lint 1.4): each command's own limit, one more run of the longest
 * command (a failed check's second run), the install's when it may install, and the margin. Prepared once by the completion workspace; the verifier's bound and the
 * start check both read it, so neither can stop a command its own limit still allows.
 */
export function verificationBudgetMs(
  commands: readonly string[],
  install: boolean,
  limits: VerificationLimits,
): number {
  const each = commands.map((command) => {
    const [file = '', ...args] = command.split(/\s+/).filter(Boolean);
    return commandTimeoutMs({ name: command, file, args }, limits);
  });
  const own = each.reduce((sum, limit) => sum + limit, 0);
  const again = Math.max(0, ...each);
  return own + again + (install ? limits.installMs : 0) + VERIFICATION_BUDGET_MARGIN_MS;
}

export interface VerificationPolicyInputs {
  // The completion check's own per-command bound: plain commands get at most it.
  completionTimeoutMs?: number;
  // The run's frozen caps; absent reads the settings' defaults.
  caps?: VerificationCaps;
}

export function resolveVerificationPolicy(
  settings: Record<string, unknown>,
  placement: VerificationPlacement,
  inputs: VerificationPolicyInputs = {},
): ResolvedVerificationPolicy {
  const { completionTimeoutMs, caps } = inputs;
  const { timeoutMs: configured, ...base } = readVerifyOptions(settings);
  const required = readRequiredVerificationScripts(
    settings,
    capsOf(caps).requiredVerificationTimeoutMs,
  );
  const excluded = required.scripts.map((script) => script.command);
  const excludedKeys = new Set(excluded.map((command) => commandKey(command)));
  const error = required.error ?? limitError(configured, completionTimeoutMs);
  const completionMs =
    completionTimeoutMs !== undefined && validLimit(completionTimeoutMs)
      ? Math.min(configured ?? completionTimeoutMs, completionTimeoutMs)
      : configured;
  const quickOptions: VerifyOptions = {
    ...base,
    ...(placement !== 'managed' && { gate: 'quick' as const }),
    ...(base.commands !== undefined && {
      commands: base.commands.filter((command) => !excludedKeys.has(commandKey(command))),
    }),
    ...(excluded.length > 0 && { excludeCommands: excluded }),
    limits: verificationLimitsOf(caps, completionMs),
  };
  const options =
    placement === 'managed'
      ? {
          ...base,
          ...(required.scripts.length > 0 && { requiredScripts: required.scripts }),
          limits: verificationLimitsOf(caps, configured),
        }
      : quickOptions;
  return {
    options,
    quickOptions,
    requiredScripts: placement === 'phase' ? [] : required.scripts,
    ...(error !== undefined && { error }),
  };
}

function limitError(
  configured: number | undefined,
  completion: number | undefined,
): string | undefined {
  if (configured !== undefined && !validLimit(configured))
    return 'verification.timeoutMs must be a positive finite timer limit';
  if (completion !== undefined && !validLimit(completion))
    return 'completion verification timeout must be a positive finite timer limit';
  return undefined;
}

// An allowlisted alias inherits mandatory isolation, while retaining its own chosen limits.
export function mandatoryScriptFor(
  settings: Record<string, unknown>,
  key: string,
  script: VerificationScript,
  limits: Pick<VerificationLimits, 'requiredScriptMs'> = verificationLimitsOf(),
): RequiredVerificationScript | undefined {
  const required = readRequiredVerificationScripts(settings, limits.requiredScriptMs);
  if (required.error === undefined) {
    const match = required.scripts.find(
      (entry) => entry.name === key || commandKey(entry.command) === commandKey(script.command),
    );
    return match === undefined
      ? undefined
      : {
          ...match,
          ...script,
          name: key,
          timeoutMs: script.timeoutMs ?? match.timeoutMs ?? limits.requiredScriptMs,
        };
  }
  const raw = settings['verification'];
  const names = isRecord(raw) ? raw['requiredScripts'] : undefined;
  if (!Array.isArray(names)) throw new Error(required.error);
  const allowlist = readVerificationScripts(settings);
  if (
    names.some(
      (name: unknown) =>
        typeof name === 'string' &&
        (name === key ||
          commandKey(allowlist.get(name)?.command ?? '') === commandKey(script.command)),
    )
  )
    throw new Error(required.error);
  return undefined;
}

export interface ResolvedVerificationCommand {
  name: string;
  file: string;
  args: string[];
  notRun?: string;
}
export interface ResolvedVerificationCommands {
  commands: ResolvedVerificationCommand[];
  nothingDetected: boolean;
}

export function verificationLockfile(pm: VerificationPackageManager): string {
  return (
    new Map<VerificationPackageManager, string>([
      ['npm', 'package-lock.json'],
      ['pnpm', 'pnpm-lock.yaml'],
      ['yarn', 'yarn.lock'],
    ]).get(pm) ?? 'package-lock.json'
  );
}

export function verificationInstallArgs(pm: VerificationPackageManager): string[] {
  return pm === 'npm' ? ['ci'] : ['install', '--frozen-lockfile'];
}

// The repository owns each gate: check:quick between phases, check at the end. Repositories
// without the quick script retain their existing fallback. check:all is never automatic.
function defaultScriptNames(scripts: Record<string, string>, gate?: 'quick'): string[] {
  if (gate === 'quick' && 'check:quick' in scripts) return ['check:quick'];
  if ('check' in scripts) return ['check'];
  const names: string[] = [];
  if ('lint' in scripts) names.push('lint');
  if ('typecheck' in scripts) names.push('typecheck');
  else if ('type-check' in scripts) names.push('type-check');
  if ('test' in scripts) names.push('test');
  return names;
}

function namedScript(
  requested: string,
  scripts: Record<string, string>,
  pm: VerificationPackageManager,
): ResolvedVerificationCommand {
  const alias = requested === 'typecheck' ? ' (nor "type-check")' : '';
  let script: string | null = null;
  if (requested in scripts) script = requested;
  else if (requested === 'typecheck' && 'type-check' in scripts) script = 'type-check';
  return script === null
    ? {
        name: requested,
        file: pm,
        args: ['run', requested],
        notRun: `not run: package.json has no "${requested}" script${alias}`,
      }
    : { name: requested, file: pm, args: ['run', script] };
}

// The flag each package manager takes to run a script as a workspace folder's own.
const DIR_FLAG = new Map<VerificationPackageManager, string>([
  ['npm', '--prefix'],
  ['pnpm', '--dir'],
  ['yarn', '--cwd'],
]);

/**
 * One invocation as argv (model-step-tools 6.1): a command the verification setting names, split
 * as `commands` are, then its arguments; or the repository's script through its package manager —
 * a folder's own with that manager's directory flag — then its arguments, each one argv element
 * (npm takes them after `--`). A root script the repository lacks is not run, and says so; a
 * folder's script is checked by the caller, which read that folder's package.json.
 */
function invocationCommand(
  invocation: VerificationInvocation,
  scripts: Record<string, string>,
  pm: VerificationPackageManager,
): ResolvedVerificationCommand {
  const args = [...(invocation.args ?? [])];
  if (invocation.command !== undefined) {
    const [file, ...rest] = invocation.command.split(/\s+/).filter(Boolean);
    return { name: invocation.name, file: file ?? pm, args: [...rest, ...args] };
  }
  const requested = invocation.script ?? invocation.name;
  const passed = args.length > 0 && pm === 'npm' ? ['--', ...args] : args;
  if (invocation.dir !== undefined)
    return {
      name: invocation.name,
      file: pm,
      args: [DIR_FLAG.get(pm) ?? '--prefix', invocation.dir, 'run', requested, ...passed],
    };
  const named = namedScript(requested, scripts, pm);
  return { ...named, name: invocation.name, args: [...named.args, ...passed] };
}

/** A caller reads package.json only when no explicit nonempty override is present. */
export function resolveVerificationCommands(
  pm: VerificationPackageManager,
  options: VerifyOptions | undefined,
  scripts: Record<string, string>,
): ResolvedVerificationCommands {
  if ((options?.commands?.length ?? 0) > 0)
    return {
      commands: (options?.commands ?? []).map((command) => {
        const [file, ...args] = command.split(/\s+/).filter(Boolean);
        return { name: command, file: file ?? pm, args };
      }),
      nothingDetected: false,
    };
  if ((options?.invocations?.length ?? 0) > 0)
    return {
      commands: (options?.invocations ?? []).map((invocation) =>
        invocationCommand(invocation, scripts, pm),
      ),
      nothingDetected: false,
    };
  if ((options?.scripts?.length ?? 0) > 0)
    return {
      commands: (options?.scripts ?? []).map((requested) => namedScript(requested, scripts, pm)),
      nothingDetected: false,
    };
  const commands = defaultScriptNames(scripts, options?.gate).map((name) => ({
    name,
    file: pm,
    args: ['run', name],
  }));
  return { commands, nothingDetected: commands.length === 0 };
}

export function verificationSkipReason(
  resolved: ResolvedVerificationCommands,
  required: readonly RequiredVerificationScript[],
  excluded: readonly string[],
): string | undefined {
  if (required.length > 0) return undefined;
  if (resolved.nothingDetected) return 'no checks detected';
  const excludedKeys = new Set(excluded.map((command) => commandKey(command)));
  return resolved.commands.length > 0 &&
    resolved.commands.every((entry) =>
      excludedKeys.has(commandKey([entry.file, ...entry.args].join(' '))),
    )
    ? 'all applicable checks require managed verification'
    : undefined;
}

/** Empty historical receipts are applicable only when today's matching fingerprint resolves
 * no quick commands. A receipt alone, or an unexplained fresh empty execution, is not proof. */
export function nameEmptyQuickReuse(
  result: VerificationResult,
  current: {
    key: string;
    quickCommands: readonly string[];
    managedCommands: readonly string[];
  } | null,
): VerificationResult {
  if (current === null) return result;
  if (
    result.checks.length > 0 ||
    result.reused?.key !== current.key ||
    current.quickCommands.length > 0
  )
    return result;
  return {
    ...result,
    skipped:
      current.managedCommands.length > 0
        ? 'all applicable checks require managed verification'
        : 'no checks detected',
  };
}

export interface VerificationFinding {
  kind: 'candidate' | 'baseline' | 'environment' | 'timeout' | 'unknown' | 'not_run';
  reasonId: string;
  reason: string;
  action: 'repair_here' | 'diagnose' | 'environment_recovery';
  check: VerificationCheck | null;
}
export interface VerificationInterpretation {
  outcome: 'passed' | 'skipped' | 'failed' | 'unavailable' | 'mixed';
  findings: VerificationFinding[];
  reason: string | null;
}

const ENVIRONMENT_INSTALL_FAILURE =
  /\b(E401|E403|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ERR_PNPM_FETCH_401|ERR_PNPM_FETCH_403)\b/;
const LOCKFILE_INSTALL_FAILURE = /ERR_PNPM_OUTDATED_LOCKFILE|\bare in sync\b/;

function environmentReason(check: VerificationCheck): string | null {
  if (check.name === 'install' && LOCKFILE_INSTALL_FAILURE.test(check.outputTail)) return null;
  if (check.environmentFailure !== undefined && check.environmentFailure.trim() !== '')
    return check.environmentFailure;
  if (check.name !== 'install' || check.timedOut === true) return null;
  const line = check.outputTail.split('\n').find((text) => ENVIRONMENT_INSTALL_FAILURE.test(text));
  return line === undefined
    ? null
    : `${check.command} failed on the environment, not the change: ${line.trim()}`;
}

function findingOf(check: VerificationCheck): VerificationFinding | null {
  if (
    check.ok &&
    check.exitCode === 0 &&
    check.timedOut !== true &&
    check.notRun === undefined &&
    check.spawnError === undefined &&
    check.environmentFailure === undefined
  )
    return null;
  if (check.timedOut === true)
    return {
      kind: 'timeout',
      reasonId: 'verification.timed_out',
      reason: `${check.command} reached its execution limit`,
      action: 'environment_recovery',
      check,
    };
  const environment = environmentReason(check);
  if (environment !== null)
    return {
      kind: check.environmentEvidence === undefined ? 'environment' : 'baseline',
      reasonId:
        check.environmentEvidence === undefined
          ? 'verification.environment_failed'
          : 'verification.baseline_failed',
      reason: environment,
      action: 'environment_recovery',
      check,
    };
  if (check.notRun !== undefined || check.spawnError !== undefined)
    return {
      kind: 'not_run',
      reasonId: 'verification.execution_unavailable',
      reason: check.notRun ?? check.spawnError?.message ?? `${check.command} could not start`,
      action: 'environment_recovery',
      check,
    };
  if (check.name === 'install' && LOCKFILE_INSTALL_FAILURE.test(check.outputTail))
    return {
      kind: 'candidate',
      reasonId: 'verification.lockfile_mismatch',
      reason: `${check.command} found an inconsistent manifest and lockfile`,
      action: 'repair_here',
      check,
    };
  return attributedFinding(check);
}

function unknownFinding(check: VerificationCheck, missing?: string): VerificationFinding {
  return {
    kind: 'unknown',
    reasonId: 'verification.attribution_unknown',
    reason:
      missing === undefined
        ? `${check.command} failed; attribution is not proved`
        : `${check.command} failed; attribution is not proved: ${missing}`,
    action: 'diagnose',
    check,
  };
}

function candidateFinding(check: VerificationCheck, why: string): VerificationFinding {
  return {
    kind: 'candidate',
    reasonId: 'verification.change_failed',
    reason: `${check.command} ${why}`,
    action: 'repair_here',
    check,
  };
}

function ranClean(check: VerificationRepeat): boolean {
  return (
    check.ok &&
    check.exitCode === 0 &&
    check.timedOut !== true &&
    check.notRun === undefined &&
    check.spawnError === undefined &&
    check.environmentFailure === undefined
  );
}

function repeatUnusable(repeat: VerificationRepeat): string | null {
  if (repeat.timedOut === true) return 'the second run reached its execution limit';
  if (repeat.notRun !== undefined) return `the second run did not start: ${repeat.notRun}`;
  if (repeat.spawnError !== undefined)
    return `the second run did not start: ${repeat.spawnError.message}`;
  const environment = environmentReason(repeat);
  return environment === null ? null : `the second run failed on the environment: ${environment}`;
}

function sameFile(changed: string, testFile: string): boolean {
  return changed === testFile || changed.endsWith(`/${testFile}`);
}

function flakyTestsTheChangeOwns(check: VerificationCheck): string[] {
  const changed = check.evidence?.changedFiles ?? [];
  return (check.evidence?.testFiles ?? []).filter((file) =>
    changed.some((path) => sameFile(path, file)),
  );
}

function namesOf(tests: readonly string[]): string {
  return tests.length === 0 ? '' : `: ${tests.join(', ')}`;
}

function shortSha(sha: string): string {
  return sha.slice(0, 12);
}

function againstRedBase(
  check: VerificationCheck,
  both: readonly string[],
  base: Extract<VerificationBaseEvidence, { state: 'red' }>,
): VerificationFinding {
  const own =
    both.length === 0 || base.failingTests.length === 0
      ? []
      : both.filter((test) => !base.failingTests.includes(test));
  if (own.length > 0)
    return candidateFinding(
      check,
      `failed twice on this tree on tests the base ${shortSha(base.baseSha)} does not fail${namesOf(own)}`,
    );
  return {
    kind: 'baseline',
    reasonId: 'verification.baseline_failed',
    reason:
      `${check.command} also fails on the base ${shortSha(base.baseSha)}${namesOf(base.failingTests)}. ` +
      'Fix the target branch, then update the base of this change request.',
    action: 'environment_recovery',
    check,
  };
}

function attributedFinding(check: VerificationCheck): VerificationFinding | null {
  const evidence = check.evidence;
  const repeat = evidence?.repeat;
  if (repeat === undefined) return unknownFinding(check, evidence?.missing);
  if (ranClean(repeat)) {
    const owned = flakyTestsTheChangeOwns(check);
    return owned.length === 0
      ? null
      : candidateFinding(
          check,
          `failed, then passed on the same tree, in a test file this change edits${namesOf(owned)}`,
        );
  }
  const unusable = repeatUnusable(repeat);
  if (unusable !== null) return unknownFinding(check, unusable);
  const base = evidence?.base;
  if (base === undefined)
    return unknownFinding(
      check,
      evidence?.missing ?? 'it failed twice on this tree and the base was not checked',
    );
  if (base.state === 'unavailable')
    return unknownFinding(check, `the base could not be checked: ${base.reason}`);
  const first = check.failingTests ?? [];
  const second = repeat.failingTests ?? [];
  const both = first.filter((test) => second.includes(test));
  if (base.state === 'passed')
    return candidateFinding(
      check,
      `failed twice on this tree and passes on the base ${shortSha(base.baseSha)}${namesOf(both)}`,
    );
  return againstRedBase(check, both, base);
}

export function settledByRepeat(check: VerificationCheck): VerificationCheck {
  const repeat = check.evidence?.repeat;
  if (repeat === undefined || !ranClean(repeat) || findingOf(check) !== null) return check;
  return {
    ...repeat,
    flaky: { exitCode: check.exitCode, failingTests: [...(check.failingTests ?? [])] },
  };
}

export function wantsRepeat(check: VerificationCheck): boolean {
  const finding = findingOf(check);
  return finding?.kind === 'unknown' && check.evidence?.repeat === undefined;
}

export function wantsBase(check: VerificationCheck): boolean {
  const repeat = check.evidence?.repeat;
  return (
    repeat !== undefined &&
    check.evidence?.base === undefined &&
    !ranClean(repeat) &&
    repeatUnusable(repeat) === null &&
    findingOf(check)?.kind === 'unknown'
  );
}

export function interpretVerification(result: VerificationResult): VerificationInterpretation {
  if (result.verificationDrift) {
    const reason = describeDrift(result.verificationDrift);
    const checks = result.checks.length === 0 ? [null] : result.checks;
    return {
      outcome: 'unavailable',
      reason,
      findings: checks.map((check) => ({
        kind: 'not_run',
        reasonId: 'verification.evidence_unavailable',
        reason,
        action: 'environment_recovery',
        check,
      })),
    };
  }
  const findings = result.checks.flatMap((check) => {
    const finding = findingOf(check);
    return finding === null ? [] : [finding];
  });
  if (findings.length === 0) {
    if (result.skipped !== undefined && result.skipped.trim() !== '')
      return { outcome: 'skipped', findings, reason: null };
    if (result.checks.length > 0) return { outcome: 'passed', findings, reason: null };
    const reason = 'verification ran no checks and gave no reason to skip them';
    return {
      outcome: 'unavailable',
      reason,
      findings: [
        {
          kind: 'not_run',
          reasonId: 'verification.evidence_unavailable',
          reason,
          action: 'environment_recovery',
          check: null,
        },
      ],
    };
  }
  const unavailable = findings.filter((finding) => finding.action === 'environment_recovery');
  let outcome: VerificationInterpretation['outcome'] = 'failed';
  if (unavailable.length === findings.length) outcome = 'unavailable';
  else if (unavailable.length > 0) outcome = 'mixed';
  return { outcome, findings, reason: findings.map((finding) => finding.reason).join('\n') };
}

/** Compatibility reader: retains every environment cause, including beside code/unknown facts. */
export function verificationEnvironmentFailure(checks: VerificationCheck[]): string | null {
  const reasons = interpretVerification({ packageManager: null, checks })
    .findings.filter((finding) => finding.kind === 'environment' || finding.kind === 'baseline')
    .map((finding) => finding.reason);
  return reasons.length === 0 ? null : [...new Set(reasons)].join('\n');
}
