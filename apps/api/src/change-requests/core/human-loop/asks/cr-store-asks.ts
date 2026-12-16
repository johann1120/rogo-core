// The asks of the person through the CR store (one-cr-store Phase 4): `IPersonAskStore`, the port
// every reader and writer of an ask uses, kept as it was, over `ICrStore`'s `doc.asks`. Each write
// reads the document, decides on it — the guarded transition today's table made with one
// `UPDATE … WHERE` — and applies the one change for it; a write that lost a race (a stale version)
// decides again on the document it was handed. A transition its ask is not in writes nothing and
// answers as the table did (null, false, the row as it stands).
//
// An ask is found by id or by ticket through the store's index (`index.askOwner`), since the
// callers hold no change request id for it.

import { randomUUID } from 'node:crypto';

import type { CrViewAsk, PersonAskAnswerItem } from '@rogo/api-schemas';

import { askWithdrawable } from '../../domain/cr-store/apply.js';
import type { CrChange } from '../../domain/cr-store/changes.js';
import {
  CrGenerationMismatchError,
  type CrRead,
  CrStaleVersionError,
  type ICrStore,
} from '../../ports/CrStore.port.js';
import type { IPersonAskStore, NewPersonAsk, PersonAskRow } from '../../ports/PersonAsks.port.js';

// How often a write decides again after losing a race before it gives up.
const ATTEMPTS = 8;

const dateOf = (iso: string | null): Date | null => (iso === null ? null : new Date(iso));

// An ask of a document as the port's row.
export function personAskRowOf(crId: string, ask: CrViewAsk): PersonAskRow {
  return {
    id: ask.id,
    changeRequestId: crId,
    phaseId: ask.phaseId,
    activityType: ask.activityType,
    stepKey: ask.stepKey,
    activityRecordId: ask.activityRecordId,
    state: ask.state,
    ticketId: ask.ticketId,
    sessionId: ask.sessionId,
    sessionKey: ask.sessionKey,
    items: ask.items as unknown as PersonAskRow['items'],
    judge: ask.judge as unknown as PersonAskRow['judge'],
    answers: ask.answers as unknown as PersonAskRow['answers'],
    claimedAt: dateOf(ask.claimedAt),
    answeredBy: ask.answeredBy,
    answeredAt: dateOf(ask.answeredAt),
    deliveredAt: dateOf(ask.deliveredAt),
    createdAt: new Date(ask.createdAt),
  };
}

// What a write decides on the document it read: the change and its operation id, or nothing to do.
type Decision = { readonly change: CrChange; readonly opId: string } | null;

export class CrStorePersonAsks implements IPersonAskStore {
  constructor(
    private readonly store: () => ICrStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  // Read, decide, apply; again on a lost race. The document the write ends on. Each call is one
  // operation, its id the decision's name and the call's own: a retry inside the call carries it,
  // and another caller's identical transition is a different operation — the second claim of an
  // ask loses its race and decides again, never taking the first one's receipt as its own.
  private async write(crId: string, decide: (read: CrRead) => Decision): Promise<CrRead | null> {
    const call = randomUUID();
    let read = await this.store().read(crId);
    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
      if (read === null) return null;
      const decision = decide(read);
      if (decision === null) return read;
      try {
        return await this.store().apply(
          crId,
          { generation: read.generation, version: read.version, opId: `${decision.opId}:${call}` },
          decision.change,
        );
      } catch (error) {
        const lost =
          error instanceof CrStaleVersionError || error instanceof CrGenerationMismatchError;
        if (!lost || attempt >= ATTEMPTS) throw error;
        read = await this.store().read(crId);
      }
    }
    return null;
  }

  private async owned(
    ref: { readonly askId: string } | { readonly ticketId: string },
  ): Promise<{ crId: string; ask: CrViewAsk } | null> {
    const crId = await this.store().index.askOwner(ref);
    if (crId === null) return null;
    const read = await this.store().read(crId);
    const ask = read?.view.asks?.find((one) =>
      'askId' in ref ? one.id === ref.askId : one.ticketId === ref.ticketId,
    );
    return ask === undefined ? null : { crId, ask };
  }

  // The ask as the document holds it after a write.
  private async rowAfter(id: string): Promise<PersonAskRow | null> {
    const found = await this.owned({ askId: id });
    return found === null ? null : personAskRowOf(found.crId, found.ask);
  }

  // A transition of one ask: the ask's change request found by its id, the change only when
  // `eligible` holds on the document read.
  private async transition(
    id: string,
    eligible: (ask: CrViewAsk) => boolean,
    change: (ask: CrViewAsk, read: CrRead) => Decision,
  ): Promise<boolean> {
    const found = await this.owned({ askId: id });
    if (found === null) return false;
    let applied = false;
    await this.write(found.crId, (read) => {
      // Decided again after a lost race: only the last decision says whether it applied.
      applied = false;
      const ask = read.view.asks?.find((one) => one.id === id);
      if (ask === undefined || !eligible(ask)) return null;
      const decision = change(ask, read);
      applied = decision !== null;
      return decision;
    });
    return applied;
  }

  async create(row: NewPersonAsk): Promise<PersonAskRow> {
    const ask: CrViewAsk & { state: 'drafted' | 'asked' } = {
      id: randomUUID(),
      phaseId: row.phaseId,
      activityType: row.activityType,
      stepKey: row.stepKey,
      activityRecordId: row.activityRecordId,
      state: row.state,
      ticketId: null,
      sessionId: null,
      sessionKey: row.sessionKey,
      items: row.items as unknown as CrViewAsk['items'],
      judge: row.judge,
      answers: null,
      claimedAt: null,
      answeredBy: null,
      answeredAt: null,
      deliveredAt: null,
      createdAt: this.now().toISOString(),
    };
    await this.write(row.changeRequestId, () => ({
      change: { kind: 'askDrafted', ask: { ...ask, answers: null } } as CrChange,
      opId: `ask:${ask.id}:drafted`,
    }));
    return personAskRowOf(row.changeRequestId, ask);
  }

  async get(id: string): Promise<PersonAskRow | null> {
    return await this.rowAfter(id);
  }

  async findByTicket(ticketId: string): Promise<PersonAskRow | null> {
    const found = await this.owned({ ticketId });
    return found === null ? null : personAskRowOf(found.crId, found.ask);
  }

  async listForChangeRequest(changeRequestId: string): Promise<PersonAskRow[]> {
    const read = await this.store().read(changeRequestId);
    return (read?.view.asks ?? [])
      .map((ask) => personAskRowOf(changeRequestId, ask))
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  async markAsked(
    id: string,
    opened: { ticketId: string | null; sessionId: string | null },
  ): Promise<PersonAskRow | null> {
    const applied = await this.transition(
      id,
      (ask) => ask.state === 'drafted',
      () => ({ change: { kind: 'askAsked', askId: id, ...opened }, opId: `ask:${id}:asked` }),
    );
    return applied ? await this.rowAfter(id) : null;
  }

  async withdraw(id: string): Promise<boolean> {
    return await this.transition(
      id,
      (ask) => ask.state === 'drafted',
      () => ({
        change: { kind: 'askWithdrawn', askIds: [id], from: 'drafted' },
        opId: `ask:${id}:withdrawn`,
      }),
    );
  }

  async withdrawDrafted(changeRequestId: string, stepKey: string): Promise<number> {
    let count = 0;
    await this.write(changeRequestId, (read) => {
      const ids = (read.view.asks ?? [])
        .filter(
          (ask) =>
            ask.stepKey === stepKey && ask.ticketId === null && askWithdrawable(ask, 'drafted'),
        )
        .map((ask) => ask.id);
      count = ids.length;
      if (ids.length === 0) return null;
      return {
        change: { kind: 'askWithdrawn', askIds: ids, from: 'drafted' },
        opId: `asks:withdraw-drafted:${stepKey}`,
      };
    });
    return count;
  }

  async claim(id: string, at: Date): Promise<PersonAskRow | null> {
    const applied = await this.transition(
      id,
      (ask) => ask.claimedAt === null && ask.answers === null,
      () => ({
        change: { kind: 'askClaimed', askId: id, at: at.toISOString() },
        opId: `ask:${id}:claim`,
      }),
    );
    return applied ? await this.rowAfter(id) : null;
  }

  async release(id: string): Promise<void> {
    await this.transition(
      id,
      (ask) => ask.answers === null,
      () => ({
        change: { kind: 'askReleased', askId: id },
        opId: `ask:${id}:release`,
      }),
    );
  }

  async storeAnswers(
    id: string,
    answers: readonly PersonAskAnswerItem[],
    by: string,
    at: Date,
  ): Promise<PersonAskRow | null> {
    await this.transition(
      id,
      (ask) => ask.answers === null,
      () => ({
        change: { kind: 'askAnswered', askId: id, answers: [...answers], by, at: at.toISOString() },
        opId: `ask:${id}:answered`,
      }),
    );
    return await this.rowAfter(id);
  }

  async markDelivered(id: string, at: Date): Promise<void> {
    await this.transition(
      id,
      (ask) => ask.deliveredAt === null,
      () => ({
        change: { kind: 'askDelivered', askId: id, at: at.toISOString() },
        opId: `ask:${id}:delivered`,
      }),
    );
  }
}
