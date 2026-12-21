import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  type StoredTicketPreview,
  TICKET_PREVIEW_TTL_MS,
  type TicketPreviews,
} from '../../src/product/core/ports/TicketPreviews.port.js';
import { withPlan } from '../../src/product/core/tickets/triage-record.js';

function preview(createdAt: Date): StoredTicketPreview {
  return {
    id: randomUUID(),
    connectionId: randomUUID(),
    ticketId: '123',
    digest: 'source',
    createdAt,
    resumed: false,
    verdict: {
      placements: [
        {
          module: 'Portal',
          title: 'Fix',
          kind: 'bug',
          codeChange: true,
          whatNeedsDoing: 'Fix export',
          codeEvidence: [],
        },
      ],
      questions: [],
    },
    document: withPlan(
      null,
      {
        outcome: 'triaged',
        round: 1,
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
      },
      createdAt,
    ),
  };
}

export function describeTicketPreviews(name: string, build: () => TicketPreviews) {
  describe(`TicketPreviews — ${name}`, () => {
    it('stores exactly the reviewed verdict and operations under the issuing connection', async () => {
      const store = build();
      const row = preview(new Date());
      await store.save(row);
      expect(await store.get(randomUUID(), row.id)).toBeNull();
      expect(await store.get(row.connectionId, row.id)).toEqual(row);
    });
    it('retains a resumed plan without a verdict until the next save at the expiry boundary', async () => {
      const store = build();
      const row = { ...preview(new Date(0)), verdict: null, resumed: true };
      await store.save(row);
      await store.save(preview(new Date(TICKET_PREVIEW_TTL_MS - 1)));
      expect(await store.get(row.connectionId, row.id)).toEqual(row);
      await store.save(preview(new Date(TICKET_PREVIEW_TTL_MS)));
      expect(await store.get(row.connectionId, row.id)).toBeNull();
    });
  });
}
