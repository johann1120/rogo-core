// The record ids of a change request's progress, read from its attempts' placement
// (_plans/one-cr-store.md, 8.4, 8.5). The workflow's progress (`doc.progress`, `CrProgressState`)
// names no attempt: what a step, a gate and the park ran is where the store placed each attempt —
// its run, its step's round path, the round and the seat (the 5.1 link, `ICrAttempts.placed`) —
// against the run history in `doc.runs`. Never by recency: an attempt of another run, another phase
// instance or a round before the step's current entry is never read.
//
//   a step's `recordIds`        every attempt in the rounds of its current entry, oldest first — the
//                               rounds from the last one not opened by a send-back (its first entry,
//                               a redo's or a recovery's re-entry) on; none while it is reset
//                               (cycle 0). A gate's producer also names the gate's accepted revises
//                               (`state-gate.ts` hoists them onto it).
//   a gate's `recordIds`        the same of the gate's step (`accumulatedRecordIds` is the same list:
//                               the workflow always wrote both alike), from its `entryCycle` on where
//                               a design correction kept the gate.
//   a gate's `reviseRecordIds`  its producer's successful revises in those rounds, a panel's
//                               consolidator for a panel — never a member.
//   the park's `recordIds`      none for a wait on a person or a lease (`verdict_wait`, `ask_wait`,
//                               `stop_point`, `preview_wait`: they parked on no attempt); else the
//                               failing attempts of its round — the latest attempt of each seat that
//                               did not succeed — or, for an exhausted or a gate park that failed on
//                               none, every attempt of the step's entry but a panel member's.
//
// Pure. A progress from before run history (no rounds), or with no run in the history, names none.

import {
  type CrProgressState,
  type CrState,
  type CrStateGate,
  type CrStatePark,
  type CrStateStep,
  type CrView,
  type CrViewRun,
  crStateGateSchema,
  crStateParkSchema,
  crStateSchema,
  crStateStepSchema,
} from '@rogo/api-schemas';

import type { DefinitionSnapshot } from '../domain/definition-snapshot.js';
import type { Seat } from '../domain/run-history.js';
import type { WorkflowStepRow } from '../domain/workflow.js';

// An attempt as the derivation reads it: `ICrAttempts.placed`, by creation then id.
export interface ProgressAttempt {
  readonly id: string;
  readonly activityType: string;
  readonly status: string;
  readonly roundId: string | null;
  readonly seat: Seat | null;
}

export interface ProgressRecordsInput {
  readonly progress: CrProgressState;
  // The change request's run history (`doc.runs`).
  readonly runs: readonly CrViewRun[];
  // Its placed attempts, by creation then id.
  readonly attempts: readonly ProgressAttempt[];
  // Its frozen definition: which gate's producer revises — null names no revise.
  readonly definition: DefinitionSnapshot | null;
}

export interface GateRecords {
  readonly recordIds: string[];
  readonly reviseRecordIds: string[];
  readonly acceptedRevise?: { producerKey: string; recordId: string; round: number };
}

export interface ProgressRecords {
  readonly steps: Readonly<Record<string, string[]>>;
  readonly gates: Readonly<Record<string, GateRecords>>;
  readonly park: string[];
}

interface IndexedRound {
  readonly id: string;
  readonly number: number;
  readonly openedBy: 'first' | 'send_back' | 'redo';
  readonly gateCycle: number | null;
  readonly phaseId: string | null;
}

// Park kinds a person or a lease is waited on: the workflow parks them on no attempt.
const WAITS = new Set<CrStatePark['kind']>([
  'verdict_wait',
  'ask_wait',
  'stop_point',
  'preview_wait',
]);
// Statuses of an attempt that did not fail.
const NOT_FAILING = new Set(['success', 'asked', 'waiting']);

function own<T>(entries: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.getOwnPropertyDescriptor(entries, key)?.value as T | undefined;
}

// Every round of the run, by its round path (`<step>`, `<impl>/phase-<n>/<step>`), oldest first.
function roundsByPath(run: CrViewRun): Map<string, IndexedRound[]> {
  const steps = new Map(run.steps.map((step) => [step.id, step]));
  const parentOf = new Map(
    run.steps.flatMap((step) => step.rounds.map((round) => [round.id, step] as const)),
  );
  const pathOf = (stepId: string): string | null => {
    const levels: string[] = [];
    let step = steps.get(stepId);
    for (let depth = 0; step !== undefined && depth < 8; depth += 1) {
      levels.unshift(step.stepKey);
      if (step.parentRoundId === null) return levels.join('/');
      step = parentOf.get(step.parentRoundId);
    }
    return null;
  };
  const byPath = new Map<string, IndexedRound[]>();
  for (const step of run.steps) {
    const path = pathOf(step.id);
    if (path === null) continue;
    const rounds = byPath.get(path) ?? [];
    rounds.push(...step.rounds);
    byPath.set(path, rounds);
  }
  for (const rounds of byPath.values()) rounds.sort((a, b) => a.number - b.number);
  return byPath;
}

function implementationStepId(progress: CrProgressState): string | null {
  const entry = Object.entries(progress.steps).find(
    ([key, step]) => key.startsWith('cr/') && step.kind === 'child_workflow',
  );
  return entry === undefined ? null : entry[0].slice('cr/'.length);
}

// A step key's round path and the phase instance it runs for (null at CR level).
function placeOf(
  progress: CrProgressState,
  key: string,
  implStepId: string | null,
): { path: string; phaseId: string | null } | null {
  if (key.startsWith('cr/')) return { path: key.slice('cr/'.length), phaseId: null };
  const match = /^phase:([^/]+)\/([^/]+)$/.exec(key);
  const phaseId = match?.[1];
  const stepId = match?.[2];
  if (phaseId === undefined || stepId === undefined || implStepId === null) return null;
  const phase = progress.phases.find((candidate) => candidate.id === phaseId);
  if (phase === undefined) return null;
  return { path: `${implStepId}/phase-${String(phase.number)}/${stepId}`, phaseId };
}

class Derivation {
  private readonly rounds: Map<string, IndexedRound[]>;
  private readonly implStepId: string | null;
  private readonly byRound = new Map<string, ProgressAttempt[]>();
  private readonly order = new Map<string, number>();

  constructor(private readonly input: ProgressRecordsInput) {
    const progress = input.progress;
    const number = progress.run ?? Math.max(0, ...input.runs.map((candidate) => candidate.number));
    const run = input.runs.find((candidate) => candidate.number === number);
    this.rounds =
      run === undefined || progress.rounds === undefined
        ? new Map<string, IndexedRound[]>()
        : roundsByPath(run);
    this.implStepId = implementationStepId(progress);
    for (const [index, attempt] of input.attempts.entries()) {
      this.order.set(attempt.id, index);
      if (attempt.roundId === null) continue;
      const list = this.byRound.get(attempt.roundId) ?? [];
      list.push(attempt);
      this.byRound.set(attempt.roundId, list);
    }
  }

  // The rounds of the step's current entry, oldest first.
  entryRounds(key: string): IndexedRound[] {
    const progress = this.input.progress;
    const step = own(progress.steps, key);
    if (step === undefined || step.cycle === 0) return [];
    const place = placeOf(progress, key, this.implStepId);
    if (place === null) return [];
    const rounds = (this.rounds.get(place.path) ?? []).filter(
      (round) =>
        place.phaseId === null || round.phaseId === null || round.phaseId === place.phaseId,
    );
    const start = rounds.findLastIndex((round) => round.openedBy !== 'send_back');
    const entry = rounds.slice(Math.max(0, start));
    const from = own(progress.gates, key)?.entryCycle;
    return from === undefined
      ? entry
      : entry.filter((round) => round.gateCycle === null || round.gateCycle >= from);
  }

  attemptsIn(rounds: readonly IndexedRound[]): ProgressAttempt[] {
    return rounds.flatMap((round) => this.byRound.get(round.id) ?? []);
  }

  sorted(ids: Iterable<string>): string[] {
    return [...new Set(ids)].toSorted(
      (a, b) => (this.order.get(a) ?? Infinity) - (this.order.get(b) ?? Infinity),
    );
  }

  gateRow(key: string): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> | undefined {
    const definition = this.input.definition;
    if (definition === null) return undefined;
    const rows = key.startsWith('cr/') ? definition.cr.steps : definition.phase.steps;
    const stepId = key.slice(key.indexOf('/') + 1);
    const row = rows.find((candidate) => candidate.id === stepId);
    return row?.kind === 'gate_cycle' ? row : undefined;
  }

  revises(key: string): string[] {
    const row = this.gateRow(key);
    if (row === undefined || row.config.retryProducer === false) return [];
    return this.attemptsIn(this.entryRounds(key))
      .filter(
        (attempt) =>
          attempt.activityType === row.config.producerActivityType &&
          attempt.status === 'success' &&
          attempt.seat?.kind !== 'panel_member',
      )
      .map((attempt) => attempt.id);
  }

  // The step a gate hoists its revises onto: the first of its frame with its producer's type.
  producerOf(key: string): string | undefined {
    const row = this.gateRow(key);
    if (row === undefined) return undefined;
    const prefix = key.slice(0, key.indexOf('/') + 1);
    return Object.entries(this.input.progress.steps).find(
      ([candidate, step]) =>
        candidate.startsWith(prefix) && step.activityType === row.config.producerActivityType,
    )?.[0];
  }

  park(gates: Readonly<Record<string, GateRecords>>): string[] {
    const park = this.input.progress.park;
    if (park === null || park.beforeDispatch === true || WAITS.has(park.kind)) return [];
    const entry = this.entryRounds(park.stepKey);
    const gate = own(this.input.progress.steps, park.stepKey)?.kind === 'gate_cycle';
    const round = gate
      ? (entry.findLast((candidate) => candidate.gateCycle === park.cycle) ?? entry.at(-1))
      : entry.at(-1);
    const latest = new Map<string, ProgressAttempt>();
    for (const attempt of this.attemptsIn(round === undefined ? [] : [round]))
      latest.set(
        `${attempt.activityType}:${attempt.seat?.kind ?? 'single'}:${attempt.seat?.key ?? 'main'}`,
        attempt,
      );
    const failing = [...latest.values()]
      .filter((attempt) => !NOT_FAILING.has(attempt.status))
      .map((attempt) => attempt.id);
    if (failing.length > 0) return this.sorted(failing);
    if (park.kind !== 'exhausted' && !gate) return [];
    const ids = own(gates, park.stepKey)?.recordIds ?? [];
    const members = new Set(
      this.attemptsIn(entry)
        .filter((attempt) => attempt.seat?.kind === 'panel_member')
        .map((attempt) => attempt.id),
    );
    return ids.filter((id) => !members.has(id));
  }
}

export function progressRecords(input: ProgressRecordsInput): ProgressRecords {
  const derivation = new Derivation(input);
  const progress = input.progress;
  const gates: Record<string, GateRecords> = {};
  const hoisted = new Map<string, string[]>();
  for (const key of Object.keys(progress.gates)) {
    const rounds = derivation.entryRounds(key);
    const attempts = derivation.attemptsIn(rounds);
    const recordIds = attempts.map((one) => one.id);
    const reviseRecordIds = derivation.revises(key);
    const producer = derivation.producerOf(key);
    const accepted =
      producer === undefined ? undefined : own(progress.steps, producer)?.deliveryRecordRef?.id;
    const placement = attempts.find((attempt) => attempt.id === accepted);
    const round = rounds.find((candidate) => candidate.id === placement?.roundId);
    Reflect.set(gates, key, {
      recordIds,
      reviseRecordIds,
      ...(producer !== undefined &&
        accepted !== undefined &&
        reviseRecordIds.includes(accepted) &&
        round !== undefined && {
          acceptedRevise: { producerKey: producer, recordId: accepted, round: round.number },
        }),
    });
    if (producer !== undefined && reviseRecordIds.length > 0)
      hoisted.set(producer, [...(hoisted.get(producer) ?? []), ...reviseRecordIds]);
  }
  const steps: Record<string, string[]> = {};
  for (const key of Object.keys(progress.steps)) {
    const ownIds = derivation.attemptsIn(derivation.entryRounds(key)).map((one) => one.id);
    Reflect.set(steps, key, derivation.sorted([...ownIds, ...(hoisted.get(key) ?? [])]));
  }
  return { steps, gates, park: derivation.park(gates) };
}

// An object with its keys in the order `keys` names them (the rest after): the snapshot's keys in
// the order the state always had them, so a reader that digests it reads the same bytes.
function ordered<T extends object>(value: T, keys: readonly string[]): T {
  const entries = Object.entries(value);
  const rank = (key: string): number => {
    const index = keys.indexOf(key);
    return index === -1 ? keys.length : index;
  };
  return Object.fromEntries(entries.toSorted(([a], [b]) => rank(a) - rank(b))) as T;
}
const STEP_KEYS = Object.keys(crStateStepSchema.shape);
const GATE_KEYS = Object.keys(crStateGateSchema.shape);
const PARK_KEYS = Object.keys(crStateParkSchema.shape);
const STATE_KEYS = Object.keys(crStateSchema.shape);

// The API's snapshot of a progress (8.5): the `CrState` shape, its record ids derived.
export function snapshotOfProgressState(
  progress: CrProgressState,
  records: ProgressRecords,
): CrState {
  const steps: Record<string, CrStateStep> = {};
  for (const [key, step] of Object.entries(progress.steps))
    Reflect.set(
      steps,
      key,
      ordered({ ...step, recordIds: [...(own(records.steps, key) ?? [])] }, STEP_KEYS),
    );
  const gates: Record<string, CrStateGate> = {};
  for (const [key, gate] of Object.entries(progress.gates)) {
    const derived = own(records.gates, key);
    Reflect.set(
      gates,
      key,
      ordered(
        {
          ...gate,
          recordIds: [...(derived?.recordIds ?? [])],
          accumulatedRecordIds: [...(derived?.recordIds ?? [])],
          reviseRecordIds: [...(derived?.reviseRecordIds ?? [])],
        },
        GATE_KEYS,
      ),
    );
  }
  const park: CrStatePark | null =
    progress.park === null
      ? null
      : ordered({ ...progress.park, recordIds: [...records.park] }, PARK_KEYS);
  return ordered({ ...progress, steps, gates, park }, STATE_KEYS);
}

// The snapshot of a progress with its records read from the store's run history and attempts.
export function deriveCrState(input: ProgressRecordsInput): CrState {
  return snapshotOfProgressState(input.progress, progressRecords(input));
}

// The attempts a progress's park parked on (its `cr.state.changed` event names them, 8.4): none
// without a park.
export function parkRecordIdsOf(
  view: Pick<CrView, 'progress' | 'runs'>,
  attempts: readonly ProgressAttempt[],
): string[] {
  const progress = view.progress?.state;
  if (progress?.park == null) return [];
  return progressRecords({ progress, runs: view.runs ?? [], attempts, definition: null }).park;
}
