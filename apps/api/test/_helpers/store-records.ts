// The CR's own records for specs (one-cr-store 6.3, 6.4): the real store-backed ports
// (`core/cr-store-facts/`) over the in-memory CR store (`FakeCrStore`), as production runs them over
// Postgres — the redos, step-ins, step comments, merge conflicts, decision actions and the
// functional area list. As `TestPersonAsks` (`store-asks.ts`) does for asks: a spec that names a
// change request by a bare id gets its CR row made on its first write (`ensureCr`), and one that
// names an attempt the store does not hold gets a bare attempt row for it (`ensureAttempt`) — a
// fixture, so the foreign key the port holds does not stand in a spec's way. `rows` reads what
// the documents hold; `seed` puts a record into a document as it stands, past the rules — a fixture,
// never a write path.

import type {
  CrViewBaseConflict,
  CrViewRedo,
  CrViewStepIn,
  FunctionalAreaListRevision,
} from '@rogo/api-schemas';

import {
  areaListRevisionOf,
  CrStoreFunctionalAreaList,
} from '../../src/change-requests/core/cr-store-facts/area-list.js';
import {
  baseConflictOf,
  CrStoreBaseConflicts,
} from '../../src/change-requests/core/cr-store-facts/base-conflicts.js';
import {
  CrStoreDecisionActions,
  decisionActionRowOf,
} from '../../src/change-requests/core/cr-store-facts/decision-actions.js';
import {
  CrStoreRedoRequests,
  redoRequestOf,
} from '../../src/change-requests/core/cr-store-facts/redos.js';
import {
  CrStoreStepComments,
  stepCommentRowOf,
} from '../../src/change-requests/core/cr-store-facts/step-comments.js';
import {
  CrStoreStepIns,
  stepInRowOf,
} from '../../src/change-requests/core/cr-store-facts/step-ins.js';
import type {
  DecisionAction,
  DecisionActionRow,
  RecordActionResult,
} from '../../src/change-requests/core/decide/act/ports/DecisionActions.port.js';
import type { FakeDecisionLog } from '../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionLog.js';
import type { BaseConflict } from '../../src/change-requests/core/domain/base-conflict.js';
import {
  type FakeRecordRuns,
  rowInCurrentRun,
} from '../../src/change-requests/core/ports/__fakes__/fake-record-runs.js';
import type { ReviseFunctionalAreaListInput } from '../../src/change-requests/core/ports/FunctionalAreaListStore.port.js';
import type {
  NewRedoRequest,
  RedoRequest,
} from '../../src/change-requests/core/ports/RedoRequests.port.js';
import type { StepCommentInput } from '../../src/change-requests/core/ports/StepCommentService.port.js';
import type {
  NewStepIn,
  StepInOutcome,
  StepInPatch,
  StepInRow,
} from '../../src/change-requests/core/ports/StepIns.port.js';
import type { ChangeRequest } from '../../src/shared/core/domain/types.js';
import {
  createFakeCrDocument,
  FakeCrStore,
} from '../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import {
  FakeCrCheckpointWrites,
  nextFakeAreaListTime,
} from '../../src/shared/core/ports/__fakes__/FakeCrStoreRecords.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../src/shared/core/ports/__fakes__/store.js';

const START = Date.parse('2026-10-19T00:00:00.000Z');

// A clock that ticks a second per read, from the instant the old in-memory stores started at.
function ticking(): () => Date {
  let clock = START;
  return () => {
    clock += 1000;
    return new Date(clock);
  };
}

// The change request's CR row (and its row in the change requests), made for a spec that names it
// by a bare id.
export function ensureCr(memory: InMemoryStore, crId: string): void {
  if (!memory.changeRequests.has(crId)) {
    memory.changeRequests.set(crId, {
      id: crId,
      repositoryId: 'repo',
      createdAt: new Date(START),
      metadata: {},
    } as unknown as ChangeRequest);
  }
  if (!memory.crDocuments.has(crId)) {
    createFakeCrDocument(memory, crId, { generation: 0, status: 'draft' });
  }
}

// A bare attempt row for a spec that names one the store does not hold.
export function ensureAttempt(memory: InMemoryStore, crId: string, activityRecordId: string): void {
  ensureCr(memory, crId);
  if (memory.activityRecords.has(activityRecordId)) return;
  const at = new Date(START);
  memory.activityRecords.set(activityRecordId, {
    id: activityRecordId,
    changeRequestId: crId,
    phaseId: null,
    activityType: 'fixture',
    agentId: null,
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 1,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: null,
    startedAt: at,
    completedAt: at,
    createdAt: at,
    updatedAt: at,
  });
}

// One section of a document replaced, past the rules: a fixture.
function seedSection<K extends 'redos' | 'stepIns' | 'baseConflicts'>(
  memory: InMemoryStore,
  crId: string,
  section: K,
  update: (
    current: NonNullable<FakeCrStoreDoc['view'][K]>,
  ) => NonNullable<FakeCrStoreDoc['view'][K]>,
): void {
  ensureCr(memory, crId);
  const doc = memory.crDocuments.get(crId);
  if (doc === undefined) throw new Error(`no CR row ${crId}`);
  // eslint-disable-next-line security/detect-object-injection -- `section` is one of three fixed section names
  const current = (doc.view[section] ?? []) as NonNullable<FakeCrStoreDoc['view'][K]>;
  memory.crDocuments.set(crId, { ...doc, view: { ...doc.view, [section]: update(current) } });
}

type FakeCrStoreDoc = NonNullable<ReturnType<InMemoryStore['crDocuments']['get']>>;

const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());

// ── Redos ──

function redoOf(row: RedoRequest): CrViewRedo {
  return {
    id: row.id,
    number: row.number,
    stepIndex: row.stepIndex,
    phaseId: row.phaseId,
    stepKey: row.stepKey,
    label: row.label,
    instructions: row.instructions,
    updateBase: row.updateBase,
    replaces: row.replaces,
    requestedBy: row.requestedBy,
    requestedAt: row.requestedAt.toISOString(),
    headBefore: row.headBefore,
    resetTo: row.resetTo,
    baseAfter: row.baseAfter,
    conflict: row.conflict,
    phasesSupersededAt: iso(row.phasesSupersededAt),
    appliedAt: iso(row.appliedAt),
    outcome: row.outcome,
    reason: row.reason,
    executionId: row.executionId,
  };
}

export class TestRedoRequests extends CrStoreRedoRequests {
  constructor(readonly memory: InMemoryStore = createInMemoryStore()) {
    const store = new FakeCrStore(memory);
    super(() => store);
  }

  override async create(input: NewRedoRequest): Promise<RedoRequest> {
    ensureCr(this.memory, input.changeRequestId);
    return await super.create(input);
  }

  override async createOnce(
    input: NewRedoRequest,
    executionId: string,
  ): Promise<{ request: RedoRequest; created: boolean }> {
    ensureCr(this.memory, input.changeRequestId);
    return await super.createOnce(input, executionId);
  }

  // Every redo every document holds, by id.
  get rows(): ReadonlyMap<string, RedoRequest> {
    const out = new Map<string, RedoRequest>();
    for (const doc of this.memory.crDocuments.values()) {
      for (const redo of doc.view.redos ?? []) out.set(redo.id, redoRequestOf(doc.crId, redo));
    }
    return out;
  }

  // A fixture: the redo put into its change request's document as it stands.
  seed(row: RedoRequest): void {
    seedSection(this.memory, row.changeRequestId, 'redos', (redos) => [
      ...redos.filter((redo) => redo.id !== row.id),
      redoOf(row),
    ]);
  }
}

// ── Step-ins ──

function stepInOf(row: StepInRow): CrViewStepIn {
  return {
    id: row.id,
    activityRecordId: row.activityRecordId,
    stepKey: row.stepKey,
    phaseId: row.phaseId,
    mode: row.mode,
    requestedBy: row.requestedBy,
    conversationId: row.conversationId,
    outcome: row.outcome,
    anchor: row.anchor as unknown as Record<string, unknown> | null,
    requestedAt: row.requestedAt.toISOString(),
    stoppedAt: iso(row.stoppedAt),
    endedAt: iso(row.endedAt),
    stopWaitMs: row.stopWaitMs,
    carryOnMessage: row.carryOnMessage,
    carriedOnBy: row.carriedOnBy,
    carriedOnAt: iso(row.carriedOnAt),
    carryOnRecordId: row.carryOnRecordId,
    carryOnResumed: row.carryOnResumed,
  };
}

export class TestStepIns extends CrStoreStepIns {
  readonly memory: InMemoryStore;

  // `runs`: which run each attempt is in, so the current-run readers keep the current run's
  // step-ins (activity-data-model 5.1). Absent, every step-in.
  constructor(
    memory: InMemoryStore = createInMemoryStore(),
    options: { readonly runs?: FakeRecordRuns } = {},
  ) {
    const store = new FakeCrStore(memory);
    const { runs } = options;
    super({
      store: () => store,
      checkpoints: new FakeCrCheckpointWrites(memory),
      currentRun: (crId) =>
        Promise.resolve((activityRecordId) =>
          rowInCurrentRun(runs, { changeRequestId: crId, activityRecordId }),
        ),
      now: ticking(),
    });
    this.memory = memory;
  }

  override async create(row: NewStepIn): Promise<StepInRow> {
    ensureAttempt(this.memory, row.changeRequestId, row.activityRecordId);
    return await super.create(row);
  }

  override async transition(
    id: string,
    from: readonly StepInOutcome[],
    to: StepInOutcome,
    patch: StepInPatch = {},
  ): Promise<StepInRow | null> {
    const moved = patch.activityRecordId;
    if (moved !== undefined) {
      const owner = [...this.memory.crDocuments.values()].find((doc) =>
        (doc.view.stepIns ?? []).some((stepIn) => stepIn.id === id),
      );
      if (owner !== undefined) ensureAttempt(this.memory, owner.crId, moved);
    }
    return await super.transition(id, from, to, patch);
  }

  // Every step-in every document holds, by id.
  get rows(): ReadonlyMap<string, StepInRow> {
    const out = new Map<string, StepInRow>();
    for (const doc of this.memory.crDocuments.values()) {
      for (const stepIn of doc.view.stepIns ?? [])
        out.set(stepIn.id, stepInRowOf(doc.crId, stepIn));
    }
    return out;
  }

  // A fixture: the step-in put into its change request's document as it stands.
  seed(row: StepInRow): void {
    seedSection(this.memory, row.changeRequestId, 'stepIns', (stepIns) => [
      ...stepIns.filter((stepIn) => stepIn.id !== row.id),
      stepInOf(row),
    ]);
  }
}

// ── Step comments ──

// Every comment the documents of an in-memory store hold, in filing order.
export function commentsIn(memory: InMemoryStore): ReturnType<typeof stepCommentRowOf>[] {
  return [...memory.crDocuments.values()].flatMap((doc) =>
    (doc.view.comments ?? []).map((comment) => stepCommentRowOf(doc.crId, comment)),
  );
}

export class TestStepComments extends CrStoreStepComments {
  constructor(readonly memory: InMemoryStore = createInMemoryStore()) {
    const store = new FakeCrStore(memory);
    super(() => store);
  }

  override async create(input: StepCommentInput): Promise<void> {
    ensureAttempt(this.memory, input.changeRequestId, input.activityRecordId);
    await super.create(input);
  }

  // Every comment every document holds, in filing order.
  get rows(): ReturnType<typeof stepCommentRowOf>[] {
    return commentsIn(this.memory);
  }
}

// ── Merge conflicts ──

// A fixture: a redo the change request's document holds, for a merge conflict to name.
export function seedRedo(memory: InMemoryStore, crId: string, redoId: string): void {
  const at = new Date(START).toISOString();
  seedSection(memory, crId, 'redos', (redos) => [
    ...redos,
    {
      id: redoId,
      number: redos.length + 1,
      stepIndex: 1,
      phaseId: null,
      stepKey: 'default-cr-1--',
      label: 'A step',
      instructions: null,
      updateBase: true,
      replaces: null,
      requestedBy: 'fixture',
      requestedAt: at,
      headBefore: null,
      resetTo: null,
      baseAfter: null,
      conflict: null,
      phasesSupersededAt: null,
      appliedAt: null,
      outcome: null,
      reason: null,
      executionId: null,
    },
  ]);
}

export class TestBaseConflicts extends CrStoreBaseConflicts {
  constructor(readonly memory: InMemoryStore = createInMemoryStore()) {
    const store = new FakeCrStore(memory);
    super({ store: () => store, checkpoints: new FakeCrCheckpointWrites(memory) });
  }

  override async open(...args: Parameters<CrStoreBaseConflicts['open']>): Promise<BaseConflict> {
    ensureCr(this.memory, args[0].changeRequestId);
    return await super.open(...args);
  }

  // Every merge conflict every document holds, by id.
  get rows(): ReadonlyMap<string, BaseConflict> {
    const out = new Map<string, BaseConflict>();
    for (const doc of this.memory.crDocuments.values()) {
      for (const conflict of doc.view.baseConflicts ?? []) {
        out.set(conflict.id, baseConflictOf(doc.crId, conflict));
      }
    }
    return out;
  }

  // A fixture: a redo the change request's document holds, for a merge conflict to name.
  seedRedo(crId: string, redoId: string): void {
    seedRedo(this.memory, crId, redoId);
  }

  // A fixture: the merge conflict put into its change request's document as it stands.
  seed(crId: string, conflict: CrViewBaseConflict): void {
    seedSection(this.memory, crId, 'baseConflicts', (conflicts) => [
      ...conflicts.filter((one) => one.id !== conflict.id),
      conflict,
    ]);
  }
}

// ── Decision actions ──

export class TestDecisionActions extends CrStoreDecisionActions {
  // Lets a spec act between the record and what follows it — a person's Resume, a restart.
  afterRecord: ((action: DecisionAction) => Promise<void>) | null = null;

  constructor(
    log: FakeDecisionLog,
    readonly memory: InMemoryStore = createInMemoryStore(),
  ) {
    const store = new FakeCrStore(memory);
    super(
      () => store,
      () => log,
    );
  }

  override async record(action: DecisionAction): Promise<RecordActionResult> {
    ensureCr(this.memory, action.changeRequestId);
    const result = await super.record(action);
    if (result.recorded) await this.afterRecord?.(action);
    return result;
  }

  // Every action every document holds, by decision.
  get actions(): ReadonlyMap<string, DecisionActionRow> {
    const out = new Map<string, DecisionActionRow>();
    for (const doc of this.memory.crDocuments.values()) {
      for (const action of doc.view.decisionActions ?? []) {
        out.set(action.decisionId, decisionActionRowOf(doc.crId, action));
      }
    }
    return out;
  }
}

// ── The functional area list ──

export class TestFunctionalAreaList extends CrStoreFunctionalAreaList {
  constructor(readonly memory: InMemoryStore = createInMemoryStore()) {
    const store = new FakeCrStore(memory);
    super(
      () => store,
      () => nextFakeAreaListTime(memory),
    );
  }

  override async revise(input: ReviseFunctionalAreaListInput): Promise<FunctionalAreaListRevision> {
    ensureCr(this.memory, input.changeRequestId);
    return await super.revise(input);
  }

  // Every change request's revisions, oldest first.
  get revisions(): ReadonlyMap<string, FunctionalAreaListRevision[]> {
    const out = new Map<string, FunctionalAreaListRevision[]>();
    for (const doc of this.memory.crDocuments.values()) {
      const revisions = doc.view.areaListRevisions ?? [];
      if (revisions.length > 0)
        out.set(
          doc.crId,
          revisions.map((row) => areaListRevisionOf(row)),
        );
    }
    return out;
  }
}
