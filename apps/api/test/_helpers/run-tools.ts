// The run tool table a spec's engine is handed (model-step-tools 1.1): the composition root's own
// entries (`src/infrastructure/run-tools.ts`), so a spec that runs a contract naming run tools
// mounts exactly what production mounts — and the run's reads of its work (Phase 4), which a spec
// that is not about them is handed as reads that refuse when called.

import { verificationLimitsOf } from '../../src/change-requests/core/domain/verification-policy.js';
import type { IVerificationRunner } from '../../src/change-requests/core/ports/VerificationRunner.port.js';
import type { RunReadsFactory } from '../../src/change-requests/core/scope/run-reads-port.js';
import type { CheckRequestSources } from '../../src/change-requests/core/verification/check-requests.js';
import {
  createRunChecks,
  type RunCheckFacts,
  type RunCheckLedger,
  runCheckLedger,
} from '../../src/change-requests/core/verification/check-runs.js';
import { runToolTable } from '../../src/infrastructure/run-tools.js';

const unread = (): never => {
  throw new Error('this spec reads no git: hand its engine `runReads` of its own');
};

/** Reads that refuse when called: the tools bind, and only a spec about them reads. */
export const UNREAD_RUN_READS: RunReadsFactory = (_input) => ({
  git: {
    changedFiles: unread,
    fileDiff: unread,
    fileAt: unread,
    history: unread,
    parentOf: unread,
    readWorking: unread,
  },
  resolveScope: unread,
  changes: unread,
  restoreFile: unread,
  editFiles: unread,
  crPart: unread,
  pinnedDocuments: unread,
  decisions: { relevant: unread, byId: unread, all: unread },
  specPatterns: unread,
  verificationFacts: unread,
  doneMeansFacts: unread,
  phaseSteps: unread,
  checks: {
    run: unread,
    status: unread,
    results: unread,
    format: unread,
    heldBy: () => null,
    environment: unread,
    baseChecks: unread,
  },
  experiments: { write: unread, reset: unread },
  siblings: { list: unread, read: unread },
  screens: () => Promise.resolve(null),
  phaseChanges: unread,
  phaseFileDiff: unread,
  seams: unread,
  requirementTrace: unread,
});

export function specRunTools(): {
  runTools: ReturnType<typeof runToolTable>;
  runReads: RunReadsFactory;
} {
  return { runTools: runToolTable(), runReads: UNREAD_RUN_READS };
}

/** Check sources with nothing configured: no settings, no files, the default spec patterns. */
export function stubCheckSources(over: Partial<CheckRequestSources> = {}): CheckRequestSources {
  return {
    settings: () => Promise.resolve({}),
    readWorking: () => Promise.resolve(null),
    pathKind: () => Promise.resolve(null),
    specPatterns: () => Promise.resolve(['**/*.spec.ts']),
    gateStages: () => Promise.resolve(null),
    limits: verificationLimitsOf(),
    ...over,
  };
}

/**
 * A run's check facts on `runner` (Phase 6): the real owner over the run's ledger, with no
 * fingerprint (so nothing is kept) unless a spec hands its own.
 */
export function checksOn(
  runner: Pick<IVerificationRunner, 'verify'>,
  run: { worktreePath: string; changeRequestId: string; activityRecordId: string },
  over: { undoWrites?: boolean; sources?: CheckRequestSources; ledger?: RunCheckLedger } = {},
): RunCheckFacts {
  const checks = createRunChecks({
    ledger: over.ledger ?? runCheckLedger(run.activityRecordId),
    runner,
    sources: over.sources ?? stubCheckSources(),
    worktreePath: run.worktreePath,
    changeRequestId: run.changeRequestId,
    undoWrites: over.undoWrites ?? true,
    fingerprint: () => Promise.resolve(null),
    kept: () => Promise.resolve(null),
    keep: () => Promise.resolve(false),
  });
  return { ...checks, environment: unread, baseChecks: unread };
}

/** Reads that refuse, but for the checks: run on `runner` (a spec about `run_check`'s mount). */
export function runReadsWithChecks(runner: Pick<IVerificationRunner, 'verify'>): RunReadsFactory {
  return (input) => ({
    ...UNREAD_RUN_READS(input),
    checks: checksOn(runner, input, { undoWrites: input.writesWorktree !== true }),
  });
}
