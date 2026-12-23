import type {
  CrEvidenceRef,
  CrIntegrationDecision,
  CrProgressPark,
  CrProgressState,
  CrStateInput,
  CrStateInputKind,
  CrStepKey,
} from '@rogo/api-schemas';
import * as wf from '@temporalio/workflow';
import { integrationDecisionOf } from '../../../core/domain/activity-output.js';
import type { CrChange } from '../../../core/domain/cr-store/changes.js';
import { progressOps } from '../../../core/domain/cr-store/progress-ops.js';
import type { DefinitionSnapshot } from '../../../core/domain/definition-snapshot.js';
import type { CrWorkflowInput } from '../../../core/domain/inputs.js';
import {
  projectEvidence,
  projectStepOutput,
  type StepOutputProjection,
  type StepOutputQuery,
} from '../../../core/domain/step-output-projection.js';
import type { StepExecutionResult, WorkflowStepRow } from '../../../core/domain/workflow.js';
import type { CrInputReceipt as StateInputReceipt } from '../../../core/ports/CrControlInputs.port.js';
import { recordCorrectionDelivery } from '../../../core/state/design-correction-progress.js';
import { assertCrState, clearFor, mutateCrState } from '../../../core/state/index.js';
import type { GateRecords } from '../../../core/state/progress-records.js';
import { createCheckpoint, workflowClone } from './checkpoint.js';
import { advanceRounds, implementationStepId, roundPathOfStepKey, seedRun } from './run-rounds.js';
import { boundedText, workflowLog } from './workflow-log.js';
import type { CrWorkflowResult } from './workflow-state.js';

// What the workflow holds of the CR store (one-cr-store 8.3): the slice of the document it decides
// on — the progress — with the document's generation and the version it last applied.
export interface CrProgressSlice {
  generation: number;
  version: number;
  progress: { state: CrProgressState; updatedAt: string } | null;
}

// A gate's attempts as the workflow holds them within a run (8.4): every attempt of its current
// entry and its producer's accepted revises. Never progress: a new run reads them from the attempts'
// placement (`readCrProgressFn`), and the run keeps them in memory from there.
export type { GateRecords } from '../../../core/state/progress-records.js';

// A new run's first read: its progress, and each gate's records read by placement.
export interface CrProgressStart extends CrProgressSlice {
  gates: Record<string, GateRecords>;
}

export interface EvidenceActivities {
  // A new run's first read (a start, a continue-as-new, a recovery's restart): the progress the
  // store holds, never one carried in the input (8.3).
  readCrProgressFn(input: {
    changeRequestId: string;
    correlationId: string;
  }): Promise<CrProgressStart>;
  // Every transition: the changes of one decision, at the fence the workflow holds, its operation
  // id derived from the revision (a retry carries the same). What it returns is what the workflow
  // decides on next.
  applyCrChangesFn(input: {
    changeRequestId: string;
    fence: { generation: number; version: number; opId: string };
    changes: ProgressAdvanced[];
    correlationId: string;
    // Why this revision was written, for the write's log line only (run-logging 4.1).
    checkpointReason?: string;
  }): Promise<CrProgressSlice>;
  saveCrEvidenceFn(input: {
    changeRequestId: string;
    generation: number;
    key: string;
    kind: string;
    payload: Record<string, unknown>;
    correlationId: string;
  }): Promise<{ id: string; createdAt?: string }>;
  loadCrEvidenceFn(input: {
    changeRequestId: string;
    id: string;
    correlationId: string;
  }): Promise<Record<string, unknown>>;
  // Each step's accepted attempt, by its full placement (8.4): the run, the phase instance and the
  // seat the store holds for it, never by an id list or by recency.
  loadStepOutputsFn(input: {
    changeRequestId: string;
    steps: StepOutputQuery[];
    correlationId: string;
  }): Promise<{ key: string; activityRecordId: string; outputData: StepOutputProjection | null }[]>;
  loadCrInputFn(input: {
    findingInput?: Extract<CrStateInput, { kind: 'decide_finding' }>;
    changeRequestId: string;
    inputId: string;
    source: CrEvidenceRef;
    correlationId: string;
  }): Promise<{
    data: Record<string, unknown>;
    disposition: 'pending' | 'accepted' | 'applied' | 'refused';
    receipt: StateInputReceipt | null;
  }>;
  markCrInputAppliedFn(input: {
    changeRequestId: string;
    inputId: string;
    generation: number;
    seq: number;
    correlationId: string;
    receipt: StateInputReceipt;
  }): Promise<unknown>;
}

type ProgressAdvanced = Extract<CrChange, { kind: 'progressAdvanced' }>;

// Run outside a cancellation's reach, in a workflow (a spec drives the runtime outside one).
function nonCancellable<T>(run: () => Promise<T>): Promise<T> {
  return wf.inWorkflowContext() ? wf.CancellationScope.nonCancellable(run) : run();
}

export function crStepKey(stepId: string, phaseId: string | null = null): CrStepKey {
  return phaseId === null ? `cr/${stepId}` : `phase:${phaseId}/${stepId}`;
}

export function entryOf<T>(
  entries: Readonly<Record<string, T>> | undefined,
  key: string,
): T | undefined {
  if (entries === undefined) return undefined;
  const value: unknown = Object.getOwnPropertyDescriptor(entries, key)?.value;
  return value as T | undefined;
}

export function assignEntry<T>(entries: Record<string, T>, key: string, value: T): void {
  Reflect.set(entries, key, value);
}

// The progress a run continues (a continue-as-new, a recovery's restart): the store's, as the run's
// first read returned it — its identity checked against the generation its start authorized, its
// run taken from the start (`seedRun`; a change only on a start-over, written as its own revision).
export function continuedState(input: CrWorkflowInput, stored: CrProgressState): CrProgressState {
  const seed = workflowClone(stored);
  if (
    seed.crId !== input.changeRequestId ||
    seed.generation !== (input.generation ?? seed.generation)
  ) {
    throw new Error('workflow progress identity does not match its authorized generation');
  }
  const frozen = { definition: { cr: input.definition, phase: input.phaseDefinition } };
  assertCrState(seed, undefined, frozen);
  const seeded = mutateCrState(seed, (candidate) => {
    seedRun(input, candidate);
  });
  assertCrState(seeded, undefined, frozen);
  return seeded;
}

export function initialState(input: CrWorkflowInput): CrProgressState {
  const state: CrProgressState = {
    crId: input.changeRequestId,
    correlationId: input.correlationId,
    schemaVersion: 1,
    generation: input.generation ?? 0,
    seq: 1,
    executionEpoch: 0,
    definitionHash: input.definitionHash ?? null,
    lifecycle: { kind: 'active' },
    position: {
      crStepKey: null,
      crStepIndex: -1,
      phaseId: null,
      phaseIndex: -1,
      phaseStepKey: null,
      phaseStepIndex: -1,
      activityType: null,
      cycle: 0,
      gateAt: null,
    },
    steps: {},
    // A fresh state is a run's first: the start's run (1 on a first start), no round begun yet.
    run: input.run ?? 1,
    rounds: {},
    gates: {},
    phases: [],
    panels: {},
    counters: {},
    park: null,
    inputs: [],
    rejected: [],
    control: {
      paused: false,
      pausedSince: null,
      stop: { at: null, passed: false, epoch: 0, releaseRef: null },
    },
    delivery: { pr: null, closeRecordRef: null, mergeRecordRef: null },
  };
  for (const step of input.definition.steps) defineStep(state, step, null);
  assertCrState(state);
  return state;
}

export function defineStep(
  state: CrProgressState,
  row: WorkflowStepRow,
  phaseId: string | null,
): void {
  const key = crStepKey(row.id, phaseId);
  if (entryOf(state.steps, key) !== undefined) return;
  assignEntry(state.steps, key, {
    stepIndex: row.stepIndex,
    kind: row.kind,
    statusOnEntry: row.config.statusOnEntry ?? 'design',
    activityType: row.kind === 'activity' ? row.activityType : null,
    status: 'pending',
    cycle: 0,
  });
}

function retainAcceptedDelivery(
  state: CrProgressState,
  key: string,
  step: CrProgressState['steps'][string],
  result: StepExecutionResult,
  delivered: string | undefined,
): void {
  if (result.status === 'success' && delivered !== undefined && step.kind === 'activity') {
    step.deliveryRecordRef = { kind: 'activity_record', id: delivered };
    recordCorrectionDelivery(state, key, delivered);
  }
}

// Runtime holds only references to the single owner plus caches of immutable owning-store
// content. No second cursor, park, gate memory, result map or control flag is retained here.
export class StateRuntime {
  state: CrProgressState;
  // Earlier steps' outputs, projected (`step-output-projection.ts`): what a new run reloads is
  // all a run ever holds.
  // Keyed by step (8.4): the output of the step's accepted attempt, read by its placement.
  readonly outputs = new Map<CrStepKey, StepOutputProjection | null>();
  readonly evidence = new Map<string, Record<string, unknown>>();
  // Each gate's attempts in this run (8.4): read by placement at the run's first read, kept here
  // from there; never written into the progress.
  private readonly gateRecords = new Map<string, GateRecords>();
  readonly checkpoint: () => Promise<void>;
  onCancelAccepted: (() => void) | null = null;
  private evidenceSerial = 0;
  private projectedAt: string | null = null;
  // What the workflow holds of the store (8.3): the progress it last read or applied and the
  // document version it was at — the base of the next checkpoint's ops and its fence.
  private stored: CrProgressState | null = null;
  private version = 0;
  // The park this run began in, when it continues one (a restored park is not continued again).
  private startedParkId: string | null = null;
  private started = false;
  // Whether the run's first read is done (a continued run holds nothing until it is).
  private read = false;
  private resolveReady: () => void = () => {
    /* replaced in the constructor */
  };
  // Settles when the run's first read is done: handlers wait for it before reading the state.
  readonly ready: Promise<void>;
  private pendingActivities = 0;
  // What changed since the last projection, named for its log line; taken by the next write.
  private checkpointReasons: string[] = [];
  private readonly applyingInputs = new Map<
    string,
    { input: CrStateInput; receipt: Promise<StateInputReceipt> }
  >();
  private readonly operations = new Map<string, Promise<unknown>>();

  readonly activityDelta = (delta: 1 | -1): void => {
    this.pendingActivities += delta;
  };

  async exclusive<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.operations.get(key) ?? Promise.resolve();
    const task = previous
      .catch(() => {
        /* silent-catch-ok: a failed predecessor surfaces to its own awaiter and must not poison
           the next owning-store write. */
      })
      .then(operation);
    this.operations.set(key, task);
    try {
      return await task;
    } finally {
      if (this.operations.get(key) === task) this.operations.delete(key);
    }
  }

  constructor(
    readonly input: CrWorkflowInput,
    readonly activities: EvidenceActivities,
  ) {
    // Until the run's first read: a fresh start's state, which a continued run replaces.
    this.state = initialState(input);
    this.ready = new Promise((resolve) => {
      this.resolveReady = resolve;
    });
    this.checkpoint = createCheckpoint({
      current: () => this.state,
      assert: assertCrState,
      project: (state) => this.applyRevision(state),
    });
  }

  // The run's first read (8.3): the progress the store holds. A continued run (a continue-as-new,
  // a recovery's restart) decides from it; a fresh start moves on from the draft it holds.
  async start(): Promise<void> {
    this.started = true;
    const slice = await this.activities.readCrProgressFn({
      changeRequestId: this.input.changeRequestId,
      correlationId: this.input.correlationId,
    });
    this.version = slice.version;
    this.stored = slice.progress?.state ?? null;
    this.projectedAt = slice.progress?.updatedAt ?? null;
    for (const [key, records] of Object.entries(slice.gates)) {
      const revision = records.acceptedRevise;
      if (revision === undefined || !this.exactRevision()) {
        this.setGateRecords(key, {
          recordIds: records.recordIds,
          reviseRecordIds: records.reviseRecordIds,
        });
        continue;
      }
      const index = records.reviseRecordIds.indexOf(revision.recordId);
      if (index === -1) throw new Error(`missing accepted revision for ${key}`);
      this.setGateRecords(key, {
        ...records,
        reviseRecordIds: records.reviseRecordIds.slice(0, index + 1),
      });
    }
    if (this.input.continues === true) {
      if (this.stored === null) throw new Error('a continued run found no stored progress');
      this.state = continuedState(this.input, this.stored);
      this.startedParkId = this.state.park?.id ?? null;
    }
    this.read = true;
    this.resolveReady();
  }

  // One checkpoint (8.3): the ops from the progress the store last returned to the one decided on,
  // as one `progressAdvanced`, fenced by the generation and the version the run holds; its
  // operation id names the revision, so a retried activity carries the same. The store's progress
  // comes back and is what the run decides on — unless the run moved on while the write was out.
  private async applyRevision(candidate: CrProgressState): Promise<void> {
    // A runtime written before its first read reads its base now; a continued run decides from
    // what it read, so it must have read first.
    if (!this.started) {
      if (this.input.continues === true)
        throw new Error('a continued run must read its progress first');
      await this.start();
    }
    const base = this.stored;
    if (base === null) throw new Error('the change request has no stored progress to move on');
    if (base.generation === candidate.generation && base.seq === candidate.seq) return;
    const reasons = this.checkpointReasons;
    this.checkpointReasons = [];
    // Never cancelled half way: a write the store committed must come back to the run, or its
    // next ops would be taken from a progress the store has left (a cancel is seen at the next
    // cancellable wait).
    const slice = await nonCancellable(() =>
      this.activities.applyCrChangesFn({
        changeRequestId: candidate.crId,
        fence: {
          generation: candidate.generation,
          version: this.version,
          opId: `progress:${candidate.crId}:g${String(candidate.generation)}:s${String(candidate.seq)}`,
        },
        changes: [
          {
            kind: 'progressAdvanced',
            from: { generation: base.generation, seq: base.seq },
            ops: progressOps(base, candidate) as ProgressAdvanced['ops'],
            at: new Date(Date.now()).toISOString(),
            correlationId: this.input.correlationId,
          },
        ],
        correlationId: this.input.correlationId,
        ...(reasons.length > 0 && { checkpointReason: reasons.join('+') }),
      }),
    );
    const progress = slice.progress;
    if (progress === null) throw new Error('the store returned no progress for the checkpoint');
    this.version = slice.version;
    this.stored = progress.state;
    this.projectedAt = progress.updatedAt;
    if (this.state.generation === candidate.generation && this.state.seq === candidate.seq)
      this.state = workflowClone(progress.state);
  }

  // Names the change the next checkpoint writes (`step.entered`, `park.entered`, …). Plain
  // workflow memory: it rides in the projection activity's input and is never a command.
  noteCheckpoint(reason: string): void {
    if (!this.checkpointReasons.includes(reason)) this.checkpointReasons.push(reason);
  }

  // Every step's round rides the same mutation as the cycle it follows (`advanceRounds`): one
  // revision, one `seq`, nothing a no-op mutation would not already have been.
  // The frozen definition rides along, so the state's invariants hold an active execution to its
  // row's budget-continuation declaration (`assertCrState`). Pure: no command.
  change(apply: (state: CrProgressState) => void): void {
    const before = this.state;
    this.state = mutateCrState(
      before,
      (candidate) => {
        apply(candidate);
        advanceRounds(before, candidate, this.implStepId);
      },
      { definition: this.definition },
    );
  }

  // The change request's frozen definitions (CR + phase), as the snapshot readers take them.
  get definition(): DefinitionSnapshot {
    return { cr: this.input.definition, phase: this.input.phaseDefinition };
  }

  // The CR step phases nest under (`run-rounds.ts`), from the frozen definition.
  get implStepId(): string | null {
    return implementationStepId(this.input.definition);
  }

  get key(): CrStepKey {
    const key = this.state.position.phaseStepKey ?? this.state.position.crStepKey;
    if (key === null) throw new Error('workflow has no current step');
    return key;
  }

  currentPark(): CrProgressPark | null {
    return this.state.park;
  }

  // The gate's attempts in this run; none for a gate the progress does not hold (a redo cleared it).
  gateRecordsOf(key: string): GateRecords {
    const held =
      entryOf(this.state.gates, key) === undefined ? undefined : this.gateRecords.get(key);
    return {
      ...held,
      recordIds: [...(held?.recordIds ?? [])],
      reviseRecordIds: [...(held?.reviseRecordIds ?? [])],
    };
  }

  setGateRecords(key: string, records: GateRecords): void {
    this.gateRecords.set(key, {
      ...records,
      recordIds: [...records.recordIds],
      reviseRecordIds: [...records.reviseRecordIds],
    });
  }

  // A gate entered afresh (made, or kept by a design correction with its records starting again).
  resetGateRecords(key: string): void {
    this.gateRecords.set(key, { recordIds: [], reviseRecordIds: [] });
  }

  // An attempt allocated at a gate the progress holds.
  noteGateRecord(key: string, recordId: string): void {
    if (entryOf(this.state.gates, key) === undefined) return;
    const records = this.gateRecordsOf(key);
    if (!records.recordIds.includes(recordId)) records.recordIds.push(recordId);
    this.setGateRecords(key, records);
  }

  selectActivity(activityType: string, waitingSourceId?: string): void {
    const park = this.state.park;
    if (
      (park?.kind === 'verdict_wait' || park?.kind === 'ask_wait') &&
      park.sourceRef?.id !== waitingSourceId
    )
      return;
    if (this.state.position.activityType === activityType) return;
    this.change((state) => {
      state.position.activityType = activityType;
    });
  }

  async askingActivity(askId: string): Promise<string> {
    for (const ref of Object.values(entryOf(this.state.steps, this.key)?.waitingRefs ?? {})) {
      const bundle = await this.load(ref);
      const executed = bundle['executed'] as {
        result: { waiting?: { ask?: { askId: string }; slot: { activityType: string } } };
      };
      const waiting = executed.result.waiting;
      if (waiting?.ask?.askId === askId) return waiting.slot.activityType;
    }
    throw new Error('person ask has no exact saved waiting activity');
  }

  async save(
    kind: CrEvidenceRef['kind'],
    payload: Record<string, unknown>,
  ): Promise<CrEvidenceRef> {
    const snapshot = workflowClone(payload);
    await this.checkpoint();
    // seq plus execution epoch and local serial fence parallel saves in one revision.
    this.evidenceSerial += 1;
    const saved = await this.activities.saveCrEvidenceFn({
      changeRequestId: this.state.crId,
      generation: this.state.generation,
      key: `epoch:${String(this.state.executionEpoch)}:seq:${String(this.state.seq)}:${String(this.evidenceSerial)}`,
      kind,
      payload: snapshot,
      correlationId: this.state.correlationId,
    });
    // Cached as a reload would return it (`loadCrEvidenceFn`), so a run holds no more than the
    // next run reloads.
    this.evidence.set(saved.id, projectEvidence(snapshot));
    return { kind, id: saved.id };
  }

  async load(ref: CrEvidenceRef | null): Promise<Record<string, unknown>> {
    if (ref === null) return {};
    const cached = this.evidence.get(ref.id);
    if (cached !== undefined) return workflowClone(cached);
    await this.checkpoint();
    const payload = await this.activities.loadCrEvidenceFn({
      changeRequestId: this.state.crId,
      id: ref.id,
      correlationId: this.state.correlationId,
    });
    this.evidence.set(ref.id, payload);
    return workflowClone(payload);
  }

  private exactRevision(): boolean {
    return !wf.inWorkflowContext() || wf.patched('accepted-revise-placement-v1');
  }

  private placesOf(
    key: CrStepKey,
    accepted: string,
  ): Pick<StepOutputQuery, 'places' | 'generation'> {
    const rounds = this.state.rounds;
    if (rounds === undefined) return { places: [] };
    const step = entryOf(this.state.steps, key);
    const prefix = key.slice(0, key.indexOf('/') + 1);
    const rows = key.startsWith('cr/')
      ? this.input.definition.steps
      : this.input.phaseDefinition.steps;
    const keys = [
      key,
      ...Object.keys(this.state.steps).filter((candidate) => {
        if (!candidate.startsWith(prefix) || candidate === key) return false;
        const row = rows.find((one) => one.id === candidate.slice(prefix.length));
        return row?.kind === 'gate_cycle' && row.config.producerActivityType === step?.activityType;
      }),
    ];
    const places = keys.flatMap((candidate) => {
      const path = roundPathOfStepKey(this.state, candidate, this.implStepId);
      const round = path === null ? undefined : entryOf(rounds, path);
      return path === null || round === undefined ? [] : [{ stepKey: path, round }];
    });
    const gates = keys
      .slice(1)
      .filter((candidate) => entryOf(this.state.gates, candidate) !== undefined);
    if (gates.length === 0 || !this.exactRevision()) return { places };
    for (const gateKey of gates) {
      const revision = this.gateRecordsOf(gateKey).acceptedRevise;
      if (revision?.producerKey !== key || revision.recordId !== accepted) continue;
      const path = roundPathOfStepKey(this.state, gateKey, this.implStepId);
      if (path === null || (entryOf(rounds, path) ?? 0) < revision.round)
        throw new Error(`accepted revision has no matching gate round: ${key}`);
      return {
        places: [{ stepKey: path, round: revision.round }],
        generation: this.state.generation,
      };
    }
    return { places, generation: this.state.generation };
  }

  // Every finished step's output a new run reads (8.4): a step with a saved result from its
  // bundle; any other by its accepted attempt, asked by its placement — the run this progress is
  // for, the step's phase instance, its seat — so an attempt of another run, another phase
  // generation, a panel member or a failed one is never read. A step with no accepted attempt
  // (a gate, a failed step, one not yet run) reads none.
  async hydrate(): Promise<void> {
    const run = this.state.run ?? 1;
    const queries: StepOutputQuery[] = [];
    for (const [key, step] of Object.entries(this.state.steps)) {
      if (this.outputs.has(key)) continue;
      if (step.resultRef !== undefined) {
        const bundle = await this.load(step.resultRef);
        const result = bundle['result'] as StepExecutionResult | undefined;
        if (result !== undefined) this.outputs.set(key, projectStepOutput(result.outputData));
        continue;
      }
      const accepted = step.deliveryRecordRef?.id;
      if (accepted !== undefined)
        queries.push({ key, run, acceptedRecordId: accepted, ...this.placesOf(key, accepted) });
    }
    if (queries.length === 0) return;
    await this.checkpoint();
    const loaded = await this.activities.loadStepOutputsFn({
      changeRequestId: this.state.crId,
      steps: queries,
      correlationId: this.state.correlationId,
    });
    for (const row of loaded) this.outputs.set(row.key, row.outputData);
  }

  async retainResult(key: CrStepKey, result: StepExecutionResult): Promise<void> {
    // A person's result is kept whole (its output is not an attempt's); every other step's output
    // is its accepted attempt's, read by placement (`hydrate`).
    const hasHumanResult =
      Object.keys(entryOf(this.state.steps, key)?.waitingRefs ?? {}).length > 0;
    const resultRef = hasHumanResult ? await this.save('record_bundle', { result }) : undefined;
    const delivered = result.activityRecordIds.at(-1);
    // The routing facts, as the workflow reads them everywhere (`forWorkflow` first, a flat
    // record's top level after; the planner's count, never its `phases`).
    const facts = projectStepOutput(result.outputData);
    this.outputs.set(key, facts);
    this.change((state) => {
      const step = entryOf(state.steps, key);
      if (step === undefined) throw new Error(`unknown step ${key}`);
      step.status = result.status;
      retainAcceptedDelivery(state, key, step, result, delivered);
      if (resultRef !== undefined) step.resultRef = resultRef;
      delete step.waitingRefs;
      const data = result.outputData;
      const level = facts?.assuranceLevel;
      if (level === 1 || level === 2 || level === 3) {
        step.assuranceLevel = Math.max(step.assuranceLevel ?? 1, level);
      }
      if (facts?.assuranceLevelPinned === true) step.assurancePinned = true;
      if (facts?.oneWayDoor === true) step.oneWayDoor = true;
      if (facts?.plannerPhaseCount !== undefined) step.plannerPhaseCount = facts.plannerPhaseCount;
      // The merge gate's input, from the RAW result: what the workflow reads back later is
      // projected and has no `byPerson`, and the activity record is a read model written after
      // the signal (closer-lands-on-workflow-verdict). `cr_closer` is told this (`executePlain`).
      // A departure from O beside `cr_closer`'s refs below: the one told-from-an-earlier-step fact.
      if (step.activityType === 'integration_review')
        step.integration = integrationDecisionOf({
          outputData: data,
          ...(result.byPerson === true && { byPerson: true }),
        });
      const prUrl = data?.['prUrl'];
      if (typeof prUrl === 'string') state.delivery.pr = { url: prUrl, number: null };
      if (step.activityType === 'cr_closer' && delivered !== undefined) {
        state.delivery.closeRecordRef = { kind: 'activity_record', id: delivered };
        if (data?.['merged'] === true)
          state.delivery.mergeRecordRef = { kind: 'activity_record', id: delivered };
      }
    });
  }

  // What `integration_review` gave, as `retainResult` kept it on its CR-level entry; null when no
  // such step has finished in this run (none in the definition, or reset by a redo).
  integrationDecision(): CrIntegrationDecision | null {
    for (const [key, step] of Object.entries(this.state.steps)) {
      if (key.startsWith('cr/') && step.activityType === 'integration_review')
        return step.integration ?? null;
    }
    return null;
  }

  resultMap(phaseId: string | null): Map<number, StepExecutionResult> {
    const prefix = phaseId === null ? 'cr/' : `phase:${phaseId}/`;
    return new Map(
      Object.entries(this.state.steps).flatMap(([key, step]) => {
        if (!key.startsWith(prefix) || step.status === 'pending' || step.status === 'running')
          return [];
        // Its accepted attempt (8.4: the progress names no other).
        const recordIds = step.deliveryRecordRef === undefined ? [] : [step.deliveryRecordRef.id];
        const result =
          step.resultRef === undefined
            ? undefined
            : (this.evidence.get(step.resultRef.id)?.['result'] as StepExecutionResult | undefined);
        const loaded = result?.outputData ?? this.outputs.get(key) ?? null;
        const output =
          step.assuranceLevel === undefined && step.oneWayDoor !== true
            ? loaded
            : {
                ...loaded,
                ...(step.assuranceLevel !== undefined && { assuranceLevel: step.assuranceLevel }),
                ...(step.assurancePinned === true && { assuranceLevelPinned: true }),
                ...(step.oneWayDoor === true && { oneWayDoor: true }),
              };
        const status =
          step.status === 'cancelled' || step.status === 'skipped' ? 'failed' : step.status;
        return [
          [step.stepIndex, { status, activityRecordIds: recordIds, outputData: output }] as const,
        ];
      }),
    );
  }

  // `recordIds`: the attempts it parks on, for its log line alone — the snapshot reads them from
  // the attempts' placement (8.4).
  async enterPark(
    park: Omit<CrProgressPark, 'id' | 'since' | 'stepKey' | 'cycle'> & { since?: string },
    activityType?: string,
    recordIds: readonly string[] = [],
  ): Promise<void> {
    if (this.currentPark() !== null) return;
    const ref = await this.save('event', { kind: park.kind, reasonRef: park.reasonRef });
    // Parallel human validators may have established the primary wait while this save awaited.
    if (this.currentPark() !== null) return;
    const since = park.since ?? new Date(Date.now()).toISOString();
    this.noteCheckpoint('park.entered');
    this.change((state) => {
      if (activityType !== undefined) state.position.activityType = activityType;
      state.park = {
        ...park,
        id: `${state.crId}:g${String(state.generation)}:park:${String(state.seq + 1)}`,
        since,
        stepKey: this.key,
        cycle: Math.max(1, state.position.cycle),
        reasonRef: park.reasonRef ?? ref,
      };
    });
    const entered = this.state.park;
    workflowLog('info', 'cr.parked', {
      changeRequestId: this.state.crId,
      parkId: entered?.id,
      parkKind: park.kind,
      causeKind: park.cause.kind,
      causeCode: park.cause.code,
      stepKey: entered?.stepKey,
      stepActivityType: this.state.position.activityType,
      cycle: entered?.cycle,
      recordIds: recordIds.slice(-5),
      allowedInputs: park.allowedInputs,
      ...(park.exhaustedBudget !== undefined && { exhaustedBudget: park.exhaustedBudget }),
    });
    await this.checkpoint();
  }

  async retireHumanWait(ticketId: string): Promise<void> {
    const stepKey = this.key;
    const waiting = await Promise.all(
      Object.entries(entryOf(this.state.steps, stepKey)?.waitingRefs ?? {}).map(
        async ([slot, ref]) => {
          const bundle = await this.load(ref);
          const executed = bundle['executed'] as {
            result: { waiting?: { ticketId: string; slot: { activityType: string } } };
          };
          return { slot, ref, wait: executed.result.waiting };
        },
      ),
    );
    this.change((state) => {
      const step = entryOf(state.steps, stepKey);
      for (const entry of waiting)
        if (entry.wait?.ticketId === ticketId && step?.waitingRefs !== undefined)
          Reflect.deleteProperty(step.waitingRefs, entry.slot);
      const park = state.park;
      if (park?.kind !== 'verdict_wait') return;
      const remaining = [park.sourceRef, ...(park.sourceRefs ?? [])].filter(
        (ref): ref is CrEvidenceRef => ref != null && ref.id !== ticketId,
      );
      if (park.sourceRef?.id !== ticketId) {
        park.sourceRefs = remaining.filter((ref) => ref.id !== park.sourceRef?.id);
        return;
      }
      const next = waiting.find(
        (entry) =>
          entry.wait !== undefined &&
          remaining.some((ref) => ref.id === entry.wait?.ticketId) &&
          entryOf(step?.waitingRefs, entry.slot)?.id === entry.ref.id,
      )?.wait;
      if (next === undefined) {
        state.park = null;
        return;
      }
      park.sourceRef = { kind: 'ticket', id: next.ticketId };
      park.reasonRef = park.sourceRef;
      park.sourceRefs = remaining.filter((ref) => ref.id !== next.ticketId);
      state.position.activityType = next.slot.activityType;
    });
    await this.checkpoint();
  }

  async condition(predicate: () => boolean, timeout?: string): Promise<void> {
    await this.checkpoint();
    // A restored accepted answer must be consumed before considering another run boundary.
    if (predicate()) return;
    await this.continueIfSuggested();
    await (timeout === undefined ? wf.condition(predicate) : wf.condition(predicate, timeout));
  }

  async continueIfSuggested(): Promise<void> {
    if (
      !wf.workflowInfo().continueAsNewSuggested ||
      // Rehydrating one cached park can itself cross a deliberately small history threshold.
      // Continuing that same immutable wait again would never let an answer settle.
      (this.state.park !== null && this.startedParkId === this.state.park.id) ||
      this.pendingActivities > 0 ||
      this.operations.size > 0 ||
      this.applyingInputs.size > 0
    )
      return;
    await this.checkpoint();
    await wf.condition(wf.allHandlersFinished);
    this.noteCheckpoint('continue_as_new');
    this.change((state) => {
      state.executionEpoch += 1;
      if (state.designCorrection !== undefined)
        state.designCorrection.executionEpoch = state.executionEpoch;
    });
    await this.checkpoint();
    workflowLog('info', 'workflow.continue_as_new', {
      changeRequestId: this.state.crId,
      generation: this.state.generation,
      seq: this.state.seq,
      executionEpoch: this.state.executionEpoch,
      historyLength: wf.workflowInfo().historyLength,
      parkId: this.state.park?.id ?? null,
    });
    // Ids only (8.3): the next run reads its progress from the store, where this checkpoint put it.
    await wf.continueAsNew<(input: CrWorkflowInput) => Promise<CrWorkflowResult>>({
      ...this.input,
      continues: true,
      generation: this.state.generation,
    });
  }

  pending(kind: CrStateInputKind): CrStateInput | undefined {
    return this.state.inputs.find((input) => input.kind === kind);
  }

  async releasePark(input: CrStateInput): Promise<void> {
    const payload = input.kind === 'resume' ? await this.inputPayload(input) : null;
    const park = this.state.park;
    let kind: 'resume' | 'grant_rounds' | 'override' | 'decide_finding' = 'resume';
    if (
      input.kind === 'grant_rounds' ||
      input.kind === 'override' ||
      input.kind === 'decide_finding'
    )
      kind = input.kind;
    this.noteCheckpoint('park.released');
    workflowLog('info', 'cr.park.released', {
      changeRequestId: this.state.crId,
      parkId: park?.id ?? null,
      parkKind: park?.kind ?? null,
      stepKey: park?.stepKey ?? null,
      inputKind: input.kind,
      inputId: input.id,
      release: kind,
      ...(typeof payload?.['by'] === 'string' && { by: boundedText(payload['by'], 120) }),
    });
    this.state = clearFor(this.state, {
      kind,
      inputId: input.id,
    }).state;
    if (input.kind === 'resume' && park !== null)
      this.change((state) => {
        const counters = entryOf(state.counters, park.stepKey) ?? {
          continuations: 0,
          interruptResumes: 0,
          retries: 0,
        };
        assignEntry(state.counters, park.stepKey, {
          ...counters,
          retries: counters.retries + 1,
          interruptResumes:
            counters.interruptResumes +
            (payload?.['by'] === 'system:dispatcher' &&
            park.cause.kind === 'system' &&
            ['heartbeat', 'worker_shutdown'].includes(park.cause.code)
              ? 1
              : 0),
        });
      });
  }

  async consume(input: CrStateInput, apply?: (state: CrProgressState) => void): Promise<void> {
    this.change((state) => {
      state.inputs = state.inputs.filter((queued) => queued.id !== input.id);
      apply?.(state);
    });
    await this.consumeApplied(input);
  }

  applyingReceipt(input: CrStateInput): Promise<StateInputReceipt> | null {
    const applying = this.applyingInputs.get(input.id);
    if (applying === undefined) return null;
    if (JSON.stringify(applying.input) !== JSON.stringify(input))
      return Promise.resolve({
        accepted: false,
        inputId: input.id,
        generation: this.state.generation,
        seq: this.state.seq,
        reason: 'source_conflict',
      });
    return applying.receipt;
  }

  async consumeApplied(input: CrStateInput, receipt?: StateInputReceipt): Promise<void> {
    const task = this.markApplied(input, receipt);
    this.applyingInputs.set(input.id, { input, receipt: task });
    await task;
    this.applyingInputs.delete(input.id);
  }

  private async markApplied(
    input: CrStateInput,
    receipt?: StateInputReceipt,
  ): Promise<StateInputReceipt> {
    await this.checkpoint();
    const applied = receipt ?? {
      accepted: true,
      applied: true,
      inputId: input.id,
      generation: this.state.generation,
      seq: this.state.seq,
    };
    await this.activities.markCrInputAppliedFn({
      changeRequestId: this.state.crId,
      inputId: input.id,
      generation: this.state.generation,
      seq: this.state.seq,
      correlationId: this.state.correlationId,
      receipt: applied,
    });
    return applied;
  }

  async inputPayload(input: CrStateInput): Promise<Record<string, unknown>> {
    const delivery = await this.inputDelivery(input);
    return delivery.data;
  }

  async inputDelivery(input: CrStateInput): ReturnType<EvidenceActivities['loadCrInputFn']> {
    await this.checkpoint();
    return this.activities.loadCrInputFn({
      ...(input.kind === 'decide_finding' && { findingInput: input }),
      changeRequestId: this.state.crId,
      inputId: input.id,
      source: input.source,
      correlationId: this.state.correlationId,
    });
  }

  queryState(): {
    state: CrProgressState;
    generation: number;
    seq: number;
    updatedAt: string | null;
    read: boolean;
  } {
    return {
      // False until the run's first read (8.3): a continued run answers with a stand-in until then.
      read: this.read,
      state: this.state,
      generation: this.state.generation,
      seq: this.state.seq,
      updatedAt: this.projectedAt,
    };
  }
}
