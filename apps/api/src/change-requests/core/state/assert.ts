import type { CrProgressState } from '@rogo/api-schemas';

import { CR_STATE_MAX_BYTES, CR_STATE_REJECTED_LIMIT } from '@rogo/api-schemas/cr-state-values';

import type { DefinitionSnapshot } from '../domain/definition-snapshot.js';
import { ownerContinuesAcrossBudget } from './budget-continuation.js';
import { currentStepKey } from './status.js';

export interface CrStateTransitionContext {
  invalidatedStepKeys?: readonly string[];
  generationReserved?: number;
  // The change request's frozen definition, where the caller holds it (the workflow's runtime):
  // an eligible active execution is then held to its row's budget-continuation declaration.
  definition?: DefinitionSnapshot;
}

export class CrStateInvariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CrStateInvariantError';
  }
}

export class CrStateSizeError extends CrStateInvariantError {
  constructor(
    readonly bytes: number,
    readonly limit: number,
  ) {
    super(`change-request state uses ${String(bytes)} bytes; limit is ${String(limit - 1)}`);
    this.name = 'CrStateSizeError';
  }
}

export function crStateBytes(state: CrProgressState): number {
  return new TextEncoder().encode(JSON.stringify(state)).byteLength;
}

function requireState(condition: boolean, message: string): asserts condition {
  if (!condition) throw new CrStateInvariantError(message);
}

export function assertCrState(
  state: CrProgressState,
  previous?: CrProgressState,
  context: CrStateTransitionContext = {},
): void {
  assertJson(state);
  requireState(supportedVersion(state.schemaVersion), 'unsupported CR state schema');
  requireState(
    state.rejected.length <= CR_STATE_REJECTED_LIMIT,
    'refusal history exceeds its bound',
  );
  requireState(
    [state.generation, state.executionEpoch, state.seq].every((value) => nonnegativeInteger(value)),
    'invalid state sequence or generation',
  );
  const bytes = crStateBytes(state);
  if (bytes >= CR_STATE_MAX_BYTES) throw new CrStateSizeError(bytes, CR_STATE_MAX_BYTES);
  assertPause(state, previous);
  assertPosition(state);
  assertCollections(state, context.definition);
  assertDesignCorrection(state);
  if (state.lifecycle.kind === 'terminal') {
    requireState(state.park === null, 'terminal state has an actionable park');
    requireState(state.inputs.length === 0, 'terminal state has queued inputs');
  }
  if (state.lifecycle.kind === 'draft') {
    requireState(state.park === null, 'draft state has an actionable park');
    requireState(state.position.crStepKey === null, 'draft state has an active step');
  }
  if (previous !== undefined) assertProgress(state, previous, context);
}

function assertDesignCorrection(state: CrProgressState): void {
  if (state.designCorrectionHistoryRef !== undefined)
    requireState(
      state.designCorrectionHistoryRef.kind === 'record_bundle',
      'design correction history has an invalid evidence owner',
    );
  const operation = state.designCorrection;
  if (operation === undefined) {
    requireState(
      Object.values(state.steps).every((step) => step.incomingCorrection === undefined),
      'incoming correction has no canonical operation',
    );
    return;
  }
  requireState(
    operation.ref.kind === 'record_bundle' &&
      (operation.previousRef === undefined || operation.previousRef.kind === 'record_bundle'),
    'design correction has an invalid evidence owner',
  );
  requireState(
    operation.generation === state.generation && operation.executionEpoch === state.executionEpoch,
    'design correction fence differs from state',
  );
  requireState(
    operation.targetKeys.length > 0 &&
      operation.targetKeys.length <= 20 &&
      new Set(operation.targetKeys).size === operation.targetKeys.length,
    'design correction targets are unbounded or repeated',
  );
  requireState(
    entryOf(state.steps, operation.originGateKey)?.kind === 'gate_cycle',
    'design correction origin is not a gate',
  );
  if (operation.stage !== 'reopened')
    requireState(
      currentStepKey(state) === operation.originGateKey,
      'retained correction left its origin before preparation',
    );
  assertCorrectionProgress(state, operation);
  for (const [key, step] of Object.entries(state.steps)) {
    const incoming = step.incomingCorrection;
    if (incoming === undefined) continue;
    requireState(
      operation.stage === 'reopened' &&
        step.kind === 'activity' &&
        incoming.targetKey === key &&
        incoming.ref.kind === 'record_bundle' &&
        incoming.ref.id === operation.ref.id,
      'incoming correction differs from canonical operation',
    );
  }
}

function assertCorrectionProgress(
  state: CrProgressState,
  operation: NonNullable<CrProgressState['designCorrection']>,
): void {
  for (const [key, progress] of Object.entries(operation.progress ?? {})) {
    requireState(
      entryOf(state.steps, key)?.kind === 'activity' &&
        entryOf(state.steps, progress.reviewGateKey)?.kind === 'gate_cycle',
      'correction progress has no exact opening or review gate',
    );
    requireState(
      Number.isSafeInteger(progress.minimumReviewCycle) && progress.minimumReviewCycle > 0,
      'correction progress has an invalid review floor',
    );
    if (progress.stage !== 'pending')
      requireState(
        progress.deliveryRef?.kind === 'activity_record' &&
          progress.deliveryRef.id === entryOf(state.steps, key)?.deliveryRecordRef?.id,
        'correction progress has no exact delivered record',
      );
    if (progress.stage === 'resolved')
      requireState(
        (progress.reviewRefs?.length ?? 0) > 0 &&
          (progress.reviewRefs?.length ?? 0) <= 20 &&
          progress.reviewRefs?.every((ref) => ref.kind === 'activity_record') === true,
        'resolved correction has no accepted review identities',
      );
    if (progress.stage === 'overridden')
      requireState(
        progress.overrideRef !== undefined,
        'overridden correction has no person evidence',
      );
  }
}

function assertPause(state: CrProgressState, previous?: CrProgressState): void {
  const since = state.control.pausedSince;
  requireState(
    state.control.paused
      ? typeof since === 'string' &&
          since.includes('T') &&
          since.endsWith('Z') &&
          Number.isFinite(Date.parse(since))
      : since === null,
    'pause intent and timestamp disagree',
  );
  if (previous?.control.paused === true && state.control.paused)
    requireState(since === previous.control.pausedSince, 'active pause timestamp changed');
}

function assertPosition(state: CrProgressState): void {
  const p = state.position;
  if (p.crStepKey === null) {
    requireState(p.crStepIndex === -1, 'missing CR step has an index');
  } else {
    requireState(p.crStepKey.startsWith('cr/'), 'CR position names a phase step');
    requireState(
      entryOf(state.steps, p.crStepKey)?.stepIndex === p.crStepIndex,
      'CR position is not in its definition',
    );
  }
  if (p.phaseId === null) {
    requireState(
      p.phaseIndex === -1 && p.phaseStepKey === null && p.phaseStepIndex === -1,
      'phase position has no phase',
    );
  } else {
    requireState(
      state.phases[p.phaseIndex]?.id === p.phaseId,
      'phase position does not name its phase',
    );
    if (p.phaseStepKey === null)
      requireState(p.phaseStepIndex === -1, 'missing phase step has an index');
    else {
      requireState(
        p.phaseStepKey.startsWith(`phase:${p.phaseId}/`),
        'phase step belongs to another phase',
      );
      requireState(
        entryOf(state.steps, p.phaseStepKey)?.stepIndex === p.phaseStepIndex,
        'phase position is not in its definition',
      );
    }
  }
  const key = currentStepKey(state);
  assertPark(state);
  if (p.gateAt !== null) {
    const gate = key === null ? undefined : entryOf(state.gates, key);
    requireState(gate?.at === p.gateAt, 'gate position has no matching gate');
    requireState(gate.cycle === p.cycle, 'gate cycle differs from position');
  }
}

function assertPark(state: CrProgressState): void {
  const key = currentStepKey(state);
  if (state.park !== null) {
    requireState(state.lifecycle.kind === 'active', 'only an active state may park');
    requireState(
      state.park.stepKey === key && state.park.cycle === state.position.cycle,
      'park does not match current step and cycle',
    );
    requireState(state.park.allowedInputs.length > 0, 'park has no allowed release');
    requireState(
      new Set(state.park.allowedInputs).size === state.park.allowedInputs.length,
      'park repeats an allowed input',
    );
    if (state.park.kind === 'exhausted') {
      requireState(
        !state.park.allowedInputs.includes('resume'),
        'exhausted park allows an ungranted resume',
      );
      requireState(
        entryOf(state.gates, state.park.stepKey) !== undefined,
        'exhausted park has no gate',
      );
    }
    if (state.park.kind === 'stepped_in') {
      requireState(!state.park.allowedInputs.includes('resume'), 'step-in allows generic resume');
    }
  }
}

function assertAcceptedDelivery(step: CrProgressState['steps'][string]): void {
  if (step.deliveryRecordRef !== undefined)
    requireState(
      step.kind === 'activity' && step.deliveryRecordRef.kind === 'activity_record',
      'accepted delivery does not name a producer record',
    );
}

function assertCollections(
  state: CrProgressState,
  definition: DefinitionSnapshot | undefined,
): void {
  const phaseIds = state.phases.map((phase) => phase.id);
  const phaseNumbers = state.phases.map((phase) => phase.number);
  requireState(new Set(phaseIds).size === phaseIds.length, 'phase identities repeat');
  requireState(new Set(phaseNumbers).size === phaseNumbers.length, 'phase numbers repeat');
  requireState(
    phaseNumbers.every((number, i) => i === 0 || number > (phaseNumbers[i - 1] ?? 0)),
    'phases are out of pipeline order',
  );
  for (const [key, step] of Object.entries(state.steps)) {
    assertActiveExecutions(state, key, step, definition);
    assertAcceptedDelivery(step);
    requireState(
      !['draft', 'blocked', 'paused', 'stepped_in', 'completed', 'failed', 'cancelled'].includes(
        step.statusOnEntry,
      ),
      `step ${key} has a lifecycle status as its entry status`,
    );
    requireState(
      nonnegativeInteger(step.cycle) && nonnegativeInteger(step.stepIndex),
      `step ${key} has an invalid cycle or index`,
    );
    if (key.startsWith('phase:'))
      requireState(
        phaseIds.some((id) => key.startsWith(`phase:${id}/`)),
        `step ${key} belongs to an unknown phase`,
      );
  }
  for (const [key, gate] of Object.entries(state.gates)) {
    requireState(entryOf(state.steps, key)?.kind === 'gate_cycle', `gate ${key} has no gate step`);
    requireState(
      [
        gate.cycle,
        gate.reviewRounds,
        gate.checkFailures,
        gate.roundAllowance,
        gate.checkAllowance,
        gate.baseRoundAllowance ?? 0,
        gate.reviewReservedCycle ?? 0,
        gate.reviewStartedCycle ?? 0,
        gate.checkFailedCycle ?? 0,
      ].every((value) => nonnegativeInteger(value)),
      `gate ${key} has an invalid count`,
    );
    requireState(gate.cycle > 0, `gate ${key} has no cycle`);
    requireState(
      gate.roundAllowance >= (gate.baseRoundAllowance ?? 0),
      `gate ${key} review allowance is below base`,
    );
    requireState(
      [
        gate.reviewReservedCycle ?? 0,
        gate.reviewStartedCycle ?? 0,
        gate.checkFailedCycle ?? 0,
      ].every((marker) => marker <= gate.cycle),
      `gate ${key} marker exceeds its physical cycle`,
    );
    requireState(
      (gate.reviewStartedCycle ?? 0) === 0 || gate.reviewRounds > 0,
      `gate ${key} dispatched review has no charge`,
    );
    requireState(
      (gate.checkFailedCycle ?? 0) === 0 || gate.checkFailures > 0,
      `gate ${key} rejected check has no charge`,
    );
    requireState(
      gate.baseRoundAllowance === undefined || gate.checkFailures <= gate.cycle,
      `gate ${key} consumed more check failures than execution cycles`,
    );
    requireState(
      (gate.reviewReservedCycle ?? 0) === 0 || gate.reviewReservedCycle !== gate.reviewStartedCycle,
      `gate ${key} charged review retains its reservation`,
    );
    if (gate.baseRoundAllowance !== undefined && gate.outcome === 'exhausted') {
      requireState(
        gate.exhaustedBudget === 'review' || gate.exhaustedBudget === 'checks',
        `gate ${key} exhaustion has no budget`,
      );
      requireState(
        gate.exhaustedResumeAt === 'validators' || gate.exhaustedResumeAt === 'revise',
        `gate ${key} exhaustion has no resume stage`,
      );
    }
    for (const decision of Object.values(gate.lastDecisions ?? {})) {
      requireState(
        nonnegativeInteger(decision.cycle) && decision.cycle > 0 && decision.cycle <= gate.cycle,
        `gate ${key} last decision has an invalid cycle`,
      );
    }
    requireState(
      gate.cycle >= gate.reviewRounds,
      `gate ${key} consumed more review rounds than execution cycles`,
    );
    requireState(
      gate.outcome !== 'exhausted' || gate.at === 'exhausted',
      `gate ${key} exhaustion has no cursor`,
    );
    requireState(
      gate.outcome !== 'overridden' || gate.overrideRef !== null,
      `gate ${key} override has no evidence`,
    );
  }
  for (const panel of Object.values(state.panels)) {
    requireState(
      entryOf(state.steps, panel.stepKey) !== undefined,
      'panel belongs to an unknown step',
    );
    requireState(
      new Set(panel.seats.map((seat) => seat.key)).size === panel.seats.length,
      'panel seat keys repeat',
    );
  }
  for (const [key, counters] of Object.entries(state.counters)) {
    requireState(entryOf(state.steps, key) !== undefined, 'counter belongs to an unknown step');
    requireState(
      Object.values(counters).every((value) => nonnegativeInteger(value)),
      'counter has an invalid count',
    );
  }
  const inputIds = state.inputs.map((input) => input.id);
  const sourceIds = state.inputs.map((input) => `${input.source.kind}:${input.source.id}`);
  requireState(new Set(inputIds).size === inputIds.length, 'queued input identities repeat');
  requireState(new Set(sourceIds).size === sourceIds.length, 'queued source identities repeat');
  requireState(
    state.inputs.every((input) => input.generation === state.generation),
    'queued input names another generation',
  );
}

// An eligible active execution is the single main seat of a doer that continues over its budget
// ceiling. Which doer continues is its frozen row's declaration (`ownerContinuesAcrossBudget`), held
// where the caller has the frozen definition — the workflow, the only writer of active executions,
// which allocates one only for such a doer (`continuationOwnerFor`). A caller without it (a stored
// projection read back, a seed) holds the seat only: the state alone does not say which rows
// declare it.
function assertActiveExecutions(
  state: CrProgressState,
  key: string,
  step: CrProgressState['steps'][string],
  definition: DefinitionSnapshot | undefined,
): void {
  const entries = Object.entries(step.activeExecutions ?? {});
  requireState(entries.length <= 4, `step ${key} has too many active execution seats`);
  if (step.continuationRef !== undefined)
    requireState(
      step.continuationRef.kind === 'record_bundle',
      `step ${key} continuation ledger has the wrong evidence kind`,
    );
  for (const [recordId, active] of entries) {
    const owner = active.owner;
    requireState(
      state.lifecycle.kind === 'active' && step.status === 'running',
      `step ${key} has an inactive execution owner`,
    );
    requireState(
      owner.changeRequestId === state.crId &&
        owner.generation === state.generation &&
        owner.executionEpoch === state.executionEpoch,
      `step ${key} active execution belongs to another generation`,
    );
    requireState(
      owner.stepKey === key &&
        currentStepKey(state) === key &&
        owner.cycle === state.position.cycle,
      `step ${key} active execution has a stale physical owner`,
    );
    requireState(
      owner.activityRecordId === recordId,
      `step ${key} active execution has no exact preallocated record`,
    );
    requireState(
      !active.eligible ||
        ((definition === undefined || ownerContinuesAcrossBudget(owner, definition)) &&
          owner.seat.kind === 'single' &&
          owner.seat.key === 'main'),
      `step ${key} continuation seat is not eligible`,
    );
  }
}

function assertProgress(
  state: CrProgressState,
  previous: CrProgressState,
  context: CrStateTransitionContext,
): void {
  requireState(state.crId === previous.crId, 'transition changed CR identity');
  requireState(
    state.definitionHash === previous.definitionHash,
    'transition changed frozen definition',
  );
  if (state.generation === previous.generation) {
    requireState(
      state.seq > previous.seq || JSON.stringify(state) === JSON.stringify(previous),
      'transition did not advance sequence',
    );
    requireState(state.executionEpoch >= previous.executionEpoch, 'execution epoch regressed');
  } else {
    requireState(
      context.generationReserved === state.generation &&
        state.generation === previous.generation + 1 &&
        state.seq === 0,
      'new generation was not explicitly reserved',
    );
  }
  const cleared = new Set(context.invalidatedStepKeys);
  assertStepProgress(state, previous, cleared);
  assertGateProgress(state, previous, cleared);
  assertCounterProgress(state, previous, cleared);
  // A failed or cancelled state moves only by its restart (a redo), into the next generation
  // reserved above. A completed one never moves.
  const endedRestart =
    previous.lifecycle.kind === 'terminal' &&
    (previous.lifecycle.outcome === 'failed' || previous.lifecycle.outcome === 'cancelled') &&
    state.generation === previous.generation + 1 &&
    state.lifecycle.kind === 'active';
  if (previous.lifecycle.kind === 'terminal' && !endedRestart)
    requireState(JSON.stringify(state) === JSON.stringify(previous), 'terminal state advanced');
}

function assertStepProgress(
  state: CrProgressState,
  previous: CrProgressState,
  cleared: ReadonlySet<string>,
): void {
  for (const [key, before] of Object.entries(previous.steps)) {
    if (cleared.has(key)) continue;
    const after = entryOf(state.steps, key);
    requireState(after !== undefined, `transition removed uncleared step ${key}`);
    requireState(after.cycle >= before.cycle, `step ${key} cycle regressed`);
    requireState(
      (after.assuranceLevel ?? 1) >= (before.assuranceLevel ?? 1),
      `step ${key} assurance regressed`,
    );
    requireState(
      before.oneWayDoor !== true || after.oneWayDoor === true,
      `step ${key} lost one-way-door fact`,
    );
    requireState(
      before.assurancePinned !== true || after.assurancePinned === true,
      `step ${key} lost assurance pin`,
    );
  }
}

function assertGateProgress(
  state: CrProgressState,
  previous: CrProgressState,
  cleared: ReadonlySet<string>,
): void {
  for (const [key, before] of Object.entries(previous.gates)) {
    if (cleared.has(key)) continue;
    const after = entryOf(state.gates, key);
    requireState(after !== undefined, `transition removed uncleared gate ${key}`);
    requireState(before.findingProtocol === after.findingProtocol, 'gate finding protocol changed');
    for (const count of [
      'cycle',
      'reviewRounds',
      'checkFailures',
      'roundAllowance',
      'checkAllowance',
      'reviewStartedCycle',
      'checkFailedCycle',
    ] as const)
      requireState(
        (count === 'roundAllowance' &&
          before.baseRoundAllowance === undefined &&
          before.reviewRounds === 0) ||
          (entryOf(after, count) ?? 0) >= (entryOf(before, count) ?? 0),
        `gate ${key} ${count} regressed`,
      );
    requireState(
      !before.escalationPublished || after.escalationPublished,
      `gate ${key} lost escalation fact`,
    );
  }
}

function assertCounterProgress(
  state: CrProgressState,
  previous: CrProgressState,
  cleared: ReadonlySet<string>,
): void {
  for (const [key, before] of Object.entries(previous.counters)) {
    if (cleared.has(key)) continue;
    const after = entryOf(state.counters, key);
    requireState(after !== undefined, `transition removed uncleared counters ${key}`);
    for (const counter of ['continuations', 'interruptResumes', 'retries'] as const)
      requireState(
        (entryOf(after, counter) ?? 0) >= (entryOf(before, counter) ?? 0),
        `counter ${key}.${counter} regressed`,
      );
  }
}

function nonnegativeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function assertJson(value: unknown, ancestors = new Set<object>()): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    requireState(Number.isFinite(value), 'state contains a non-finite number');
    return;
  }
  requireState(typeof value === 'object', 'state contains a non-JSON value');
  requireState(!ancestors.has(value), 'state contains a cycle');
  ancestors.add(value);
  if (Array.isArray(value)) {
    for (const entry of value) assertJson(entry, ancestors);
    ancestors.delete(value);
    return;
  }
  requireState(
    Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null,
    'state contains a non-JSON object',
  );
  for (const [key, entry] of Object.entries(value)) {
    requireState(
      key !== 'outputData' &&
        key !== 'payload' &&
        key !== 'finalText' &&
        key !== 'errorMessage' &&
        key !== 'failedList',
      'state contains an external payload',
    );
    assertJson(entry, ancestors);
  }
  ancestors.delete(value);
}

function supportedVersion(value: number): boolean {
  return value === 1;
}
function entryOf<T>(entries: Readonly<Record<string, T>>, key: string): T | undefined {
  return new Map(Object.entries(entries)).get(key);
}
