// Runs a target repo's own checks (lint / typecheck / test) inside a worktree
// via an owned subprocess group (no shell). Package-manager-aware + script-detected, with a
// `repository.settings.verification` override; a step's `run_check` names its checks through
// `invocations` (`core/verification/check-requests.ts`) and runs guarded for a reviewer
// (`undoWrites`, `worktree-write-guard.ts`). A file or package an invocation names reaches the
// command as its own argv element — validated by the check owner, never split and never spliced
// into a command string. Paths derive from server-issued worktree roots and the binaries are
// package managers or operator-configured commands, not model input — the security/os-command
// lints are noise here.
/* eslint-disable security/detect-non-literal-fs-filename */

import {
  chmod,
  glob,
  lstat,
  mkdir,
  readFile,
  readlink,
  realpath,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { errorMessage, tail } from '@rogo/api-schemas/primitives';
import { crLogger, getLogger } from '../../../logger.js';
import { absentOn, isAbsence } from '../../../shared/core/domain/absent-on.js';
import { commandKey } from '../../../shared/core/domain/command-key.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import { failureEvidence } from '../../../shared/core/domain/failure-evidence.js';
import { boundBrowserReports } from '../../core/domain/browser-verification.js';
import type { RepoEnvSource } from '../../core/domain/repo-env.js';
import { masked } from '../../core/domain/repo-env.js';
import { formatSpecManifest, specManifestPassed } from '../../core/domain/spec-manifest.js';
import {
  commandTimeoutMs,
  type VerificationPackageManager as PackageManager,
  type ResolvedVerificationCommand as ResolvedCommand,
  type ResolvedVerificationCommands as ResolvedCommands,
  resolveVerificationCommands,
  verificationInstallArgs,
  verificationLimitsOf,
  verificationLockfile,
  verificationSkipReason,
} from '../../core/domain/verification-policy.js';
import type { RequiredVerificationScript } from '../../core/domain/verification-settings.js';
import type { IBrowserProvisioner } from '../../core/ports/BrowserProvisioner.port.js';
import type {
  IVerificationRunLease,
  VerificationRunLease,
} from '../../core/ports/VerificationRunLease.port.js';
import type {
  FingerprintOptions,
  IVerificationRunner,
  RunnerFingerprintInputs,
  VerificationCheck,
  VerificationEnvironmentReport,
  VerificationLimits,
  VerificationResult,
  VerifyOptions,
} from '../../core/ports/VerificationRunner.port.js';
import { failingTestsOf, plainOutput } from '../../core/verification/check-failures.js';
import { prepareBrowserReport, readBrowserReport } from './browser-report.js';
import {
  placeRepoEnv,
  prepareRepoEnv,
  type RepoEnvResolver,
  readRepoEnvFile,
  repositoryCommandEnv,
} from './repo-env.js';
import {
  accountForManifest,
  type PreparedSpecManifest,
  prepareSpecManifest,
  reportedSpecs,
  unrunManifest,
  writeSpecManifest,
} from './spec-manifest-report.js';
import { VerificationBaseline } from './verification-environment.js';
import { verificationProcess } from './verification-process.js';
import { sandboxReport } from './verification-sandbox.js';
import { snapshotWorktree, undoWorktreeWrites } from './worktree-write-guard.js';

const OUTPUT_TAIL_CHARS = 2000;
const CLEANUP_TIMEOUT_MS = 60_000;

interface PackageJson {
  scripts?: Record<string, string>;
}

// The lockfile digest a passed install leaves in `node_modules` (gitignored with it).
export const INSTALL_STAMP = '.rogo-install-lockfile';

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch (error) {
    // Absent is the answer; anything else (a permission error) reads as absent too, as it always
    // has, but says so.
    if (!isAbsence(error, ['ENOENT', 'ENOTDIR']))
      getLogger().warn({ err: error, path: p }, 'verification.path.unreadable');
    return false;
  }
}

// A `package.json` that is there but cannot be read or parsed (run-logging 7.1): the run refuses
// with it, never reads it as `{}` — no scripts would run and zero checks would approve.
class PackageJsonUnreadableError extends Error {
  constructor(cause: unknown) {
    super(`package.json could not be read: ${errorMessage(cause)}`, { cause });
    this.name = 'PackageJsonUnreadableError';
  }
}

async function detectPackageManager(worktreePath: string): Promise<PackageManager> {
  if (await exists(path.join(worktreePath, 'pnpm-lock.yaml'))) return 'pnpm';
  if (await exists(path.join(worktreePath, 'yarn.lock'))) return 'yarn';
  return 'npm';
}

export interface ManagedVerificationOptions {
  leases: IVerificationRunLease;
  requiredKeyGaps: (changeRequestId: string) => Promise<{ missing: string[]; empty: string[] }>;
  // The one owner of the browsers every check of a run drives (_plans/browser-provisioner-service.md).
  browsers: IBrowserProvisioner;
  stateRoot: string;
  stack: string;
  clientHost?: string;
}

interface CommandRun {
  cwd: string;
  // The limits the caller handed; each command's is `commandTimeoutMs` of them.
  limits: VerificationLimits;
  // Set inside a required script's run: every command there shares the script's own budget.
  timeoutMs?: number;
  env: NodeJS.ProcessEnv;
  // The browser provisioner's env, kept apart so a run that rebuilds `env` (a required script's)
  // still carries it.
  browserEnv?: Record<string, string>;
  secrets: string[];
  baseline?: VerificationBaseline | null;
  baseCommit?: string | null;
  signal?: AbortSignal;
}

export class ChildProcessVerificationRunner implements IVerificationRunner {
  constructor(
    private readonly resolveRepoEnv?: RepoEnvResolver,
    private readonly managed?: ManagedVerificationOptions,
    private readonly resolveBaseCommit?: (changeRequestId: string) => Promise<string | null>,
    private readonly resolveRepositoryEnv?: RepoEnvResolver,
  ) {}

  private async repoEnvOf(
    changeRequestId: string | undefined,
    repositoryId: string | undefined,
  ): Promise<RepoEnvSource | null> {
    if (changeRequestId !== undefined)
      return (await this.resolveRepoEnv?.(changeRequestId)) ?? null;
    if (repositoryId !== undefined)
      return (await this.resolveRepositoryEnv?.(repositoryId)) ?? null;
    return null;
  }

  async verify(worktreePath: string, options?: VerifyOptions): Promise<VerificationResult> {
    options?.signal?.throwIfAborted();
    const required = options?.requiredScripts ?? [];
    const pkgPath = path.join(worktreePath, 'package.json');
    if (!(await exists(pkgPath))) {
      return required.length === 0
        ? { packageManager: null, checks: [], skipped: 'no package.json' }
        : {
            packageManager: null,
            checks: required.map((script) =>
              notRunCheck(
                script.name,
                script.command,
                'required verification cannot run: no package.json',
              ),
            ),
          };
    }
    const pm = await detectPackageManager(worktreePath);
    const source = await this.repoEnvOf(options?.changeRequestId, options?.repositoryId);
    const run: CommandRun = {
      cwd: worktreePath,
      limits: options?.limits ?? verificationLimitsOf(),
      ...(await prepareRepoEnv(worktreePath, source)),
      ...(options?.signal !== undefined && { signal: options.signal }),
    };
    const crId = options?.changeRequestId;
    const baseCommit =
      options?.baseCommit ??
      (crId === undefined || this.resolveBaseCommit === undefined
        ? null
        : await this.resolveBaseCommit(crId).catch((error: unknown) => {
            // Not "absent" — that resolves null. A failed read loses the baseline, so say so.
            crLogger(crId).warn({ err: error }, 'verification.base_commit_unreadable');
            return null;
          }));
    run.baseCommit = baseCommit;
    run.baseline = await VerificationBaseline.read(worktreePath, baseCommit, run.env);
    const guard =
      options?.undoWrites === true
        ? await snapshotWorktree(run, options.keepWritesUnder ?? [])
        : null;
    if (options?.undoWrites === true && guard === null) {
      getLogger().warn({ worktreePath }, 'verification.write_guard_unavailable');
    }
    let result: VerificationResult;
    let writes: VerificationResult['writes'];
    try {
      result = await this.runChecks(worktreePath, pm, options, run);
    } finally {
      // A cancelled document check still restores the doer's existing work.
      if (guard !== null) writes = await undoWorktreeWrites(run, guard);
    }
    return writes !== undefined && writes.length > 0 ? { ...result, writes } : result;
  }

  // What the worktree's sandbox has for checks (model-step-tools 6.4): read, nothing run.
  async environment(worktreePath: string): Promise<VerificationEnvironmentReport> {
    const report = await sandboxReport(worktreePath, {
      managedVerification: this.managed !== undefined,
    });
    const browsers = this.managed?.browsers;
    return browsers === undefined
      ? report
      : { ...report, browser: await browsers.readiness(worktreePath) };
  }

  // The runner's parts of a check fingerprint (`check-fingerprint.ts`): what `verify` with these
  // options would run and with what — read, never run. The quick commands are the resolved ones
  // less the excluded and the required (those run on a managed lease, never from a kept result).
  async fingerprintInputs(
    worktreePath: string,
    options: VerifyOptions & FingerprintOptions,
  ): Promise<RunnerFingerprintInputs | null> {
    if (!(await exists(path.join(worktreePath, 'package.json')))) return null;
    const pm = await detectPackageManager(worktreePath);
    let resolved: ResolvedCommand[];
    try {
      const commands = await this.resolveCommands(worktreePath, pm, options);
      resolved = commands.commands;
    } catch (error) {
      // No fingerprint: the run itself refuses on it, with the cause (`runChecks`).
      if (error instanceof PackageJsonUnreadableError) return null;
      throw error;
    }
    const left = new Set(
      [
        ...(options.excludeCommands ?? []),
        ...(options.requiredScripts ?? []).map((script) => script.command),
      ].map((command) => commandKey(command)),
    );
    const quickCommands = resolved
      .map((command) => [command.file, ...command.args].join(' '))
      .filter((command) => !left.has(commandKey(command)));
    return {
      packageManager: pm,
      quickCommands,
      install: options.install !== false,
      env: await this.envDigest(options.changeRequestId, options.repositoryId),
      declared: await declaredInputsDigest(worktreePath, options.declaredInputs ?? []),
      worktree: await worktreeIdentity(worktreePath),
    };
  }

  // The env file a run would use, as a digest: where it comes from and lands, what is masked, and
  // its bytes (or that there is none, or that it cannot be read).
  private async envDigest(
    changeRequestId: string | undefined,
    repositoryId?: string,
  ): Promise<string> {
    const source = await this.repoEnvOf(changeRequestId, repositoryId);
    if (source === null) return 'none';
    const file = await readRepoEnvFile(source.file);
    return sha256(
      JSON.stringify([
        source.file,
        source.envPath,
        source.envPathRefused ?? null,
        source.maskKeys,
        file.state,
        file.raw,
      ]),
    );
  }

  private async runChecks(
    worktreePath: string,
    pm: PackageManager,
    options: VerifyOptions | undefined,
    run: CommandRun,
  ): Promise<VerificationResult> {
    const checks: VerificationCheck[] = [];
    // Resolved before the install: the commands come from package.json alone, and one that cannot
    // be read refuses the run before anything runs.
    const resolved = await this.resolveOrRefuse(worktreePath, pm, options);
    if ('refused' in resolved) return resolved.refused;
    const installed =
      options?.install === false ? null : await this.installIfNeeded(worktreePath, pm, run);
    if (installed !== null) checks.push(installed);
    if (installed?.ok === false) return { packageManager: pm, checks };
    const required = options?.requiredScripts ?? [];
    const browser = await this.prepareBrowser(
      { ...run, timeoutMs: browserInstallBudget(required, run.limits) },
      run,
    );
    if (browser !== null) return { packageManager: pm, checks: [...checks, browser] };
    const managed = new Map(required.map((script) => [commandKey(script.command), script]));
    const excluded = new Set(
      (options?.excludeCommands ?? []).map((command) => commandKey(command)),
    );
    const ran = new Set<string>();
    for (const command of resolved.commands.filter(
      (entry) => !excluded.has(commandKey([entry.file, ...entry.args].join(' '))),
    )) {
      const key = commandKey([command.file, ...command.args].join(' '));
      const script = managed.get(key);
      if (script !== undefined) {
        checks.push(...(await this.runRequired(script, options, run, pm)));
        ran.add(key);
      } else if (command.notRun === undefined) {
        checks.push(await this.runOne(command.name, command.file, command.args, run));
      } else {
        checks.push(
          notRunCheck(command.name, [command.file, ...command.args].join(' '), command.notRun),
        );
      }
    }
    for (const [key, script] of managed) {
      if (!ran.has(key)) checks.push(...(await this.runRequired(script, options, run, pm)));
    }
    return {
      packageManager: pm,
      checks: boundBrowserReports(checks),
      ...noChecksSkip(resolved, required, options?.excludeCommands ?? []),
    };
  }

  // The commands to run, or the run's refusal when package.json cannot be read (run-logging 7.1).
  private async resolveOrRefuse(
    worktreePath: string,
    pm: PackageManager,
    options: VerifyOptions | undefined,
  ): Promise<ResolvedCommands | { refused: VerificationResult }> {
    try {
      return await this.resolveCommands(worktreePath, pm, options);
    } catch (error) {
      if (!(error instanceof PackageJsonUnreadableError)) throw error;
      getLogger().warn({ err: error }, 'verification.package_json.unreadable');
      return {
        refused: {
          packageManager: pm,
          checks: [
            {
              ...notRunCheck('package.json', 'read package.json', error.message),
              environmentFailure: error.message,
            },
          ],
        },
      };
    }
  }

  // Installs when `node_modules` is missing, or when the lockfile is not the one its last install
  // used (prod CR-3: a base that bumped a package ran its tests on the old one). The lockfile's
  // digest is stamped into `node_modules` after a passed install; no stamp counts as changed.
  private async installIfNeeded(
    worktreePath: string,
    pm: PackageManager,
    run: CommandRun,
  ): Promise<VerificationCheck | null> {
    const lockfile = path.join(worktreePath, verificationLockfile(pm));
    if (!(await exists(lockfile))) return null;
    const digest = sha256(await readFile(lockfile));
    const stamp = path.join(worktreePath, 'node_modules', INSTALL_STAMP);
    const stamped = await readFile(stamp, 'utf8').catch((error: unknown) => {
      // No stamp (never installed by Rogo, or no node_modules): installs.
      if (isAbsence(error, ['ENOENT', 'ENOTDIR'])) return null;
      throw error;
    });
    if (stamped?.trim() === digest) return null;
    const installed = await this.runOne('install', pm, verificationInstallArgs(pm), run);
    if (installed.ok)
      await writeFile(stamp, `${digest}\n`).catch((error: unknown) => {
        // No stamp only costs the next run an install.
        getLogger().warn({ err: error, worktreePath }, 'verification.install_stamp_unwritten');
      });
    return installed;
  }

  private async runRequired(
    script: RequiredVerificationScript,
    options: VerifyOptions | undefined,
    base: CommandRun,
    pm: PackageManager,
  ): Promise<VerificationCheck[]> {
    const managed = this.managed;
    const owner = options?.runOwner;
    if (managed === undefined || owner === undefined)
      return [
        unavailable(script, 'managed browser verification is not configured for this attempt'),
      ];
    base.signal?.throwIfAborted();
    const manifest = await prepareSpecManifest(base.cwd, options?.specManifest ?? []);
    if (manifest.invalid.length > 0 || manifest.missing.length > 0) {
      getLogger().warn(
        { script: script.name, invalid: manifest.invalid, missing: manifest.missing },
        'verification.manifest.refused',
      );
      return [refusedManifest(script, manifest)];
    }
    let lease: VerificationRunLease;
    try {
      lease = await managed.leases.acquire(owner, base.signal);
    } catch (error) {
      base.signal?.throwIfAborted();
      getLogger().warn({ err: error, script: script.name }, 'verification.lease.unavailable');
      return [unavailable(script, errorMessage(error, 'verification lease unavailable'))];
    }
    let state: string | undefined;
    let result: VerificationCheck[] = [];
    try {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(lease.runId))
        throw new Error('invalid verification run id');
      state = await createRunState(managed.stateRoot, base.cwd, lease.runId);
      getLogger().info(
        {
          script: script.name,
          runId: lease.runId,
          portBase: lease.portBase,
          specManifest: manifest.files.length,
        },
        'verification.required.started',
      );
      result = await this.executeRequired(script, options, base, pm, lease, state, manifest);
      getLogger().info(
        {
          script: script.name,
          runId: lease.runId,
          ok: result.every((check) => check.ok),
          checks: result.map((check) => ({
            name: check.name,
            ok: check.ok,
            exitCode: check.exitCode,
            ...(check.environmentFailure !== undefined && {
              environmentFailure: check.environmentFailure,
            }),
          })),
          ...specManifestCounts(result),
          browserReport: result.find((check) => check.browserReport !== undefined)?.browserReport
            ?.status,
        },
        'verification.required.finished',
      );
    } catch (error) {
      if (base.signal?.aborted) throw base.signal.reason;
      getLogger().warn(
        { err: error, script: script.name, runId: lease.runId },
        'verification.required.failed',
      );
      result = [unavailable(script, errorMessage(error, 'managed verification could not start'))];
    } finally {
      // Cleanup never inherits the attempt's cancelled signal.
      if (!(await cleanupRequired(managed, lease)) && !base.signal?.aborted) {
        result = [retainedEvidence(script, result)];
      }
    }
    base.signal?.throwIfAborted();
    return result;
  }

  private async executeRequired(
    script: RequiredVerificationScript,
    options: VerifyOptions | undefined,
    base: CommandRun,
    pm: PackageManager,
    lease: VerificationRunLease,
    state: string,
    manifest: PreparedSpecManifest,
  ): Promise<VerificationCheck[]> {
    const managed = this.managed;
    if (managed === undefined) throw new Error('managed verification is not configured');
    const owner = lease;
    const source =
      this.resolveRepoEnv === undefined ? null : await this.resolveRepoEnv(owner.changeRequestId);
    if (source?.envPath === null)
      return [unavailable(script, 'the configured checks envPath is invalid')];
    const envFile = source === null ? null : await readRepoEnvFile(source.file);
    if (envFile?.state === 'unreadable')
      return [unavailable(script, 'the repository checks env file is unreadable')];
    if (source !== null) await placeRepoEnv(base.cwd, source, envFile?.raw ?? null);
    const fresh = repositoryCommandEnv(envFile?.vars ?? {}, source?.maskKeys ?? [], base.env);
    const checksFile = path.join(state, 'checks.env');
    await writeFile(checksFile, envFile?.raw ?? '', { mode: 0o600 });
    await chmod(checksFile, 0o600);
    // Server-owned: the script reads which extra specs to run from here, never
    // from the governed tree. No manifest file at all when there is nothing in it.
    const specsFile =
      manifest.files.length === 0 ? null : await writeSpecManifest(state, manifest.files);
    const run: CommandRun = {
      ...base,
      timeoutMs: script.timeoutMs ?? base.limits.requiredScriptMs,
      secrets: [...new Set([...base.secrets, ...fresh.secrets])],
      env: {
        ...fresh.env,
        ROGO_E2E_PROJECT: lease.project,
        ROGO_E2E_PORT_BASE: String(lease.portBase),
        ROGO_E2E_STATE_DIR: state,
        ROGO_E2E_CLIENT_HOST: managed.clientHost ?? 'host.docker.internal',
        ROGO_E2E_MANAGED: '1',
        ROGO_E2E_CHECKS_ENV_FILE: checksFile,
        ...(specsFile !== null && { ROGO_E2E_SPECS_FILE: specsFile }),
        ROGO_E2E_ENV_PATH: source?.envPath ?? '.env',
        ROGO_E2E_RUN_ID: lease.runId,
        ROGO_E2E_REPOSITORY_ID: owner.repositoryId,
        ROGO_E2E_CR_ID: owner.changeRequestId,
        ROGO_E2E_ACTIVITY_RECORD_ID: owner.activityRecordId,
        ROGO_E2E_STACK: managed.stack,
        ...base.browserEnv,
      },
    };
    if (script.install === true && options?.install === false) {
      const failed = await this.installForScript(base.cwd, pm, run);
      if (failed !== null) return [failed];
    }
    const deadline = Date.now() + (run.timeoutMs ?? base.limits.requiredScriptMs);
    const readiness = await managed.browsers.readiness(base.cwd);
    if (readiness.state === 'not_needed')
      return [
        unavailable(
          script,
          'the worktree Playwright CLI is unavailable; install its declared dependencies',
        ),
      ];
    const [file, ...args] = script.command.split(/\s+/).filter(Boolean);
    const gaps = await managed.requiredKeyGaps(owner.changeRequestId);
    return this.runBrowserScript({
      command: { name: script.name, file: file ?? pm, args },
      run: { ...run, timeoutMs: Math.max(1, deadline - Date.now()) },
      lease,
      state,
      gaps: [...gaps.missing, ...gaps.empty],
      manifest,
    });
  }

  // A required script's own install, then the browser again: that install may be what brought the
  // worktree's Playwright. The failed check, or null.
  private async installForScript(
    cwd: string,
    pm: PackageManager,
    run: CommandRun,
  ): Promise<VerificationCheck | null> {
    const installed = await this.installIfNeeded(cwd, pm, run);
    if (installed === null) return null;
    if (!installed.ok) return installed;
    return await this.prepareBrowser(run);
  }

  // Every command of a run sees the same Playwright browsers, not only browser-smoke: the web
  // unit suite's browser project (`pnpm run test`) launches Chromium too (prod CR-23). The
  // provisioner names the root and, only when the worktree's revision is missing there, the
  // worktree Playwright's own install, run here like every other command. Sets the env on the run;
  // null unless that install failed, which is an environment failure.
  // `install` is the run the install itself runs as (its budget); `into` the run whose env every
  // later command reads (the same run unless the caller set the install's own budget).
  private async prepareBrowser(
    run: CommandRun,
    into: CommandRun = run,
  ): Promise<VerificationCheck | null> {
    const browsers = this.managed?.browsers;
    if (browsers === undefined) return null;
    const prepared = await browsers.prepare(run.cwd);
    for (const target of new Set([run, into])) {
      target.browserEnv = prepared.env;
      target.env = { ...target.env, ...prepared.env };
    }
    if (prepared.install === null) return null;
    const root = prepared.env['PLAYWRIGHT_BROWSERS_PATH'];
    if (root !== undefined) await mkdir(root, { recursive: true });
    const installed = await this.runOne(
      'browser-install',
      prepared.install.file,
      prepared.install.args,
      run,
    );
    if (installed.ok) return null;
    return {
      ...installed,
      environmentFailure:
        "the worktree Playwright Chromium installation failed before the repository's checks could run",
    };
  }

  private async runBrowserScript(input: {
    command: ResolvedCommand;
    run: CommandRun;
    lease: VerificationRunLease;
    state: string;
    gaps: string[];
    manifest: PreparedSpecManifest;
  }): Promise<VerificationCheck[]> {
    const { command, run, lease, state, gaps, manifest } = input;
    const report = await prepareBrowserReport(state, run.cwd, lease.runId, run.baseCommit ?? null, {
      ...run,
      timeoutMs: run.timeoutMs ?? run.limits.requiredScriptMs,
    });
    report.startedAt = Date.now();
    const commandRun: CommandRun = {
      ...run,
      env: {
        ...run.env,
        ROGO_REPORT_DIR: report.directory,
        PLAYWRIGHT_JSON_OUTPUT_FILE: report.file,
      },
    };
    try {
      const checked = await this.runOne(command.name, command.file, command.args, commandRun, gaps);
      const browserReport = await readBrowserReport(report, run.secrets);
      if (manifest.files.length === 0) return [{ ...checked, browserReport }];
      // 5.6: the runner, not the script, proves every manifest file ran — from
      // the reports this run wrote into its owned directory.
      const specManifest = accountForManifest(
        manifest,
        await reportedSpecs(report.directory, run.cwd),
      );
      const accounted = specManifestPassed(specManifest);
      return [
        {
          ...checked,
          ok: checked.ok && accounted,
          ...(!accounted && {
            outputTail: `${checked.outputTail}\n\n${formatSpecManifest(specManifest)}`,
          }),
          browserReport,
          specManifest,
        },
      ];
    } catch (error) {
      // Retain completed/partial JSON before lease cleanup, preserving cancellation identity.
      const browserReport = await readBrowserReport(report, run.secrets);
      if (error instanceof Error) {
        try {
          Object.defineProperty(error, 'browserReport', {
            value: browserReport,
            enumerable: true,
            configurable: true,
          });
        } catch (defineError) {
          // A frozen cancellation reason still keeps its original identity.
          getLogger().debug({ err: defineError }, 'verification.browser_report.not_attached');
        }
      }
      throw error;
    }
  }

  private async resolveCommands(
    worktreePath: string,
    pm: PackageManager,
    options: VerifyOptions | undefined,
  ): Promise<ResolvedCommands> {
    const scripts =
      (options?.commands?.length ?? 0) > 0 ? {} : await this.readPackageScripts(worktreePath);
    return resolveVerificationCommands(pm, options, scripts);
  }

  // The scripts of a package.json the caller found there. One that cannot be read, is not JSON, is
  // not an object or whose `scripts` is not an object throws `PackageJsonUnreadableError`.
  private async readPackageScripts(worktreePath: string): Promise<Record<string, string>> {
    let pkg: unknown;
    try {
      pkg = JSON.parse(await readFile(path.join(worktreePath, 'package.json'), 'utf8'));
    } catch (error) {
      throw new PackageJsonUnreadableError(error);
    }
    if (pkg === null || typeof pkg !== 'object' || Array.isArray(pkg))
      throw new PackageJsonUnreadableError(new Error('package.json is not a JSON object'));
    const scripts: unknown = (pkg as Record<string, unknown>)['scripts'];
    if (scripts === undefined) return {};
    if (scripts === null || typeof scripts !== 'object' || Array.isArray(scripts))
      throw new PackageJsonUnreadableError(new Error('package.json "scripts" is not an object'));
    return scripts as NonNullable<PackageJson['scripts']>;
  }

  private async runOne(
    name: string,
    file: string,
    args: string[],
    run: CommandRun,
    trustedKeys?: string[],
  ): Promise<VerificationCheck> {
    const startedAt = Date.now();
    const limitMs = run.timeoutMs ?? commandTimeoutMs({ name, file, args }, run.limits);
    // Before each check, so a running system step shows which check it is on
    // (_plans/cr-assist-tool-limits.md, 3.1): `cr_transcript` and `cr_logs { activityRecordId }`
    // read it. The run's frame adds `activityRecordId` (and the CR's id) to the line.
    getLogger().info(
      { name, command: masked([file, ...args].join(' '), run.secrets), limitMs },
      'verification.command.started',
    );
    const result = await verificationProcess(file, args, { ...run, timeoutMs: limitMs });
    const durationMs = Date.now() - startedAt;
    const output = masked(`${result.stdout}${result.stderr}`, run.secrets);
    let environment =
      result.exitCode === 0 || trustedKeys === undefined
        ? null
        : bootEnvironmentFailure(output, trustedKeys);
    let structural = null;
    if (result.exitCode !== 0 && !result.timedOut && environment === null)
      structural =
        result.spawnError?.code === 'ENOENT'
          ? run.baseline?.missingExecutable({ file, args })
          : await run.baseline?.workspaceFailure({ file, args }, result.stderr);
    environment ??= structural?.reason ?? null;
    const command = [file, ...args].join(' ');
    // A failed check is the change's outcome, not ours: info, with what it printed as evidence.
    getLogger().info(
      {
        name,
        command: masked(command, run.secrets),
        exitCode: result.exitCode,
        durationMs,
        limitMs,
        ...(result.timedOut && { timedOut: true }),
        ...(result.spawnError !== undefined && { spawnErrorCode: result.spawnError.code }),
        ...(environment !== null && { environmentFailure: environment }),
        ...(result.exitCode !== 0 && {
          evidence: failureEvidence(tail(output, OUTPUT_TAIL_CHARS)),
        }),
      },
      'verification.command',
    );
    // A command that used more than half of its limit — a slow box shows up long before the limit
    // stops a check (_plans/early-lint-and-lint-limits.md, Decided).
    if (!result.timedOut && durationMs > limitMs / 2)
      getLogger().warn(
        { name, command: masked(command, run.secrets), durationMs, limitMs },
        'verification.command.slow',
      );
    return {
      name,
      command,
      exitCode: result.exitCode,
      ok: result.exitCode === 0,
      outputTail: tail(output, OUTPUT_TAIL_CHARS),
      ...failingTestsOfRun(result.exitCode, output),
      ...(environment !== null && { environmentFailure: environment }),
      ...(structural == null ? {} : { environmentEvidence: structural.evidence }),
      ...(result.spawnError === undefined
        ? {}
        : {
            spawnError: {
              code: result.spawnError.code,
              message: masked(result.spawnError.message, run.secrets),
            },
          }),
      ...(result.timedOut && { timedOut: true }),
    };
  }
}

// The declared ignored inputs (`settings.verification.fingerprintInputs`): every path the globs
// match under the worktree, with its content (a link: its target). '' when none are declared.
async function declaredInputsDigest(
  worktreePath: string,
  globs: readonly string[],
): Promise<string> {
  if (globs.length === 0) return '';
  const paths = new Set<string>();
  for (const pattern of globs) {
    for await (const rel of glob(pattern, { cwd: worktreePath })) paths.add(rel);
  }
  // One line per file, `<path>\0<sha256 of its content>\n` — the bytes the running hash was fed.
  const lines: string[] = [];
  for (const rel of [...paths].toSorted((a, b) => a.localeCompare(b))) {
    const file = path.join(worktreePath, rel);
    const info = await lstat(file).catch((error: unknown) => {
      // Matched by the glob a moment ago: gone or unreadable now, it leaves the digest.
      getLogger().debug({ err: error, file: rel }, 'verification.fingerprint.input_unreadable');
      return null;
    });
    if (info === null || info.isDirectory()) continue;
    const content = info.isSymbolicLink() ? await readlink(file) : await readFile(file);
    lines.push(`${rel}\0${sha256(content)}\n`);
  }
  return sha256(lines.join(''));
}

async function worktreeIdentity(worktreePath: string): Promise<string> {
  const marker = path.join(worktreePath, '.git');
  const info = await lstat(marker, { bigint: true }).catch(absentOn);
  if (info === undefined) return 'none';
  if (info.isFile()) return [info.dev, info.mtimeNs, sha256(await readFile(marker))].join(':');
  return [info.dev, info.ino, info.birthtimeNs].join(':');
}

// A check with nothing to run: not a pass, and not a failure of the code.
// A failed command's failing tests, read from its whole output with escapes stripped — before the
// output is cut to its tail (base-verification-runs-the-developer-gate-checks 2.1). None for a pass.
function failingTestsOfRun(
  exitCode: number,
  output: string,
): Pick<VerificationCheck, 'failingTests'> {
  if (exitCode === 0) return {};
  const failingTests = failingTestsOf(plainOutput(output));
  return failingTests.length === 0 ? {} : { failingTests };
}

function notRunCheck(name: string, command: string, reason: string): VerificationCheck {
  return { name, command, exitCode: -1, ok: false, outputTail: reason, notRun: reason };
}

// A lease whose cleanup failed is unavailable, keeping the evidence its run produced.
function retainedEvidence(
  script: RequiredVerificationScript,
  result: VerificationCheck[],
): VerificationCheck {
  const browserReport = result.find((check) => check.browserReport !== undefined)?.browserReport;
  const specManifest = result.find((check) => check.specManifest !== undefined)?.specManifest;
  return {
    ...unavailable(
      script,
      'owned verification resources could not be cleaned up; their lease is retained',
    ),
    ...(browserReport === undefined ? {} : { browserReport }),
    ...(specManifest === undefined ? {} : { specManifest }),
  };
}

// A manifest file the runner refuses before any lease: the check fails, as the
// change's failure (never an environment park), naming each file.
function refusedManifest(
  script: RequiredVerificationScript,
  manifest: PreparedSpecManifest,
): VerificationCheck {
  const specManifest = unrunManifest(manifest);
  return {
    name: script.name,
    command: script.command,
    exitCode: -1,
    ok: false,
    outputTail: `not run: the spec manifest names files the delivered tree cannot run\n\n${formatSpecManifest(specManifest)}`,
    specManifest,
  };
}

// A package.json with none of lint / typecheck / test, and nothing required: still a pass, as it
// always was — but by a named skip, never by zero checks (run-logging 7.1).
function noChecksSkip(
  resolved: ResolvedCommands,
  required: readonly RequiredVerificationScript[],
  excluded: readonly string[],
): { skipped?: string } {
  const reason = verificationSkipReason(resolved, required, excluded);
  return reason === undefined ? {} : { skipped: reason };
}

// How the run's spec manifest came out, for the run's finished line.
function specManifestCounts(checks: readonly VerificationCheck[]): Record<string, number> {
  const entries = checks.flatMap((check) => check.specManifest ?? []);
  if (entries.length === 0) return {};
  const count = (status: string): number =>
    entries.filter((entry) => entry.status === status).length;
  return {
    specsPassed: count('passed'),
    specsFailed: count('failed'),
    specsNotRun: count('not_run'),
  };
}

// The browser install keeps the budget it had when only browser-smoke installed: the required
// scripts' (their longest), never a plain command's.
function browserInstallBudget(
  required: readonly RequiredVerificationScript[],
  limits: VerificationLimits,
): number {
  if (required.length === 0) return limits.requiredScriptMs;
  return Math.max(...required.map((script) => script.timeoutMs ?? limits.requiredScriptMs));
}

function unavailable(script: RequiredVerificationScript, reason: string): VerificationCheck {
  return { ...notRunCheck(script.name, script.command, reason), environmentFailure: reason };
}
function bootEnvironmentFailure(output: string, keys: string[]): string | null {
  if (
    !output.includes('ROGO_E2E_BOOT_FAILED') ||
    !/(?:^|[\s|])Invalid environment configuration:?\s*$/m.test(output)
  )
    return null;
  const named = [...new Set(keys)].filter(
    (key) =>
      /^[A-Za-z_]\w*$/.test(key) &&
      output
        .split('\n')
        .some(
          (line) =>
            [...line.matchAll(/(?:^|[\s|])([A-Za-z_]\w*):/g)].some((match) => match[1] === key) &&
            /Invalid|Required|expected|Too small/i.test(line),
        ),
  );
  return named.length === 0
    ? null
    : `browser verification could not boot: required checks keys missing or empty: ${named.join(', ')}`;
}
async function createRunState(stateRoot: string, worktree: string, runId: string): Promise<string> {
  await mkdir(stateRoot, { recursive: true, mode: 0o700 });
  const [root, checkout] = await Promise.all([realpath(stateRoot), realpath(worktree)]);
  if (root === checkout || root.startsWith(`${checkout}${path.sep}`))
    throw new Error('verification state must be outside the governed worktree');
  const state = path.join(root, runId);
  // An existing path (including a symlink) is not this new lease's to overwrite.
  await mkdir(state, { mode: 0o700 });
  return state;
}

async function cleanupRequired(
  managed: ManagedVerificationOptions,
  lease: VerificationRunLease,
): Promise<boolean> {
  try {
    await boundedRelease(managed.leases.release(lease));
    return true;
  } catch (error) {
    getLogger().warn({ runId: lease.runId, err: error }, 'verification.cleanup_failed');
    return false;
  }
}

async function boundedRelease(release: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      release,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error('verification cleanup exceeded 60 seconds'));
        }, CLEANUP_TIMEOUT_MS);
        timer.unref();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
