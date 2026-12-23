// Test transport adapters keep the existing scenario drivers while exercising v9's real
// projection and Update boundaries. They persist source rows/evidence in the mocked stores.

import { fileURLToPath } from 'node:url';
import type { CrProgressState, CrState, CrStateInput, CrViewRun } from '@rogo/api-schemas';
import { Context } from '@temporalio/activity';
import { ApplicationFailure } from '@temporalio/common';
import { bundleWorkflowCode, Worker, type WorkerOptions } from '@temporalio/worker';
import {
  applyProgressOps,
  type ProgressOp,
} from '../../src/change-requests/core/domain/cr-store/progress-ops.js';
import type { DefinitionSnapshot } from '../../src/change-requests/core/domain/definition-snapshot.js';
import type { RoundPathLevel } from '../../src/change-requests/core/domain/inputs/placement.js';
import type { CrInputReceipt } from '../../src/change-requests/core/ports/CrControlInputs.port.js';
import { createDraftState, statusOf } from '../../src/change-requests/core/state/index.js';
import {
  deriveCrState,
  type ProgressAttempt,
  progressRecords,
} from '../../src/change-requests/core/state/progress-records.js';
import { projectionEvent } from '../../src/change-requests/core/state/projection.js';
import type {
  CrProgressQueryResult,
  CrStatusQueryResult,
} from '../../src/change-requests/infrastructure/temporal/workflows/signals-queries.js';
import { HEARTBEAT_THROTTLE_OPTIONS } from '../../src/shared/infrastructure/temporal/TemporalWorkerBootstrap.js';

interface SimHandle {
  query<Ret>(name: string): Promise<Ret>;
  executeUpdate<Ret>(name: string, options: { args: [CrStateInput] }): Promise<Ret>;
}

export function bundleV9WorkflowCode(options: Parameters<typeof bundleWorkflowCode>[0]) {
  return bundleWorkflowCode({
    ...options,
    workflowInterceptorModules: [
      ...(options.workflowInterceptorModules ?? []),
      fileURLToPath(
        new URL(
          '../../src/change-requests/infrastructure/temporal/workflow-generation-interceptor.ts',
          import.meta.url,
        ),
      ),
    ],
  });
}

const sources = new Map<string, Record<string, unknown>>();
let serial = 0;
interface DurableSimStore {
  evidence: Map<string, Record<string, unknown>>;
  outputs: Map<string, Record<string, unknown> | null>;
  receipts: Map<string, CrInputReceipt>;
  projections: Map<string, CrProgressState>;
  // The document version per change request, moved by every progress write.
  versions: Map<string, number>;
  // Every attempt the sim's execute call ran, where the workflow placed it (one-cr-store 8.4): the
  // run history and the placed attempts a new run's first read derives each gate's records from.
  placed: Map<string, SimPlaced[]>;
}

interface SimPlaced {
  run: number;
  levels: readonly RoundPathLevel[];
  attempt: { -readonly [K in keyof ProgressAttempt]: ProgressAttempt[K] };
}

// The run history the placed attempts stand in, as the store's `doc.runs` would hold it: one round
// per (path, number) the workflow named, each attempt in its innermost level's round.
function simRun(number: number): CrViewRun {
  return {
    id: `sim-run-${String(number)}`,
    number,
    reason: number === 1 ? 'start' : 'restart',
    redoRequestId: null,
    startedAt: new Date(0).toISOString(),
    startedBy: null,
    endedAt: null,
    endReason: null,
    source: 'workflow',
    steps: [],
  };
}

// The level's round in `run` under `parent` (made the first time), its id.
function simRound(run: CrViewRun, path: string, parent: string | null, level: RoundPathLevel) {
  const stepId = `${run.id}:${path}:${parent ?? 'top'}`;
  let step = run.steps.find((candidate) => candidate.id === stepId);
  if (step === undefined) {
    step = {
      id: stepId,
      parentRoundId: parent,
      stepKey: level.stepKey,
      phaseNumber: level.phaseNumber,
      stepIndex: level.stepIndex,
      kind: level.kind,
      rounds: [],
    };
    run.steps.push(step);
  }
  const roundId = `${stepId}#${String(level.round)}`;
  if (!step.rounds.some((round) => round.id === roundId)) {
    const sendBack = level.gateCycle !== null && level.gateCycle > 1;
    step.rounds.push({
      id: roundId,
      number: level.round,
      openedBy: level.openedBy ?? (sendBack ? 'send_back' : 'first'),
      redoRequestId: level.redoRequestId ?? null,
      gateCycle: level.gateCycle,
      phaseId: level.phaseId,
      openedAt: new Date(0).toISOString(),
      source: 'workflow',
    });
  }
  return roundId;
}

function placedHistory(placed: readonly SimPlaced[]): {
  runs: CrViewRun[];
  attempts: ProgressAttempt[];
} {
  const runs = new Map<number, CrViewRun>();
  const attempts: ProgressAttempt[] = [];
  for (const one of placed) {
    const run = runs.get(one.run) ?? simRun(one.run);
    runs.set(one.run, run);
    let parent: string | null = null;
    const levels: string[] = [];
    for (const level of one.levels) {
      levels.push(level.stepKey);
      parent = simRound(run, levels.join('/'), parent, level);
    }
    attempts.push({ ...one.attempt, roundId: parent });
  }
  return { runs: [...runs.values()], attempts };
}
const stores = new WeakMap<object, DurableSimStore>();
function storeOf(connection: object): DurableSimStore {
  let store = stores.get(connection);
  if (store === undefined) {
    store = {
      evidence: new Map(),
      outputs: new Map(),
      receipts: new Map(),
      projections: new Map(),
      versions: new Map(),
      placed: new Map(),
    };
    stores.set(connection, store);
  }
  return store;
}
// What the CR store holds before a run that continues it (a continue-as-new's, a recovery's, a
// seeded start's: `continues`) — the run reads it there (one-cr-store 8.3), never from its input.
// A scenario's runs of one change request held apart by workflow id (a sim reuses its ids across
// cases, where one change request has one workflow); a seeded progress is the change request's, and
// every run of it reads it next.
export function seedV9Progress(connection: object, state: CrProgressState): void {
  const { projections } = storeOf(connection);
  for (const key of projections.keys())
    if (key.startsWith(`${state.crId}#`)) projections.delete(key);
  projections.set(state.crId, structuredClone(state));
}
// The key a running activity's progress is held under: its change request and its workflow.
function progressKey(crId: string): string {
  return `${crId}#${Context.current().info.workflowExecution?.workflowId ?? 'none'}`;
}
function heldProgress(
  projections: Map<string, CrProgressState>,
  crId: string,
): CrProgressState | undefined {
  return projections.get(progressKey(crId)) ?? projections.get(crId);
}
// The snapshot of a progress the sim's runs wrote (one-cr-store 8.5): its record ids derived from
// where the sim's execute calls were placed, as `ICrStateReader` derives them from the store's.
export function v9Snapshot(
  connection: object,
  state: CrProgressState,
  definition: DefinitionSnapshot | null = null,
): CrState {
  const history = placedHistory(storeOf(connection).placed.get(state.crId) ?? []);
  return deriveCrState({ progress: state, ...history, definition });
}
export function readV9Evidence(connection: object, id: string): Record<string, unknown> {
  const payload = stores.get(connection)?.evidence.get(id);
  if (payload === undefined) throw new Error(`missing sim evidence ${id}`);
  return structuredClone(payload);
}
export async function createV9Worker(options: WorkerOptions): Promise<Worker> {
  const old = options.activities ?? {};
  if (options.connection === undefined) throw new Error('v9 sim requires an owned connection');
  const store = storeOf(options.connection);
  const { evidence, outputs, receipts, projections, versions, placed } = store;
  // The last operation id each run's progress was written by.
  const applied = new Map<string, string>();
  const call = async (name: string, input: unknown): Promise<unknown> => {
    const fn: unknown = Reflect.get(old, name);
    return typeof fn === 'function'
      ? (Reflect.apply(fn, old, [input]) as Promise<unknown>)
      : undefined;
  };
  // The production worker's heartbeat throttle, so a sim's attempt hears of a cancel as late as a
  // real one does; a scenario's own options win.
  return Worker.create({
    ...HEARTBEAT_THROTTLE_OPTIONS,
    ...options,
    activities: {
      // Most scenarios do not model git; a boundary with no newly landed work is a no-op.
      earlyUpdateFn: () => Promise.resolve({ kind: 'current', targetSha: null }),
      // Nor the update before a doer ahead of the build: nothing to take in.
      takeTargetFn: () => Promise.resolve({ kind: 'not_asked' }),
      // Most scenarios run no repository checks on the base (early-lint 3.4): nothing to run.
      baseVerificationFn: () => Promise.resolve({ kind: 'not_run', reason: 'not modelled' }),
      recordBaseVerificationUnavailableFn: () => Promise.resolve(),
      afterMergeFn: () => Promise.resolve({ afterMerge: { kind: 'no_deploy_file' } }),
      ...old,
      executeActivityFn: async (input: unknown) => {
        const requested = input as {
          recordId?: string;
          changeRequestId: string;
          activityType: string;
          run?: number;
          placement?: RoundPathLevel[];
          panel?: { role: 'member' | 'consolidator'; key: string };
        };
        // Placed where the workflow said it runs, when it starts, as the executor places its
        // attempt (one-cr-store 8.4); its status is what the call came back with.
        let attempt: SimPlaced['attempt'] | undefined;
        if (requested.run !== undefined && requested.placement !== undefined) {
          let seat: ProgressAttempt['seat'] = { kind: 'single', key: 'main' };
          if (requested.panel?.role === 'member')
            seat = { kind: 'panel_member', key: requested.panel.key };
          else if (requested.panel?.role === 'consolidator')
            seat = { kind: 'panel_consolidator', key: 'consolidator' };
          serial += 1;
          attempt = {
            id: requested.recordId ?? `sim-attempt-${String(serial)}`,
            activityType: requested.activityType,
            status: 'in_progress',
            roundId: null,
            seat,
          };
          const list = placed.get(requested.changeRequestId) ?? [];
          list.push({ run: requested.run, levels: requested.placement, attempt });
          placed.set(requested.changeRequestId, list);
        }
        let result: {
          activityRecordId: string;
          result: { status?: string; outputData: Record<string, unknown> | null };
        };
        try {
          result = (await call('executeActivityFn', input)) as typeof result;
        } catch (error) {
          if (attempt !== undefined) attempt.status = 'failed';
          throw error;
        }
        result.activityRecordId = requested.recordId ?? result.activityRecordId;
        if (attempt !== undefined) {
          attempt.status = result.result.status ?? 'success';
          attempt.id = result.activityRecordId;
        }
        outputs.set(
          `${requested.changeRequestId}:${result.activityRecordId}`,
          result.result.outputData,
        );
        return result;
      },
      // The run's first read (one-cr-store 8.3): what the store holds, else the change request's
      // draft (a sim's CR has no row; its draft is generation zero).
      readCrProgressFn: async (input: { changeRequestId: string }) => {
        await call('readCrProgressFn', input);
        const held = heldProgress(projections, input.changeRequestId);
        const state = held ?? createDraftState({ crId: input.changeRequestId });
        // Each gate's records by placement (8.4). The sim keeps no frozen definition beside the
        // progress, so no gate names a revise here (`progressRecords` reads the producer from it).
        const history = placedHistory(placed.get(input.changeRequestId) ?? []);
        return {
          generation: state.generation,
          version: versions.get(input.changeRequestId) ?? 0,
          progress: { state: structuredClone(state), updatedAt: new Date().toISOString() },
          gates: progressRecords({ progress: state, ...history, definition: null }).gates,
        };
      },
      // Every checkpoint: its ops applied to the held progress, as the store's rule applies them;
      // the scenario's `projectCrStateFn` sees the progress it decided on (and may fail the write).
      applyCrChangesFn: async (input: {
        changeRequestId: string;
        fence: { opId: string };
        changes: {
          kind: 'progressAdvanced';
          from: { generation: number; seq: number };
          ops: ProgressOp[];
        }[];
        checkpointReason?: string;
      }) => {
        const previous = heldProgress(projections, input.changeRequestId);
        let state: CrProgressState = previous ?? createDraftState({ crId: input.changeRequestId });
        // A retried write is its receipt (the store's, by operation id): applied once.
        const repeated =
          previous !== undefined && applied.get(progressKey(state.crId)) === input.fence.opId;
        for (const change of repeated ? [] : input.changes) {
          if (change.from.generation !== state.generation || change.from.seq !== state.seq)
            throw ApplicationFailure.nonRetryable(
              'workflow generation or sequence is stale',
              'CrProjectionStale',
            );
          state = applyProgressOps(state, change.ops) as CrProgressState;
        }
        // A scenario's own write activity runs too (the real one logs the write), then its hook
        // sees what the workflow decided on, as the projection activity was handed it before
        // (`checkpointReason` included), so a scenario reads what the workflow named.
        if (!repeated) await call('applyCrChangesFn', input);
        await call('projectCrStateFn', {
          state,
          correlationId: state.correlationId,
          ...(input.checkpointReason !== undefined && {
            checkpointReason: input.checkpointReason,
          }),
        });
        projections.set(progressKey(state.crId), structuredClone(state));
        applied.set(progressKey(state.crId), input.fence.opId);
        const version = (versions.get(state.crId) ?? 0) + (repeated ? 0 : 1);
        versions.set(state.crId, version);
        await call(
          'publishEventFn',
          projectionEvent(
            state,
            previous === undefined ? 'draft' : statusOf(previous),
            statusOf(state),
            new Date().toISOString(),
            state.correlationId,
            undefined,
            previous,
          ),
        );
        await call('setCrStatusFn', {
          changeRequestId: state.crId,
          correlationId: state.correlationId,
          status: statusOf(state),
          reason: 'state checkpoint',
          eventId: `state:${state.crId}:${String(state.generation)}:${String(state.seq)}`,
        });
        return {
          generation: state.generation,
          version,
          progress: { state: structuredClone(state), updatedAt: new Date().toISOString() },
        };
      },
      saveCrEvidenceFn: ({
        changeRequestId,
        generation,
        key,
        payload,
      }: {
        changeRequestId: string;
        generation: number;
        key: string;
        payload: Record<string, unknown>;
      }) => {
        const id = `${changeRequestId}:${String(generation)}:${key}`;
        evidence.set(id, structuredClone(payload));
        return Promise.resolve({ id, createdAt: new Date().toISOString() });
      },
      loadCrEvidenceFn: ({ id }: { id: string }) => {
        const payload = evidence.get(id);
        if (payload === undefined)
          return call('loadCrEvidenceFn', { id }).then((result) => {
            if (result === undefined) throw new Error(`missing evidence ${id}`);
            return result;
          });
        return Promise.resolve(structuredClone(payload));
      },
      // Each step's accepted attempt (one-cr-store 8.4): the output the sim's execute call
      // delivered for it, else the scenario's.
      loadStepOutputsFn: async ({
        changeRequestId,
        steps,
      }: {
        changeRequestId: string;
        steps: { key: string; run: number; acceptedRecordId: string }[];
      }) => {
        const stored = (await call('loadStepOutputsFn', { changeRequestId, steps })) as
          | { key: string; outputData: Record<string, unknown> | null }[]
          | undefined;
        const seeds = new Map((stored ?? []).map((row) => [row.key, row.outputData]));
        return steps.map((step) => ({
          key: step.key,
          activityRecordId: step.acceptedRecordId,
          outputData:
            outputs.get(`${changeRequestId}:${step.acceptedRecordId}`) ??
            seeds.get(step.key) ??
            null,
        }));
      },
      loadCrInputFn: async ({ inputId }: { inputId: string }) => {
        await call('loadCrInputFn', { inputId });
        return {
          data: sources.get(inputId) ?? {},
          disposition: receipts.has(inputId) ? 'applied' : 'pending',
          receipt: receipts.get(inputId) ?? null,
        };
      },
      markCrInputAppliedFn: ({
        inputId,
        receipt,
      }: {
        inputId: string;
        receipt: {
          accepted: boolean;
          inputId: string;
          generation: number;
          seq: number;
          applied?: boolean;
        };
      }) => {
        receipts.set(inputId, receipt);
        return Promise.resolve();
      },
    },
  });
}

export async function queryStatus(handle: SimHandle): Promise<CrStatusQueryResult> {
  const { state } = await handle.query<{ state: CrProgressState }>('getState');
  const key = state.position.phaseStepKey ?? state.position.crStepKey;
  const gate =
    key === null
      ? undefined
      : Object.entries(state.gates).find(([candidate]) => candidate === key)?.[1];
  return {
    status: statusOf(state),
    currentStepIndex: state.position.crStepIndex,
    currentActivityType: state.position.activityType,
    currentPhaseId: state.position.phaseId,
    currentPhaseIndex: state.position.phaseIndex,
    totalPhases: state.phases.length,
    isPaused: state.control.paused,
    resumeRequested: state.inputs.some((input) => input.kind === 'resume'),
    errorMessage: null,
    definitionHash: state.definitionHash,
    rejectedSignals: state.rejected.map((input) => ({
      signal: input.inputId,
      issues: [input.reason],
    })),
    parkedGate:
      state.park !== null && gate !== undefined
        ? {
            stepIndex:
              Object.entries(state.steps).find(
                ([candidate]) => candidate === state.park?.stepKey,
              )?.[1].stepIndex ?? 0,
            phaseId: state.position.phaseId,
            producer: 'producer',
            // The progress names no attempt (one-cr-store 8.4); the snapshot reads them by placement.
            activityRecordIds: [],
          }
        : null,
    stoppedAt: state.park?.kind === 'stop_point' ? 'detailed_design' : null,
    stopEpoch: state.control.stop.epoch,
    steppedIn:
      state.park?.kind === 'stepped_in' ? { stepInId: state.park.sourceRef?.id ?? '' } : null,
  };
}
export async function queryProgress(handle: SimHandle): Promise<CrProgressQueryResult> {
  const { state } = await handle.query<{ state: CrProgressState }>('getState');
  return {
    status: statusOf(state),
    totalPhases: state.phases.length,
    completedPhaseCount: state.phases.filter((phase) => phase.status === 'completed').length,
    cyclesUsedByStep: Object.fromEntries(
      Object.entries(state.gates)
        .filter(([key]) => key.startsWith('cr/'))
        .map(([key, gate]) => [
          Object.entries(state.steps).find(([candidate]) => candidate === key)?.[1].stepIndex ?? -1,
          gate.cycle,
        ]),
    ),
  };
}

function sourceFor(
  state: CrProgressState,
  kind: CrStateInput['kind'],
  id: string,
  data: Record<string, unknown>,
): CrStateInput['source'] {
  switch (kind) {
    case 'verdict': {
      const activityType = typeof data['activityType'] === 'string' ? data['activityType'] : '';
      return (
        state.park?.sourceRefs?.find((ref) => ref.id.includes(activityType)) ??
        state.park?.sourceRef ?? { kind: 'control', id }
      );
    }
    case 'ask_answer': {
      return { kind: 'ask', id: String(data['askId']) };
    }
    case 'carry_on': {
      return { kind: 'step_in', id: String(data['stepInId']) };
    }
    default: {
      return { kind: 'control', id };
    }
  }
}

// The run's state, once it has read its progress (a continued run answers with a stand-in until
// then, `read: false`).
async function liveState(handle: SimHandle): Promise<{ state: CrProgressState }> {
  for (let attempt = 0; ; attempt += 1) {
    const live = await handle.query<{ state: CrProgressState; read?: boolean }>('getState');
    if (live.read !== false || attempt >= 500) return live;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export async function signalV9(
  handle: SimHandle,
  signal: string | { name: string },
  payload?: unknown,
): Promise<CrInputReceipt> {
  const name = typeof signal === 'string' ? signal : signal.name;
  const { state } = await liveState(handle);
  const data =
    typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : {};
  const kinds: Record<string, CrStateInput['kind']> = {
    resume: state.control.paused ? 'unpause' : 'resume',
    pause: 'pause',
    cancel: 'cancel',
    submitHumanVerdict: 'verdict',
    answerAsk: 'ask_answer',
    carryOn: 'carry_on',
    redoFromStep: 'redo',
    overrideGate: 'override',
    releaseStop: 'stop_release',
    previewLeaseFreed: 'preview_available',
    grant_rounds: 'grant_rounds',
    decide_finding: 'decide_finding',
    stepIn: 'step_in',
    conversationEnded: 'session_cap',
  };
  const kind = Object.entries(kinds).find(([candidate]) => candidate === name)?.[1];
  if (kind === undefined) throw new Error(`unknown v9 signal adapter ${name}`);
  serial += 1;
  const id = `test-input-${String(serial)}`;
  const key = state.position.phaseStepKey ?? state.position.crStepKey;
  const source = sourceFor(state, kind, id, data);
  const base = {
    id,
    source,
    generation: state.generation,
    parkId: state.park?.id ?? null,
    position: { stepKey: key, cycle: state.position.cycle, seq: state.seq },
  };
  let input: CrStateInput;
  switch (kind) {
    case 'verdict': {
      input = {
        ...base,
        kind,
        activityType: String(data['activityType']),
        outcome: data['outcome'] as 'approved',
      };
      break;
    }
    case 'ask_answer': {
      input = { ...base, kind, askId: String(data['askId']) };
      break;
    }
    case 'carry_on': {
      input = { ...base, kind, stepInId: String(data['stepInId']) };
      break;
    }
    case 'stop_release': {
      input = { ...base, kind, epoch: Number(data['epoch']) };
      break;
    }
    case 'session_cap': {
      input = {
        ...base,
        kind,
        activityType: String(data['activityType']),
        sessionId: id,
        reason: data['reason'] as 'budget',
      };
      break;
    }
    case 'override': {
      input = {
        ...base,
        kind,
        by: typeof data['by'] === 'string' ? data['by'] : 'person',
        reasonRef: { kind: 'control', id },
      };
      break;
    }
    case 'redo': {
      const phaseId = typeof data['phaseId'] === 'string' ? data['phaseId'] : null;
      const target = Object.entries(state.steps).find(
        ([candidate, step]) =>
          step.stepIndex === data['stepIndex'] &&
          (phaseId === null
            ? candidate.startsWith('cr/')
            : candidate.startsWith(`phase:${phaseId}/`)),
      );
      if (target === undefined) throw new Error('redo target missing');
      input = {
        ...base,
        kind,
        targetStepKey: target[0],
        requestId: typeof data['requestId'] === 'string' ? data['requestId'] : id,
      };
      break;
    }
    case 'decide_finding': {
      input = { ...base, kind, ...findingDetails(state, data) };
      break;
    }
    case 'grant_rounds': {
      input = {
        ...base,
        kind,
        ...grantDetails(data),
      };
      break;
    }
    case 'step_in': {
      input = { ...base, kind, stepInId: id };
      break;
    }
    default: {
      input = { ...base, kind };
    }
  }
  sources.set(id, data);
  const result = await handle.executeUpdate<CrInputReceipt>('crInput', { args: [input] });
  return result;
}

function findingDetails(state: CrProgressState, data: Record<string, unknown>) {
  return {
    by: typeof data['by'] === 'string' ? data['by'] : 'person',
    findingId:
      typeof data['findingId'] === 'string'
        ? data['findingId']
        : (state.park?.finding?.findingId ?? ''),
    deliveryRecordId:
      typeof data['deliveryRecordId'] === 'string'
        ? data['deliveryRecordId']
        : (state.park?.finding?.deliveryRecordId ?? ''),
    decision: data['decision'] as 'require_fix' | 'accept_dispute',
    reason: typeof data['reason'] === 'string' ? data['reason'] : '',
  };
}

function grantDetails(
  data: Record<string, unknown>,
): Pick<Extract<CrStateInput, { kind: 'grant_rounds' }>, 'budget' | 'rounds'> {
  return {
    budget: data['budget'] === 'checks' ? 'checks' : 'review',
    rounds: typeof data['rounds'] === 'number' ? data['rounds'] : 1,
  };
}
