// A change request's run's reads of its own work (model-step-tools Phase 4): its git reads, its
// scopes resolved to refs, what it changed, and its restore — built once per run from the
// registered ports and handed to the engine as a port (`createEngine({ ...runReadsPorts() })`), the
// engine reaching no registry. A fact the run lacks (no phase running, nothing reviewed yet) is a
// refusal from the tool that needs it, never a guess.

import { ToolCallRefusedError } from '../../../agent-execution/core/ports/session-tools.js';
import { parseDocumentsProfile } from '../../../governance/core/document-driven-governance/profile.js';
import { getDecisionMemory } from '../../../governance/core/ports/DecisionMemory.port.js';
import { getLogger } from '../../../logger.js';
import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { DEFAULT_SPEC_PATTERNS } from '../../../shared/core/domain/spec-patterns.js';
import type { ChangeRequest } from '../../../shared/core/domain/types.js';
import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import type { RunGitReads } from '../../../shared/core/ports/run-git.js';
import { developerLevel } from '../activities/developer/level.js';
import { PhaseStepsRefused, phaseStepsOf } from '../activities/developer/phase-steps.js';
import { submitCommandsOf } from '../activities/release-plan/done-means.js';
import { repositorySpecPatterns } from '../activities/repository-spec-patterns.js';
import { requirementTraceOf } from '../activities/requirement-proof.js';
import { type PartAllowance, readCrPart } from '../deliverables/cr-parts.js';
import { crDocumentsProfileRel } from '../deliverables/layout.js';
import { ReadRefusedError } from '../domain/read-refused.js';
import {
  readPackageScripts,
  readRequiredVerificationFacts,
} from '../domain/required-verification-facts.js';
import { verificationLimitsOf } from '../domain/verification-policy.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { getCrStore } from '../ports/CrStore.port.js';
import { crExperimentsOwner } from '../ports/ExperimentCheckouts.port.js';
import { getProducedDocumentRepository } from '../ports/ProducedDocumentRepository.port.js';
import { getVerificationRunner } from '../ports/VerificationRunner.port.js';
import { exportProvenanceOf } from '../review-protocol/export-provenance.js';
import { reviseOf } from '../review-protocol/revise-base.js';
import {
  type BaseChecksAnswer,
  baseChecksOf,
  checkEnvironmentOf,
} from '../verification/check-environment.js';
import {
  keepCheckedRun,
  keptRunFor,
  takeCheckFingerprint,
} from '../verification/check-fingerprint.js';
import { type CheckRequestSources, gateStagesOf } from '../verification/check-requests.js';
import {
  createRunChecks,
  findRunChecks,
  type RunCheckFacts,
  type RunChecks,
  runCheckLedger,
} from '../verification/check-runs.js';
import { verificationFactsOf } from '../verification/verification-facts.js';
import { changeBaseOf } from './change-tree-facts.js';
import { crChangesOf, runningPhaseStart, type ScopeFacts, scopeRangeOf } from './cr-changes.js';
import { type ExperimentRun, experimentRunOf, screensOf } from './experiment-run.js';
import { GATE_STAGES_FILE } from './gate-stages-file.js';
import { pathKindIn } from './path-kind.js';
import { changeFileOf, phaseChangesOf, seamsOf } from './phase-changes-read.js';
import { reviewFilesOf } from './review-repositories.js';
import type { RunReads, RunReadsFactory, RunReadsInput } from './run-reads-port.js';
import { siblingReadsOf } from './sibling-repositories.js';
import { type EditPolicy, editFiles, restoreFile } from './worktree-edits.js';

export type { RunReads, RunReadsFactory, RunReadsInput } from './run-reads-port.js';

/** `{ runReads }` for `createEngine({...})`. */
export function runReadsPorts(): { runReads: RunReadsFactory } {
  return { runReads: (input) => runReadsOf(input) };
}

// Read at first use: a run that never reads git needs no git service.
function git(): ReturnType<typeof getGitService> {
  return getGitService();
}

// The change request, read once at first use.
function crReaderOf(changeRequestId: string): () => Promise<ChangeRequest> {
  let cr: Promise<ChangeRequest> | null = null;
  return () => {
    cr ??= getChangeRequestService()
      .findById(changeRequestId)
      .then((found) => {
        if (found === null) throw new Error(`change request ${changeRequestId} not found`);
        return found;
      });
    return cr;
  };
}

// Its repository's settings, read at each ask.
function repositorySettingsOf(
  crOf: () => Promise<ChangeRequest>,
): () => Promise<Record<string, unknown>> {
  return async () => {
    const found = await crOf();
    const repo = await getRepositoryService().findById(found.repositoryId);
    return repo?.settings ?? {};
  };
}

function runReadsOf(input: RunReadsInput): RunReads {
  const crOf = crReaderOf(input.changeRequestId);
  const reads = crGitReads(crOf);
  const scopes: ScopeFacts = {
    base: async () => await changeBaseOf(await crOf(), git()),
    phaseStart: async () =>
      input.phaseId === null ? null : await runningPhaseStart(await crOf(), git()),
    reviewedTree: () => Promise.resolve(reviseOf(input.gateContext)?.baseTree ?? null),
    targetTip: async () => {
      const found = await crOf();
      return (
        (await git().headSha(found.repositoryId, `origin/${found.targetBranch}`)) ??
        (await git().headSha(found.repositoryId, found.targetBranch))
      );
    },
  };
  const provenance = async () => {
    const found = await crOf();
    return await exportProvenanceOf({
      changeRequestId: found.id,
      repositoryId: found.repositoryId,
    });
  };
  const settingsOf = repositorySettingsOf(crOf);
  const experiment = crExperimentRunOf(input, crOf, reads, settingsOf, () => scopes.base());
  const checks =
    experiment?.checks ?? runChecksOf(input, crOf, reads, settingsOf, () => scopes.base());
  const decisionScope = {
    changeRequestId: input.changeRequestId,
    worktreePath: input.worktreePath,
  };
  // What an edit through Rogo may write (4.3, 7.1): the phase's files, never Rogo's records, held
  // while a check runs on the tree, or Rogo checks it (6.2).
  const editPolicy = async (): Promise<EditPolicy> => ({
    worktreePath: input.worktreePath,
    permitted: permittedFilesOf(input.gateContext),
    provenance: await provenance(),
    heldBy: () => findRunChecks(input.activityRecordId)?.heldBy() ?? null,
  });
  return {
    git: reads,
    reviewFiles: (working) => reviewFilesOf(crOf, working),
    resolveScope: (scope) => scopeRangeOf(scope, scopes),
    changes: async (scope) =>
      await crChangesOf(scope, { git: reads, scopes, provenance: await provenance() }),
    crPart: async (part, id) =>
      await readCrPart({
        changeRequestId: input.changeRequestId,
        part,
        ...(id !== undefined && { id }),
        allowance: await allowanceOf(input),
      }),
    decisions: {
      relevant: (query) => getDecisionMemory().relevant(decisionScope, query),
      byId: (id) => getDecisionMemory().byId(decisionScope, id),
      all: async () => {
        const index = await getDecisionMemory().index(decisionScope);
        return index.decisions;
      },
    },
    specPatterns: async () =>
      (await repositorySpecPatterns(input.changeRequestId, 'run_reads.spec_patterns_unread')) ??
      DEFAULT_SPEC_PATTERNS,
    checks,
    siblings: siblingReadsOf(crOf),
    ...(experiment !== undefined && { experiments: experiment.workspace }),
    screens: async () =>
      experiment === undefined ? null : await screensOf(settingsOf, experiment.checks),
    doneMeansFacts: async () => {
      const settings = await settingsOf();
      return {
        required: await readRequiredVerificationFacts(settings, input.worktreePath),
        submitCommands: submitCommandsOf(settings, await readPackageScripts(input.worktreePath)),
      };
    },
    phaseSteps: async () => {
      try {
        return await phaseStepsOf({
          changeRequestId: input.changeRequestId,
          activityRecordId: input.activityRecordId,
          activityType: input.activityType,
          worktreePath: input.worktreePath,
          crDocsDir: input.crDocsDir ?? '',
          phaseId: input.phaseId,
          planPhaseId: input.planPhaseId ?? null,
        });
      } catch (error) {
        if (error instanceof PhaseStepsRefused) throw new ToolCallRefusedError(error.message);
        throw error;
      }
    },
    verificationFacts: () =>
      verificationFactsOf({
        settings: settingsOf,
        quickCommands: async (options) => {
          const runner = getVerificationRunner();
          const inputs = await runner.fingerprintInputs?.(input.worktreePath, {
            ...options,
            changeRequestId: input.changeRequestId,
          });
          return inputs == null
            ? null
            : { packageManager: inputs.packageManager, commands: inputs.quickCommands };
        },
        requiredFacts: (settings) => readRequiredVerificationFacts(settings, input.worktreePath),
      }),
    pinnedDocuments: async () => {
      const found = await crOf();
      // From Rogo's store: the CR folder is never in git (_plans/cr-lands-as-one-commit.md 1.3).
      const held = await getProducedDocumentRepository().latest(
        found.id,
        crDocumentsProfileRel(found.crNumber, found.slug),
      );
      const raw = held?.content;
      if (raw === undefined || raw === '') return null;
      try {
        return parseDocumentsProfile(raw);
      } catch (error) {
        // Read as not pinned: the run reads its own documents alone.
        getLogger().warn({ err: error }, 'run_reads.pinned_documents_unreadable');
        return null;
      }
    },
    restoreFile: async (path) => {
      const start = await scopes.phaseStart();
      if (start === null)
        throw new ToolCallRefusedError(
          'No phase is running: there is no phase start to restore from.',
        );
      return await restoreFile(path, await editPolicy(), start, (ref, rel) =>
        reads.fileAt(ref, rel),
      );
    },
    editFiles: async (edits) => await editFiles(edits, await editPolicy()),
    phaseChanges: () => phaseChangesOf(input.changeRequestId),
    phaseFileDiff: (phaseId, path) =>
      changeFileOf(input.changeRequestId, { phaseId, path }).catch((error: unknown) => {
        throw refusedRead(error);
      }),
    seams: async () => seamsOf(await phaseChangesOf(input.changeRequestId)),
    requirementTrace: () => {
      const aggregate = input.upstream?.reads.aggregate;
      if (aggregate === undefined)
        return Promise.reject(
          new ToolCallRefusedError(
            "This run aggregates no level's deliveries: there is no requirement trace to read.",
          ),
        );
      return Promise.resolve(requirementTraceOf(aggregate, developerLevel.id));
    },
  };
}

// A read the route would answer with a 4xx (`readRefused`, `readNotFound`): the tool's refusal,
// in its words; anything else is a fault and stays one.
function refusedRead(error: unknown): unknown {
  return error instanceof ReadRefusedError ? new ToolCallRefusedError(error.message) : error;
}

// The run's checks (Phase 6): the run-bound owner over the run's ledger (`check-runs.ts`), the
// request resolved against the run's own reads, the fingerprint taken and a passed full run kept
// as the completion workspace takes and keeps it. Built at first use: a run that runs no check
// opens nothing.
/**
 * A change request's work read by a run that is not one of its activities' (model-step-tools 9.1:
 * a merge resolution): its git reads, its scopes — no phase running, nothing reviewed — and what it
 * changed, Rogo's records apart. The same owners a step's run reads through (`crGitReads`,
 * `scopeRangeOf`, `crChangesOf`).
 */
export function crWorkReadsOf(
  crOf: () => Promise<ChangeRequest>,
  targetTip: () => Promise<string | null>,
): Pick<RunReads, 'git' | 'resolveScope' | 'changes'> {
  const reads = crGitReads(crOf);
  const scopes: ScopeFacts = {
    base: async () => await changeBaseOf(await crOf(), git()),
    phaseStart: () => Promise.resolve(null),
    reviewedTree: () => Promise.resolve(null),
    targetTip,
  };
  return {
    git: reads,
    resolveScope: (scope) => scopeRangeOf(scope, scopes),
    changes: async (scope) => {
      const found = await crOf();
      return await crChangesOf(scope, {
        git: reads,
        scopes,
        provenance: await exportProvenanceOf({
          changeRequestId: found.id,
          repositoryId: found.repositoryId,
        }),
      });
    },
  };
}

// What a run's checks read: the fields of its input the check owner needs.
type RunChecksInput = Pick<
  RunReadsInput,
  | 'changeRequestId'
  | 'activityRecordId'
  | 'worktreePath'
  | 'crDocsDir'
  | 'writesWorktree'
  | 'verificationLimits'
>;

/**
 * A change request's checks for a run that is not one of its activities' (model-step-tools 9.1: a
 * merge resolution's feature run): the same owner over a ledger keyed by `runId`, read-only
 * (`undoWrites`), with the sources a check is resolved against — what `check_resolution` resolves
 * its typecheck with.
 */
export function crRunChecksOf(input: {
  changeRequestId: string;
  runId: string;
  worktreePath: string;
  verificationLimits?: RunReadsInput['verificationLimits'];
}): { checks: RunCheckFacts; sources: CheckRequestSources } {
  const crOf = crReaderOf(input.changeRequestId);
  const settingsOf = repositorySettingsOf(crOf);
  const run: RunChecksInput = {
    changeRequestId: input.changeRequestId,
    activityRecordId: input.runId,
    worktreePath: input.worktreePath,
    writesWorktree: false,
    ...(input.verificationLimits !== undefined && { verificationLimits: input.verificationLimits }),
  };
  const reads = crGitReads(crOf);
  const base = async () => await changeBaseOf(await crOf(), git());
  return {
    checks: runChecksOf(run, crOf, reads, settingsOf, base),
    sources: checkSourcesOf(run, crOf, reads, settingsOf, base),
  };
}

// What a run's check is resolved against: its own reads, never the model's text.
function checkSourcesOf(
  input: RunChecksInput,
  crOf: () => Promise<ChangeRequest>,
  reads: RunGitReads,
  settingsOf: () => Promise<Record<string, unknown>>,
  base: () => Promise<string | null>,
): CheckRequestSources {
  const limits = input.verificationLimits ?? verificationLimitsOf();
  return {
    settings: settingsOf,
    readWorking: (rel) => reads.readWorking(rel),
    pathKind: (rel) => pathKindIn(input.worktreePath, rel),
    specPatterns: async () =>
      (await repositorySpecPatterns(input.changeRequestId, 'run_checks.spec_patterns_unread')) ??
      DEFAULT_SPEC_PATTERNS,
    // Read at the change request's base, never off the tree under change.
    gateStages: async () => {
      const at = await base();
      if (at === null) return null;
      const found = await crOf();
      return gateStagesOf(await git().readFileAtSha(found.repositoryId, at, GATE_STAGES_FILE));
    },
    limits,
  };
}

function runChecksOf(
  input: RunChecksInput,
  crOf: () => Promise<ChangeRequest>,
  reads: RunGitReads,
  settingsOf: () => Promise<Record<string, unknown>>,
  base: () => Promise<string | null>,
): RunCheckFacts {
  const sources = checkSourcesOf(input, crOf, reads, settingsOf, base);
  let owner: RunChecks | undefined;
  const checks = (): RunChecks => {
    owner ??= createRunChecks({
      ledger: runCheckLedger(input.activityRecordId),
      runner: getVerificationRunner(),
      sources,
      worktreePath: input.worktreePath,
      changeRequestId: input.changeRequestId,
      undoWrites: input.writesWorktree !== true,
      fingerprint: async (options) =>
        await takeCheckFingerprint(
          {
            worktreePath: input.worktreePath,
            changeRequestId: input.changeRequestId,
            ...(input.crDocsDir !== undefined && { crDocsDir: input.crDocsDir }),
            settings: await settingsOf(),
          },
          options,
        ),
      kept: (fingerprint) => keptRunFor(input.changeRequestId, fingerprint),
      keep: (run) => keepCheckedRun({ changeRequestId: input.changeRequestId, ...run }),
    });
    return owner;
  };
  return {
    run: (request, waitMs) => checks().run(request, waitMs),
    status: (id, waitMs) => checks().status(id, waitMs),
    results: (id) => checks().results(id),
    format: (files, waitMs) => checks().format(files, waitMs),
    heldBy: () => findRunChecks(input.activityRecordId)?.heldBy() ?? null,
    environment: async (callWaitMs) => {
      const runner = getVerificationRunner();
      return await checkEnvironmentOf({
        report:
          runner.environment === undefined
            ? undefined
            : () => runner.environment?.(input.worktreePath) ?? Promise.reject(new Error('none')),
        sources,
        callWaitMs,
      });
    },
    baseChecks: () => crBaseChecksOf(input, crOf),
  };
}

async function crBaseChecksOf(
  input: Pick<RunChecksInput, 'changeRequestId' | 'activityRecordId'>,
  crOf: () => Promise<ChangeRequest>,
): Promise<BaseChecksAnswer> {
  const found = await crOf();
  const read = await getCrStore().read(input.changeRequestId);
  const last = findRunChecks(input.activityRecordId)?.lastEnded();
  return baseChecksOf(
    read?.view.baseVerification,
    found.baseSha ?? null,
    last?.result === undefined ? undefined : { check: last.label, result: last.result },
  );
}

function crExperimentRunOf(
  input: RunReadsInput,
  crOf: () => Promise<ChangeRequest>,
  reads: RunGitReads,
  settingsOf: () => Promise<Record<string, unknown>>,
  base: () => Promise<string>,
): ExperimentRun | undefined {
  if (input.experiments === undefined) return undefined;
  const { specPatterns, gateStages, limits } = checkSourcesOf(input, crOf, reads, settingsOf, base);
  return experimentRunOf({
    runId: input.activityRecordId,
    changeRequestId: input.changeRequestId,
    place: {
      owner: crExperimentsOwner(input.changeRequestId),
      seat: input.experiments.seat,
      folder: 'repository',
    },
    pin: async () => {
      const { repositoryId } = await crOf();
      return { repositoryId, sha: await base() };
    },
    settings: settingsOf,
    specPatterns,
    gateStages,
    limits,
    log: input.experiments.log,
    baseChecks: () => crBaseChecksOf(input, crOf),
  });
}

/**
 * A change request's git reads by refs and paths (model-step-tools 4.1, 5.9): what a run's git
 * tools read, and the merge conflict chat's `file` and `commit_diff`. `crOf` names the change
 * request, read at first use.
 */
export function crGitReads(crOf: () => Promise<ChangeRequest>): RunGitReads {
  return {
    changedFiles: async (from, to) => {
      const found = await crOf();
      return await git().changedFiles(found.repositoryId, found.id, from, to);
    },
    fileDiff: async (from, to, path) => {
      const found = await crOf();
      return await git().fileDiff(found.repositoryId, found.id, from, to, path);
    },
    fileAt: async (ref, path) => {
      const found = await crOf();
      return await git().readFileAtSha(found.repositoryId, ref, path);
    },
    history: async (from, to, limit) => {
      const found = await crOf();
      return await git().logRange(found.repositoryId, from, to, limit);
    },
    parentOf: async (sha) => {
      const found = await crOf();
      return await git().commitParent(found.repositoryId, sha);
    },
    readWorking: async (path) => {
      const found = await crOf();
      return await git().readFile(found.repositoryId, found.id, path);
    },
  };
}

// The running phase's permitted files, as the developer's gate context holds them (`phaseFiles`);
// null when it names none.
function permittedFilesOf(gateContext: unknown): string[] | null {
  if (gateContext === null || typeof gateContext !== 'object') return null;
  const files: unknown = new Map(Object.entries(gateContext)).get('phaseFiles');
  return Array.isArray(files)
    ? files.filter((file): file is string => typeof file === 'string')
    : null;
}

// What a run may read of its change request's records (5.1): its upstream by accepted id and its
// own attempts — every record of its activity type in its phase, this one included.
async function allowanceOf(input: RunReadsInput): Promise<PartAllowance> {
  const recordIds = new Set<string>([input.activityRecordId]);
  const deliveries = new Map<string, string>();
  const reads = input.upstream?.reads;
  for (const [activityType, delivery] of reads?.deliveries ?? []) {
    recordIds.add(delivery.recordId);
    deliveries.set(activityType, delivery.recordId);
  }
  for (const id of reads?.deliveriesById?.keys() ?? []) recordIds.add(id);
  for (const ref of input.upstream?.recorded ?? []) recordIds.add(ref.recordId);
  const aggregate = reads?.aggregate;
  for (const phase of aggregate?.phases ?? []) recordIds.add(phase.recordId);
  for (const phase of reads?.acceptedPhases?.phases ?? []) recordIds.add(phase.recordId);
  if (aggregate?.fix !== null && aggregate?.fix !== undefined)
    recordIds.add(aggregate.fix.recordId);
  const records = await getCrStore().attempts.list(input.changeRequestId);
  const own = records.find((record) => record.id === input.activityRecordId);
  for (const record of records) {
    if (
      record.activityType === input.activityType &&
      record.phaseId === (own?.phaseId ?? input.phaseId)
    )
      recordIds.add(record.id);
  }
  return { recordIds, deliveries, ...(reads === undefined ? {} : { upstream: reads }) };
}
