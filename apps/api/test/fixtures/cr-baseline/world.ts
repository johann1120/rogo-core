// The world the CR baseline is seeded in (_plans/one-cr-store.md, Phase 1.1): the integration
// harness — the real Express app with every port on its in-memory fake — plus the fakes it leaves
// out and the baseline reads (the person asks, the step-ins), and the writers every seed shares.
// Nothing here runs a child process or a database: the gate is fake-only.
//
// Deterministic by construction. The clock is fixed (`vi.useFakeTimers({ toFake: ['Date'] })`
// in the spec, at `NOW`), so every `new Date()` a fake takes is `NOW`; every id a seed writes is
// `uid(scenario, n)`, every id a fake mints is `fakeUuid()`'s counter, reset by `buildTestApp`.
// What is still random is said where the spec normalises it (`capture.ts`, `normalised`).

import {
  type CrProgressPark,
  type CrProgressState,
  type CrStateInput,
  progressOfState,
} from '@rogo/api-schemas';
import { nullRequestIntakePayload } from '../../../src/change-requests/core/activities/request-intake/null-payload.js';
import {
  crDocsDirRel,
  getDeliverableSpec,
  requirementsPathRel,
} from '../../../src/change-requests/core/deliverables/index.js';
import {
  deliverStepFiles,
  resultFilesFor,
} from '../../../src/change-requests/core/deliverables/produce.js';
import type { ActivityOutput } from '../../../src/change-requests/core/domain/activity-output.js';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import {
  type DefinitionSnapshot,
  hashDefinitions,
} from '../../../src/change-requests/core/domain/definition-snapshot.js';
import type {
  CrRun,
  RoundOpenedBy,
  RunStepKind,
  Seat,
} from '../../../src/change-requests/core/domain/run-history.js';
import type { WorkflowEventType } from '../../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { recordRunsOf } from '../../../src/change-requests/core/ports/__fakes__/fake-record-runs.js';
import { getChangeRequestService } from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getCrDocumentRetention } from '../../../src/change-requests/core/ports/CrDocumentRetention.port.js';
import { getCrStateProjection } from '../../../src/change-requests/core/ports/CrStateProjection.port.js';
import { getCrStateReader } from '../../../src/change-requests/core/ports/CrStateReader.port.js';
import type { PersonAskRow } from '../../../src/change-requests/core/ports/PersonAsks.port.js';
import { registerPersonAskStore } from '../../../src/change-requests/core/ports/PersonAsks.port.js';
import type { RedoRequest } from '../../../src/change-requests/core/ports/RedoRequests.port.js';
import { getRedoRequests } from '../../../src/change-requests/core/ports/RedoRequests.port.js';
import {
  registerStepIns,
  type StepInRow,
} from '../../../src/change-requests/core/ports/StepIns.port.js';
import { getWorkspace } from '../../../src/change-requests/core/ports/Workspace.port.js';
import { clearFor } from '../../../src/change-requests/core/state/clear.js';
import {
  seedFakeCrEvidence,
  setFakeStop,
} from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import {
  placeFakeRecord,
  seedFakeRound,
  seedFakeRun,
} from '../../../src/shared/core/ports/__fakes__/fake-cr-runs.js';
import { getGitService } from '../../../src/shared/core/ports/GitService.port.js';
import { materializeCrFixture } from '../../_helpers/projected-cr-fixture.js';
import { TestPersonAsks } from '../../_helpers/store-asks.js';
import type { TestRedoRequests } from '../../_helpers/store-records.js';
import { TestStepIns } from '../../_helpers/store-records.js';
import { buildTestApp, TEST_IDS, type TestHarness } from '../../integration/_setup.js';

// ── time and ids ────────────────────────────────────────────────────────────

const T0 = Date.parse('2026-10-01T08:00:00.000Z');
// The fixed clock: every `new Date()` a fake takes during seeding and capture.
export const NOW = new Date('2026-10-01T12:00:00.000Z');

// `minutes` after 08:00 on the seed day.
export function at(minutes: number): Date {
  return new Date(T0 + minutes * 60_000);
}

// A seeded id: `cb<scenario>-0000-4000-8000-<n>`, a valid v4 uuid the fakes' counter
// (`00000000-…`) never mints.
export function uid(scenario: number, n: number): string {
  return `cb${String(scenario).padStart(6, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

// The person who starts, answers and steps in.
export const ANN = 'ann';

// ── the world ───────────────────────────────────────────────────────────────

export interface BaselineWorld {
  h: TestHarness;
  asks: TestPersonAsks;
  stepIns: TestStepIns;
  redos: TestRedoRequests;
}

export function openWorld(): BaselineWorld {
  const h = buildTestApp();
  // The run history in the CR store documents, as the harness's ports read and write it.
  const runs = recordRunsOf(h.store);
  const asks = new TestPersonAsks(h.store);
  registerPersonAskStore(asks);
  const stepIns = new TestStepIns(h.store, { runs });
  registerStepIns(stepIns);
  return { h, asks, stepIns, redos: getRedoRequests() as TestRedoRequests };
}

// ── one change request ──────────────────────────────────────────────────────

export interface SeededCr {
  scenario: number;
  id: string;
  number: number;
  slug: string;
  worktreePath: string;
  definition: DefinitionSnapshot & { hash: string };
}

// A change request made the way every one is (the gateway, the Null intake's minimal result), its
// branch cut, its brief in `requirements.md`, started by Ann at `startedAt` on today's code
// definition, frozen.
export async function startCr(
  world: BaselineWorld,
  scenario: number,
  input: { title: string; requirements: string; startedAt: number; stopAfter?: string | null },
): Promise<SeededCr> {
  const created = await world.h.changeRequestGateway.createWithIntake({
    repositoryId: TEST_IDS.repositoryId,
    title: input.title,
    requirements: input.requirements,
    areaIds: [],
    intakeResult: nullRequestIntakePayload('minimal'),
    origin: { feature: 'spec', id: uid(scenario, 9999), key: 'C1' },
    createdBy: ANN,
  });
  const crs = getChangeRequestService();
  const cut = await crs.cutBranch(created.id);
  if (cut.worktreePath === null) throw new Error(`CR ${cut.id} has no worktree`);
  await getGitService().writeFile(
    cut.worktreePath,
    requirementsPathRel(cut.crNumber, cut.slug),
    input.requirements,
  );
  const definition = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };
  const frozen = { ...definition, hash: hashDefinitions(definition) };
  world.h.store.crDefinitions.set(cut.id, frozen);
  const row = world.h.store.changeRequests.get(cut.id);
  if (row === undefined) throw new Error(`CR ${cut.id} is not stored`);
  world.h.store.changeRequests.set(cut.id, {
    ...row,
    startedAt: at(input.startedAt),
    startedBy: ANN,
    baseSha: `base${String(scenario).padStart(36, '0')}`,
  });
  // The start's stop, once, through the CR store, as the claim sets it (one-cr-store 7.6).
  setFakeStop(world.h.store, cut.id, `stop-set:${cut.id}:g0`, input.stopAfter ?? null);
  return {
    scenario,
    id: cut.id,
    number: cut.crNumber,
    slug: cut.slug,
    worktreePath: cut.worktreePath,
    definition: frozen,
  };
}

// ── run history ─────────────────────────────────────────────────────────────

export function addRun(
  world: BaselineWorld,
  cr: SeededCr,
  run: Pick<CrRun, 'id' | 'number' | 'reason' | 'redoRequestId'> & {
    startedAt: number;
    endedAt?: number;
  },
): void {
  seedFakeRun(
    world.h.store,
    {
      id: run.id,
      changeRequestId: cr.id,
      number: run.number,
      reason: run.reason,
      redoRequestId: run.redoRequestId,
      startedAt: at(run.startedAt),
      startedBy: ANN,
      endedAt: run.endedAt === undefined ? null : at(run.endedAt),
      endReason: run.endedAt === undefined ? null : 'restarted',
      source: 'workflow',
    },
    { current: run.endedAt === undefined },
  );
}

export interface RoundInput {
  id: string;
  runId: string;
  // The step's round path level: `default-cr-2`, `phase-1`, `default-phase-1`.
  stepKey: string;
  stepIndex: number;
  kind: RunStepKind;
  number: number;
  openedBy: RoundOpenedBy;
  redoRequestId?: string;
  gateCycle?: number;
  phaseId?: string;
  phaseNumber?: number;
  // The round of the step this one is a child of (a phase's step under its phase).
  parentRoundId?: string;
  openedAt: number;
}

// One round of a step, its step made once per (run, parent, key).
export function addRound(world: BaselineWorld, input: RoundInput): string {
  seedFakeRound(world.h.store, {
    step: {
      id: `${input.id.slice(0, -4)}5${input.id.slice(-3)}`,
      runId: input.runId,
      parentRoundId: input.parentRoundId ?? null,
      stepKey: input.stepKey,
      phaseNumber: input.phaseNumber ?? null,
      stepIndex: input.stepIndex,
      kind: input.kind,
    },
    round: {
      id: input.id,
      runId: input.runId,
      number: input.number,
      openedBy: input.openedBy,
      redoRequestId: input.redoRequestId ?? null,
      gateCycle: input.gateCycle ?? null,
      phaseId: input.phaseId ?? null,
      openedAt: at(input.openedAt),
      source: 'workflow',
    },
  });
  return input.id;
}

// ── activity records ────────────────────────────────────────────────────────

export interface SeedRecord {
  id: string;
  activityType: string;
  // `<stepId>/cycle-<n>`, as the executor stamps `inputData.stepKey`.
  stepKey: string;
  cycle: number;
  phaseId?: string;
  status: string;
  attemptNumber?: number;
  start: number;
  end?: number;
  output?: ActivityOutput | null;
  errorMessage?: string;
  runId?: string;
  roundId?: string;
  seat?: Seat;
  // The panel the record ran in, as the executor writes it in `inputData.panel`.
  panel?: { role: 'member' | 'consolidator'; key: string };
  headAtStart?: string;
  deliveredSha?: string;
  // Its model session: tokens in and out and what it cost.
  session?: { id: string; tokensInput: number; tokensOutput: number; apiCostUsd: number };
}

export function addRecord(
  world: BaselineWorld,
  cr: SeededCr,
  record: SeedRecord,
): ActivityRecordRow {
  const created = at(record.start);
  const row: ActivityRecordRow = {
    id: record.id,
    changeRequestId: cr.id,
    phaseId: record.phaseId ?? null,
    activityType: record.activityType,
    agentId: null,
    status: record.status,
    attemptNumber: record.attemptNumber ?? 1,
    maxAttempts: 3,
    inputData: {
      stepKey: record.stepKey,
      parameters: { cycle: record.cycle },
      ...(record.panel === undefined ? {} : { panel: record.panel }),
    },
    outputData: (record.output ?? null) as Record<string, unknown> | null,
    errorMessage: record.errorMessage ?? null,
    correlationId: `corr-${record.id.slice(-6)}`,
    runId: record.runId ?? null,
    headAtStart: record.headAtStart ?? null,
    deliveredSha: record.deliveredSha ?? null,
    timing: record.end === undefined ? null : { agentLoopMs: (record.end - record.start) * 60_000 },
    trigger: { trigger: record.cycle > 1 ? 'send_back' : 'first', cycle: record.cycle },
    captureReadyAt: record.end === undefined ? null : at(record.end),
    startedAt: created,
    completedAt: record.end === undefined ? null : at(record.end),
    createdAt: created,
    updatedAt: record.end === undefined ? created : at(record.end),
  };
  world.h.store.activityRecords.set(row.id, row);
  if (record.runId !== undefined && record.roundId !== undefined) {
    placeFakeRecord(world.h.store, row.id, {
      runId: record.runId,
      roundId: record.roundId,
      seat: record.seat ?? { kind: 'single', key: 'main' },
    });
  }
  if (record.session !== undefined) {
    world.h.store.agentSessions.set(record.session.id, {
      id: record.session.id,
      activityRecordId: row.id,
      agentId: TEST_IDS.nullAgentId,
      status: 'completed',
      tokensInput: record.session.tokensInput,
      tokensOutput: record.session.tokensOutput,
      tokensCachedInput: 0,
      apiCostUsd: record.session.apiCostUsd,
      model: 'claude-sonnet-5-5',
      harness: 'claude_code',
      provider: 'anthropic',
      errorMessage: null,
      metadata: {},
      startedAt: created,
      endedAt: record.end === undefined ? null : at(record.end),
    });
  }
  return row;
}

// ── outputs ─────────────────────────────────────────────────────────────────

// A structured producer's stored output: the contract's payload and its summary.
export function produced(
  contractId: string,
  summary: string,
  payload: Record<string, unknown>,
): ActivityOutput {
  return { shape: 'structured', contractId, summary, payload };
}

// A structured reviewer's stored output: the verdict hoisted beside the payload.
export function reviewed(
  contractId: string,
  decision: 'approved' | 'rejected',
  comments: string,
): ActivityOutput {
  return {
    shape: 'structured',
    contractId,
    summary: `${decision}: ${comments}`,
    decision,
    comments,
    payload: { decision, comments },
  };
}

// A system step's report.
export function reported(summary: string, extra: Record<string, unknown> = {}): ActivityOutput {
  return { shape: 'system_result', summary, ...extra };
}

// ── the projection ──────────────────────────────────────────────────────────

// The state a set of records stands for, as the fixture helper reads them (`materializeCrFixture`),
// its evidence installed under the generation it is written at — its progress: the record ids the
// fixture names are the records' placement's to tell (one-cr-store 8.4), never written. The caller
// adjusts it and writes it through the projection port (`project`).
export function stateOf(
  world: BaselineWorld,
  cr: SeededCr,
  input: Omit<Parameters<typeof materializeCrFixture>[0], 'crId' | 'definition' | 'records'> & {
    generation?: number;
  },
): CrProgressState {
  const records = [...world.h.store.activityRecords.values()].filter(
    (record) => record.changeRequestId === cr.id && record.activityType !== 'request_intake',
  );
  const built = materializeCrFixture({
    ...input,
    crId: cr.id,
    definition: cr.definition,
    records,
  });
  const generation = input.generation ?? 0;
  for (const [id, row] of built.evidence) {
    seedFakeCrEvidence(world.h.store, cr.id, {
      id,
      generation,
      key: id,
      ...row,
      createdAt: NOW.toISOString(),
    });
  }
  return progressOfState({ ...built.projection.state, generation });
}

// The state written through the projection port, as the workflow writes it: one projection event
// for every applied write.
export async function project(state: CrProgressState, reason?: string): Promise<void> {
  const write = await getCrStateProjection().project(state, state.correlationId, reason);
  if (write.outcome !== 'applied')
    throw new Error(`projection ${write.outcome} at seq ${String(state.seq)}`);
}

// A recovery restart from `targetStepKey`: the next generation reserved at sequence zero from the
// projected state cleared from that step on, as `CrRecovery` reserves it.
export async function reserveRestart(
  cr: SeededCr,
  targetStepKey: string,
): Promise<CrProgressState> {
  const projected = await getCrStateReader().read(cr.id);
  if (projected === null) throw new Error('no projection to restart');
  const next = projected.generation + 1;
  const cleared = clearFor(projected.state, {
    kind: 'recover_restart',
    targetStepKey,
    reservedGeneration: next,
  });
  const reserved = await getCrStateProjection().reserveRestart(
    projected.generation,
    cleared.state,
    cleared.state.correlationId,
  );
  if (reserved.outcome !== 'applied') throw new Error(`restart ${reserved.outcome}`);
  return reserved.projection.state;
}

// The next write of a state: one sequence on.
export function next<S extends CrProgressState>(state: S, mutate: (draft: S) => void): S {
  const draft = structuredClone(state);
  draft.seq += 1;
  mutate(draft);
  return draft;
}

// An input as a caller names it: its kind and identity, without where it was accepted.
type InputBody = CrStateInput extends infer I
  ? I extends CrStateInput
    ? Omit<I, 'generation' | 'parkId' | 'position'>
    : never
  : never;

// An accepted input, positioned where the state stands.
export function inputAt(state: CrProgressState, input: InputBody): CrStateInput {
  return {
    ...input,
    generation: state.generation,
    parkId: state.park?.id ?? null,
    position: {
      stepKey: state.position.phaseStepKey ?? state.position.crStepKey,
      cycle: state.position.cycle,
      seq: state.seq,
    },
  };
}

// A park on the step the state stands at.
export function parkAt(
  state: CrProgressState,
  park: Omit<CrProgressPark, 'stepKey' | 'cycle'> & { stepKey?: string; cycle?: number },
): CrProgressPark {
  const stepKey = park.stepKey ?? state.position.phaseStepKey ?? state.position.crStepKey;
  if (stepKey === null) throw new Error('a park needs a step');
  return { ...park, stepKey, cycle: park.cycle ?? Math.max(1, state.position.cycle) };
}

// ── the CR folder ───────────────────────────────────────────────────────────

// A record's delivery, as the executor delivers a finished step: the files its deliverable spec
// expects from its stored output, written into the CR folder of the worktree with the
// retained-state export — never a commit (`deliverStepFiles`).
export async function deliver(
  cr: SeededCr,
  record: ActivityRecordRow,
  extraPaths: string[] = [],
): Promise<void> {
  const stepKey = record.inputData?.['stepKey'];
  if (typeof stepKey !== 'string') throw new Error(`record ${record.id} has no step key`);
  const files = resultFilesFor(
    getDeliverableSpec(record.activityType),
    {
      status: record.status === 'success' ? 'success' : 'failed',
      outputData: record.outputData as ActivityOutput | null,
      artifacts: [],
      ...(record.errorMessage === null ? {} : { errorMessage: record.errorMessage }),
    },
    record.completedAt ?? NOW,
  );
  if (files === null) return;
  await deliverStepFiles({
    changeRequestId: cr.id,
    activityRecordId: record.id,
    worktreePath: cr.worktreePath,
    crNumber: cr.number,
    crSlug: cr.slug,
    stepKey,
    files,
    extraPaths,
  });
}

// A document a renderer writes beside a delivery (the plan file): written into the worktree and
// retained under the record that produced it.
export async function renderDocument(
  cr: SeededCr,
  recordId: string,
  path: string,
  content: string,
): Promise<void> {
  const directory = crDocsDirRel(cr.number, cr.slug);
  await getWorkspace()
    .open({ worktreePath: cr.worktreePath, crDocsDir: directory })
    .write(path.slice(directory.length + 1), content);
  await getCrDocumentRetention().retain({
    changeRequestId: cr.id,
    activityRecordId: recordId,
    path,
    content,
  });
}

// ── the rest of a CR's rows ─────────────────────────────────────────────────

export function addEvent(
  world: BaselineWorld,
  cr: SeededCr,
  event: {
    id: string;
    type: WorkflowEventType;
    minute: number;
    data: Record<string, unknown>;
    phaseId?: string;
  },
): void {
  world.h.store.eventLog.push({
    id: event.id,
    eventId: event.id,
    eventType: event.type,
    changeRequestId: cr.id,
    correlationId: `corr-${cr.id.slice(-6)}`,
    occurredAt: at(event.minute),
    entityType: event.phaseId === undefined ? 'change_request' : 'implementation_phase',
    entityId: event.phaseId ?? cr.id,
    eventData: event.data,
    createdAt: at(event.minute),
  });
}

export function addTicket(
  world: BaselineWorld,
  cr: SeededCr,
  ticket: {
    id: string;
    activityType: string;
    activityRecordId: string;
    kind: 'human' | 'auto_session' | 'user_session' | 'ask';
    stepKey: string;
    minute: number;
    status?: 'pending' | 'resolved' | 'cancelled';
    outcome?: 'approved' | 'rejected' | 'completed' | 'abandoned' | 'answered';
    resolvedAt?: number;
    phaseId?: string;
  },
): void {
  world.h.store.interactiveTickets.set(ticket.id, {
    id: ticket.id,
    changeRequestId: cr.id,
    phaseId: ticket.phaseId ?? null,
    activityType: ticket.activityType,
    activityRecordId: ticket.activityRecordId,
    kind: ticket.kind,
    status: ticket.status ?? 'pending',
    outcome: ticket.outcome ?? null,
    comments: null,
    crNumber: cr.number,
    crSlug: cr.slug,
    repositoryId: TEST_IDS.repositoryId,
    worktreePath: cr.worktreePath,
    branch: `feature/cr-${String(cr.number)}-${cr.slug}`,
    stepKey: ticket.stepKey,
    promptSeed: null,
    priorComments: [],
    assigneeUserId: ANN,
    correlationId: `corr-${ticket.id.slice(-6)}`,
    createdAt: at(ticket.minute),
    resolvedAt: ticket.resolvedAt === undefined ? null : at(ticket.resolvedAt),
    resolvedByUserId: ticket.resolvedAt === undefined ? null : ANN,
  });
}

// One ask of the person, written as the store keeps it after `markAsked` (and `storeAnswers`).
export function addAsk(
  world: BaselineWorld,
  cr: SeededCr,
  ask: {
    id: string;
    activityType: string;
    stepKey: string;
    activityRecordId: string;
    ticketId: string;
    minute: number;
    question: { id: string; question: string; options: [string, string] };
    answered?: { optionId: string; minute: number; delivered?: number };
  },
): void {
  const row: PersonAskRow = {
    id: ask.id,
    changeRequestId: cr.id,
    phaseId: null,
    activityType: ask.activityType,
    stepKey: ask.stepKey,
    activityRecordId: ask.activityRecordId,
    state: 'asked',
    ticketId: ask.ticketId,
    sessionId: `provider-${ask.id.slice(-6)}`,
    sessionKey: `step:${ask.activityRecordId}`,
    items: [
      {
        item: {
          kind: 'question',
          id: ask.question.id,
          question: ask.question.question,
          why: 'The design depends on it.',
          affects: ['design'],
          options: ask.question.options.map((label, index) => ({
            id: `o${String(index + 1)}`,
            label,
            detail: `Choose ${label}.`,
          })),
        },
        mark: 'ask',
      },
    ],
    judge: { status: 'judged', model: 'fake/judge', tries: 1, verdicts: [] },
    answers:
      ask.answered === undefined
        ? null
        : [{ itemId: ask.question.id, answer: { optionId: ask.answered.optionId } }],
    claimedAt: ask.answered === undefined ? null : at(ask.answered.minute),
    answeredBy: ask.answered === undefined ? null : ANN,
    answeredAt: ask.answered === undefined ? null : at(ask.answered.minute),
    deliveredAt: ask.answered?.delivered === undefined ? null : at(ask.answered.delivered),
    createdAt: at(ask.minute),
  };
  world.asks.seed(row);
}

export function addStepIn(world: BaselineWorld, row: StepInRow): void {
  world.stepIns.seed(row);
}

// A redo request as the store keeps it once the workflow applied it.
export function addRedo(
  world: BaselineWorld,
  cr: SeededCr,
  redo: {
    id: string;
    number: number;
    stepIndex: number;
    // The target step's key prefix (`redo/target.ts`).
    stepKey: string;
    label: string;
    minute: number;
    appliedAt: number;
    instructions: string | null;
  },
): RedoRequest {
  const row: RedoRequest = {
    id: redo.id,
    changeRequestId: cr.id,
    number: redo.number,
    stepIndex: redo.stepIndex,
    phaseId: null,
    stepKey: redo.stepKey,
    label: redo.label,
    instructions: redo.instructions,
    updateBase: false,
    replaces: null,
    requestedBy: ANN,
    requestedAt: at(redo.minute),
    headBefore: `head${String(cr.scenario).padStart(36, '0')}`,
    resetTo: `base${String(cr.scenario).padStart(36, '0')}`,
    baseAfter: null,
    conflict: null,
    phasesSupersededAt: null,
    appliedAt: at(redo.appliedAt),
    outcome: 'applied',
    reason: null,
    executionId: null,
  };
  world.redos.seed(row);
  return row;
}
