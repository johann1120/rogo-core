/* eslint-disable sonarjs/cognitive-complexity, security/detect-object-injection -- Explicit translation of trusted legacy test declarations, never a reader fallback. */
// Test-only migration of legacy scenario declarations. Called explicitly by fixture setup;
// production readers never construct a projection from records, statuses or events.
import type {
  CrProgressState,
  CrState,
  CrStateGate,
  CrStatePark,
  CrViewRun,
} from '@rogo/api-schemas';
import {
  parseMemberStepId,
  parsePhaseStepId,
  parseStepKey,
} from '../../src/change-requests/core/deliverables/layout.js';
import type { DefinitionSnapshot } from '../../src/change-requests/core/domain/definition-snapshot.js';
import { hashDefinitions } from '../../src/change-requests/core/domain/definition-snapshot.js';
import { readPhaseCloserBlock } from '../../src/change-requests/core/domain/phase-closer-block.js';
import type { Seat } from '../../src/change-requests/core/domain/run-history.js';
import {
  STEP_INTERRUPTION_CAUSES,
  type WorkflowStepRow,
} from '../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { withRetiredValidatorsRun } from '../../src/change-requests/core/pipeline/retired-validators-run.js';
import { createCrState } from '../../src/change-requests/core/state/create.js';
import { projectionStatus } from '../../src/change-requests/core/state/view.js';
import { seedFakeCrEvidence } from '../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import {
  placeFakeRecord,
  seedFakeRound,
  seedFakeRun,
} from '../../src/shared/core/ports/__fakes__/fake-cr-runs.js';
import type { InMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

interface FixtureRecord {
  id: string;
  activityType: string;
  phaseId?: string | null;
  status: string;
  stepKey?: string | null;
  cycle?: number | null;
  inputData?: Record<string, unknown> | null;
  outputData?: Record<string, unknown> | null;
  errorMessage?: string | null;
  deliveryError?: string | null;
  createdAt?: Date;
  startedAt?: Date | null;
}
interface FixtureEvent {
  eventType: string;
  eventData: Record<string, unknown>;
  occurredAt: Date;
  eventId?: string | null;
  id?: string;
  entityId?: string | null;
}
interface FixturePhase {
  id: string;
  number?: number;
  phaseNumber?: number;
  name?: string;
  phaseName?: string;
  description?: string | null;
  status: string;
}
interface FixtureTicket {
  id: string;
  activityType: string;
  kind: string;
  phaseId?: string | null;
  createdAt: Date;
}
export interface CrFixtureInput {
  crId: string;
  status: string;
  definition?: DefinitionSnapshot | null | undefined;
  records?: readonly FixtureRecord[];
  events?: readonly FixtureEvent[];
  phases?: readonly FixturePhase[];
  tickets?: readonly FixtureTicket[];
  stepIn?:
    | { id: string; by: string; since: Date; conversationId: string | null }
    | null
    | undefined;
  stop?:
    | {
        stopAfter: string | null;
        stoppedAt: Date | null;
        releasedBy: string | null;
        releasedAt: Date | null;
      }
    | undefined;
  updatedAt?: Date;
  completedAt?: Date | null;
  prUrl?: string | null;
}
// Today's tables, with a gate's retired validators put back where the fixture's records name
// them: the definition a change request that ran them froze.
function definitionRunBy(
  records: readonly { activityType: string; phaseId?: string | null; inputData?: unknown }[],
) {
  const naming = (inPhase: boolean) =>
    records
      .filter((record) => (record.phaseId != null) === inPhase)
      .map((record) => ({ activityType: record.activityType, inputData: null }));
  return {
    cr: withRetiredValidatorsRun(buildDefaultDefinition('cr'), naming(false)),
    phase: withRetiredValidatorsRun(buildDefaultDefinition('phase'), naming(true)),
  };
}

export function materializeCrFixture(input: CrFixtureInput) {
  const records = [...(input.records ?? [])].toSorted((a, b) => timeOf(a) - timeOf(b));
  const definition = input.definition ?? definitionRunBy(records);
  const events = [...(input.events ?? [])].toSorted(
    (a, b) => a.occurredAt.getTime() - b.occurredAt.getTime(),
  );
  const evidence = new Map<string, { kind: string; payload: Record<string, unknown> }>();
  // The fixture's own snapshot: its record ids stated (`installCrFixture` places the records so the
  // store's derivation reads them back).
  const state = createCrState({
    crId: input.crId,
    definitionHash: hashDefinitions({ cr: definition.cr, phase: definition.phase }),
    lifecycle: input.status === 'draft' ? 'draft' : 'active',
  }) as CrState;
  state.seq = 1;
  for (const row of definition.cr.steps) define(state, row, null);
  for (const [index, phase] of (input.phases ?? []).entries()) {
    state.phases.push({
      id: phase.id,
      number: phase.number ?? phase.phaseNumber ?? index + 1,
      name: phase.name ?? phase.phaseName ?? `Phase ${String(index + 1)}`,
      description: phase.description ?? null,
      status: phaseStatus(phase.status),
    });
  }
  for (const record of records) {
    if (
      (input.phases?.length ?? 0) > 0 ||
      record.phaseId == null ||
      state.phases.some((phase) => phase.id === record.phaseId)
    )
      continue;
    const parsed = parseRecord(record);
    const number = parsed?.phaseNumber ?? state.phases.length + 1;
    state.phases.push({
      id: record.phaseId,
      number,
      name: `Phase ${String(number)}`,
      description: null,
      status: 'in_progress',
    });
  }
  state.phases = state.phases.toSorted((a, b) => a.number - b.number);
  for (const phase of state.phases)
    for (const row of definition.phase.steps) define(state, row, phase.id);
  const byRecord = new Map(records.map((record) => [record.id, locate(record, definition)]));
  for (const record of records) {
    const located = byRecord.get(record.id);
    if (located == null) continue;
    const key = canonical(located.row.id, record.phaseId ?? null);
    const step = state.steps[key];
    if (step === undefined) continue;
    step.recordIds.push(record.id);
    step.cycle = cycleOf(record);
    step.status = stepStatus(record.status);
    const level = record.outputData?.['assuranceLevel'];
    if (level === 1 || level === 2 || level === 3)
      step.assuranceLevel = Math.max(step.assuranceLevel ?? 1, level);
  }
  const latest = records.findLast((record) => byRecord.get(record.id) != null);
  let located = latest === undefined ? null : (byRecord.get(latest.id) ?? null);
  let phaseId = latest?.phaseId ?? null;
  let activityType: string | null = latest?.activityType ?? null;
  const pending = input.tickets?.[0];
  if (located === null && pending !== undefined) {
    const rows = pending.phaseId == null ? definition.cr.steps : definition.phase.steps;
    const row = rows.find((candidate) =>
      candidate.kind === 'activity'
        ? candidate.activityType === pending.activityType
        : candidate.kind === 'gate_cycle' &&
          candidate.config.validatorActivityTypes.includes(pending.activityType),
    );
    if (row !== undefined) {
      located = { row };
      phaseId = pending.phaseId ?? null;
      activityType = pending.activityType;
    }
  }
  const statusPosition = ![
    'blocked',
    'paused',
    'stepped_in',
    'completed',
    'failed',
    'cancelled',
    'draft',
  ].includes(input.status);
  if (statusPosition && located?.row.config.statusOnEntry !== input.status && phaseId === null) {
    const row = definition.cr.steps.find(
      (candidate) => candidate.config.statusOnEntry === input.status,
    );
    located = row === undefined ? null : { row };
    activityType = null;
  }
  const lastBlock = events.findLast((event) => event.eventType === 'cr.blocked');
  const intoBlocked = events.findLast(
    (event) => event.eventType === 'cr.state.changed' && event.eventData['toStatus'] === 'blocked',
  );
  const activeBlock =
    input.status === 'blocked' &&
    lastBlock !== undefined &&
    (intoBlocked === undefined || lastBlock.occurredAt >= intoBlocked.occurredAt)
      ? lastBlock
      : null;
  if (activeBlock !== null) {
    const data = activeBlock.eventData;
    const gate = object(data['gate']);
    phaseId = activeBlock.entityId === input.crId ? null : (activeBlock.entityId ?? null);
    if (typeof gate?.['phaseId'] === 'string') phaseId = gate['phaseId'];
    if (phaseId !== null && !state.phases.some((phase) => phase.id === phaseId)) {
      state.phases.push({
        id: phaseId,
        number: state.phases.length + 1,
        name: 'Declared park phase',
        description: null,
        status: 'in_progress',
      });
      for (const phaseRow of definition.phase.steps) define(state, phaseRow, phaseId);
    }
    const rows = phaseId === null ? definition.cr.steps : definition.phase.steps;
    const row = rows.find((candidate) => candidate.stepIndex === data['stepIndex']);
    if (row !== undefined) located = { row };
    activityType =
      typeof data['activityType'] === 'string'
        ? data['activityType']
        : (latest?.activityType ?? null);
  }
  if (input.status !== 'draft' && located !== null) {
    const key = canonical(located.row.id, phaseId);
    const cycle = latest === undefined ? 1 : cycleOf(latest);
    state.position = {
      ...state.position,
      crStepKey: phaseId === null ? key : childKey(definition),
      crStepIndex: phaseId === null ? located.row.stepIndex : childIndex(definition),
      phaseId,
      phaseIndex: phaseId === null ? -1 : state.phases.findIndex((phase) => phase.id === phaseId),
      phaseStepKey: phaseId === null ? null : key,
      phaseStepIndex: phaseId === null ? -1 : located.row.stepIndex,
      activityType,
      cycle,
    };
  }
  const level =
    records
      .map((record) => record.outputData?.['assuranceLevel'])
      .findLast((value) => value === 1 || value === 2 || value === 3) ?? 2;
  for (const [key, step] of Object.entries(state.steps)) {
    if (step.kind !== 'gate_cycle') continue;
    const rows = key.startsWith('cr/') ? definition.cr.steps : definition.phase.steps;
    const row = rows.find((candidate) => candidate.stepIndex === step.stepIndex);
    if (row?.kind !== 'gate_cycle') continue;
    const cycle = Math.max(1, step.cycle);
    const ownRecords = records.filter(
      (record) =>
        step.recordIds.includes(record.id) && cycleOf(record) === cycle && !member(record),
    );
    const gate: CrStateGate = {
      cycle,
      at: 'validators',
      reviewRounds: cycle,
      checkFailures: 0,
      roundAllowance:
        row.config.discountable === true && level === 1
          ? Math.min(row.config.maxCycles, row.config.l1MaxCycles ?? 2)
          : row.config.maxCycles,
      checkAllowance: 5,
      decisions: {},
      lastDecisions: {},
      recordIds: ownRecords.map((record) => record.id),
      accumulatedRecordIds: step.recordIds,
      reviseRecordIds: [],
      failedListRef: null,
      escalationPublished: false,
      mustFixOutstanding: false,
      noVerdictRef: null,
      producerPanelSeats: [],
      outcome: 'open',
      overrideRef: null,
    };
    for (const record of records.filter(
      (candidate) => step.recordIds.includes(candidate.id) && !member(candidate),
    )) {
      if (!row.config.validatorActivityTypes.includes(record.activityType)) continue;
      const decision = record.outputData?.['decision'];
      if (decision !== 'approved' && decision !== 'rejected') continue;
      const result: CrStateGate['decisions'][string] = {
        recordId: record.id,
        verdict: decision,
        status: record.status === 'success' ? ('success' as const) : ('failed' as const),
      };
      if (cycleOf(record) === cycle) gate.decisions[record.activityType] = result;
      if (gate.lastDecisions !== undefined)
        gate.lastDecisions[record.activityType] = { ...result, cycle: cycleOf(record) };
    }
    state.gates[key] = gate;
  }
  if (input.status === 'paused') {
    state.control.paused = true;
    state.control.pausedSince = (input.updatedAt ?? new Date('2026-09-28T09:05:00Z')).toISOString();
  }
  let reasonPayload: Record<string, unknown> | undefined;
  if (
    ['blocked', 'stepped_in'].includes(input.status) &&
    (activeBlock !== null || (input.tickets?.length ?? 0) > 0 || input.stepIn != null)
  ) {
    const key = state.position.phaseStepKey ?? state.position.crStepKey;
    if (key !== null) {
      const data = activeBlock?.eventData;
      const gateInfo = object(data?.['gate']);
      const precedingBlock = events.findLast(
        (event) =>
          event.eventType === 'cr.blocked' &&
          event !== activeBlock &&
          event.occurredAt < (activeBlock?.occurredAt ?? new Date(0)),
      );
      const exhausted =
        gateInfo !== null &&
        !(typeof data?.['reason'] === 'string' && data['reason'].includes('produced no verdict')) &&
        events.some(
          (event) =>
            event.eventType === 'cr.gate.max_cycles' &&
            event.eventData['passed'] === false &&
            (event.entityId ?? input.crId) === (phaseId ?? input.crId) &&
            event.occurredAt <= (activeBlock?.occurredAt ?? new Date(0)) &&
            (precedingBlock === undefined || event.occurredAt > precedingBlock.occurredAt),
        );
      const ticket = input.tickets?.[0];
      const reason = typeof data?.['reason'] === 'string' ? data['reason'] : null;
      let kind: CrStatePark['kind'] = gateInfo === null ? 'error' : 'gate_blocked';
      if (exhausted) kind = 'exhausted';
      if (data?.['blockKind'] === 'human') kind = 'verdict_wait';
      if (ticket !== undefined) kind = ticket.kind === 'ask' ? 'ask_wait' : 'verdict_wait';
      if (input.status === 'stepped_in') kind = 'stepped_in';
      if (readPhaseCloserBlock(gateInfo?.['closer']) !== null) kind = 'closer';
      if (reason?.startsWith('session capped') === true) kind = 'session_cap';
      const id = activeBlock?.eventId ?? activeBlock?.id ?? `fixture-park:${input.crId}`;
      const reasonId = `fixture-reason:${input.crId}`;
      reasonPayload = {
        reason,
        ...(gateInfo?.['closer'] === undefined ? {} : { closer: gateInfo['closer'] }),
      };
      evidence.set(reasonId, { kind: 'event', payload: reasonPayload });
      const step = state.steps[key];
      let candidates = records.filter(
        (record) => step?.recordIds.includes(record.id) && !member(record),
      );
      if (candidates.length === 0 && activityType !== null)
        candidates = records.filter(
          (record) => record.activityType === activityType && !member(record),
        );
      const failing = candidates.findLast(
        (record) =>
          record.status === 'failed' || record.status === 'blocked' || record.deliveryError != null,
      );
      const ids = candidates
        .filter((record) => record.id !== failing?.id)
        .map((record) => record.id);
      if (failing !== undefined) ids.push(failing.id);
      let sourceRef: CrStatePark['sourceRef'] =
        ticket === undefined ? null : { kind: 'ticket', id: ticket.id };
      if (input.stepIn != null) sourceRef = { kind: 'step_in', id: input.stepIn.id };
      const park: CrStatePark = {
        id,
        kind,
        // A step interruption's own cause (`lease_lost`, …) is the code the workflow writes
        // (`v9-workflow.ts`, a system cause); `interrupted` is the older code.
        cause: (STEP_INTERRUPTION_CAUSES as readonly unknown[]).includes(data?.['cause'])
          ? { kind: 'system', code: String(data?.['cause']) }
          : { kind: 'work', code: data?.['cause'] === 'interrupted' ? 'interrupted' : kind },
        reasonRef: { kind: 'event', id: reasonId },
        stepKey: key,
        cycle: Math.max(1, state.position.cycle),
        recordIds: ids,
        since: (
          activeBlock?.occurredAt ??
          ticket?.createdAt ??
          input.stepIn?.since ??
          input.updatedAt ??
          new Date('2026-09-28T09:05:00Z')
        ).toISOString(),
        allowedInputs: releaseKinds(kind),
        sourceRef,
        sourceRefs: (input.tickets ?? []).map((row) => ({ kind: 'ticket' as const, id: row.id })),
      };
      state.park = park;
      const gate = state.gates[key];
      if (gate !== undefined) {
        gate.cycle = park.cycle;
        gate.at = exhausted ? 'exhausted' : 'validators';
        gate.outcome = exhausted ? 'exhausted' : 'open';
        state.position.gateAt = gate.at;
      }
    }
  }
  if (['completed', 'failed', 'cancelled'].includes(input.status)) {
    const terminal = events.findLast(
      (event) =>
        event.eventType === 'cr.state.changed' && event.eventData['toStatus'] === input.status,
    );
    const ref = `fixture-terminal:${input.crId}`;
    const reason = terminal?.eventData['reason'];
    evidence.set(ref, { kind: 'event', payload: { reason } });
    state.park = null;
    state.lifecycle = {
      kind: 'terminal',
      outcome: input.status as 'completed' | 'failed' | 'cancelled',
      at: (
        terminal?.occurredAt ??
        input.completedAt ??
        input.updatedAt ??
        new Date('2026-09-28T09:05:00Z')
      ).toISOString(),
      evidenceRefs: [{ kind: 'event', id: ref }],
      retiredParkRef: null,
    };
  }
  const closing = records.findLast(
    (record) => record.activityType === 'cr_closer' && record.status === 'success',
  );
  if (closing !== undefined) {
    state.delivery.closeRecordRef = { kind: 'activity_record', id: closing.id };
    if (closing.outputData?.['merged'] === true)
      state.delivery.mergeRecordRef = { kind: 'activity_record', id: closing.id };
  }
  const prUrl = input.prUrl ?? closing?.outputData?.['prUrl'];
  if (typeof prUrl === 'string') state.delivery.pr = { url: prUrl, number: null };
  // The run names its stop (`control.stop.at`) only once it arrives there (`stopPoint`); on its way
  // the stop is its row's `stop_after` alone.
  if (
    (input.stop?.stopAfter === 'detailed_design' || input.stop?.stopAfter === 'release_planner') &&
    (input.stop.stoppedAt !== null || input.stop.releasedAt !== null)
  ) {
    const row = definition.cr.steps.find(
      (candidate) =>
        candidate.kind === 'activity' && candidate.activityType === input.stop?.stopAfter,
    );
    if (row !== undefined) {
      const key = `cr/${row.id}`;
      state.control.paused = false;
      state.control.pausedSince = null;
      state.control.stop.at = key;
      if (input.stop.releasedAt !== null) {
        state.control.stop.passed = true;
        const releaseId = `fixture-release:${input.crId}`;
        state.control.stop.releaseRef = { kind: 'event', id: releaseId };
        evidence.set(releaseId, {
          kind: 'event',
          payload: { releasedAt: input.stop.releasedAt.toISOString(), by: input.stop.releasedBy },
        });
      }
      if (input.stop.stoppedAt !== null) {
        state.position.crStepKey = key;
        state.position.crStepIndex = row.stepIndex;
        state.position.phaseId = null;
        state.position.phaseIndex = -1;
        state.position.phaseStepKey = null;
        state.position.phaseStepIndex = -1;
        state.position.activityType = 'detailed_design';
        state.position.cycle = 1;
        state.park = {
          id: `fixture-stop:${input.crId}`,
          kind: 'stop_point',
          cause: { kind: 'person', code: 'detailed_design' },
          reasonRef: null,
          stepKey: key,
          cycle: 1,
          recordIds: [],
          since: input.stop.stoppedAt.toISOString(),
          allowedInputs: ['stop_release', 'redo', 'cancel'],
          sourceRef: null,
        };
      }
    }
  }
  const projection = {
    state,
    generation: state.generation,
    seq: state.seq,
    updatedAt: (input.updatedAt ?? new Date('2026-09-28T09:05:00Z')).toISOString(),
  };
  const terminal =
    state.lifecycle.kind === 'terminal'
      ? evidence.get(state.lifecycle.evidenceRefs[0]?.id ?? '')?.payload
      : undefined;
  return {
    definition: { cr: definition.cr, phase: definition.phase },
    projection,
    view: projectionStatus(projection, definition, {
      reason: reasonPayload,
      terminal,
      release: evidence.get(state.control.stop.releaseRef?.id ?? '')?.payload,
    }),
    evidence,
  };
}
export function installCrFixture(store: InMemoryStore, input: CrFixtureInput) {
  const result = materializeCrFixture(input);
  placeFixtureRecords(store, result.projection.state, input.records ?? []);
  store.crProjections.set(input.crId, result.projection);
  for (const [id, row] of result.evidence)
    seedFakeCrEvidence(store, input.crId, {
      id,
      generation: result.projection.generation,
      key: id,
      ...row,
      createdAt: result.projection.updatedAt,
    });
  return result;
}
// Explicit setup for existing event-rich scenarios. Call after declaring a state transition;
// tests that exercise projection consistency use installCrFixture with their own state instead.
const derivedDefinitions = new WeakMap<InMemoryStore, Map<string, string>>();
// The definition a fixture change request froze, where the spec recorded none: derived again on
// every install, so a retired validator's record seeded later still finds its gate. One the spec
// records itself is kept.
export function ensureFixtureDefinition(store: InMemoryStore, crId: string): void {
  const derived = derivedDefinitions.get(store) ?? new Map<string, string>();
  derivedDefinitions.set(store, derived);
  const stored = store.crDefinitions.get(crId);
  if (stored !== undefined && stored.hash !== derived.get(crId)) return;
  const definition = definitionRunBy(
    [...store.activityRecords.values()].filter((record) => record.changeRequestId === crId),
  );
  const hash = hashDefinitions(definition);
  derived.set(crId, hash);
  store.crDefinitions.set(crId, { ...definition, hash });
}
export function installStoredCrFixture(store: InMemoryStore, crId: string) {
  const cr = store.changeRequests.get(crId);
  if (cr === undefined) throw new Error(`Missing fixture change request ${crId}`);
  ensureFixtureDefinition(store, crId);
  const phases = [...store.implementationPhases.values()].filter(
    (phase) => phase.changeRequestId === crId && !store.supersededPhases.has(phase.id),
  );
  return installCrFixture(store, {
    crId,
    status: cr.status,
    definition: store.crDefinitions.get(crId),
    records: [...store.activityRecords.values()].filter(
      (record) => record.changeRequestId === crId,
    ),
    events: store.eventLog.filter((event) => event.changeRequestId === crId),
    phases,
    tickets: [...store.interactiveTickets.values()].filter(
      (ticket) => ticket.changeRequestId === crId && ticket.status === 'pending',
    ),
    updatedAt: cr.updatedAt,
    completedAt: cr.completedAt ?? null,
    prUrl: cr.prUrl,
  });
}
// One level of a fixture record's round path.
interface FixtureLevel {
  key: string;
  stepKey: string;
  stepIndex: number;
  kind: 'activity' | 'gate_cycle' | 'child_workflow' | 'phase';
  phaseNumber: number | null;
  phaseId: string | null;
}

// A record a fixture places: the state step it ran at and the cycle it ran in.
export interface FixtureAttempt {
  key: string;
  recordId: string;
  cycle: number;
}

// The fixture's records placed where its state names them (one-cr-store 8.4: the store reads a
// step's, a gate's and the park's records from their placement): in the change request's current
// run (run 1, made when its document has none), one round of each step per cycle its records ran in
// — a gate's past its first a send-back — each record in its cycle's round, a panel member in its
// own seat. A record already placed is left where it is. The state is given the run and its rounds.
export function placeFixtureRecords(
  store: InMemoryStore,
  state: CrState,
  given: readonly FixtureRecord[],
): void {
  if (state.lifecycle.kind === 'draft') return;
  const records = new Map(given.map((record) => [record.id, record]));
  placeFixtureAttempts(
    store,
    state,
    Object.entries(state.steps).flatMap(([key, step]) =>
      step.recordIds.flatMap((id) => {
        const record = records.get(id);
        return record === undefined ? [] : [{ key, recordId: id, cycle: cycleOf(record) }];
      }),
    ),
  );
}

// The state's run and rounds as its document's current run holds them.
function roundsFromDocument(state: CrProgressState, run: CrViewRun): void {
  state.run = run.number;
  const rounds: Record<string, number> = {};
  for (const step of run.steps)
    for (const round of step.rounds) {
      const path = fixturePathOf(run, step);
      if (path !== null) rounds[path] = Math.max(rounds[path] ?? 0, round.number);
    }
  state.rounds = rounds;
}

function currentRunOf(store: InMemoryStore, crId: string): CrViewRun | undefined {
  const view = store.crDocuments.get(crId)?.view;
  const runs = view?.runs ?? [];
  return runs.find((run) => run.id === view?.currentRunId) ?? runs.at(-1);
}

// Records placed at their steps, in the change request's current run (run 1, made when its
// document has none), each in its cycle's round of its step (the run's own round of that number
// where it has one); a record already placed, or not in the store, is left as it is. The state is
// given the run and its rounds.
export function placeFixtureAttempts(
  store: InMemoryStore,
  state: CrProgressState,
  attempts: readonly FixtureAttempt[],
): void {
  if (!store.changeRequests.has(state.crId)) return;
  const at = new Date('2026-09-28T09:00:00Z');
  // Nothing to place: a change request with no run keeps none (it is from before run history).
  const placeable = attempts.some((attempt) => {
    const record = store.activityRecords.get(attempt.recordId);
    return record !== undefined && !store.attemptPlacements.has(record.id);
  });
  if (!placeable) {
    const existing = currentRunOf(store, state.crId);
    if (existing !== undefined) roundsFromDocument(state, existing);
    return;
  }
  if (currentRunOf(store, state.crId) === undefined)
    seedFakeRun(
      store,
      {
        id: `fixture-run:${state.crId}`,
        changeRequestId: state.crId,
        number: 1,
        reason: 'start',
        redoRequestId: null,
        startedAt: at,
        startedBy: null,
        endedAt: null,
        endReason: null,
        source: 'workflow',
      },
      { current: true },
    );
  const run = currentRunOf(store, state.crId);
  if (run === undefined) return;
  const runId = run.id;
  // The round of `level` numbered `number` under `parentRoundId`: the run's own, else made.
  const roundOf = (level: FixtureLevel, parentRoundId: string | null, number: number): string => {
    const current = currentRunOf(store, state.crId);
    const owner = current?.steps.find(
      (step) => step.parentRoundId === parentRoundId && step.stepKey === level.stepKey,
    );
    const found = owner?.rounds.find(
      (round) =>
        round.number === number && (level.phaseId === null || round.phaseId === level.phaseId),
    );
    if (found !== undefined) return found.id;
    const id = `fixture-round:${state.crId}:${level.key}#${String(number)}`;
    seedFakeRound(store, {
      step: {
        id: `fixture-step:${state.crId}:${level.key}`,
        runId,
        parentRoundId,
        stepKey: level.stepKey,
        phaseNumber: level.phaseNumber,
        stepIndex: level.stepIndex,
        kind: level.kind,
      },
      round: {
        id,
        runId,
        number,
        openedBy: number === 1 ? 'first' : 'send_back',
        redoRequestId: null,
        gateCycle: level.kind === 'gate_cycle' ? number : null,
        phaseId: level.phaseId,
        openedAt: at,
        source: 'workflow',
      },
    });
    return id;
  };
  const impl = Object.entries(state.steps).find(([, step]) => step.kind === 'child_workflow')?.[0];
  for (const attempt of attempts) {
    const record = store.activityRecords.get(attempt.recordId);
    const step = state.steps[attempt.key];
    // A record of another run is that run's: never placed in this one.
    if (
      record === undefined ||
      step === undefined ||
      store.attemptPlacements.has(record.id) ||
      (record.runId != null && record.runId !== runId)
    )
      continue;
    let parent: string | null = null;
    let level: FixtureLevel;
    if (attempt.key.startsWith('cr/')) {
      const stepKey = attempt.key.slice(3);
      level = {
        key: stepKey,
        stepKey,
        stepIndex: step.stepIndex,
        kind: step.kind,
        phaseNumber: null,
        phaseId: null,
      };
    } else {
      const [, phaseId = '', stepId = ''] = /^phase:([^/]+)\/(.+)$/.exec(attempt.key) ?? [];
      const phase = state.phases.find((candidate) => candidate.id === phaseId);
      const implStep = impl === undefined ? undefined : state.steps[impl];
      if (phase === undefined || impl === undefined || implStep === undefined) continue;
      const implKey = impl.slice(3);
      const implRound = roundOf(
        {
          key: implKey,
          stepKey: implKey,
          stepIndex: implStep.stepIndex,
          kind: 'child_workflow',
          phaseNumber: null,
          phaseId: null,
        },
        null,
        1,
      );
      const phaseKey = `${implKey}/phase-${String(phase.number)}`;
      parent = roundOf(
        {
          key: phaseKey,
          stepKey: `phase-${String(phase.number)}`,
          stepIndex: Math.max(0, state.phases.indexOf(phase)),
          kind: 'phase',
          phaseNumber: phase.number,
          phaseId: phase.id,
        },
        implRound,
        1,
      );
      level = {
        key: `${phaseKey}/${stepId}`,
        stepKey: stepId,
        stepIndex: step.stepIndex,
        kind: step.kind,
        phaseNumber: phase.number,
        phaseId: phase.id,
      };
    }
    const roundId = roundOf(level, parent, Math.max(1, attempt.cycle));
    const panel = object(record.inputData?.['panel']);
    const memberKey = panel?.['key'];
    let seat: Seat = { kind: 'single', key: 'main' };
    if (panel?.['role'] === 'member')
      seat = { kind: 'panel_member', key: typeof memberKey === 'string' ? memberKey : 'member' };
    else if (panel?.['role'] === 'consolidator')
      seat = { kind: 'panel_consolidator', key: 'consolidator' };
    placeFakeRecord(store, record.id, { runId, roundId, seat });
  }
  const placed = currentRunOf(store, state.crId);
  if (placed !== undefined) roundsFromDocument(state, placed);
}

function fixturePathOf(run: CrViewRun, step: CrViewRun['steps'][number]): string | null {
  const levels = [step.stepKey];
  let parent = step.parentRoundId;
  for (let depth = 0; parent !== null && depth < 8; depth += 1) {
    const owner = run.steps.find((candidate) =>
      candidate.rounds.some((round) => round.id === parent),
    );
    if (owner === undefined) return null;
    levels.unshift(owner.stepKey);
    parent = owner.parentRoundId;
  }
  return levels.join('/');
}

function define(state: CrState, row: WorkflowStepRow, phaseId: string | null): void {
  state.steps[canonical(row.id, phaseId)] = {
    stepIndex: row.stepIndex,
    kind: row.kind,
    statusOnEntry: row.config.statusOnEntry ?? 'design',
    activityType: row.kind === 'activity' ? row.activityType : null,
    status: 'pending',
    cycle: 0,
    recordIds: [],
  };
}
function canonical(id: string, phase: string | null): string {
  return phase === null ? `cr/${id}` : `phase:${phase}/${id}`;
}
function childKey(definition: DefinitionSnapshot): string | null {
  const row = definition.cr.steps.find((step) => step.kind === 'child_workflow');
  return row === undefined ? null : `cr/${row.id}`;
}
function childIndex(definition: DefinitionSnapshot): number {
  return definition.cr.steps.find((step) => step.kind === 'child_workflow')?.stepIndex ?? -1;
}
function timeOf(record: FixtureRecord): number {
  return (record.startedAt ?? record.createdAt)?.getTime() ?? 0;
}
function member(record: FixtureRecord): boolean {
  return object(record.inputData?.['panel'])?.['role'] === 'member';
}
function object(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
function stepStatus(status: string): CrState['steps'][string]['status'] {
  if (status === 'in_progress' || status === 'running') return 'running';
  return ['success', 'failed', 'blocked', 'waiting', 'cancelled', 'skipped'].includes(status)
    ? (status as CrState['steps'][string]['status'])
    : 'pending';
}
function phaseStatus(status: string): CrState['phases'][number]['status'] {
  return ['in_progress', 'completed', 'failed', 'blocked', 'cancelled'].includes(status)
    ? (status as CrState['phases'][number]['status'])
    : 'pending';
}
function cycleOf(record: FixtureRecord): number {
  const parameters = object(record.inputData?.['parameters']);
  const cycle = record.cycle ?? parameters?.['cycle'];
  return typeof cycle === 'number' && cycle > 0
    ? cycle
    : (parseStepKey(record.stepKey ?? inputStepKey(record))?.cycle ?? 1);
}
function inputStepKey(record: FixtureRecord): string {
  const key = record.inputData?.['stepKey'];
  return typeof key === 'string' ? key : '';
}
function parseRecord(record: FixtureRecord) {
  const parsed = parseStepKey(record.stepKey ?? inputStepKey(record));
  if (parsed === null) return null;
  const base = parseMemberStepId(parsed.stepId)?.stepId ?? parsed.stepId;
  const own = base.endsWith(`--${record.activityType}`)
    ? base.slice(0, -(record.activityType.length + 2))
    : base;
  const phase = parsePhaseStepId(own);
  return { stepId: phase?.stepId ?? own, phaseNumber: phase?.phaseNumber ?? null };
}
function locate(
  record: FixtureRecord,
  definition: DefinitionSnapshot,
): { row: WorkflowStepRow } | null {
  const rows = record.phaseId == null ? definition.cr.steps : definition.phase.steps;
  const parsed = parseRecord(record);
  const row =
    rows.find((candidate) => parsed?.stepId === candidate.id) ??
    rows.find((candidate) =>
      candidate.kind === 'activity'
        ? candidate.activityType === record.activityType
        : candidate.kind === 'gate_cycle' &&
          (candidate.config.producerActivityType === record.activityType ||
            candidate.config.validatorActivityTypes.includes(record.activityType)),
    );
  return row === undefined ? null : { row };
}

function releaseKinds(kind: CrStatePark['kind']): CrStatePark['allowedInputs'] {
  if (kind === 'exhausted') return ['grant_rounds', 'override', 'redo', 'cancel'];
  if (kind === 'verdict_wait') return ['verdict', 'redo', 'cancel'];
  if (kind === 'ask_wait') return ['ask_answer', 'redo', 'cancel'];
  if (kind === 'stepped_in') return ['carry_on', 'redo', 'cancel'];
  if (kind === 'stop_point') return ['stop_release', 'redo', 'cancel'];
  if (kind === 'closer' || kind === 'gate_blocked') return ['resume', 'override', 'redo', 'cancel'];
  return ['resume', 'redo', 'cancel'];
}
