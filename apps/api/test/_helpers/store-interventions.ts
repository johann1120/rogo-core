// A person's step-in requests and notes for specs (one-cr-store 7.1): the real store-backed
// `IRunInterventions` (`CrStoreRunInterventions`) over the in-memory CR store (`FakeCrStore`), as
// production runs it over Postgres. A spec that names a change request by a bare id gets its CR row
// made on its first request or note (`ensure`). A watch in the same process polls at once whenever
// the api side writes to its slot, so a spec sees a step-in without waiting a poll (the watches poll
// every minute otherwise). Nothing expires (the 24 h is the adapter's own spec's). `requests` and `notes` read what the documents hold, by
// `<crId>:<stepKey>`; `failRequests` makes the next `request` reject, as a store that cannot be
// written would.

import type {
  RunNote,
  StepInRequest,
} from '../../src/change-requests/core/ports/RunInterventions.port.js';
import { CrStoreRunInterventions } from '../../src/change-requests/core/step-in/cr-store-run-interventions.js';
import type { ChangeRequest } from '../../src/shared/core/domain/types.js';
import {
  createFakeCrDocument,
  FakeCrStore,
} from '../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../src/shared/core/ports/__fakes__/store.js';

export class TestRunInterventions extends CrStoreRunInterventions {
  readonly memory: InMemoryStore;
  readonly errors: unknown[];
  // The next `request` rejects.
  failRequests = false;

  constructor(memory: InMemoryStore = createInMemoryStore(), store = new FakeCrStore(memory)) {
    const errors: unknown[] = [];
    super({
      store: () => store,
      logger: {
        warn: (fields: unknown) => {
          errors.push((fields as { err?: unknown }).err ?? fields);
        },
      },
      pollMs: 60_000,
      // A spec's request or note never expires on it (the adapter's own spec holds the 24 h).
      ttlMs: Number.POSITIVE_INFINITY,
    });
    this.memory = memory;
    this.errors = errors;
  }

  // The change request's CR row, made for a spec that names it by a bare id.
  ensure(crId: string): void {
    if (!this.memory.changeRequests.has(crId)) {
      this.memory.changeRequests.set(crId, { id: crId, repositoryId: 'repo' } as ChangeRequest);
    }
    if (!this.memory.crDocuments.has(crId)) {
      createFakeCrDocument(this.memory, crId, { generation: 0, status: 'draft' });
    }
  }

  override async request(crId: string, stepKey: string, request: StepInRequest): Promise<void> {
    if (this.failRequests) throw new Error('store down');
    this.ensure(crId);
    await super.request(crId, stepKey, request);
  }

  override async pushNote(crId: string, stepKey: string, note: RunNote): Promise<void> {
    this.ensure(crId);
    await super.pushNote(crId, stepKey, note);
  }

  // Every slot's request the documents hold, by `<crId>:<stepKey>`.
  get requests(): ReadonlyMap<string, StepInRequest> {
    const out = new Map<string, StepInRequest>();
    for (const doc of this.memory.crDocuments.values()) {
      for (const slot of doc.view.interventions ?? []) {
        if (slot.request !== null)
          out.set(`${doc.crId}:${slot.stepKey}`, slot.request as StepInRequest);
      }
    }
    return out;
  }

  // Every slot's notes not yet taken, by `<crId>:<stepKey>`, oldest first (a slot with none is
  // absent).
  get notes(): ReadonlyMap<string, RunNote[]> {
    const out = new Map<string, RunNote[]>();
    for (const doc of this.memory.crDocuments.values()) {
      for (const slot of doc.view.interventions ?? []) {
        if (slot.notes.length === 0) continue;
        out.set(
          `${doc.crId}:${slot.stepKey}`,
          slot.notes.map(({ id: _id, ...note }) => note as RunNote),
        );
      }
    }
    return out;
  }
}
