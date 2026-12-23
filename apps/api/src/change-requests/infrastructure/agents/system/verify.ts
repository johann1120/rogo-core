// local_verification handler. Runs the repo's checks (via IVerificationRunner)
// as a developer-gate validator.
// A skip (no package.json, no checks detected) is a pass; zero checks without a
// skip is never one (run-logging 7.1). An install the environment broke is
// neither: it parks the step (`environmentFailure`).

import { DEVELOPER_DELIVERY } from '@rogo/api-schemas';
import { errorMessage, isRecord } from '@rogo/api-schemas/primitives';
import type { AgentContext, AgentResult } from '../../../../agent-execution/core/domain/agent.js';
import { crLogger, getLogger } from '../../../../logger.js';
import { getRepositoryService } from '../../../../organization/core/ports/RepositoryService.port.js';
import { payloadDigest } from '../../../../shared/core/domain/content-digest.js';
import {
  acceptedPhaseWork,
  acceptedPlanOf,
  referencedManifestSpecs,
} from '../../../core/activities/accepted-plan.js';
import { acceptedFinalFixWork } from '../../../core/activities/developer/final-fix-scope.js';
import { developerLevel } from '../../../core/activities/developer/level.js';
import { planPhaseAt } from '../../../core/activities/phase-planner/render.js';
import { plannerLevel } from '../../../core/activities/release-plan/level.js';
import {
  completionBindingOf,
  completionDeliveryDigests,
  completionSourceReferences,
  verificationCompletion,
} from '../../../core/doer-reviewer/completion-facts.js';
import {
  completionFailedEntries,
  completionReviewReasons,
} from '../../../core/doer-reviewer/completion-review-reasons.js';
import type { DeveloperDelivery } from '../../../core/doer-reviewer/contract.js';
import { readDoerDelivery, recordCompletion } from '../../../core/doer-reviewer/delivery.js';
import {
  boundBrowserReports,
  formatBrowserReports,
} from '../../../core/domain/browser-verification.js';
import {
  CHECK_FINGERPRINT_EXCLUSION,
  fingerprintDigests,
  type KeptChecks,
  reusedResultOf,
} from '../../../core/domain/check-fingerprint.js';
import { exactPhaseOutputs, type UpstreamReads } from '../../../core/domain/prior-output.js';
import { formatSpecManifest, specManifestFiles } from '../../../core/domain/spec-manifest.js';
import {
  interpretVerification,
  nameEmptyQuickReuse,
  resolveVerificationPolicy,
  type VerificationInterpretation,
} from '../../../core/domain/verification-policy.js';
import { getPhaseService } from '../../../core/ports/PhaseService.port.js';
import { getPlanFileStore, type IPlanFileStore } from '../../../core/ports/PlanFileStore.port.js';
import {
  getPriorOutputReader,
  type IPriorOutputReader,
} from '../../../core/ports/PriorOutputReader.port.js';
import type {
  IVerificationRunner,
  VerificationCheck,
  VerificationResult,
  VerifyOptions,
} from '../../../core/ports/VerificationRunner.port.js';
import { baseRunChecksOf } from '../../../core/verification/base-verification.js';
import { formatFailures } from '../../../core/verification/check-failures.js';
import {
  type FingerprintTarget,
  keptRunFor,
  type TakenFingerprint,
  takeCheckFingerprint,
} from '../../../core/verification/check-fingerprint.js';
import {
  baseEvidenceOfChangeRequest,
  changedFilesOfChangeRequest,
  gatherFailureEvidence,
} from '../../../core/verification/failure-evidence.js';

// Compatibility exports delegate to the core policy; runtime adapters decide no second policy.
export {
  readVerifyOptions,
  verificationEnvironmentFailure as environmentFailure,
} from '../../../core/domain/verification-policy.js';
export type { VerificationScript } from '../../../core/domain/verification-settings.js';
export { readVerificationScripts } from '../../../core/domain/verification-settings.js';
// The failure text is shaped by the verification owner (model-step-tools 6.3).
export { formatFailures } from '../../../core/verification/check-failures.js';

// A passed run's report names what passed, one `$ <command> (exit 0)` line
// each: the phase gate's reviewer is told this round's result from its
// `result.md` (_plans/pipeline-efficiency.md #10), and "verification passed"
// alone does not say which checks it need not run again.
export function formatPasses(checks: VerificationCheck[]): string {
  const commands = checks
    .filter((c) => c.ok)
    .map((c) => `$ ${c.command} (exit ${String(c.exitCode)})`)
    .join('\n');
  const deferred = checks.flatMap((c) => (c.ok ? (c.specManifest ?? []) : []));
  return [
    commands,
    reusedLine(checks),
    flakyLines(checks),
    formatSpecManifest(deferred),
    formatBrowserReports(checks),
  ]
    .filter(Boolean)
    .join('\n\n');
}

function flakyLines(checks: readonly VerificationCheck[]): string {
  return checks
    .flatMap((c) => {
      if (c.flaky === undefined) return [];
      const tests = c.flaky.failingTests.length === 0 ? '' : `: ${c.flaky.failingTests.join(', ')}`;
      return [
        `Failed once (exit ${String(c.flaky.exitCode)}), then passed on this same tree: ` +
          `${c.command}${tests}. The second run is the result reported.`,
      ];
    })
    .join('\n');
}

// A check answered from a run kept on the same tree did not run here; the report says so, and
// when that run finished (developer-loop-speed-and-judge-convergence 2.4).
function reusedLine(checks: readonly VerificationCheck[]): string {
  const reused = checks.filter((c) => c.reusedFrom !== undefined);
  if (reused.length === 0) return '';
  const at = reused[0]?.reusedFrom ?? '';
  return (
    `Not run again: ${reused.map((c) => c.command).join(', ')} passed on this same tree ` +
    `(the same check fingerprint) at ${at}; that result is reported.`
  );
}

// Where the spec manifest is read from. Defaults to the registered ports.
export interface SpecManifestSources {
  plans: () => IPlanFileStore;
  outputs: () => IPriorOutputReader;
  // Authoritative current phase identities only; no output is selected through this metadata.
  phases?: (
    changeRequestId: string,
  ) => Promise<readonly { phaseId: string; phaseNumber: number }[]>;
}

const DEFAULT_SOURCES: SpecManifestSources = {
  plans: getPlanFileStore,
  outputs: getPriorOutputReader,
  phases: currentPhaseMetadata,
};

async function currentPhaseMetadata(changeRequestId: string) {
  const phases = await getPhaseService().findByCrId(changeRequestId);
  return phases.map((phase) => ({
    phaseId: phase.id,
    phaseNumber: phase.phaseNumber,
  }));
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

// 5.5: the phase's plan steps' `verifiedBy.specs` ∪ the phase's developer
// delivery's `deferredSpecs` — the spec files the developer's sandbox could not
// run and the required script must. Current dispatches read accepted deliveries and each
// consumer's referenced plan by id; an aggregate also carries every phase and its exact fix.
// Older definitions retain the named compatibility reader below. A source that
// cannot be read throws `SpecManifestUnreadableError`: an empty manifest would pass the
// run without the specs it owes, so the run fails closed instead.
export class SpecManifestUnreadableError extends Error {
  constructor(source: 'plan' | 'delivery', cause: unknown) {
    super(
      `the spec manifest's ${source === 'plan' ? 'plan file' : 'developer delivery'} could not be read: ${errorMessage(cause)}`,
      { cause },
    );
    this.name = 'SpecManifestUnreadableError';
  }
}

export async function readSpecManifest(
  context: AgentContext,
  sources: SpecManifestSources = DEFAULT_SOURCES,
): Promise<string[]> {
  if (context.upstreamRead !== undefined)
    return exactSpecManifest(context, context.upstreamRead, sources);
  if (context.completionInput !== undefined)
    throw new SpecManifestUnreadableError(
      'delivery',
      new Error('the current completion dispatch did not hand its accepted deliveries'),
    );
  return legacySpecManifest(context, sources);
}

async function exactSpecManifest(
  context: AgentContext,
  upstream: UpstreamReads,
  sources: SpecManifestSources,
): Promise<string[]> {
  const phase = context.phase;
  const aggregate = upstream.aggregate ?? upstream.acceptedPhases;
  const consumer =
    phase === null ? (aggregate?.fix ?? undefined) : upstream.deliveries.get(developerLevel.doer);
  let plan: ReturnType<typeof acceptedPlanOf>;
  try {
    plan = acceptedPlanOf(upstream, consumer);
  } catch (error) {
    throw new SpecManifestUnreadableError('plan', error);
  }
  if (phase !== null) {
    const planned = planPhaseAt(plan.plan, phase.phaseNumber);
    if (planned === null)
      throw new SpecManifestUnreadableError(
        'plan',
        new Error(
          `planner record ${plan.recordId} names no phase at position ${String(phase.phaseNumber)}`,
        ),
      );
    const source = upstream.deliveries.get(developerLevel.doer);
    if (source === undefined)
      throw new SpecManifestUnreadableError(
        'delivery',
        new Error('the phase has no handed accepted developer delivery'),
      );
    const delivered = readDoerDelivery(source.output);
    if (delivered.identity.phaseId !== null && delivered.identity.phaseId !== phase.phaseId)
      throw new SpecManifestUnreadableError(
        'delivery',
        new Error(`developer record ${source.recordId} is of another phase`),
      );
    return specManifestFiles(
      planned.steps.flatMap((step) => step.verifiedBy?.specs ?? []),
      deferredSpecsOf(source.output),
    );
  }
  if (aggregate === undefined)
    throw new SpecManifestUnreadableError(
      'delivery',
      new Error('the aggregate completion dispatch has no accepted phase deliveries'),
    );
  try {
    const metadata =
      aggregate.phases.length === 0
        ? []
        : await (sources.phases ?? currentPhaseMetadata)(context.changeRequestId);
    const phases = exactPhaseOutputs(aggregate, metadata);
    return specManifestFiles(
      referencedManifestSpecs(upstream, plan.plan, phases),
      phases.flatMap((entry) => deferredSpecsOf(entry.output)),
      aggregate.fix === null ? [] : deferredSpecsOf(aggregate.fix.output),
    );
  } catch (error) {
    throw new SpecManifestUnreadableError('delivery', error);
  }
}

function deferredSpecsOf(output: Record<string, unknown>): string[] {
  const delivery: Pick<DeveloperDelivery, 'deferredSpecs'> = readDoerDelivery(output, {
    extension: DEVELOPER_DELIVERY,
    side: 'doer',
  });
  return stringList(delivery.deferredSpecs);
}

// Definitions recorded before completion-input dispatch retain the old plan-export/recency
// reader in this named boundary. Missing inputs on the current path never reach it.
async function legacySpecManifest(
  context: AgentContext,
  sources: SpecManifestSources,
): Promise<string[]> {
  const phase = context.phase;
  if (!phase) return [];
  const planned: string[] = [];
  const deferred: string[] = [];
  try {
    const plan = await sources
      .plans()
      .read(context.worktreePath, context.crDocsDir, context.changeRequestId);
    const steps = plan === null ? [] : (planPhaseAt(plan, phase.phaseNumber)?.steps ?? []);
    for (const step of steps) planned.push(...(step.verifiedBy?.specs ?? []));
  } catch (error) {
    throw new SpecManifestUnreadableError('plan', error);
  }
  try {
    const outputs = await sources
      .outputs()
      .latestOutputsPerPhase(context.changeRequestId, 'developer');
    // The accepted list lives on the step output itself (the developer's `deferredSpecs` part,
    // normalized and deduplicated by the developer gate; a revise carries the merged list).
    const output = outputs.find((entry) => entry.phaseId === phase.phaseId)?.output;
    const delivery: Pick<DeveloperDelivery, 'deferredSpecs'> | null =
      output === undefined
        ? null
        : readDoerDelivery(output, { extension: DEVELOPER_DELIVERY, side: 'doer' });
    deferred.push(...stringList(delivery?.deferredSpecs));
  } catch (error) {
    throw new SpecManifestUnreadableError('delivery', error);
  }
  return specManifestFiles(planned, deferred);
}

export async function verifyHandler(
  context: AgentContext,
  runner: IVerificationRunner,
  sources: SpecManifestSources = DEFAULT_SOURCES,
): Promise<AgentResult> {
  const repo = await getRepositoryService().findById(context.repositoryId);
  const policy = resolveVerificationPolicy(repo?.settings ?? {}, verificationPlacement(context), {
    ...(context.caps !== undefined && { caps: context.caps }),
  });
  if (policy.error !== undefined) {
    getLogger().warn({ reason: policy.error }, 'verification.required.not_configured');
    return unavailableVerification(context, {
      status: 'blocked',
      outputData: {
        shape: 'system_result',
        summary: 'required verification is not configured',
        checks: [],
      },
      errorMessage: policy.error,
      artifacts: [],
    });
  }
  let specManifest: string[] = [];
  try {
    if (policy.requiredScripts.length > 0) specManifest = await readSpecManifest(context, sources);
  } catch (error) {
    if (!(error instanceof SpecManifestUnreadableError)) throw error;
    crLogger(context.changeRequestId).error(
      { err: error },
      'verification.spec_manifest_unreadable',
    );
    return unavailableVerification(context, {
      status: 'blocked',
      outputData: {
        shape: 'system_result',
        summary: 'the specs this run owes could not be read',
        checks: [],
      },
      errorMessage: error.message,
      artifacts: [],
    });
  }
  const options: VerifyOptions = {
    ...policy.options,
    changeRequestId: context.changeRequestId,
    ...(context.signal !== undefined && { signal: context.signal }),
    ...(policy.requiredScripts.length > 0 && {
      requiredScripts: policy.requiredScripts,
      runOwner: {
        repositoryId: context.repositoryId,
        changeRequestId: context.changeRequestId,
        activityRecordId: context.activityRecordId,
      },
      ...(specManifest.length > 0 && { specManifest }),
    }),
  };

  const checked = await verifyOncePerTree(context, runner, options, repo?.settings ?? {});
  if ('refused' in checked)
    return unavailableVerification(context, {
      status: 'blocked',
      parkOutcome: { kind: 'failure', reason: 'environment' },
      outputData: {
        shape: 'system_result',
        summary: checked.refused,
        environmentFailure: true,
        checks: [],
      },
      errorMessage: checked.refused,
      artifacts: [],
    });
  const raw = await gatherFailureEvidence({
    result: checked.result,
    runner,
    worktreePath: context.worktreePath,
    options,
    before: checked.before,
    ...(checked.startedAt !== undefined && { startedAt: checked.startedAt }),
    fingerprint: checked.fingerprint,
    changedFiles: () => changedFilesOfChangeRequest(context.changeRequestId),
    want: {
      base: baseEvidenceOfChangeRequest({
        changeRequestId: context.changeRequestId,
        repositoryId: context.repositoryId,
        checksKey: baseRunChecksOf(repo?.settings ?? {}, context.caps).key,
      }),
    },
  });
  const result = { ...raw, checks: boundBrowserReports(raw.checks) };
  const interpretation = interpretVerification(result);
  const unrunnable = couldNotRun(result, interpretation);
  return verificationReceipt(
    context,
    result,
    interpretation,
    unrunnable ?? decidedVerification(result, interpretation),
  );
}

function unavailableVerification(
  context: AgentContext,
  outcome: AgentResult,
): Promise<AgentResult> {
  const result: VerificationResult = { packageManager: null, checks: [] };
  const interpretation = interpretVerification(result);
  return verificationReceipt(
    context,
    result,
    {
      ...interpretation,
      findings: interpretation.findings.map((finding) => ({
        ...finding,
        reason: outcome.errorMessage ?? finding.reason,
      })),
    },
    outcome,
  );
}

async function verificationReceipt(
  context: AgentContext,
  result: VerificationResult,
  interpretation: VerificationInterpretation,
  outcome: AgentResult,
): Promise<AgentResult> {
  // Records from definitions before the input capability keep their explicit legacy behavior.
  if (context.completionInput === undefined || outcome.outputData?.shape !== 'system_result')
    return outcome;
  const refs = completionSourceReferences(context.upstreamRead, {
    aggregate: context.completionInput.aggregate,
    ...(context.reviewed === undefined ? {} : { reviewed: context.reviewed }),
  });
  const plans = refs.filter((ref) => ref.level === plannerLevel.id);
  let planRevision: string | null = null;
  if (plans.length === 1) planRevision = plans[0]?.recordId ?? null;
  else if (plans.length > 1) planRevision = payloadDigest(plans);
  const assessment = verificationCompletion({
    transition: context.completionInput.aggregate ? 'approve_aggregate' : 'approve_delivery',
    targetAttempt: context.activityRecordId,
    level: context.completionInput.level,
    recordId: context.activityRecordId,
    requireBinding: true,
    result,
    interpretation,
    permittedWork: await verificationRepairWork(context),
    binding: completionBindingOf({
      generation: context.generation ?? null,
      conditionSetRevision: context.completionPolicy?.revision ?? null,
      deliveries: refs,
      deliveryDigests: completionDeliveryDigests(context.upstreamRead),
      planRevision,
      verificationProfile: verificationPlacement(context),
      verificationFingerprint: result.inputFingerprint ?? null,
      ...(result.inputFingerprintParts && {
        verificationDigests: fingerprintDigests(result.inputFingerprintParts),
      }),
      tree: result.inputFingerprintParts?.tree ?? null,
      treeExclusion:
        result.inputFingerprintParts === undefined ? null : CHECK_FINGERPRINT_EXCLUSION,
      settings: result.inputFingerprintParts?.settings ?? null,
      environment: result.inputFingerprintParts?.env ?? null,
      commands: result.checks.map((check) => check.command),
    }),
  });
  const output = recordCompletion(
    {
      ...outcome.outputData,
      failedList: completionFailedEntries(
        context.activityType,
        completionReviewReasons([assessment]),
      ),
    },
    {
      assessments: [assessment],
      current: assessment.inputDigest,
      sourceAssessments: [{ source: 'verification', inputDigest: assessment.inputDigest }],
    },
  );
  if (
    assessment.eligible ||
    outcome.status === 'blocked' ||
    outcome.outputData['decision'] !== 'approved'
  )
    return { ...outcome, outputData: output };
  return {
    ...outcome,
    status: 'blocked',
    parkOutcome: { kind: 'failure', reason: 'ownership' },
    outputData: {
      ...output,
      decision: 'rejected',
      summary: 'verification inputs require revalidation',
    },
    errorMessage: 'The verification result is not bound to readable accepted inputs',
  };
}

async function verificationRepairWork(context: AgentContext): Promise<string[]> {
  if (context.completionInput?.aggregate === true) {
    const aggregate = context.upstreamRead?.aggregate;
    return aggregate?.fix === null
      ? acceptedPlanWork(context.upstreamRead)
      : acceptedFinalFixWork(context);
  }
  if (context.upstreamRead === undefined || context.phase === null) return [];
  try {
    const producer =
      context.reviewed === undefined
        ? undefined
        : context.upstreamRead.deliveriesById?.get(context.reviewed.recordId);
    const accepted = acceptedPlanOf(context.upstreamRead, producer);
    const phase = planPhaseAt(accepted.plan, context.phase.phaseNumber);
    return phase === null ? [] : acceptedPhaseWork(phase);
  } catch (error) {
    getLogger().warn({ err: error }, 'verification.repair_scope_unavailable');
    return [];
  }
}

function acceptedPlanWork(upstream: UpstreamReads | undefined): string[] {
  if (upstream === undefined) return [];
  try {
    const accepted = acceptedPlanOf(upstream);
    return [...new Set(accepted.plan.phases.flatMap((phase) => acceptedPhaseWork(phase)))];
  } catch (error) {
    getLogger().warn({ err: error }, 'verification.repair_scope_unavailable');
    return [];
  }
}

function decidedVerification(
  result: VerificationResult,
  interpretation: VerificationInterpretation,
): AgentResult {
  const approved = interpretation.outcome === 'passed' || interpretation.outcome === 'skipped';
  const decision = approved ? 'approved' : 'rejected';
  getLogger().info({ ...decidedFields(result), decision }, 'verification.decided');

  return {
    status: 'success',
    outputData: {
      shape: 'system_result',
      summary: approved ? 'verification passed' : 'verification failed',
      decision,
      comments: approved ? formatPasses(result.checks) : formatFailures(result.checks),
      packageManager: result.packageManager,
      checks: result.checks,
      ...(!approved && { verification: interpretation }),
      ...(result.verificationDrift && { verificationDrift: result.verificationDrift }),
      ...(result.inputFingerprint !== undefined && { inputFingerprint: result.inputFingerprint }),
      ...(result.inputFingerprintParts !== undefined && {
        inputFingerprintParts: result.inputFingerprintParts,
      }),
      ...(result.skipped !== undefined && { skipped: result.skipped }),
      ...(result.reused !== undefined && { reused: result.reused }),
    },
    artifacts: [],
  };
}

// The step parks when the checks could not run: the environment broke one, or none ran and no
// skip says why — zero checks pass only by a named skip (run-logging 7.1): `[].every(ok)` is true,
// and a run that ran nothing and says nothing is not a pass, nor the change's failure.
function couldNotRun(
  result: VerificationResult,
  interpretation: VerificationInterpretation,
): AgentResult | null {
  if (interpretation.outcome !== 'unavailable' && interpretation.outcome !== 'mixed') return null;
  const reason = interpretation.reason ?? 'verification execution evidence is unavailable';
  getLogger().warn(
    { ...decidedFields(result), verification: interpretation },
    'verification.decided',
  );
  return {
    status: 'blocked',
    parkOutcome: { kind: 'failure', reason: 'environment' },
    outputData: {
      shape: 'system_result',
      summary: redOnBase(interpretation)
        ? 'the base fails the same check'
        : 'verification could not run',
      environmentFailure: true,
      packageManager: result.packageManager,
      checks: result.checks,
      verification: interpretation,
      ...(result.verificationDrift && { verificationDrift: result.verificationDrift }),
      ...(result.inputFingerprint !== undefined && { inputFingerprint: result.inputFingerprint }),
      ...(result.inputFingerprintParts !== undefined && {
        inputFingerprintParts: result.inputFingerprintParts,
      }),
    },
    errorMessage: reason,
    artifacts: [],
  };
}

function redOnBase(interpretation: VerificationInterpretation): boolean {
  return interpretation.findings.some(
    (finding) => finding.kind === 'baseline' && finding.check?.evidence?.base?.state === 'red',
  );
}

// What `verification.decided` says of a result: each check's outcome, never its output.
function decidedFields(result: VerificationResult): Record<string, unknown> {
  return {
    packageManager: result.packageManager,
    ...(result.skipped !== undefined && { skipped: result.skipped }),
    ...(result.reused !== undefined && { reusedAt: result.reused.at }),
    checks: result.checks.map((check) => ({
      name: check.name,
      ok: check.ok,
      exitCode: check.exitCode,
      ...(check.timedOut === true && { timedOut: true }),
      ...(check.notRun !== undefined && { notRun: check.notRun }),
      ...(check.reusedFrom !== undefined && { reused: true }),
    })),
    specManifest: result.checks.reduce((sum, check) => sum + (check.specManifest?.length ?? 0), 0),
  };
}

function verificationPlacement(context: AgentContext): 'phase' | 'managed' {
  return context.phase == null ? 'managed' : 'phase';
}

// The selected checks run once per tree (developer-loop-speed-and-judge-convergence 2.4): on the
// delivered tree, less the paths the delivery itself wrote, a run kept under the same fingerprint —
// the developer's own, as a rule — reports them as passed. The required scripts always run.
interface CheckedTree {
  startedAt?: number;
  result: VerificationResult;
  before: TakenFingerprint | null;
  fingerprint: () => Promise<TakenFingerprint | null>;
}

function sameDeliveryDigests(context: AgentContext, expected: unknown): boolean {
  if (expected === undefined) return true;
  if (!Array.isArray(expected)) return false;
  const current = new Map(
    completionDeliveryDigests(context.upstreamRead).map(({ recordId, digest }) => [
      recordId,
      digest,
    ]),
  );
  return expected.every(
    (entry) =>
      isRecord(entry) &&
      typeof entry['recordId'] === 'string' &&
      typeof entry['digest'] === 'string' &&
      current.get(entry['recordId']) === entry['digest'],
  );
}

function sameRefreshTarget(context: AgentContext, before: TakenFingerprint | null): boolean {
  const expected = context.stepParameters['verificationRefresh'];
  if (!isRecord(expected) || !before?.parts) return false;
  const id = expected['deliveryRecordId'];
  const actual =
    context.reviewed?.recordId ??
    context.upstreamRead?.aggregate?.fix?.recordId ??
    context.upstreamRead?.deliveries.get(developerLevel.doer)?.recordId;
  return (
    expected['tree'] === before.parts.tree &&
    expected['declared'] === before.parts.declared &&
    (id === null || (typeof id === 'string' && id === actual)) &&
    sameDeliveryDigests(context, expected['deliveryDigests'])
  );
}

async function verifyOncePerTree(
  context: AgentContext,
  runner: IVerificationRunner,
  options: VerifyOptions,
  settings: Record<string, unknown>,
): Promise<CheckedTree | { refused: string }> {
  const target: FingerprintTarget = {
    worktreePath: context.worktreePath,
    changeRequestId: context.changeRequestId,
    crDocsDir: context.crDocsDir,
    settings,
  };
  const quick = resolveVerificationPolicy(settings, verificationPlacement(context), {
    ...(context.caps !== undefined && { caps: context.caps }),
  }).quickOptions;
  const before = await takeCheckFingerprint(target, quick, runner);
  const fingerprint = async (): Promise<TakenFingerprint | null> => {
    const current = await getRepositoryService().findById(context.repositoryId);
    if (!current) return null;
    const policy = resolveVerificationPolicy(current.settings, verificationPlacement(context), {
      ...(context.caps !== undefined && { caps: context.caps }),
    });
    if (policy.error !== undefined) return null;
    return takeCheckFingerprint(
      { ...target, settings: current.settings },
      policy.quickOptions,
      runner,
    );
  };
  const fresh =
    isRecord(context.stepParameters) && context.stepParameters['forceFreshVerification'] === true;
  if (fresh && !sameRefreshTarget(context, before))
    return {
      refused:
        before === null
          ? 'Cannot read verification inputs for the refresh'
          : 'Cannot refresh verification: the source, declared inputs or delivery no longer match',
    };
  const kept = fresh ? null : await keptRunFor(context.changeRequestId, before);
  getLogger().debug(
    { hit: kept !== null, ...(before !== null && { key: before.key }) },
    'verification.kept_run',
  );
  if (kept !== null)
    return {
      before,
      fingerprint,
      result: {
        ...(await withKeptRun(runner, context.worktreePath, options, kept, before)),
        inputFingerprint: kept.key,
        ...(before?.parts === undefined ? {} : { inputFingerprintParts: before.parts }),
      },
    };
  const startedAt = Date.now();
  const result = await runner.verify(context.worktreePath, options);
  return {
    startedAt,
    before,
    fingerprint,
    result: {
      ...result,
      ...(before !== null && { inputFingerprint: before.key }),
      ...(before?.parts === undefined ? {} : { inputFingerprintParts: before.parts }),
    },
  };
}

// A kept run's quick checks, then the required scripts run here — or nothing more to run.
async function withKeptRun(
  runner: IVerificationRunner,
  worktreePath: string,
  options: VerifyOptions,
  kept: KeptChecks,
  currentFingerprint: { key: string; quickCommands: readonly string[] } | null,
): Promise<VerificationResult> {
  const reused = reusedResultOf(kept);
  if ((options.requiredScripts ?? []).length === 0) {
    // A run kept with no quick command to report ran nothing here either: a named skip, as its own
    // run would now say, never zero checks.
    return nameEmptyQuickReuse(
      reused,
      currentFingerprint === null ? null : { ...currentFingerprint, managedCommands: [] },
    );
  }
  const required = await runner.verify(worktreePath, {
    ...options,
    excludeCommands: kept.checks.map((check) => check.command),
  });
  return {
    ...required,
    checks: [...reused.checks, ...required.checks],
    reused: { key: kept.key, at: kept.at },
  };
}
