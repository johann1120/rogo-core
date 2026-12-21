import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import type { TicketTriageStore } from '../../src/product/core/ports/TicketTriageStore.port.js';
import type { TriageDocument } from '../../src/product/core/tickets/triage-record.js';

const ASKED = new Date('2026-12-19T10:00:00.000Z');

function document(over: Partial<TriageDocument> = {}): TriageDocument {
  return {
    state: 'planned',
    outcome: 'triaged',
    round: 1,
    plannedAt: new Date('2026-12-19T09:59:00.000Z'),
    operations: [
      {
        id: 'op-create',
        kind: 'create_subitem',
        module: 'Portal',
        parentItemId: '12',
        status: 'planned',
        draft: {
          name: 'Fix export',
          moduleItemId: '42',
          type: 'Bug',
          ownerId: '41',
        },
        devItemId: null,
      },
      {
        id: 'op-enrich',
        kind: 'comment',
        status: 'planned',
        purpose: 'enrichment',
        on: { createdBy: 'op-create' },
        body: '<p>What needs doing</p>',
        mentionUserIds: [],
        postedAt: null,
      },
      {
        id: 'op-link',
        kind: 'link',
        remove: [],
        status: 'planned',
        devItems: [{ existingId: '601' }, { createdBy: 'op-create' }],
      },
      { id: 'op-triage', kind: 'set_status', status: 'planned', label: 'Triaged' },
      {
        id: 'op-propose',
        kind: 'propose',
        status: 'planned',
        devItem: { createdBy: 'op-create' },
        projectId: 'project-portal',
        workKind: 'bug',
        title: 'Fix export',
        description: 'Exporting more than a year ends in an error page.',
        expected: 'Page the export.',
        steps: null,
        rationale: 'Triaged from Monday ticket 501: clear.',
        proposalId: null,
      },
    ],
    questionRounds: [],
    lastReplyAt: null,
    devItems: [],
    ...over,
  };
}

function nextRound(current: TriageDocument | null): TriageDocument | null {
  return current === null ? null : { ...document(), round: current.round + 1 };
}

export function describeTicketTriageStoreContract(
  name: string,
  factory: () => { port: TicketTriageStore },
): void {
  describe(`TicketTriageStore contract — ${name}`, () => {
    it('keeps a ticket’s document whole and reads it back, dates included', async () => {
      const { port } = factory();
      const connectionId = randomUUID();
      expect(await port.get(connectionId, '501')).toBeNull();
      const written = document({
        state: 'unsorted',
        outcome: 'unsorted',
        questionRounds: [{ askedAt: ASKED, remindedAt: null }],
        lastReplyAt: new Date('2026-12-19T11:00:00.000Z'),
      });
      const record = await port.change(connectionId, '501', () => written);
      expect(record).toMatchObject({ ...written, connectionId, ticketId: '501' });
      expect(record?.questionRounds[0]?.askedAt).toBeInstanceOf(Date);
      expect(record?.createdAt).toBeInstanceOf(Date);
      expect(await port.get(connectionId, '501')).toEqual(record);
      expect(await port.get(connectionId, '502')).toBeNull();
      expect(await port.get(randomUUID(), '501')).toBeNull();
    });

    it('preserves top-level placement, ticket text and mapped fields', async () => {
      const { port } = factory();
      const id = randomUUID();
      const written = document({
        operations: [
          {
            kind: 'set_ticket_text',
            id: 'text',
            status: 'planned',
            original: 'A long original',
            name: 'Short',
          },
          {
            kind: 'create_item',
            id: 'create',
            status: 'planned',
            module: 'Portal',
            groupId: 'new',
            parentItemId: null,
            devItemId: null,
            draft: {
              name: 'Fix',
              description: 'Fix export',
              status: 'Queued',
              moduleItemId: '42',
              productItemId: '31',
              type: null,
              ownerId: '41',
            },
          },
          {
            kind: 'set_ticket_fields',
            id: 'fields',
            status: 'planned',
            moduleItemIds: ['42'],
            productItemIds: ['31'],
            severity: 'Minor',
            type: null,
          },
        ],
      });
      await port.change(id, '501', () => written);
      expect(await port.get(id, '501')).toMatchObject(written);
    });
    it('hands the current document to a change and writes nothing when it answers null', async () => {
      const { port } = factory();
      const connectionId = randomUUID();
      const seen: (number | null)[] = [];
      await port.change(connectionId, '501', (current) => {
        seen.push(current?.round ?? null);
        return document();
      });
      const kept = await port.change(connectionId, '501', (current) => {
        seen.push(current?.round ?? null);
        return null;
      });
      expect(seen).toEqual([null, 1]);
      expect(kept?.round).toBe(1);
      const changed = await port.change(connectionId, '501', (current) =>
        current === null ? null : { ...document(), round: current.round + 1 },
      );
      expect(changed?.round).toBe(2);
      expect(changed?.createdAt).toEqual(kept?.createdAt);
      expect(await port.change(connectionId, '999', () => null)).toBeNull();
      expect(await port.get(connectionId, '999')).toBeNull();
    });

    it('applies two changes to one ticket one after the other', async () => {
      const { port } = factory();
      const connectionId = randomUUID();
      await port.change(connectionId, '501', () => document({ round: 0 }));
      await Promise.all([
        port.change(connectionId, '501', nextRound),
        port.change(connectionId, '501', nextRound),
        port.change(connectionId, '501', nextRound),
      ]);
      expect((await port.get(connectionId, '501'))?.round).toBe(3);
    });

    it('selects only confirmed writes in this connection across follow-ups, excluding old and unfinished records', async () => {
      const { port } = factory();
      const id = randomUUID();
      const pendingDone = { label: 'Triaged', operationId: 'status-1' };
      await port.change(id, '1', () => document({ state: 'triaged', pendingDone, operations: [] }));
      await port.change(id, '2', () => document({ state: 'triaged' }));
      await port.change(id, '3', () => document({ pendingDone }));
      await port.change(randomUUID(), '4', () => document({ state: 'triaged', pendingDone }));
      expect(await port.doneCandidates(id)).toEqual([{ ticketId: '1', ...pendingDone }]);
      await port.change(id, '1', () => document({ state: 'triaged', pendingDone: null }));
      expect(await port.doneCandidates(id)).toEqual([]);
    });
    it('lists a connection’s unfinished tickets and the ones awaiting a reply', async () => {
      const { port } = factory();
      const connectionId = randomUUID();
      const other = randomUUID();
      await port.change(connectionId, '501', () => document());
      await port.change(connectionId, '502', () =>
        document({ state: 'triaged', questionRounds: [{ askedAt: ASKED, remindedAt: null }] }),
      );
      await port.change(connectionId, '503', () => document({ state: 'triaged' }));
      await port.change(connectionId, '504', () =>
        document({ state: 'duplicate', outcome: 'duplicate' }),
      );
      await port.change(other, '505', () => document());
      expect((await port.unfinished(connectionId)).map((record) => record.ticketId)).toEqual([
        '501',
      ]);
      expect((await port.awaitingReply(connectionId)).map((record) => record.ticketId)).toEqual([
        '502',
      ]);
      expect(await port.unfinished(randomUUID())).toEqual([]);
    });
  });
}
