import type { CrEvidenceRef, CrProgressGate, CrProgressState, CrStepKey } from '@rogo/api-schemas';
import { readDoerDelivery, readReviewerVerdict } from '@rogo/api-schemas';
import { frozenValue } from '../../../../platform/core/domain/settings/frozen.js';
import { VERIFICATION_MAX_FAILURES } from '../../../../platform/core/domain/settings/review-limits.js';
import { resolveAssurance } from '../../../core/domain/assurance-level.js';
import { projectStepOutput } from '../../../core/domain/step-output-projection.js';
import type { WorkflowStepRow } from '../../../core/domain/workflow.js';
import { applyFindingAnswer } from '../../../core/review-protocol/finding-routing.js';
import { recordCorrectionDelivery } from '../../../core/state/design-correction-progress.js';
import {
  configureGateBudget,
  type GateBudgetView,
  gateBudgetView,
  rejectedGateCheck,
  reserveGateReview,
  retireGateReview,
  scheduledGateReview,
} from '../../../core/state/gate-accounting.js';
import type { GateCursor, GateMemory, RawExecuteResult } from './gate-cursor.js';
import type { ActivityContextLike } from './shared-steps.js';
import { assignEntry, entryOf, type StateRuntime } from './state-runtime.js';

type GateStep = Extract<WorkflowStepRow, { kind: 'gate_cycle' }>;

function freshMemory(): GateMemory {
  return {
    accumulated: [],
    recordIds: [],
    failedList: [],
    reviseOutputs: [],
    escalationPublished: false,
    mustFixOutstanding: false,
    noVerdictOutstanding: null,
    producerPanel: { last: { memberRecordIds: [], panelKeys: [] } },
  };
}

export function gateState(
  runtime: StateRuntime,
  row: GateStep,
  key: CrStepKey,
): NonNullable<ActivityContextLike['durableGate']> {
  return {
    async read(): Promise<GateCursor | null> {
      const gate = entryOf(runtime.state.gates, key);
      if (gate === undefined) return null;
      const bundle = await runtime.load(gate.failedListRef);
      const records = runtime.gateRecordsOf(key);
      const memory = {
        ...freshMemory(),
        ...(bundle['memory'] as Partial<GateMemory>),
        // Its attempts are the run's (8.4: read by placement at the run's first read), never saved.
        recordIds: records.recordIds,
        escalationPublished: gate.escalationPublished,
        mustFixOutstanding: gate.mustFixOutstanding,
      };
      if (
        records.acceptedRevise !== undefined &&
        memory.producerDeliveryRecordId !== records.acceptedRevise.recordId
      )
        throw new Error(`missing or superseded revision evidence for ${key}`);
      if (memory.findingProtocol !== gate.findingProtocol && gate.failedListRef !== null)
        throw new Error('gate finding protocol differs from its evidence');
      if (gate.findingProtocol === 2) memory.findingProtocol = 2;
      const raw = bundle['decided'];
      const decided = new Map<string, RawExecuteResult>(
        Array.isArray(raw) ? (raw as [string, RawExecuteResult][]) : [],
      );
      const at =
        gate.findingDecision === undefined
          ? cursorAt(gate)
          : applyFindingAnswer(memory, gate.findingDecision);
      return {
        phaseId: runtime.state.position.phaseId,
        stepIndex: row.stepIndex,
        stepId: row.id,
        at,
        cycle: gate.cycle,
        decided,
        memory,
      };
    },
    async write(
      candidate,
      outcome = 'open',
      rejectedLocalCheckCycle,
      forgetDecisions = [],
    ): Promise<void> {
      return runtime.exclusive(key, async () => {
        const previous = entryOf(runtime.state.gates, key);
        if (previous?.findingProtocol !== candidate.memory.findingProtocol)
          throw new Error('mixed finding protocol write');
        checkFindingProtocol(candidate);
        const cursor = await mergeDecisions(runtime, previous, candidate, forgetDecisions);
        const memory = cursor.memory;
        if (previous === undefined) runtime.resetGateRecords(key);
        const records = runtime.gateRecordsOf(key);
        memory.recordIds = [...new Set([...records.recordIds, ...memory.recordIds])];
        // Its producer's accepted revises: one more once a revise delivered past the last kept.
        const reviseRecordIds = records.reviseRecordIds;
        const reviseRecordId = memory.producerDeliveryRecordId ?? undefined;
        if (memory.reviseOutputs.length > reviseRecordIds.length && reviseRecordId !== undefined)
          reviseRecordIds.push(reviseRecordId);
        runtime.setGateRecords(key, { recordIds: memory.recordIds, reviseRecordIds });
        // The memory a re-entry reads, without its attempts (read by placement on a new run).
        const evidence = await runtime.save('failed_list', {
          memory: savedMemory(memory),
          decided: [...cursor.decided],
        });
        const cycle = cursor.cycle;
        const decisions = compactDecisions(cursor.decided);
        runtime.change((state) => {
          applyGate(runtime, state, row, key, {
            cursor,
            outcome,
            evidence,
            cycle,
            decisions,
            reviseRecordIds,
          });
          if (rejectedLocalCheckCycle !== undefined) {
            const gate = entryOf(state.gates, key);
            if (gate === undefined) throw new Error('local check has no canonical gate');
            Object.assign(gate, rejectedGateCheck(gateBudgetView(gate), rejectedLocalCheckCycle));
          }
        });
        // A parallel sibling can already be waiting on a human: no later scheduler
        // boundary is guaranteed to flush this completed validator's checkpoint.
        await runtime.checkpoint();
      });
    },
    budget() {
      const gate = entryOf(runtime.state.gates, key);
      return gate === undefined ? null : gateBudgetView(gate);
    },
    async configureBudget(reviewBase, checkBase, findingProtocol) {
      const checks =
        checkBase ??
        row.config.maxCheckFailures ??
        frozenValue(runtime.input.settings ?? null, VERIFICATION_MAX_FAILURES);
      return updateBudget(
        runtime,
        key,
        (gate) =>
          configureGateBudget(gate, {
            reviewBase,
            configuredReviewBase: row.config.maxCycles,
            checkBase: checks,
          }),
        () => ({
          ...freshGate(runtime.state.position.cycle, reviewBase, checks),
          ...(findingProtocol === 2 && { findingProtocol }),
        }),
      );
    },
    async reserveReview(cycle) {
      return updateBudget(runtime, key, (gate) => reserveGateReview(gateBudgetView(gate), cycle));
    },
    reviewScheduled(cycle) {
      // The final SDK scheduling interceptor invokes this synchronously. Never capture a
      // cursor here: a parallel reviewer may already have converted the same reservation.
      const gate = entryOf(runtime.state.gates, key);
      if (gate === undefined) throw new Error('review dispatch has no canonical gate');
      const next = scheduledGateReview(gateBudgetView(gate), cycle);
      if (next.reviewRounds === gate.reviewRounds) return;
      runtime.change((state) => {
        const live = entryOf(state.gates, key);
        if (live === undefined) throw new Error('review dispatch lost its canonical gate');
        Object.assign(live, scheduledGateReview(gateBudgetView(live), cycle));
      });
    },
    async retireUnusedReviewReservation(cycle) {
      await updateBudget(runtime, key, (gate) => retireGateReview(gateBudgetView(gate), cycle));
    },
    async exhaust(budget, resumeAt) {
      await updateBudget(runtime, key, (gate) => ({
        ...gateBudgetView(gate),
        exhaustedBudget: budget,
        exhaustedResumeAt: resumeAt,
      }));
      runtime.change((state) => {
        const gate = entryOf(state.gates, key);
        if (gate === undefined) throw new Error('exhaustion has no canonical gate');
        gate.at = 'exhausted';
        gate.outcome = 'exhausted';
        state.position.gateAt = 'exhausted';
      });
      await runtime.checkpoint();
    },
  };
}

async function updateBudget(
  runtime: StateRuntime,
  key: CrStepKey,
  change: (gate: CrProgressGate) => GateBudgetView,
  create?: () => CrProgressGate,
): Promise<GateBudgetView> {
  return runtime.exclusive(key, () => {
    let gate = entryOf(runtime.state.gates, key);
    if (gate === undefined && create !== undefined) {
      runtime.change((state) => {
        assignEntry(state.gates, key, create());
        state.position.gateAt = 'validators';
      });
      runtime.resetGateRecords(key);
      gate = entryOf(runtime.state.gates, key);
    }
    if (gate === undefined) throw new Error('gate accounting has no canonical owner');
    const next = change(gate);
    if (Object.entries(next).some(([field, value]) => Reflect.get(gate, field) !== value))
      runtime.change((state) => {
        const live = entryOf(state.gates, key);
        if (live === undefined) throw new Error('gate accounting lost its canonical owner');
        Object.assign(live, next);
      });
    return Promise.resolve(next);
  });
}

function checkFindingProtocol(cursor: GateCursor): void {
  const pin = cursor.memory.findingProtocol;
  for (const decision of cursor.decided.values()) {
    if (decision.status !== 'success' || decision.byPerson === true) continue;
    const verdict = readReviewerVerdict(decision.outputData);
    if (
      verdict.read.layout === 'delivery' &&
      verdict.identity.side === 'reviewer' &&
      verdict.run.findingProtocol !== pin
    )
      throw new Error('review does not match gate finding protocol');
  }
  const last = cursor.memory.reviseOutputs.at(-1);
  if (!last) return;
  const delivery = readDoerDelivery(last);
  if (delivery.read.layout === 'delivery' && delivery.run.findingProtocol !== pin)
    throw new Error('revision does not match gate finding protocol');
}

function cursorAt(gate: CrProgressGate): GateCursor['at'] {
  if (gate.at !== 'exhausted') return gate.at === 'revise' ? 'revise' : 'validators';
  if (gate.exhaustedResumeAt == null) throw new Error('exhausted gate has no resume stage');
  return gate.exhaustedResumeAt;
}

function freshGate(cycle: number, reviews: number, checks: number): CrProgressGate {
  return {
    cycle,
    at: 'validators',
    reviewRounds: 0,
    checkFailures: 0,
    roundAllowance: reviews,
    baseRoundAllowance: reviews,
    checkAllowance: checks,
    reviewReservedCycle: 0,
    reviewStartedCycle: 0,
    checkFailedCycle: 0,
    exhaustedBudget: null,
    exhaustedResumeAt: null,
    decisions: {},
    failedListRef: null,
    escalationPublished: false,
    mustFixOutstanding: false,
    noVerdictRef: null,
    producerPanelSeats: [],
    outcome: 'open',
    overrideRef: null,
  };
}

async function mergeDecisions(
  runtime: StateRuntime,
  previous: CrProgressGate | undefined,
  cursor: GateCursor,
  forgetDecisions: readonly string[],
): Promise<GateCursor> {
  if (
    previous?.at !== 'validators' ||
    cursor.at !== 'validators' ||
    previous.cycle !== cursor.cycle
  )
    return cursor;
  const bundle = await runtime.load(previous.failedListRef);
  const raw = bundle['decided'];
  const saved = Array.isArray(raw) ? (raw as [string, RawExecuteResult][]) : [];
  return {
    ...cursor,
    decided: new Map(
      [...saved, ...cursor.decided].filter(([type]) => !forgetDecisions.includes(type)),
    ),
  };
}

function compactDecisions(decided: GateCursor['decided']): CrProgressGate['decisions'] {
  const decisions: CrProgressGate['decisions'] = {};
  for (const [validator, result] of decided) {
    let verdict: CrProgressGate['decisions'][string]['verdict'] = null;
    if (result.status === 'success')
      verdict = result.outputData?.['decision'] === 'rejected' ? 'rejected' : 'approved';
    assignEntry(decisions, validator, {
      recordId: result.activityRecordId,
      status: result.status,
      verdict,
      ...(result.byPerson === true && { byPerson: true }),
      ...(result.sourceRef !== undefined && { sourceRef: result.sourceRef }),
    });
  }
  return decisions;
}
function gateAt(cursor: GateCursor, outcome: CrProgressGate['outcome']): CrProgressGate['at'] {
  if (outcome === 'exhausted') return 'exhausted';
  return outcome === 'passed' ? 'done' : cursor.at;
}

function lastDecisions(
  previous: CrProgressGate | undefined,
  decisions: CrProgressGate['decisions'],
  cycle: number,
): NonNullable<CrProgressGate['lastDecisions']> {
  const last = { ...previous?.lastDecisions };
  for (const [validator, decision] of Object.entries(decisions)) {
    if (decision.status === 'success') assignEntry(last, validator, { ...decision, cycle });
  }
  return last;
}
// The gate memory a re-entry reads back (`read`): everything but its attempts.
function savedMemory(memory: GateMemory): Record<string, unknown> {
  return Object.fromEntries(Object.entries(memory).filter(([field]) => field !== 'recordIds'));
}

function applyGate(
  runtime: StateRuntime,
  state: CrProgressState,
  row: GateStep,
  key: string,
  written: {
    cursor: GateCursor;
    outcome: 'open' | 'passed' | 'exhausted';
    evidence: CrEvidenceRef;
    cycle: number;
    decisions: CrProgressGate['decisions'];
    reviseRecordIds: readonly string[];
  },
): void {
  const { cursor, outcome, evidence, cycle, decisions, reviseRecordIds } = written;
  const at = gateAt(cursor, outcome);
  const latest = entryOf(state.gates, key);
  const sameRound = latest?.cycle === cycle && latest.at === at && at === 'validators';
  const baseRoundAllowance =
    latest === undefined ? row.config.maxCycles : latest.baseRoundAllowance;
  assignEntry(state.gates, key, {
    ...(latest?.findingProtocol === 2 && { findingProtocol: latest.findingProtocol }),
    cycle,
    at,
    reviewRounds: latest?.reviewRounds ?? 0,
    checkFailures: latest?.checkFailures ?? 0,
    roundAllowance: latest?.roundAllowance ?? row.config.maxCycles,
    ...(baseRoundAllowance === undefined ? {} : { baseRoundAllowance }),
    reviewReservedCycle: latest?.reviewReservedCycle ?? 0,
    reviewStartedCycle: latest?.reviewStartedCycle ?? 0,
    checkFailedCycle: latest?.checkFailedCycle ?? 0,
    exhaustedBudget: latest?.exhaustedBudget ?? null,
    exhaustedResumeAt: latest?.exhaustedResumeAt ?? null,
    checkAllowance:
      latest?.checkAllowance ??
      row.config.maxCheckFailures ??
      frozenValue(runtime.input.settings ?? null, VERIFICATION_MAX_FAILURES),
    decisions: sameRound ? { ...latest.decisions, ...decisions } : decisions,
    lastDecisions: lastDecisions(latest, decisions, cycle),
    failedListRef: evidence,
    ...(latest?.reviewedDeliveriesRef === undefined
      ? {}
      : { reviewedDeliveriesRef: latest.reviewedDeliveriesRef }),
    escalationPublished: cursor.memory.escalationPublished,
    mustFixOutstanding: cursor.memory.mustFixOutstanding,
    noVerdictRef: cursor.memory.noVerdictOutstanding === null ? null : evidence,
    producerPanelSeats: latest?.producerPanelSeats ?? [],
    outcome,
    overrideRef: latest?.overrideRef ?? null,
    ...(latest?.entryCycle !== undefined && { entryCycle: latest.entryCycle }),
  });
  state.position.cycle = cycle;
  state.position.gateAt = at;
  hoistGate(runtime, state, key, cursor.memory, reviseRecordIds);
  // Human waits at a gate end when the gate leaves that validator round.
  if (state.park?.kind === 'verdict_wait' && (cursor.at === 'revise' || outcome === 'passed'))
    state.park = null;
}
function hoistGate(
  runtime: StateRuntime,
  state: CrProgressState,
  key: string,
  memory: GateMemory,
  reviseRecordIds: readonly string[],
): void {
  const step = entryOf(state.steps, key);
  if (step !== undefined) {
    step.cycle = Math.max(step.cycle, state.position.cycle);
    for (const output of memory.reviseOutputs) hoistOutput(step, output);
  }
  const id = reviseRecordIds.at(-1);
  if (id === undefined) return;
  const prefix = state.position.phaseId === null ? 'cr/' : `phase:${state.position.phaseId}/`;
  const producerType = [
    ...runtime.input.definition.steps,
    ...runtime.input.phaseDefinition.steps,
  ].find((row) => row.id === key.slice(key.indexOf('/') + 1));
  if (producerType?.kind !== 'gate_cycle') return;
  const producer = Object.entries(state.steps).find(
    ([candidateKey, candidate]) =>
      candidateKey.startsWith(prefix) &&
      candidate.activityType === producerType.config.producerActivityType,
  )?.[1];
  if (producer === undefined) return;
  producer.deliveryRecordRef = { kind: 'activity_record', id };
  const openingKey = Object.entries(state.steps).find(
    ([, candidate]) => candidate === producer,
  )?.[0];
  if (openingKey !== undefined) recordCorrectionDelivery(state, openingKey, id);
  delete producer.resultRef;
  const output = memory.reviseOutputs.at(-1);
  // The producer's output is its accepted revise's, by its step (one-cr-store 8.4).
  if (output !== undefined && openingKey !== undefined)
    runtime.outputs.set(openingKey, projectStepOutput(output));
}
// The routing facts are read through the projection (`forWorkflow` first, a flat record's top level
// after), so a level record and a recorded one hoist the same way.
function hoistOutput(
  step: CrProgressState['steps'][string],
  output: Record<string, unknown> | null,
): void {
  const facts = projectStepOutput(output);
  const level = facts?.assuranceLevel;
  if (level === 1 || level === 2 || level === 3)
    step.assuranceLevel = Math.max(step.assuranceLevel ?? 1, level);
  if (facts?.oneWayDoor === true) step.oneWayDoor = true;
}

export function activityState(runtime: StateRuntime, row: WorkflowStepRow): ActivityContextLike {
  const phaseId = runtime.state.position.phaseId;
  const key = runtime.key;
  const context: ActivityContextLike & { currentStepId: string; currentCycle: number } = {
    correlationId: runtime.state.correlationId,
    changeRequestId: runtime.state.crId,
    currentPhaseId: phaseId,
    stepResults: runtime.resultMap(phaseId),
    inheritedAssurance:
      phaseId === null
        ? correctionAssurance(runtime, key)
        : (() => {
            const outputs = [...runtime.resultMap(null).values()].map(
              (result) => result.outputData,
            );
            const assurance = resolveAssurance(outputs);
            return {
              assuranceLevel: assurance.level,
              assuranceLevelPinned: assurance.pinned,
              oneWayDoor: outputs.some((output) => projectStepOutput(output)?.oneWayDoor === true),
            };
          })(),
    currentStepId: row.id,
    get currentCycle() {
      return runtime.state.position.cycle;
    },
    set currentCycle(cycle: number) {
      // Gate write owns its cursor; this property is only the executor's transport identity.
      if (runtime.state.position.cycle === cycle) return;
      runtime.change((state) => {
        state.position.cycle = cycle;
        const gate = entryOf(state.gates, key);
        if (gate !== undefined) gate.cycle = cycle;
        const step = entryOf(state.steps, key);
        if (step !== undefined) step.cycle = Math.max(step.cycle, cycle);
      });
    },
    durablePanel: {
      read(activityType, cycle) {
        return (
          entryOf(runtime.state.panels, `${key}:cycle:${String(cycle)}:${activityType}`)?.seats ??
          []
        );
      },
      write(activityType, cycle, seats) {
        runtime.change((state) => {
          assignEntry(state.panels, `${key}:cycle:${String(cycle)}:${activityType}`, {
            stepKey: key,
            cycle,
            seats: [...seats],
          });
        });
      },
    },
    ...(row.kind === 'gate_cycle' && { durableGate: gateState(runtime, row, key) }),
  };
  return context;
}

function correctionAssurance(runtime: StateRuntime, key: string): Record<string, unknown> | null {
  const step = entryOf(runtime.state.steps, key);
  if (step?.incomingCorrection === undefined) return null;
  return {
    assuranceLevel: step.assuranceLevel ?? 2,
    assuranceLevelPinned: step.assurancePinned === true,
    oneWayDoor: step.oneWayDoor === true,
  };
}
