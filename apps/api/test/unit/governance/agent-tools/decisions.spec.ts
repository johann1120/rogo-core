// Governance's `decisions` tool (model-step-tools 5.5): the decision store as the change request
// sees it — the accepted ids, a decision's full text and supersedes chain, the ones relevant by area
// widened over the hierarchy — through the store's own reads (`FakeDecisionMemory` selects through
// the same `selectRelevant` the real store does).

import type { DecisionRecord } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { responseLimitOf } from '../../../../src/agent-execution/core/ports/session-tool-pager.js';
import {
  type SessionToolContext,
  ToolCallRefusedError,
} from '../../../../src/agent-execution/core/ports/session-tools.js';
import { bindEntry } from '../../../../src/agent-execution/core/run-tools/RunTools.port.js';
import {
  compileAreaIndexFromFiles,
  FUNCTIONAL_AREA_LIST_PATH,
} from '../../../../src/governance/core/code-map-driven-governance/area-map.js';
import type { RunDecisions } from '../../../../src/governance/core/design-decision-driven-governance/decision-read.js';
import { decisionsTool } from '../../../../src/governance/features/agent-tools/decisions.js';
import { FakeDecisionMemory } from '../../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';

const CTX = {} as SessionToolContext;
const WORKTREE = '/wt';
const SCOPE = { changeRequestId: 'cr-1', worktreePath: WORKTREE };

function record(id: string, more: Partial<DecisionRecord> = {}): DecisionRecord {
  return {
    id,
    crNumber: 1,
    title: `Title ${id}`,
    status: 'accepted',
    reversibility: 'two_way',
    supersedes: [],
    supersededBy: null,
    areas: [],
    tags: [],
    date: '2026-11-01',
    context: `Context of ${id}.`,
    decision: `Decision of ${id}.`,
    consequences: `Consequences of ${id}.`,
    sourceFile: `_rogo/decisions/${id}.md`,
    ...more,
  };
}

const memory = new FakeDecisionMemory();
memory.set(WORKTREE, [
  record('dm-1-old-way', { status: 'superseded', supersededBy: 'dm-2-new-way' }),
  record('dm-2-new-way', { supersedes: ['dm-1-old-way'], areas: ['invoicing'] }),
  record('dm-3-payments', { areas: ['payments'] }),
  record('dm-4-proposed', { status: 'proposed', areas: ['invoicing'] }),
]);

const LIST = `functionalAreas:
  - id: billing
    name: Billing
    purpose: Money in.
  - id: invoicing
    name: Invoicing
    purpose: Raising invoices.
    parent: billing
  - id: payments
    name: Payments
    purpose: Taking payment.
    parent: billing
`;

const DECISIONS: RunDecisions = {
  store: {
    relevant: (query) => memory.relevant(SCOPE, query),
    byId: (id) => memory.byId(SCOPE, id),
    all: async () => (await memory.index(SCOPE)).decisions,
  },
  crAreas: () => Promise.resolve({ primary: 'invoicing', touched: [] }),
  areaIndex: () =>
    compileAreaIndexFromFiles([FUNCTIONAL_AREA_LIST_PATH], () => Promise.resolve(LIST)),
};

function ask(input: Record<string, unknown>) {
  return bindEntry(decisionsTool, {
    decisions: DECISIONS,
    responseLimit: responseLimitOf(20_000),
  }).handler(input, CTX) as Promise<Record<string, unknown>>;
}

const idsOf = (answer: Record<string, unknown>) =>
  (answer['decisions'] as { id: string }[]).map((decision) => decision.id);

describe('decisions', () => {
  it('accepted: every accepted decision, nothing proposed or superseded', async () => {
    expect(idsOf(await ask({ question: 'accepted' }))).toEqual(['dm-2-new-way', 'dm-3-payments']);
  });

  it('read: the full text and the supersedes chain both ways', async () => {
    expect(await ask({ question: 'read', id: 'dm-2-new-way' })).toMatchObject({
      context: 'Context of dm-2-new-way.',
      decision: 'Decision of dm-2-new-way.',
      consequences: 'Consequences of dm-2-new-way.',
      chain: { replaced: ['dm-1-old-way'], replacedBy: [] },
    });
    expect(await ask({ question: 'read', id: 'dm-1-old-way' })).toMatchObject({
      chain: { replaced: [], replacedBy: ['dm-2-new-way'] },
    });
  });

  it("relevant: by the change request's areas, widened over the hierarchy", async () => {
    const answer = await ask({ question: 'relevant' });
    // invoicing meets its parent billing, never its sibling payments.
    expect(answer['areas']).toEqual(expect.arrayContaining(['invoicing', 'billing']));
    expect(answer['areas']).not.toContain('payments');
    expect(idsOf(answer)[0]).toBe('dm-2-new-way');
    // A parent area reaches both children's precedent.
    const parent = await ask({ question: 'relevant', areas: ['billing'] });
    expect(idsOf(parent).slice(0, 2)).toEqual(
      expect.arrayContaining(['dm-2-new-way', 'dm-3-payments']),
    );
  });

  it('an unknown id is refused, naming the accepted ones', async () => {
    await expect(ask({ question: 'read', id: 'dm-9-none' })).rejects.toThrow(ToolCallRefusedError);
    await expect(ask({ question: 'read', id: 'dm-9-none' })).rejects.toThrow(
      /accepted ones are dm-2-new-way, dm-3-payments/u,
    );
    await expect(ask({ question: 'read' })).rejects.toThrow(/needs `id`/u);
  });
});
