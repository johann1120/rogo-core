// The run history and the phases for specs (one-cr-store 6.1, 6.2): the real store-backed ports —
// `CrStoreRecordPlacement`, `CrStoreRunHistory`, `CrStorePhases` — over the in-memory CR store
// (`FakeCrStore`), as production runs them over Postgres. In Postgres every change request has its
// CR row from its creation; a spec's change request made by hand (put in `store.changeRequests`,
// or named by a bare id) gets its row on the store's first read of it (`TestCrStore`).

import type { CrChange } from '../../src/change-requests/core/domain/cr-store/changes.js';
import type {
  CrRun,
  PlacedRecord,
  RunStep,
  Seat,
  StepRound,
} from '../../src/change-requests/core/domain/run-history.js';
import { CrStorePhases } from '../../src/change-requests/core/pipeline/cr-store-phases.js';
import type {
  CrApplied,
  CrFence,
  CrRead,
} from '../../src/change-requests/core/ports/CrStore.port.js';
import {
  CrStoreRecordPlacement,
  CrStoreRunHistory,
} from '../../src/change-requests/core/run-history/cr-store-runs.js';
import {
  FakeCrStore,
  fakePlacedRecords,
} from '../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { FakeRedoPhaseEffects } from '../../src/shared/core/ports/__fakes__/FakeRedoPhaseEffects.js';
import {
  ensureFakeCrDocument,
  fakeRunTree,
  placeFakeRecord,
  setFakeCurrentRun,
} from '../../src/shared/core/ports/__fakes__/fake-cr-runs.js';
import {
  createInMemoryStore,
  fakeUuid,
  type InMemoryStore,
} from '../../src/shared/core/ports/__fakes__/store.js';

// The in-memory CR store whose rows exist for every change request a spec made: `known` — one in
// `store.changeRequests` (the integration harness: a change request exists, so its row does);
// `any` — a bare id too, made with a change request stub (a unit spec naming `cr-1`).
export class TestCrStore extends FakeCrStore {
  constructor(
    readonly memory: InMemoryStore,
    private readonly rows: 'known' | 'any',
    deps: ConstructorParameters<typeof FakeCrStore>[1] = {},
  ) {
    super(memory, deps);
  }

  ensure(crId: string): void {
    if (this.rows === 'any' || this.memory.changeRequests.has(crId)) {
      ensureFakeCrDocument(this.memory, crId);
    }
  }

  override read(crId: string): Promise<CrRead | null> {
    this.ensure(crId);
    return super.read(crId);
  }

  override apply(crId: string, fence: CrFence, change: CrChange): Promise<CrApplied> {
    this.ensure(crId);
    return super.apply(crId, fence, change);
  }
}

export interface StoreRuns {
  memory: InMemoryStore;
  store: TestCrStore;
  placement: CrStoreRecordPlacement;
  history: CrStoreRunHistory;
  phases: CrStorePhases;
}

// The ports over one in-memory store. The phases' redo effects read and stamp the redo in the
// same store's documents (`doc.redos`).
export function storeRuns(
  options: {
    readonly memory?: InMemoryStore;
    readonly store?: TestCrStore;
    readonly rows?: 'known' | 'any';
  } = {},
): StoreRuns {
  const memory = options.store?.memory ?? options.memory ?? createInMemoryStore();
  const store = options.store ?? new TestCrStore(memory, options.rows ?? 'any');
  const effects = new FakeRedoPhaseEffects(memory);
  return {
    memory,
    store,
    placement: new CrStoreRecordPlacement(() => store),
    history: new CrStoreRunHistory(() => store),
    phases: new CrStorePhases(
      () => store,
      () => effects,
      () => new Date(),
      fakeUuid,
    ),
  };
}

// The run history every CR store document holds, read as flat lists (what a spec asserts on): every
// run, step, round and placed record, and each change request's current run. Writes go through
// `seedFakeRun`, `seedFakeRound`, `setFakeCurrentRun` and `placeFakeRecord`
// (`src/shared/core/ports/__fakes__/fake-cr-runs.ts`), or the ports.
export function docRunHistory(memory: InMemoryStore) {
  const trees = () => [...memory.crDocuments.keys()].map((crId) => fakeRunTree(memory, crId));
  return {
    get runs(): CrRun[] {
      return trees().flatMap((tree) => tree.runs);
    },
    get steps(): RunStep[] {
      return trees().flatMap((tree) => tree.steps);
    },
    get rounds(): StepRound[] {
      return trees().flatMap((tree) => tree.rounds);
    },
    get records(): (PlacedRecord & { changeRequestId: string })[] {
      return [...memory.crDocuments.keys()].flatMap((crId) =>
        fakePlacedRecords(memory, crId).map((record) => ({ ...record, changeRequestId: crId })),
      );
    },
    currentRunIds: {
      get: (crId: string): string | undefined =>
        memory.crDocuments.get(crId)?.view.currentRunId ?? undefined,
      set: (crId: string, runId: string): void => {
        setFakeCurrentRun(memory, crId, runId);
      },
    },
    addRecord: (record: {
      readonly id: string;
      readonly runId: string;
      readonly roundId: string;
      readonly seat: Seat | null;
    }): void => {
      placeFakeRecord(memory, record.id, {
        runId: record.runId,
        roundId: record.roundId,
        seat: record.seat ?? { kind: 'single', key: 'main' },
      });
    },
  };
}
