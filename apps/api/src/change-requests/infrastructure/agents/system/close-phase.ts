// The developer's durable final statuses decide whether the phase can close.
// The interpreter owns phase status transitions; this handler never changes it.
import type { CompletionAssessment, SubmittedStep } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';

import type { AgentContext, AgentResult } from '../../../../agent-execution/core/domain/agent.js';
import { getLogger } from '../../../../logger.js';
import { withRunContext } from '../../../../run-context.js';
import {
  AcceptedPlanUnreadableError,
  acceptedPlanOf,
} from '../../../core/activities/accepted-plan.js';
import { developerLevel } from '../../../core/activities/developer/level.js';
import { phaseStepCoverage, readPhaseSteps } from '../../../core/activities/phase-completion.js';
import { phaseCompletionsFor } from '../../../core/activities/phase-completion-facts.js';
import { planPhaseAt } from '../../../core/activities/phase-planner/render.js';
import { readDoerDelivery, recordCompletion } from '../../../core/doer-reviewer/delivery.js';
import type { UpstreamReads } from '../../../core/domain/prior-output.js';
import { PhaseSkips } from '../../../core/pipeline/owed-steps/owed-steps.js';
import { getPhaseService } from '../../../core/ports/PhaseService.port.js';
import { getPriorOutputReader } from '../../../core/ports/PriorOutputReader.port.js';
import { acceptedCompletionsForRun } from '../../../core/review-protocol/completion-acceptance.js';
import { revalidateRunCompletion } from '../../../core/verification/completion-binding.js';

export async function closePhaseHandler(context: AgentContext): Promise<AgentResult> {
  const phase = context.phase;
  if (!phase) {
    getLogger().warn({ reason: 'no phase context' }, 'phase_closer.refused');
    return {
      status: 'failed',
      outputData: null,
      artifacts: [],
      errorMessage: 'phase_closer ran outside a phase workflow (no phase context)',
    };
  }
  // The phase joins the step's frame: every line below names it.
  return withRunContext({ phaseId: phase.phaseId }, () => closePhase(context, phase));
}

async function closePhase(
  context: AgentContext,
  phase: NonNullable<AgentContext['phase']>,
): Promise<AgentResult> {
  const read = await finalSteps(context.changeRequestId, phase.phaseId, {
    phaseNumber: phase.phaseNumber,
    ...(context.upstreamRead !== undefined && { upstream: context.upstreamRead }),
    modern: context.completionInput !== undefined,
  });
  const assessments = await currentPhaseAssessments(context);
  const assessment = assessments.find((entry) => !entry.eligible) ?? assessments[0];
  if (!read.ok) {
    // Unreadable source facts keep the step blocked; the line names the cause.
    getLogger().warn(
      {
        why: read.why,
        detail: read.detail,
        ...(read.issues !== undefined && { zodIssues: read.issues }),
        ...(read.error !== undefined && { err: read.error }),
      },
      'phase_closer.statuses_unreadable',
    );
    return closureReceipt(blocked('step statuses unreadable', [], false), assessments);
  }
  const steps = read.steps;
  const blockedSteps = steps.filter((step) => step.status === 'blocked');
  if (assessment !== undefined && !assessment.eligible && blockedSteps.length === 0) {
    const result = blocked('accepted completion inputs require revalidation', blockedSteps, true);
    return closureReceipt(
      { ...result, parkOutcome: { kind: 'failure', reason: 'ownership' } },
      assessments,
    );
  }
  if (assessment === undefined ? blockedSteps.length > 0 : !assessment.eligible) {
    const reasons = blockedSteps.map((step) => `${step.step}: ${step.note ?? ''}`).join('; ');
    getLogger().info(
      {
        phaseNumber: phase.phaseNumber,
        outcome: 'blocked',
        blockedSteps: blockedSteps.map((step) => step.step),
      },
      'phase_closer.decided',
    );
    return closureReceipt(
      blocked(
        `steps blocked: ${blockedSteps.map((step) => step.step).join(', ')} — ${reasons}`,
        blockedSteps,
        true,
      ),
      assessments,
    );
  }

  const row = await getPhaseService().findById(phase.phaseId);
  const commitSha = row?.commitSha ?? null;
  if (commitSha === null) {
    getLogger().warn({ phaseNumber: phase.phaseNumber }, 'phase_closer.no_commit');
  }
  getLogger().info(
    { phaseNumber: phase.phaseNumber, outcome: 'closed', steps: steps.length, commitSha },
    'phase_closer.decided',
  );
  return closureReceipt(
    {
      status: 'success',
      outputData: {
        shape: 'system_result',
        summary: commitSha
          ? `phase ${String(phase.phaseNumber)} closed (${commitSha})`
          : `phase ${String(phase.phaseNumber)} closed (no commit)`,
        commitSha,
        phaseNumber: phase.phaseNumber,
      },
      artifacts: [],
    },
    assessments,
  );
}

async function currentPhaseAssessments(context: AgentContext): Promise<CompletionAssessment[]> {
  if (context.completionPolicy === undefined) return [];
  const prepared = await phaseCompletionsFor(
    {
      changeRequestId: context.changeRequestId,
      worktreePath: context.worktreePath,
      crDocsDir: context.crDocsDir,
      activityRecordId: context.activityRecordId,
      phaseId: context.phase?.phaseId ?? null,
      planPhaseId: null,
      ...(context.upstreamRead !== undefined && { upstream: context.upstreamRead }),
      ...(context.generation !== undefined && { generation: context.generation }),
      completionPolicy: context.completionPolicy,
      acceptedCompletions: await acceptedCompletionsForRun(
        context.changeRequestId,
        context.generation,
        context.upstreamRead,
      ),
    },
    'close_phase',
  );
  const assessments = [
    prepared.plan,
    prepared.requirement,
    prepared.scope,
    prepared.verification,
    prepared.recorded,
  ].filter((entry) => entry !== null);
  return Promise.all(
    assessments.map(async (assessment) =>
      assessment === prepared.verification
        ? assessment
        : revalidateRunCompletion(assessment, context),
    ),
  );
}

function closureReceipt(
  result: AgentResult,
  assessments: readonly CompletionAssessment[],
): AgentResult {
  const active = assessments.find((entry) => !entry.eligible) ?? assessments[0];
  if (active === undefined || result.outputData?.shape !== 'system_result') return result;
  return {
    ...result,
    outputData: recordCompletion(result.outputData, {
      assessments: [...assessments],
      current: active.inputDigest,
      sourceAssessments: assessments.flatMap((assessment) =>
        [...new Set(assessment.conditions?.map((condition) => condition.source.kind))].map(
          (source) => ({ source, inputDigest: assessment.inputDigest }),
        ),
      ),
    }),
  };
}

// Why the developer's final statuses cannot be read — each kept apart, never one `null`.
export type StepStatusesUnreadable =
  | 'no_developer_output'
  | 'wrong_contract'
  | 'payload_not_object'
  | 'schema_invalid'
  | 'step_duplicate_or_empty'
  | 'blocked_without_note'
  | 'exact_inputs_missing'
  | 'no_plan_output'
  | 'plan_unreadable'
  | 'plan_phase_missing'
  | 'wrong_phase'
  | 'step_coverage'
  | 'store_failed';

export interface FinalStepsSource {
  readonly kind: 'exact' | 'legacy';
  readonly recordId: string | null;
  readonly output: Record<string, unknown>;
  readonly planRecordId: string | null;
  readonly planOutput: Record<string, unknown> | null;
  readonly phase: { phaseId: string; phaseNumber: number; planPhaseId: string } | null;
  // The steps the phase owes (`owedSteps`); null where the source has no plan (legacy).
  readonly plannedStepIds: readonly string[] | null;
  // The steps it no longer owes: their reports are dropped before the statuses are read.
  readonly skippedStepIds?: ReadonlySet<string>;
}

export interface FinalStepsInput {
  readonly phaseNumber?: number;
  readonly upstream?: UpstreamReads;
  readonly modern?: boolean;
}

export type FinalStepsRead =
  | { ok: true; steps: SubmittedStep[]; source: FinalStepsSource }
  | {
      ok: false;
      why: StepStatusesUnreadable;
      detail: string;
      issues?: unknown[];
      error?: unknown;
    };

export async function finalSteps(
  crId: string,
  phaseId: string,
  input: FinalStepsInput = {},
): Promise<FinalStepsRead> {
  let output: Record<string, unknown> | undefined;
  let source: FinalStepsSource | undefined;
  if (input.upstream !== undefined) {
    const exact = exactFinalStepsSource(phaseId, input, await PhaseSkips.of(crId));
    if (!exact.ok) return exact;
    source = exact.source;
    output = source.output;
  } else if (input.modern === true) {
    return {
      ok: false,
      why: 'exact_inputs_missing',
      detail: 'the current completion dispatch did not hand its accepted deliveries',
    };
  } else {
    const legacy = await legacyFinalStepsSource(crId, phaseId);
    if (!legacy.ok) return legacy;
    source = legacy.source;
    output = source.output;
  }
  const parsed = readPhaseSteps(output, 'developer@1');
  if (!parsed.ok) return parsed;
  // A report of a step the phase no longer owes is not held against it (agent-cr-wait-note-and-
  // step-handoff 3.3): it is dropped, and the rest is held to the owed list.
  const skipped = source.skippedStepIds;
  const steps =
    skipped === undefined || skipped.size === 0
      ? parsed.steps
      : parsed.steps.filter((step) => !skipped.has(step.step));
  const planned = source.plannedStepIds;
  const coverage =
    planned === null
      ? null
      : phaseStepCoverage(steps, planned, source.phase?.planPhaseId ?? phaseId);
  if (coverage !== null) return { ok: false, why: 'step_coverage', detail: coverage };
  return { ok: true, steps, source };
}

function exactFinalStepsSource(
  phaseId: string,
  input: FinalStepsInput,
  skips: PhaseSkips,
): { ok: true; source: FinalStepsSource } | Extract<FinalStepsRead, { ok: false }> {
  const delivery = input.upstream?.deliveries.get(developerLevel.doer);
  if (delivery === undefined)
    return {
      ok: false,
      why: 'no_developer_output',
      detail: 'the dispatch names no accepted developer delivery for this phase',
    };
  const read = readDoerDelivery(delivery.output);
  if (read.identity.phaseId !== null && read.identity.phaseId !== phaseId)
    return {
      ok: false,
      why: 'wrong_phase',
      detail: `developer record ${delivery.recordId} belongs to phase ${read.identity.phaseId}`,
    };
  try {
    if (input.upstream === undefined) throw new Error('accepted upstream is unavailable');
    const plan = acceptedPlanOf(input.upstream, delivery);
    const phase = planPhaseAt(plan.plan, input.phaseNumber ?? 0);
    if (phase === null)
      return {
        ok: false,
        why: 'plan_phase_missing',
        detail: `planner record ${plan.recordId} has no phase at position ${String(input.phaseNumber)}`,
      };
    return {
      ok: true,
      source: {
        kind: 'exact',
        recordId: delivery.recordId,
        output: delivery.output,
        planRecordId: plan.recordId,
        planOutput: plan.output,
        phase: { phaseId, phaseNumber: input.phaseNumber ?? 0, planPhaseId: phase.id },
        plannedStepIds: skips.owed(phase.id, phase.steps).owed.map((step) => step.id),
        skippedStepIds: skips.skippedIds(phase.id, phase.steps),
      },
    };
  } catch (error) {
    return {
      ok: false,
      why:
        error instanceof AcceptedPlanUnreadableError && error.why === 'missing_plan_delivery'
          ? 'no_plan_output'
          : 'plan_unreadable',
      detail: errorMessage(error),
      error,
    };
  }
}

// Compatibility only: definitions recorded before completion inputs selected the newest
// successful developer output. No current dispatch reaches this reader.
async function legacyFinalStepsSource(
  crId: string,
  phaseId: string,
): Promise<{ ok: true; source: FinalStepsSource } | Extract<FinalStepsRead, { ok: false }>> {
  let output: Record<string, unknown> | undefined;
  let recordId: string | null = null;
  try {
    const outputs = await getPriorOutputReader().latestOutputsPerPhase(crId, 'developer');
    const selected = outputs.find((entry) => entry.phaseId === phaseId);
    output = selected?.output;
    recordId = selected?.recordId ?? null;
  } catch (error) {
    return {
      ok: false,
      why: 'store_failed',
      detail: 'the developer outputs could not be read',
      error,
    };
  }
  if (output === undefined)
    return { ok: false, why: 'no_developer_output', detail: 'no developer output for this phase' };
  return {
    ok: true,
    source: {
      kind: 'legacy',
      recordId,
      output,
      planRecordId: null,
      planOutput: null,
      phase: null,
      plannedStepIds: null,
    },
  };
}

function blocked(
  summary: string,
  blockedSteps: SubmittedStep[],
  statusesReadable: boolean,
): AgentResult {
  return {
    status: 'blocked',
    parkOutcome: { kind: 'review_verdict', reason: 'closer' },
    outputData: { shape: 'system_result', summary, blockedSteps, statusesReadable },
    artifacts: [],
    errorMessage: summary,
  };
}
