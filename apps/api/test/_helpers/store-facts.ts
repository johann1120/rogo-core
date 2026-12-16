// The control inputs, evidence and preview leases for specs (one-cr-store 6.5–6.7): the real
// store-backed ports (`CrStoreControlInputs`, `CrStoreEvidence`, `CrStorePreviewLeases`) over the
// in-memory CR store (`FakeCrStore`), as production runs them over Postgres. A spec that names a
// change request by a bare id gets its CR row made on its first write (`ensureCrRow`); `rows` reads
// what the store holds; `seedFakeCrEvidence` (FakeCrStore.ts) puts evidence in a document as it
// stands — a fixture, never a write path.

import type { CrControlInputRow } from '../../src/change-requests/core/ports/CrControlInputs.port.js';
import type { CrEvidenceInput } from '../../src/change-requests/core/ports/CrEvidence.port.js';
import { CrStorePreviewLeases } from '../../src/change-requests/core/preview-leases/cr-store-preview-leases.js';
import { CrStoreControlInputs } from '../../src/change-requests/core/state/cr-store-control-inputs.js';
import { CrStoreEvidence } from '../../src/change-requests/core/state/cr-store-evidence.js';
import type { ChangeRequest } from '../../src/shared/core/domain/types.js';
import {
  createFakeCrDocument,
  type DescribeCrLease,
  FakeCrStore,
} from '../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import {
  createInMemoryStore,
  type FakeCrLeaseRow,
  type InMemoryStore,
} from '../../src/shared/core/ports/__fakes__/store.js';

// The change request's CR row, made for a spec that names it by a bare id: a change request row
// when the store has none, and its document at `generation` (the state projection's, when the
// store holds one).
export function ensureCrRow(memory: InMemoryStore, crId: string, generation?: number): void {
  if (!memory.changeRequests.has(crId)) {
    memory.changeRequests.set(crId, { id: crId, repositoryId: 'repo' } as ChangeRequest);
  }
  if (!memory.crDocuments.has(crId)) {
    createFakeCrDocument(memory, crId, {
      generation: generation ?? memory.crProjections.get(crId)?.generation ?? 0,
      status: 'draft',
    });
  }
}

export class TestCrControlInputs extends CrStoreControlInputs {
  readonly memory: InMemoryStore;

  constructor(memory: InMemoryStore = createInMemoryStore()) {
    const store = new FakeCrStore(memory);
    super(() => store);
    this.memory = memory;
  }

  override async create(
    row: Pick<CrControlInputRow, 'changeRequestId' | 'input' | 'data'>,
  ): Promise<CrControlInputRow> {
    ensureCrRow(this.memory, row.changeRequestId);
    return await super.create(row);
  }
}

// Evidence over the in-memory store: a change request with no CR row gets one at its state
// projection's generation on its first save, as every change request has one in Postgres.
export class TestCrEvidence extends CrStoreEvidence {
  readonly memory: InMemoryStore;

  constructor(memory: InMemoryStore = createInMemoryStore(), now?: () => Date) {
    const store = new FakeCrStore(memory);
    super(() => store, now);
    this.memory = memory;
  }

  override async save(input: CrEvidenceInput): Promise<{ id: string; createdAt: string }> {
    if (this.memory.crProjections.has(input.changeRequestId)) {
      ensureCrRow(this.memory, input.changeRequestId);
    }
    return await super.save(input);
  }
}

export class TestPreviewLeases extends CrStorePreviewLeases {
  readonly memory: InMemoryStore;

  // `describe` names a change request the spec never made; `now` is the clock the leases are
  // stamped with, so a spec can move time instead of waiting for it.
  constructor(
    describe?: DescribeCrLease,
    now?: () => Date,
    memory: InMemoryStore = createInMemoryStore(),
  ) {
    const store = new FakeCrStore(
      memory,
      describe === undefined ? {} : { describeLease: describe },
    );
    super(() => store, now);
    this.memory = memory;
  }

  // Every lease, by change request.
  get rows(): ReadonlyMap<string, FakeCrLeaseRow> {
    return this.memory.crLeases;
  }
}
