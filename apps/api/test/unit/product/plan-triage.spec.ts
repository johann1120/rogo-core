import { type TicketTriageVerdict, ticketTriageVerdictSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { FakeTicketBoards } from '../../../src/product/core/ports/__fakes__/FakeTicketBoards.js';
import {
  planReminder,
  planTriage,
  type TriageConnectionView,
} from '../../../src/product/core/tickets/plan-triage.js';
import {
  devItemIdOf,
  type TriageDocument,
  unfinishedOperations,
  withOperationDone,
  withPlan,
} from '../../../src/product/core/tickets/triage-record.js';

const boards = new FakeTicketBoards();
const PLANNED = new Date('2026-12-19T09:59:00.000Z');
const TICKET = boards.addTicket({ id: '501', reporterId: '41', name: 'Export <bug>' });
const portal = {
  itemId: '1',
  name: 'Portal',
  used: true,
  ownerId: '4',
  productItemId: '31',
  parentItemId: '600',
  projectId: 'p',
  repositoryId: 'r',
  builtByRogo: true,
  description: 'Web',
};
const VIEW: TriageConnectionView = {
  id: 'c',
  ticketsBoardId: '100',
  triageLabels: { done: 'Done', untriaged: [], triaged: 'Sorted', duplicate: 'Already covered' },
  devTypeLabels: ['Bug', 'Request'],
  summaryMaxLength: 80,
  newWorkGroupId: 'new',
  severityLabels: ['Major'],
  statusLabels: { Queued: 'Ready' },
  catchAllItemId: '699',
  catchAllOwnerId: '77',
  modules: [
    portal,
    { ...portal, name: 'Mobile', itemId: '2', parentItemId: '602', builtByRogo: false },
    { ...portal, name: 'Unused', used: false, itemId: '3' },
  ],
  openDevItems: [
    boards.addDevItem({ id: '601', ticketIds: ['501'], moduleItemIds: ['1'] }),
    boards.addDevItem({ id: '602', moduleItemIds: ['2'] }),
    boards.addDevItem({ id: '603', ticketIds: ['490'], moduleItemIds: ['1'], parentId: '601' }),
    boards.addDevItem({ id: '699', ticketIds: ['490'] }),
  ],
};
const work = {
  module: 'Portal',
  title: 'Fix export',
  kind: 'bug' as const,
  codeChange: true,
  type: 'Bug',
  whatNeedsDoing: 'Fix <export>',
  codeEvidence: [{ path: 'src/export.ts', why: 'Builds the export.' }],
};
const existing = { existingId: '601' };
function plan(
  placements: TicketTriageVerdict['placements'],
  over: Partial<TicketTriageVerdict> = {},
  record: TriageDocument | null = null,
) {
  const result = planTriage(TICKET, { placements, questions: [], ...over }, record, VIEW);
  if (!result.ok || !result.plan) throw new Error('expected plan');
  return result.plan;
}
function validPlan() {
  return plan([existing, work]);
}
describe('planTriage', () => {
  it('creates owned top-level items with stable distinct operations, comments and links before fields, Status and proposal', () => {
    const result = validPlan();
    expect(result).toEqual(validPlan());
    expect(new Set(result.operations.map((op) => op.id)).size).toBe(result.operations.length);
    expect(result.operations).toMatchObject([
      {
        kind: 'create_item',
        parentItemId: null,
        groupId: 'new',
        draft: {
          ownerId: '4',
          moduleItemId: '1',
          type: 'Bug',
          status: 'Ready',
          description: work.whatNeedsDoing,
          productItemId: '31',
        },
      },
      { kind: 'comment', body: expect.stringContaining('Fix &lt;export&gt;') },
      { kind: 'link', devItems: [existing, { createdBy: result.operations[0]?.id }] },
      { kind: 'set_ticket_fields', moduleItemIds: ['1'], type: null, productItemIds: ['31'] },
      { kind: 'set_status', label: 'Sorted' },
      { kind: 'propose', workKind: 'bug', projectId: 'p' },
    ]);
  });
  it('records which proposal comes after which, between proposed placements only', () => {
    const view = {
      ...VIEW,
      modules: VIEW.modules.map((module) =>
        module.name === 'Mobile' ? { ...module, builtByRogo: true, projectId: 'm' } : module,
      ),
    };
    const pipeline = { ...work, module: 'Mobile', title: 'Raise the limit' };
    const visuals = { ...work, title: 'Compact grid', comesAfter: [1] };
    const result = planTriage(
      TICKET,
      { placements: [visuals, pipeline], questions: [] },
      null,
      view,
    );
    if (!result.ok || !result.plan) throw new Error('expected plan');
    const proposals = result.plan.operations.filter((op) => op.kind === 'propose');
    expect(proposals).toMatchObject([
      { title: 'Compact grid', comesAfter: [proposals[1]?.id] },
      { title: 'Raise the limit', comesAfter: [] },
    ]);
    const unproposed = planTriage(
      TICKET,
      { placements: [visuals, { ...pipeline, codeChange: false, kind: 'other' }], questions: [] },
      null,
      view,
    );
    if (!unproposed.ok || !unproposed.plan) throw new Error('expected plan');
    expect(unproposed.plan.operations.find((op) => op.kind === 'propose')).toMatchObject({
      comesAfter: [],
    });
  });
  it.each([
    [[{ ...work, comesAfter: [0] }], 'cannot come after itself'],
    [[{ ...work, comesAfter: [3] }], 'which is not a placement'],
    [[existing, { ...work, comesAfter: [0] }], 'links an existing item'],
    [
      [
        { ...work, comesAfter: [1] },
        { ...work, module: 'Mobile', comesAfter: [0] },
      ],
      'form a cycle',
    ],
  ])('refuses an order that does not hold (%#)', (placements, why) => {
    const result = planTriage(TICKET, { placements, questions: [] }, null, VIEW);
    expect(result).toMatchObject({ ok: false, refused: expect.stringContaining(why) });
  });
  it('creates at the top level when a child was named as parent', () => {
    expect(plan([{ ...work, parentId: '603' }]).operations[0]).toMatchObject({
      kind: 'create_item',
      groupId: 'new',
    });
  });
  it('only plans for leaves, puts Summary first and requires a short replacement', () => {
    const verdict = { placements: [work], questions: [] };
    for (const changes of [{ parentChecked: true }, { childCount: 1 }])
      expect(planTriage({ ...TICKET, ...changes }, verdict, null, VIEW)).toEqual({
        ok: true,
        plan: null,
      });
    const ticket = { ...TICKET, name: 'x'.repeat(81) };
    expect(planTriage(ticket, verdict, null, VIEW).ok).toBe(false);
    const changed = planTriage(
      ticket,
      { ...verdict, ticketSummary: 'Short' },
      null,
      VIEW,
      undefined,
      3,
    );
    if (!changed.ok) throw new Error(changed.refused);
    expect(changed.plan?.round).toBe(3);
    expect(changed.plan?.operations[0]).toMatchObject({
      kind: 'set_ticket_text',
      name: 'Short',
      original: ticket.name,
    });
  });
  it('selects only supported severity and unambiguous product for blank fields', () => {
    expect(plan([work], { severity: 'Major' }).operations).toContainEqual(
      expect.objectContaining({ severity: 'Major', productItemIds: ['31'] }),
    );
    expect(plan([work], { severity: 'Unknown' }).operations).toContainEqual(
      expect.objectContaining({ severity: null }),
    );
    const view = {
      ...VIEW,
      modules: VIEW.modules.map((m) => (m.name === 'Mobile' ? { ...m, productItemId: '32' } : m)),
    };
    const verdict = {
      placements: [work, { ...work, module: 'Mobile' }],
      questions: [],
      severity: 'Major',
    };
    const result = planTriage(TICKET, verdict, null, view);
    if (!result.ok) throw new Error(result.refused);
    expect(result.plan?.operations).toContainEqual(expect.objectContaining({ productItemIds: [] }));
    const filled = planTriage(
      { ...TICKET, productItemIds: ['91'], severity: 'Minor', moduleItemIds: ['87'] },
      verdict,
      null,
      view,
    );
    if (!filled.ok) throw new Error(filled.refused);
    expect(filled.plan?.operations).toContainEqual(
      expect.objectContaining({ severity: null, productItemIds: [], moduleItemIds: [] }),
    );
  });
  it('uses a named parent of the same module and asks without blocking', () => {
    const result = plan([{ ...work, parentId: '601' }], {
      questions: ['Which <version>?'],
      enrichment: { summary: 'error', likelyCode: ['a'], duplicates: [] },
    });
    expect(result.operations[0]).toMatchObject({ parentItemId: '601' });
    expect(result.operations[1]).toMatchObject({ body: expect.stringContaining('hypothesis') });
    expect(result.operations).toContainEqual(
      expect.objectContaining({
        purpose: 'question',
        mentionUserIds: ['41', '4'],
        body: expect.stringContaining('&lt;version&gt;'),
      }),
    );
    expect(result.outcome).toBe('triaged');
  });
  it('allows two modules and omits proposals for non-code and external work', () => {
    const result = plan([
      { ...work, kind: 'other', codeChange: false },
      { ...work, module: 'Mobile' },
    ]);
    expect(result.operations.filter((op) => op.kind === 'create_item')).toMatchObject([
      { parentItemId: null, groupId: 'new' },
      { parentItemId: null, groupId: 'new' },
    ]);
    expect(result.operations).toContainEqual(
      expect.objectContaining({ moduleItemIds: ['1', '2'] }),
    );
    expect(result.operations.at(-1)?.kind).toBe('set_status');
  });
  it('does not guess a ticket type when the boards differ', () => {
    expect(plan([{ ...work, type: 'Request' }]).operations).toContainEqual(
      expect.objectContaining({ kind: 'set_ticket_fields', type: null }),
    );
  });
  it('links existing items and marks duplicates only for other tickets outside catch-all without new work', () => {
    expect(plan([existing]).operations).toMatchObject([
      { kind: 'link', devItems: [existing] },
      { kind: 'set_ticket_fields' },
      { kind: 'set_status', label: 'Sorted' },
    ]);
    const duplicate = { existingId: '603' };
    expect(plan([duplicate]).outcome).toBe('duplicate');
    expect(plan([duplicate]).operations.at(-1)).toMatchObject({ label: 'Already covered' });
    expect(plan([{ existingId: '699' }]).outcome).toBe('triaged');
    expect(plan([duplicate, work]).outcome).toBe('triaged');
  });
  it('links the catch-all for nothing actionable or an inactive module and removes it on placement', () => {
    for (const result of [
      plan([], { unsorted: 'Nothing to do' }),
      plan([{ ...work, module: 'Unused' }]),
    ]) {
      expect(result.outcome).toBe('unsorted');
      expect(result.operations).toMatchObject([
        { kind: 'link', devItems: [{ existingId: '699' }] },
        { kind: 'comment', purpose: 'reason', mentionUserIds: ['77'] },
        { kind: 'set_ticket_fields' },
        { kind: 'set_status', label: 'Sorted' },
      ]);
      const record = withPlan(null, result, PLANNED);
      expect(plan([existing], {}, record)).toMatchObject({
        round: 2,
        operations: [
          { kind: 'link', remove: ['699'] },
          { kind: 'set_ticket_fields' },
          { kind: 'set_status' },
        ],
      });
    }
  });
  it('tags nobody on an unsorted ticket when no catch-all owner is set', () => {
    const result = planTriage(
      TICKET,
      { placements: [], questions: [], unsorted: 'Nothing to do' },
      null,
      { ...VIEW, catchAllOwnerId: null },
    );
    if (!result.ok || !result.plan) throw new Error('expected plan');
    expect(result.plan.operations).toContainEqual(
      expect.objectContaining({ purpose: 'reason', mentionUserIds: [] }),
    );
  });
  it('never links a parent row', () => {
    const view = {
      ...VIEW,
      openDevItems: VIEW.openDevItems.map((item) =>
        item.id === '601' ? { ...item, parentChecked: true } : item,
      ),
    };
    expect(planTriage(TICKET, { placements: [existing], questions: [] }, null, view)).toMatchObject(
      { ok: false, refused: expect.stringContaining('parent row') },
    );
    expect(
      planTriage(TICKET, { placements: [{ ...work, parentId: '601' }], questions: [] }, null, view),
    ).toMatchObject({ ok: true });
  });
  it('refuses unknown items, modules, wrong modules, unavailable types and empty verdicts', () => {
    for (const placements of [
      [],
      [{ existingId: '999' }],
      [{ ...work, module: 'Unknown' }],
      [{ ...work, parentId: '799' }],
      [{ ...work, parentId: '602' }],
      [{ ...work, type: 'Idea' }],
    ])
      expect(planTriage(TICKET, { placements, questions: [] }, null, VIEW)).toMatchObject({
        ok: false,
      });
    expect(
      ticketTriageVerdictSchema.safeParse({ placements: [{ ...work, kind: 'other' }] }).success,
    ).toBe(false);
  });
  it('passes on a bounded quoted answer with a link to created items only', () => {
    const record = {
      ...withPlan(null, validPlan(), PLANNED),
      state: 'triaged' as const,
      devItems: ['601', '701', '702'].map((id) => ({
        id,
        created: id !== '601',
        projectLabel: null,
      })),
    };
    expect(planTriage(TICKET, null, record, VIEW)).toEqual({ ok: true, plan: null });
    const reply = {
      text: `<hi>${'x'.repeat(5000)}`,
      id: '77',
      authorId: '41',
      marker: null,
      createdAt: PLANNED,
    };
    const result = planTriage(TICKET, null, record, VIEW, reply);
    if (!result.ok || !result.plan) throw new Error('expected plan');
    expect(result.plan.operations).toMatchObject([
      { purpose: 'reply', on: { existingId: '701' } },
      { purpose: 'reply', on: { existingId: '702' } },
    ]);
    const first = result.plan.operations[0];
    if (first?.kind !== 'comment') throw new Error('expected comment');
    expect(first.body).toContain('/boards/100/pulses/501');
    expect(first.body).toContain('&lt;hi&gt;');
    expect(first.body.length).toBeLessThan(1800);
  });
});
describe('the triage record', () => {
  it('stays planned until every operation is done, then takes the outcome', () => {
    const plan = validPlan();
    let record = withPlan(null, plan, PLANNED);
    expect(record.state).toBe('planned');
    expect(unfinishedOperations(record)).toHaveLength(6);
    const [create, enrich, link, fields, triage, propose] = plan.operations;
    if (
      create === undefined ||
      enrich === undefined ||
      link === undefined ||
      fields === undefined ||
      triage === undefined ||
      propose === undefined
    )
      throw new Error('expected six operations');
    expect(devItemIdOf(record, { createdBy: create.id })).toBeNull();
    record = withOperationDone(record, create.id, { kind: 'create_item', devItemId: '700' });
    expect(devItemIdOf(record, { createdBy: create.id })).toBe('700');
    expect(devItemIdOf(record, { existingId: '601' })).toBe('601');
    expect(record.devItems).toMatchObject([{ id: '700', projectLabel: 'Portal', created: true }]);
    record = withOperationDone(record, enrich.id, {
      kind: 'comment',
      postedAt: new Date('2026-12-19T10:00:00.000Z'),
    });
    expect(record.questionRounds).toEqual([]);
    record = withOperationDone(record, link.id, { kind: 'link' });
    expect(record.devItems).toMatchObject([
      { id: '700', created: true },
      { id: '601', created: false, projectLabel: null },
    ]);
    expect(record.state).toBe('planned');
    expect(unfinishedOperations(record).map((operation) => operation.kind)).toEqual([
      'set_ticket_fields',
      'set_status',
      'propose',
    ]);
    record = withOperationDone(record, fields.id, { kind: 'set_ticket_fields' });
    record = withOperationDone(record, triage.id, { kind: 'set_status', applied: true });
    expect(record.state).toBe('planned');
    expect(unfinishedOperations(record).map((operation) => operation.kind)).toEqual(['propose']);

    record = withOperationDone(record, propose.id, {
      kind: 'propose',
      proposalId: 'proposal-1',
      decision: 'pending',
      workItemId: null,
    });
    expect(record.state).toBe('triaged');
    expect(unfinishedOperations(record)).toEqual([]);
  });

  it('records a done operation once and ignores a result of another kind', () => {
    const plan = validPlan();
    const [create] = plan.operations;
    if (create === undefined) throw new Error('expected an operation');
    const once = withOperationDone(withPlan(null, plan, PLANNED), create.id, {
      kind: 'create_item',
      devItemId: '700',
    });
    expect(withOperationDone(once, create.id, { kind: 'create_item', devItemId: '701' })).toEqual(
      once,
    );
    expect(withOperationDone(once, create.id, { kind: 'link' })).toEqual(once);
    expect(withOperationDone(once, 'unknown', { kind: 'link' })).toEqual(once);
  });

  it('opens a question round after placement and marks its one reminder', () => {
    const asked = plan([existing], { questions: ['Which browser?'] });
    const at = new Date();
    let record = withPlan(null, asked, PLANNED);
    for (const op of asked.operations) {
      if (op.kind === 'comment')
        record = withOperationDone(record, op.id, { kind: 'comment', postedAt: at });
      if (op.kind === 'link' || op.kind === 'set_ticket_fields')
        record = withOperationDone(record, op.id, { kind: op.kind });
      if (op.kind === 'set_status')
        record = withOperationDone(record, op.id, { kind: 'set_status', applied: true });
    }
    expect(record.state).toBe('triaged');
    expect(record.pendingDone?.label).toBe('Sorted');
    expect(record.questionRounds).toEqual([{ askedAt: at, remindedAt: null }]);
    const reminder = planReminder(TICKET, record, VIEW.id);
    const [comment] = reminder.operations;
    if (!comment) throw new Error('missing reminder');
    const question = asked.operations.find(
      (op) => op.kind === 'comment' && op.purpose === 'question',
    );
    expect(comment).toMatchObject({
      purpose: 'reminder',
      mentionUserIds: question?.kind === 'comment' ? question.mentionUserIds : [],
    });
    const later = new Date(at.getTime() + 1000);
    const pending = record.pendingDone;
    record = withOperationDone(withPlan(record, reminder, later), comment.id, {
      kind: 'comment',
      postedAt: later,
    });
    expect(record.pendingDone).toEqual(pending);
    expect(record.questionRounds).toEqual([{ askedAt: at, remindedAt: later }]);
  });
});
