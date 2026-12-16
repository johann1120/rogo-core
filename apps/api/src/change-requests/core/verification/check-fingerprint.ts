// Capture once through existing ports. Verification and acceptance use the same identity owner.
//
// Repo checks run once per tree (developer-loop-speed-and-judge-convergence Phase 2): taking a
// worktree's check fingerprint, finding the run kept under it, and keeping a run that passed. The
// developer's completion workspace (`completion-workspace.ts`), `local_verification` (`verify.ts`)
// and a run's own full completion-profile check (`check-runs.ts`, model-step-tools 6.5) take the
// same fingerprint with the same quick-command options, so a run any one passed is found by the
// others — on the delivered tree, minus the paths the delivery itself wrote.
//
// Never what fails a run: a fingerprint that cannot be taken, a store that cannot be read or
// written, is logged and the commands run as they always did.

import { crLogger } from '../../../logger.js';
import { getGitService, type IGitService } from '../../../shared/core/ports/GitService.port.js';
import {
  type CheckFingerprintParts,
  checkFingerprintKey,
  deliveryArtifactPaths,
  type KeptChecks,
  keptChecksOf,
  readFingerprintInputs,
  verificationSettingsDigest,
} from '../domain/check-fingerprint.js';
import { findKeptChecksStore } from '../ports/KeptChecksStore.port.js';
import {
  getVerificationRunner,
  type IVerificationRunner,
  type VerificationResult,
  type VerifyOptions,
} from '../ports/VerificationRunner.port.js';

export interface FingerprintTarget {
  worktreePath: string;
  changeRequestId: string;
  crDocsDir?: string;
  settings: Record<string, unknown>;
}

export interface TakenFingerprint {
  key: string;
  quickCommands: string[];
  // Optional only for callers holding a historical receipt; current capture always supplies it.
  parts?: CheckFingerprintParts;
}

export async function captureCheckFingerprint(input: {
  target: FingerprintTarget;
  options: VerifyOptions;
  runner: IVerificationRunner;
  git: Pick<IGitService, 'snapshotWorkingTree'>;
  node: string;
  platform: string;
}): Promise<TakenFingerprint | null> {
  if (input.runner.fingerprintInputs === undefined) return null;
  const { target } = input;
  const inputs = await input.runner.fingerprintInputs(target.worktreePath, {
    ...input.options,
    changeRequestId: target.changeRequestId,
    declaredInputs: readFingerprintInputs(target.settings),
  });
  if (inputs === null) return null;
  const exclude =
    target.crDocsDir === undefined
      ? []
      : deliveryArtifactPaths(target.worktreePath, target.crDocsDir);
  const tree = await input.git.snapshotWorkingTree(target.worktreePath, { exclude });
  const parts: CheckFingerprintParts = {
    ...inputs,
    tree,
    settings: verificationSettingsDigest(target.settings),
    node: input.node,
    platform: input.platform,
  };
  return { key: checkFingerprintKey(parts), quickCommands: inputs.quickCommands, parts };
}

/** The worktree's check fingerprint for a run with these options; null when none can be taken. */
export async function takeCheckFingerprint(
  target: FingerprintTarget,
  options: VerifyOptions,
  runner: IVerificationRunner = getVerificationRunner(),
): Promise<TakenFingerprint | null> {
  if (runner.fingerprintInputs === undefined || findKeptChecksStore() === undefined) return null;
  try {
    return await captureCheckFingerprint({
      target,
      options,
      runner,
      git: getGitService(),
      node: process.version,
      platform: `${process.platform} ${process.arch}`,
    });
  } catch (error) {
    crLogger(target.changeRequestId).warn({ err: error }, 'verification.fingerprint_unavailable');
    return null;
  }
}

/** The run kept under this fingerprint; null when none is. */
export async function keptRunFor(
  changeRequestId: string,
  fingerprint: TakenFingerprint | null,
): Promise<KeptChecks | null> {
  const store = findKeptChecksStore();
  if (store === undefined || fingerprint === null) return null;
  try {
    const kept = await store.read(changeRequestId);
    return kept?.key === fingerprint.key ? kept : null;
  } catch (error) {
    crLogger(changeRequestId).warn({ err: error }, 'verification.kept_checks_unreadable');
    return null;
  }
}

/**
 * Keeps a run whose every quick command ran and passed (`keptChecksOf`), under the fingerprint
 * taken before it — and only when the run left the tree as it found it: `after`, taken once the
 * run ended, is the same.
 */
export async function keepCheckedRun(input: {
  changeRequestId: string;
  before: TakenFingerprint | null;
  after: TakenFingerprint | null;
  result: VerificationResult;
  startedAt: number;
}): Promise<boolean> {
  const { before } = input;
  const store = findKeptChecksStore();
  if (store === undefined || before === null || input.after?.key !== before.key) return false;
  const finished = Date.now();
  const kept = keptChecksOf({
    key: before.key,
    quickCommands: before.quickCommands,
    result: input.result,
    at: new Date(finished),
    seconds: Math.round((finished - input.startedAt) / 100) / 10,
  });
  if (kept === null) return false;
  try {
    await store.keep(input.changeRequestId, kept);
    return true;
  } catch (error) {
    crLogger(input.changeRequestId).warn({ err: error }, 'verification.kept_checks_unwritable');
    return false;
  }
}

/**
 * Keeps a run whose every quick command ran and passed (`keptChecksOf`), under the fingerprint
 * taken before it — and only when the run left the tree as it found it: taken again after the run,
 * the fingerprint is the same.
 */
export async function keepPassedRun(input: {
  target: FingerprintTarget;
  options: VerifyOptions;
  before: TakenFingerprint | null;
  result: VerificationResult;
  startedAt: number;
  runner?: IVerificationRunner;
}): Promise<void> {
  if (findKeptChecksStore() === undefined || input.before === null) return;
  // Nothing is kept from a run that did not pass: no second fingerprint is taken for it.
  if (
    keptChecksOf({
      key: input.before.key,
      quickCommands: input.before.quickCommands,
      result: input.result,
      at: new Date(),
      seconds: 0,
    }) === null
  )
    return;
  const after = await takeCheckFingerprint(input.target, input.options, input.runner);
  await keepCheckedRun({
    changeRequestId: input.target.changeRequestId,
    before: input.before,
    after,
    result: input.result,
    startedAt: input.startedAt,
  });
}
