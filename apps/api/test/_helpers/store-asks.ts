// The asks of the person for specs (one-cr-store Phase 4): the real store-backed `IPersonAskStore`
// (`CrStorePersonAsks`) over the in-memory CR store (`FakeCrStore`), as production runs it over
// Postgres. A spec that names a change request by a bare id gets its CR row made on the first ask
// (`ensure`); `rows` reads every ask the documents hold, and `seed` puts an ask in a document as
// it stands, past the rules — a fixture, never a write path. The clock ticks a second per ask, from
// the same instant the old in-memory ask store started at.

import type { CrViewAsk } from '@rogo/api-schemas';
import {
  CrStorePersonAsks,
  personAskRowOf,
} from '../../src/change-requests/core/human-loop/asks/cr-store-asks.js';
import type {
  NewPersonAsk,
  PersonAskRow,
} from '../../src/change-requests/core/ports/PersonAsks.port.js';
import type { ChangeRequest } from '../../src/shared/core/domain/types.js';
import {
  createFakeCrDocument,
  FakeCrStore,
} from '../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../src/shared/core/ports/__fakes__/store.js';

const START = Date.parse('2026-10-19T00:00:00.000Z');

function iso(date: Date | null): string | null {
  return date === null ? null : date.toISOString();
}

function askOf(row: PersonAskRow): CrViewAsk {
  return {
    id: row.id,
    phaseId: row.phaseId,
    activityType: row.activityType,
    stepKey: row.stepKey,
    activityRecordId: row.activityRecordId,
    state: row.state,
    ticketId: row.ticketId,
    sessionId: row.sessionId,
    sessionKey: row.sessionKey,
    items: row.items as unknown as CrViewAsk['items'],
    judge: row.judge,
    answers: row.answers as unknown as CrViewAsk['answers'],
    claimedAt: iso(row.claimedAt),
    answeredBy: row.answeredBy,
    answeredAt: iso(row.answeredAt),
    deliveredAt: iso(row.deliveredAt),
    createdAt: row.createdAt.toISOString(),
  };
}

export class TestPersonAsks extends CrStorePersonAsks {
  readonly memory: InMemoryStore;

  constructor(memory: InMemoryStore = createInMemoryStore()) {
    let clock = START;
    const store = new FakeCrStore(memory);
    super(
      () => store,
      () => {
        clock += 1000;
        return new Date(clock);
      },
    );
    this.memory = memory;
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

  override async create(row: NewPersonAsk): Promise<PersonAskRow> {
    this.ensure(row.changeRequestId);
    return await super.create(row);
  }

  // Every ask every document holds, by id.
  get rows(): ReadonlyMap<string, PersonAskRow> {
    const out = new Map<string, PersonAskRow>();
    for (const doc of this.memory.crDocuments.values()) {
      for (const ask of doc.view.asks ?? []) out.set(ask.id, personAskRowOf(doc.crId, ask));
    }
    return out;
  }

  // A fixture: the ask put into its change request's document as it stands.
  seed(row: PersonAskRow): void {
    this.ensure(row.changeRequestId);
    const doc = this.memory.crDocuments.get(row.changeRequestId);
    if (doc === undefined) throw new Error(`no CR row ${row.changeRequestId}`);
    const asks = (doc.view.asks ?? []).filter((ask) => ask.id !== row.id);
    this.memory.crDocuments.set(row.changeRequestId, {
      ...doc,
      view: { ...doc.view, asks: [...asks, askOf(row)] },
    });
  }
}
