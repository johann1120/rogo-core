import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import type {
  TicketTriageJudge,
  TicketTriageQuestion,
} from '../../src/product/core/ports/TicketTriageJudge.port.js';

export interface TicketTriageJudgeHarness {
  readonly port: TicketTriageJudge;
  reply(raw: unknown): void;
  fail(): void;
}

export function triageQuestion(over: Partial<TicketTriageQuestion> = {}): TicketTriageQuestion {
  return {
    summaryMaxLength: 80,
    severityLabels: ['Critical', 'Minor'],
    customerId: randomUUID(),
    ticket: {
      parent: null,
      parentChecked: false,
      childCount: 0,
      productItemIds: [],
      severity: 'Critical',
      id: '501',
      name: 'Statement export fails',
      description: 'Exporting thirteen months of statements ends in an error page.',
      creatorId: '77',
      reporter: [
        { title: 'Severity', text: 'Critical' },
        { title: 'Bank', text: 'Northwind' },
      ],
      attachments: [{ id: '9101', name: 'error.png', extension: 'png', size: 2048 }],
      status: null,
      moduleItemIds: ['23'],
      devItemIds: [],
      reporterId: null,
      type: 'Bug',

      createdAt: new Date('2026-12-19T09:00:00.000Z'),
    },
    conversation: [],
    modules: [
      {
        name: 'Portal',
        itemId: '23',
        used: true,
        productItemId: '31',
        parentItemId: '601',
        description: 'The customer portal',
        projectId: randomUUID(),
        repositoryId: null,
        ownerId: '41',
        builtByRogo: true,
      },
    ],
    devTypeLabels: ['Bug', 'Feature'],
    openDevItems: [
      {
        id: '601',
        name: 'Export rewrite',
        description: 'Page the statement export so long ranges finish.',
        moduleItemIds: ['23'],
        status: null,
        parentId: null,
        parentChecked: false,
        type: 'Feature',
        ticketIds: ['490'],
      },
    ],
    ...over,
  };
}

const VALID = { placements: [{ existingId: '601' }] };
const NEW_WORK = {
  module: 'Portal',
  parentId: '601',
  title: 'Fix export',
  type: 'Bug',
  kind: 'bug',
  codeChange: true,
  whatNeedsDoing: 'Support long ranges.',
  codeEvidence: [{ path: 'src/export.ts', why: 'Builds the export.' }],
};

export function describeTicketTriageJudgeContract(
  name: string,
  factory: () => TicketTriageJudgeHarness,
): void {
  describe(`TicketTriageJudge contract — ${name}`, () => {
    it('answers the verdict in the schema’s shape', async () => {
      const h = factory();
      h.reply(VALID);
      expect(await h.port.judge(triageQuestion(), () => null)).toEqual({
        ok: true,
        verdict: { ...VALID, questions: [] },
      });
    });

    it.each([
      { placements: [NEW_WORK] },
      { placements: [], unsorted: 'No work described.' },
    ])('allows questions alongside $placements', async (placement) => {
      const h = factory();
      const verdict = { ...placement, questions: ['Which browser?'] };
      h.reply(verdict);
      expect(await h.port.judge(triageQuestion(), () => null)).toEqual({ ok: true, verdict });
    });

    it.each([
      { placements: [] },
      { ...VALID, unsorted: 'Unknown' },
      { placements: [{ ...NEW_WORK, kind: 'other' }] },
    ])('refuses ambiguous or contradictory verdict %j', async (verdict) => {
      const h = factory();
      h.reply(verdict);
      expect(await h.port.judge(triageQuestion(), () => null)).toEqual({
        ok: false,
        cause: 'invalid',
      });
    });

    it('counts a reply outside the schema as a failed attempt, never a verdict', async () => {
      const h = factory();
      h.reply({ outcome: 'maybe', reason: 'Unsure.' });
      const seen: unknown[] = [];
      const reply = await h.port.judge(triageQuestion(), (verdict) => {
        seen.push(verdict);
        return null;
      });
      expect(reply).toEqual({ ok: false, cause: 'invalid' });
      expect(seen).toEqual([]);
    });

    it('counts a verdict the caller refuses as a failed attempt', async () => {
      const h = factory();
      h.reply(VALID);
      const seen: unknown[] = [];
      const reply = await h.port.judge(triageQuestion(), (verdict) => {
        seen.push(verdict.placements);
        return '601 is not an open Development item of this board';
      });
      expect(reply).toEqual({ ok: false, cause: 'invalid' });
      expect(seen).toEqual([[{ existingId: '601' }]]);
    });

    it('answers a failure, never a verdict, when the model fails', async () => {
      const h = factory();
      h.fail();
      expect(await h.port.judge(triageQuestion(), () => null)).toEqual({
        ok: false,
        cause: 'failed',
      });
    });
  });
}
