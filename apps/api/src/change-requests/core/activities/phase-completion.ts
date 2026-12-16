// Exact phase status/coverage facts shared by review, closure and aggregate consumers.
import {
  type CompletionAssessment,
  type CompletionBinding,
  type CompletionTransition,
  type SubmittedStep,
  submittedStepSchema,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { assessCompletion } from '../doer-reviewer/completion-assessment.js';
import {
  completionBindingOf,
  completionDeliveryDigests,
  planStepCompletion,
} from '../doer-reviewer/completion-facts.js';
import { readDoerDelivery } from '../doer-reviewer/delivery.js';
import type { UpstreamDelivery, UpstreamReads } from '../domain/prior-output.js';
import { PhaseSkips } from '../pipeline/owed-steps/owed-steps.js';
import { acceptedPlanOf } from './accepted-plan.js';
import { planPhaseAt } from './phase-planner/render.js';

export type SubmittedStepsUnreadable =
  | 'wrong_contract'
  | 'payload_not_object'
  | 'schema_invalid'
  | 'step_duplicate_or_empty'
  | 'blocked_without_note';
export type SubmittedStepsRead =
  | { ok: true; steps: SubmittedStep[] }
  | { ok: false; why: SubmittedStepsUnreadable; detail: string; issues?: unknown[] };

export function readPhaseSteps(output: unknown, contractId: string): SubmittedStepsRead {
  const delivery = readDoerDelivery(output);
  if (delivery.shape !== 'structured' || delivery.contractId !== contractId)
    return {
      ok: false,
      why: 'wrong_contract',
      detail: `shape ${String(delivery.shape ?? undefined)}, contract ${String(delivery.contractId ?? undefined)}; expected structured ${contractId}`,
    };
  const payload = delivery.read.payloads.stored;
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload))
    return { ok: false, why: 'payload_not_object', detail: 'the payload is not an object' };
  const parsed = submittedStepSchema
    .array()
    .safeParse((payload as Record<string, unknown>)['steps']);
  if (!parsed.success)
    return {
      ok: false,
      why: 'schema_invalid',
      detail: 'the payload steps do not match the submitted step schema',
      issues: parsed.error.issues,
    };
  const seen = new Set<string>();
  for (const step of parsed.data) {
    if (seen.has(step.step) || step.step.trim() === '')
      return {
        ok: false,
        why: 'step_duplicate_or_empty',
        detail: `step ${JSON.stringify(step.step)} is ${step.step.trim() === '' ? 'empty' : 'listed twice'}`,
      };
    if (step.status === 'blocked' && (step.note ?? '').trim() === '')
      return {
        ok: false,
        why: 'blocked_without_note',
        detail: `step ${JSON.stringify(step.step)} is blocked with no note`,
      };
    seen.add(step.step);
  }
  return { ok: true, steps: parsed.data };
}

/** Exact owed statuses; neither omission nor an invented step can satisfy the plan. */
export function phaseStepCoverage(
  steps: readonly SubmittedStep[],
  expected: readonly string[],
  phaseId: string,
): string | null {
  return expected.length === steps.length && steps.every((step) => expected.includes(step.step))
    ? null
    : `The submitted step ids do not cover referenced phase ${phaseId}: expected ${expected.join(', ') || '(none)'}`;
}

export interface PhaseCompletionInput {
  readonly transition: CompletionTransition;
  readonly targetAttempt: string | null;
  readonly upstream: UpstreamReads;
  readonly delivery: UpstreamDelivery | undefined;
  readonly phase: { readonly phaseId: string; readonly phaseNumber: number } | null;
  readonly generation: number | null;
  readonly policyRevision: string | null;
  readonly level: string;
  readonly contractId: string;
  readonly requireBinding?: boolean;
  // An aggregate may bind freshly read status facts to its complete exact source set.
  readonly binding?: CompletionBinding;
  // The change request's skipped steps (`PhaseSkips.of`): the phase owes the rest, and a report of
  // a skipped one is not held against it. Absent: none.
  readonly skips?: PhaseSkips;
}

export function phaseDeliveryCompletion(input: PhaseCompletionInput): CompletionAssessment {
  const source = input.delivery;
  const read = readDoerDelivery(source?.output);
  const refs = [
    ...read.upstream,
    ...(source === undefined ? [] : [{ level: input.level, recordId: source.recordId }]),
  ];
  const binding =
    input.binding ??
    completionBindingOf({
      generation: input.generation,
      conditionSetRevision: input.policyRevision,
      deliveries: refs,
      deliveryDigests: completionDeliveryDigests(input.upstream),
      planRevision: null,
      tree: read.delivered.deliveredTree,
      treeExclusion: read.delivered.treeExclusion,
    });
  let revision = 'unavailable';
  try {
    if (input.phase === null) throw new Error('The authoritative phase identity is unavailable');
    if (source === undefined) throw new Error('The accepted phase delivery is missing');
    if (read.identity.phaseId !== null && read.identity.phaseId !== input.phase.phaseId)
      throw new Error('The accepted delivery belongs to a different phase');
    const plan = acceptedPlanOf(input.upstream, source);
    revision = plan.recordId;
    const phase = planPhaseAt(plan.plan, input.phase.phaseNumber);
    if (phase === null)
      throw new Error('The referenced plan has no phase at the supplied position');
    const statuses = readPhaseSteps(source.output, input.contractId);
    if (!statuses.ok) throw new Error(statuses.detail);
    // The steps the phase owes (`owedSteps`), and the reports of those alone.
    const skips = input.skips ?? PhaseSkips.NONE;
    const expected = skips.owed(phase.id, phase.steps).owed.map((step) => step.id);
    const skipped = skips.skippedIds(phase.id, phase.steps);
    const reported = statuses.steps.filter((step) => !skipped.has(step.step));
    const coverage = phaseStepCoverage(reported, expected, phase.id);
    if (coverage !== null) throw new Error(coverage);
    const current = input.binding === undefined ? { ...binding, planRevision: revision } : binding;
    if (!containsSources(current, refs, input))
      throw new Error('The assessment does not name the phase delivery and its exact dependencies');
    return planStepCompletion({
      transition: input.transition,
      targetAttempt: input.targetAttempt,
      level: input.level,
      recordId: source.recordId,
      sourceRevision: revision,
      steps: reported,
      binding: current,
      permittedWork: [],
      requireBinding: input.requireBinding ?? true,
    });
  } catch (error) {
    const unknown = planStepCompletion({
      transition: input.transition,
      targetAttempt: input.targetAttempt,
      level: input.level,
      recordId: source?.recordId ?? null,
      sourceRevision: revision,
      steps: [],
      binding,
      permittedWork: [],
      requireBinding: true,
    });
    return assessCompletion({
      transition: input.transition,
      targetAttempt: input.targetAttempt,
      binding,
      conditions: unknown.conditions ?? [],
      evidence: (unknown.evidence ?? []).map((fact) => ({
        ...fact,
        state: 'unavailable',
        reason: errorMessage(error),
      })),
      authorizations: [],
    });
  }
}

function containsSources(
  binding: CompletionBinding,
  refs: CompletionBinding['deliveries'],
  input: PhaseCompletionInput,
): boolean {
  if (
    binding.generation !== input.generation ||
    binding.conditionSetRevision !== input.policyRevision
  )
    return false;
  const actual = new Map(
    completionDeliveryDigests(input.upstream).map((entry) => [entry.recordId, entry.digest]),
  );
  const bound = new Map(
    (binding.deliveryDigests ?? []).map((entry) => [entry.recordId, entry.digest]),
  );
  return refs.every(
    (ref) =>
      binding.deliveries.some(
        (candidate) => candidate.level === ref.level && candidate.recordId === ref.recordId,
      ) &&
      actual.get(ref.recordId) !== undefined &&
      actual.get(ref.recordId) === bound.get(ref.recordId),
  );
}
