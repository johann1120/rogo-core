// Runs a target repo's own checks (lint / typecheck / test) inside a worktree,
// with the repo's own env file (`<product>/_local/<repo>/.env`, placed in the
// worktree at its `envPath`) and none of Rogo's environment.
// A new infrastructure concern (arbitrary subprocess execution), so it lives
// behind a port — the `local_verification` system handler calls it; the
// concrete ChildProcessVerificationRunner owns the subprocess groups (P8 §4.1).

import type { BrowserReport } from '../domain/browser-verification.js';
import type { SpecManifestEntry } from '../domain/spec-manifest.js';
import type { VerificationLimits } from '../domain/verification-limits.js';
import type { RequiredVerificationScript } from '../domain/verification-settings.js';
import type { BrowserReadiness } from './BrowserProvisioner.port.js';
import type { VerificationRunOwner } from './VerificationRunLease.port.js';

export interface VerificationDrift {
  kind: 'environment' | 'policy' | 'content' | 'unknown';
  fields: string[];
  before: string;
  after: string | null;
}

export interface VerificationEnvironmentEvidence {
  kind: 'missing_executable' | 'workspace_export';
  baseCommit: string;
  paths: string[];
}

export type VerificationRepeat = Omit<VerificationCheck, 'evidence' | 'flaky'>;

export type VerificationBaseEvidence =
  | { state: 'passed'; baseSha: string; source: 'recorded' | 'run' }
  | { state: 'red'; baseSha: string; source: 'recorded' | 'run'; failingTests: string[] }
  | { state: 'unavailable'; reason: string };

export interface VerificationEvidence {
  repeat?: VerificationRepeat;
  base?: VerificationBaseEvidence;
  changedFiles?: string[];
  testFiles?: string[];
  missing?: string;
}

export interface VerificationFlake {
  exitCode: number;
  failingTests: string[];
}

// One executed check command + its outcome.
export interface VerificationCheck {
  name: string;
  command: string;
  exitCode: number;
  ok: boolean;
  outputTail: string;
  // The tests a failed command's whole output names as failing (`failingTestsOf`, at most 50), read
  // before the output is cut to its tail — so a failure printed early in a long run is still named
  // (_plans/base-verification-runs-the-developer-gate-checks.md 2.1). Absent when it passed, named
  // none, or was recorded before the runner read them; a reader then falls back to the tail.
  failingTests?: string[];
  // Set when the check did not run, saying why — a script the repository does
  // not have. `ok` is false, `exitCode` is -1 and `outputTail` repeats the
  // reason: nothing was executed.
  notRun?: string;
  // Set when the command was killed at its time limit (`timeoutMs`): `ok` is
  // false, and the failure is the clock's, not the command's.
  timedOut?: boolean;
  // Trusted runner evidence; marker text alone never turns a code failure into an env park.
  environmentFailure?: string;
  environmentEvidence?: VerificationEnvironmentEvidence;
  // Actual spawn error metadata, preserved separately from the bounded output tail.
  spawnError?: { code: string | null; message: string };
  browserReport?: BrowserReport;
  // A required script given a spec manifest: each manifest file and what this
  // run did with it, proven from the reports the run wrote. Any entry other than
  // `passed` makes the check fail (`ok: false`), whatever the script's exit.
  specManifest?: SpecManifestEntry[];
  // Set when the check did not run here: its result is a kept run's on the same check fingerprint
  // (`check-fingerprint.ts`), and this is when that run finished (ISO). `outputTail` is empty.
  reusedFrom?: string;
  evidence?: VerificationEvidence;
  flaky?: VerificationFlake;
}

// Overrides read from `repository.settings.verification` — all optional.
export interface VerifyOptions {
  // Automatic phase/completion checks prefer check:quick; final verification uses check.
  // Explicit commands, invocations and scripts retain their own selection.
  gate?: 'quick';
  signal?: AbortSignal;
  // Internal trusted CR provenance, never read from repository verification settings.
  baseCommit?: string;
  requiredScripts?: RequiredVerificationScript[];
  runOwner?: VerificationRunOwner;
  // Internal trusted spec manifest for the required scripts: repository-relative
  // spec files only the managed run can execute (the phase's `verifiedBy.specs`
  // and the delivery's `deferredSpecs`). Written into the lease's state dir and
  // passed as `ROGO_E2E_SPECS_FILE`; empty or omitted runs exactly as before.
  specManifest?: string[];
  // Exact commands to run (overrides script detection) when set.
  commands?: string[];
  // Named invocations (`run_check`'s file-scoped and package-scoped checks, model-step-tools 6.1):
  // each a script of the repository's or a command its verification setting names, with its
  // arguments passed as argv — one element each, never split and never spliced into a command
  // string. Ignored when `commands` is set; `scripts` is ignored when these are set.
  invocations?: VerificationInvocation[];
  // Internal caller filter after script detection: completion checks leave
  // activated mandatory commands to their managed phase validator.
  excludeCommands?: string[];
  // Named package.json scripts to run, each as `<package manager> run
  // <script>` — the manager the same detection picks for the default run
  // (lockfile: pnpm, yarn, else npm). `typecheck` also answers to
  // `type-check`, as the default detection does. A script the repository
  // lacks yields a check with `notRun` set, and nothing runs for it. Ignored
  // when `commands` is set.
  scripts?: string[];
  // Run an install first when node_modules is missing and a lockfile exists.
  // Defaults to true.
  install?: boolean;
  // The limits this run's commands are held to, resolved by the caller from the change request's
  // frozen settings (`verificationLimitsOf`, `resolveVerificationPolicy`). The runner applies each
  // command's (`commandTimeoutMs`) and decides none. Absent: the settings' defaults.
  limits?: VerificationLimits;
  // The CR whose worktree this is — how the runner finds its repository's env
  // file. Told, never sniffed out of the worktree path. Omitted: the commands
  // run with the base environment alone.
  changeRequestId?: string;
  // The repository whose env file a run with no change request takes.
  repositoryId?: string;
  // Leave the worktree as the run found it: whatever the commands wrote that
  // git can see — a file they created, a committed file they changed, an
  // uncommitted change they touched again — is put back and listed in
  // `VerificationResult.writes`. For a reviewer's check, which must not change
  // the code it judges (_plans/pipeline-efficiency.md #10). Files git ignores
  // (node_modules, build output) are not the worktree's change and are left.
  undoWrites?: boolean;
  // With `undoWrites`: repo-relative folders whose paths are never looked at nor put back — the
  // base run's CR docs folder, which the design steps write into while its checks run
  // (_plans/base-verification-runs-the-developer-gate-checks.md 1.5).
  keepWritesUnder?: readonly string[];
}

// One invocation of a check (`VerifyOptions.invocations`): exactly one of `script` — the
// repository's own package.json script, run through its package manager (`typecheck` answers to
// `type-check`) — or `command`, a command the repository's verification setting names (trusted
// operator text, split on whitespace as `commands` are). `dir` runs the script as a workspace
// package's own (a repository-relative folder the caller checked); `args` follow it as argv.
export interface VerificationInvocation {
  // The check's name in the result.
  name: string;
  script?: string;
  command?: string;
  dir?: string;
  args?: readonly string[];
}

// What a run's sandbox has for checks (`IVerificationRunner.environment`, model-step-tools 6.4):
// read, never run.
export interface VerificationEnvironmentReport {
  // Where the runner runs: Node's `process.platform`-`process.arch` and its version.
  platform: string;
  node: string;
  packageManager: string | null;
  lockfile: boolean;
  // node_modules: present, and the platforms its native packages were installed for (read off
  // the package folder names, `darwin-arm64`, `linux-x64`, …); `matches` is false when none of
  // them is the runner's own — modules installed on another machine.
  nodeModules: { present: boolean; installedFor: string[]; matches: boolean | null };
  // The executables a check may name, found on the runner's PATH (never spawned).
  tools: Record<string, boolean>;
  // Services a check may reach from here.
  services: { docker: boolean; managedVerification: boolean };
  // The browsers this worktree's checks drive, as the browser provisioner reads them
  // (_plans/browser-provisioner-service.md 3.1); absent when the runner has no provisioner.
  browser?: BrowserReadiness;
}

// One path a guarded run wrote, and whether it was put back.
export interface WorktreeWrite {
  path: string;
  change: 'created' | 'modified' | 'deleted';
  undone: boolean;
}

export interface VerificationResult {
  verificationDrift?: VerificationDrift;
  // The existing check fingerprint at execution/receipt input, when it could be taken.
  // Provenance only: does not widen the reuse key or make failed results reusable.
  inputFingerprint?: string;
  inputFingerprintParts?: VerificationFingerprintParts;
  // null when there was nothing to detect (e.g. skipped — no package.json).
  packageManager: string | null;
  checks: VerificationCheck[];
  // Named reason no check was applicable (e.g. 'no package.json'). A skip never overrides
  // contradictory failed, timed-out or unavailable execution facts.
  skipped?: string;
  // With `undoWrites`, when the run wrote anything: every path, in path order.
  writes?: WorktreeWrite[];
  // Set when no quick command ran: the result is a kept run's on the same check fingerprint.
  reused?: ReusedRun;
}

// A reused result's mark: the kept run whose result it is (`check-fingerprint.ts`).
export interface ReusedRun {
  key: string;
  // When that run finished, ISO.
  at: string;
}

// What the runner reports of a worktree for a check fingerprint (`fingerprintInputs`).
export interface RunnerFingerprintInputs {
  packageManager: string;
  // The quick commands a run would execute, in order, after the required-script exclusions —
  // each as the check's `command` reads (`<file> <args…>`).
  quickCommands: string[];
  // Whether the run may install first (`VerifyOptions.install`, default true).
  install: boolean;
  // The repository's env file as the run would use it: a digest, never its text.
  env: string;
  // The declared ignored inputs: a digest of their paths and contents ('' when none declared).
  declared: string;
  worktree: string;
}

export interface VerificationFingerprintParts extends RunnerFingerprintInputs {
  // The working tree's git tree id, minus the delivery's artifact paths.
  tree: string;
  // A digest of `settings.verification`.
  settings: string;
  node: string;
  platform: string;
}

// What a check fingerprint asks of the runner beside `VerifyOptions`: the repository's declared
// ignored inputs (`settings.verification.fingerprintInputs`).
export interface FingerprintOptions {
  declaredInputs?: readonly string[];
}

export type { VerificationLimits } from '../domain/verification-limits.js';

export interface IVerificationRunner {
  verify(worktreePath: string, options?: VerifyOptions): Promise<VerificationResult>;
  // The runner's parts of a check fingerprint (`check-fingerprint.ts`) for a run `verify` would make
  // with these options: its package manager, its quick commands after the required-script
  // exclusions, its install rule, the env file it would use, the declared inputs and the
  // worktree's identity. Runs nothing. Null when the run would be skipped (no package.json).
  // Absent: the runner takes no fingerprint, and every run runs.
  fingerprintInputs?(
    worktreePath: string,
    options: VerifyOptions & FingerprintOptions,
  ): Promise<RunnerFingerprintInputs | null>;
  // What the worktree's sandbox has for checks (model-step-tools 6.4). Runs nothing. Absent: the
  // runner cannot tell.
  environment?(worktreePath: string): Promise<VerificationEnvironmentReport>;
}

let _impl: IVerificationRunner | undefined;

export function registerVerificationRunner(impl: IVerificationRunner): void {
  _impl = impl;
}

export function getVerificationRunner(): IVerificationRunner {
  if (!_impl) {
    throw new Error('IVerificationRunner not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetVerificationRunner(): void {
  _impl = undefined;
}
