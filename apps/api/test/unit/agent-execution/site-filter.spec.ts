import { type SessionEvent, sessionEventSchema } from '@rogo/api-schemas';
import { siteConversationEventSchema } from '@rogo/site-api';
import { describe, expect, it } from 'vitest';

import {
  SITE_EVENT_KINDS,
  SITE_NOT_ANSWERED,
  siteEventsOf,
  siteStateOf,
  withoutCodeBlocks,
} from '../../../src/agent-execution/core/assist/site-filter.js';

const byText = (a: string, b: string) => a.localeCompare(b);
const TICKET = 'conv-1';
const AT = '2026-12-15T10:00:00.000Z';

let seq = 0;

function stored(event: Record<string, unknown>): SessionEvent {
  seq += 1;
  return sessionEventSchema.parse({
    id: `ev-${seq}`,
    seq,
    ticketId: TICKET,
    turnId: 'turn-1',
    ts: AT,
    ...event,
  });
}

const owner = (event: Record<string, unknown>) => stored({ actor: 'owner', ...event });
const agent = (event: Record<string, unknown>) => stored({ actor: 'agent', ...event });
const system = (event: Record<string, unknown>) => stored({ actor: 'system', ...event });

function card(tool: string, args: Record<string, unknown>, over: Record<string, unknown> = {}) {
  return agent({
    kind: 'approval.requested',
    refId: 'req-1',
    requestId: 'req-1',
    toolset: 'product',
    tool,
    toolSays: `product.${tool} {"internal":true}`,
    args,
    reason: 'You asked for it.',
    policy: 'needs approval: work.edit',
    ...over,
  });
}

function sent(events: SessionEvent[]) {
  const out = siteEventsOf(events);
  for (const event of out) siteConversationEventSchema.parse(event);
  return out;
}

describe('the site conversation filter', () => {
  it("sends the person's message with the browser's id and nothing else of the row", () => {
    const out = sent([
      owner({
        kind: 'owner.text',
        text: 'Add an export button',
        clientId: 'c-1',
        by: 'site:site-1:person-1',
        attachmentIds: ['file-9'],
        comments: 'internal',
      }),
    ]);
    expect(out).toEqual([
      {
        type: 'message',
        seq,
        at: AT,
        id: `ev-${seq}`,
        text: 'Add an export button',
        clientId: 'c-1',
      },
    ]);
  });

  it("sends the agent's finished answer as text with code blocks removed", () => {
    const out = sent([
      agent({
        kind: 'agent.text',
        refId: 'msg-1',
        state: 'done',
        text: 'It works like this:\n\n```ts\nconst secret = read("src/auth/session.ts");\n```\n\nThat is all.',
      }),
    ]);
    expect(out).toEqual([
      {
        type: 'answer',
        seq,
        at: AT,
        id: 'msg-1',
        text: 'It works like this:\n\nThat is all.',
      },
    ]);
  });

  it('sends nothing for an answer still streaming, or one that was only code', () => {
    expect(
      sent([
        agent({ kind: 'agent.text', refId: 'msg-1', state: 'streaming', text: 'It wor' }),
        agent({ kind: 'agent.text', refId: 'msg-2', state: 'done', text: '```\nls -la\n```' }),
      ]),
    ).toEqual([]);
  });

  it('sends an image the conversation made as its file and label, and no other purpose event', () => {
    const fileId = '3f1c2f0e-6a57-4b0c-9a57-0a1d6f6f9c11';
    const out = sent([
      agent({
        kind: 'purpose.event',
        purpose: 'assist',
        name: 'site.image',
        payload: { fileId, label: 'Orders page', path: 'docs/screens/orders.png' },
      }),
      agent({ kind: 'purpose.event', purpose: 'assist', name: 'other', payload: { fileId } }),
      agent({
        kind: 'purpose.event',
        purpose: 'cr_intake',
        name: 'site.image',
        payload: { fileId, label: 'x' },
      }),
      agent({
        kind: 'purpose.event',
        purpose: 'assist',
        name: 'site.image',
        payload: { label: 'x' },
      }),
    ]);
    expect(out).toEqual([
      {
        type: 'image',
        seq: seq - 3,
        at: AT,
        id: `ev-${seq - 3}`,
        fileId,
        label: 'Orders page',
      },
    ]);
    expect(JSON.stringify(out)).not.toContain('orders.png');
  });

  it('sends an activity chart as an answer with only the chart’s own fields', () => {
    const activity = {
      title: 'This week',
      since: '2026-12-14T00:00:00+01:00',
      until: '2026-12-18T00:00:00+01:00',
      rows: [
        {
          person: 'Rogo',
          at: '2026-12-15T09:30:00.000Z',
          what: 'Refund twice',
          size: 'M',
          request: '12',
          requestedBy: 'Cleo',
        },
        { person: 'Ana', at: '2026-12-16T10:00:00.000Z', what: 'Fix typo', size: 'S' },
      ],
      totals: [
        { person: 'Ana', changes: 1, S: 1, M: 0, L: 0 },
        { person: 'Rogo', changes: 1, S: 0, M: 1, L: 0 },
      ],
      cut: 0,
    };
    const out = sent([
      agent({
        kind: 'purpose.event',
        purpose: 'assist',
        name: 'site.activity',
        payload: {
          ...activity,
          repository: 'billing-api',
          rows: activity.rows.map((row) => ({ ...row, sha: 'abc123' })),
        },
      }),
      agent({
        kind: 'purpose.event',
        purpose: 'assist',
        name: 'site.activity',
        payload: { ...activity, rows: [{ ...activity.rows[0], size: 'XL' }] },
      }),
    ]);
    expect(out).toEqual([
      { type: 'answer', seq: seq - 1, at: AT, id: `ev-${seq - 1}`, text: 'This week', activity },
    ]);
    expect(JSON.stringify(out)).not.toMatch(/billing-api|abc123/);
  });

  it('sends a diagram as an answer titled by it, and drops one that does not parse', () => {
    const diagram = {
      title: 'How a request moves',
      kind: 'flowchart',
      source: 'flowchart LR\n  A --> B',
    };
    const out = sent([
      agent({
        kind: 'purpose.event',
        purpose: 'assist',
        name: 'site.diagram',
        payload: { ...diagram, repository: 'billing-api' },
      }),
      agent({
        kind: 'purpose.event',
        purpose: 'assist',
        name: 'site.diagram',
        payload: { ...diagram, kind: 'pie' },
      }),
    ]);
    expect(out).toEqual([
      {
        type: 'answer',
        seq: seq - 1,
        at: AT,
        id: `ev-${seq - 1}`,
        text: 'How a request moves',
        diagram,
      },
    ]);
    expect(JSON.stringify(out)).not.toContain('billing-api');
  });

  it('sends a question as its text and choices, built from the free record', () => {
    const out = sent([
      agent({
        kind: 'agent.questions',
        refId: 'batch-1',
        status: 'asked',
        questions: [
          {
            id: 'q1',
            question: 'Which page?',
            header: 'Page',
            options: [
              { id: 'o1', label: 'Orders', description: 'apps/web/orders/page.tsx' },
              { id: 'o2', label: 'Invoices' },
            ],
            sourceFile: 'apps/web/orders/page.tsx',
          },
        ],
      }),
    ]);
    expect(out).toEqual([
      {
        type: 'question',
        seq,
        at: AT,
        id: 'batch-1',
        questions: [
          {
            id: 'q1',
            text: 'Which page?',
            choices: [
              { id: 'o1', label: 'Orders' },
              { id: 'o2', label: 'Invoices' },
            ],
          },
        ],
      },
    ]);
  });

  it('sends nothing for a question batch re-emitted with a later status', () => {
    expect(
      sent([
        agent({
          kind: 'agent.questions',
          refId: 'batch-1',
          status: 'answered',
          questions: [{ id: 'q1', question: 'Which page?' }],
        }),
      ]),
    ).toEqual([]);
  });

  it("sends the person's answers to a question", () => {
    const out = sent([
      owner({
        kind: 'owner.answer',
        questionBatchId: 'batch-1',
        answers: [{ questionId: 'q1', optionId: 'o1' }],
        response: 'internal note',
        partial: false,
        by: 'site:site-1:person-1',
      }),
    ]);
    expect(out).toEqual([
      {
        type: 'question.answered',
        seq,
        at: AT,
        id: 'batch-1',
        answers: [{ questionId: 'q1', choiceId: 'o1' }],
        complete: true,
      },
    ]);
  });

  it('sends a proposal in product words, without the tool, its arguments or the policy', () => {
    const out = sent([
      card(
        'area_create',
        { title: 'Billing', productId: 'prod-1', parentId: 'area-9', functionalAreaId: 'fa-1' },
        { preview: { before: 'No area', after: 'Billing' } },
      ),
    ]);
    expect(out).toEqual([
      {
        type: 'proposal',
        seq,
        at: AT,
        id: 'req-1',
        summary: 'Add the area “Billing”',
        reason: 'You asked for it.',
        before: 'No area',
        after: 'Billing',
      },
    ]);
    const text = JSON.stringify(out);
    for (const hidden of ['area_create', 'product.', 'prod-1', 'fa-1', 'needs approval']) {
      expect(text).not.toContain(hidden);
    }
  });

  it('names a created request by its kind and title', () => {
    const out = sent([
      card('product_work_create', { draft: { kind: 'bug', title: 'Export fails' } }),
    ]);
    expect(out[0]).toMatchObject({ type: 'proposal', summary: 'Create the bug “Export fails”' });
  });

  it('sends nothing for a card of a tool off the site list', () => {
    expect(sent([card('cancel_cr', { changeRequestId: 'cr-1' }, { toolset: 'rogo-cr' })])).toEqual(
      [],
    );
  });

  it.each([
    ['approved', 'accepted'],
    ['rejected', 'dismissed'],
    ['withdrawn', 'dismissed'],
    ['expired', 'expired'],
    ['failed', 'failed'],
  ])('sends a card decided %s as %s, without who decided or what the tool said', (status, outcome) => {
    const out = sent([
      system({
        kind: 'approval.decided',
        refId: 'req-1',
        status,
        decidedBy: 'site:site-1:person-1',
        resultCode: 'done',
        says: 'area_create ran on functional area fa-1',
      }),
    ]);
    expect(out).toEqual([{ type: 'proposal.decided', seq, at: AT, id: 'req-1', outcome }]);
  });

  it('does not offer Undo when the inverse is outside the site tools', () => {
    expect(
      sent([
        system({
          kind: 'act.completed',
          refId: 'approved:req-1',
          toolset: 'product',
          tool: 'idea_capture',
          summary: 'Saved an idea',
          undo: { tool: 'idea_delete', args: { ideaId: 'item-1' } },
        }),
      ]),
    ).toEqual([]);
  });

  it('says an accepted proposal can be undone, and later that it was', () => {
    const out = sent([
      system({
        kind: 'act.completed',
        refId: 'approved:req-1',
        toolset: 'product',
        tool: 'area_create',
        summary: 'Created area area-77',
        undo: { tool: 'area_archive', args: { areaId: 'area-77' } },
      }),
      system({
        kind: 'act.completed',
        refId: 'undo:approved:req-1',
        toolset: 'product',
        tool: 'area_archive',
        summary: 'Archived area area-77',
        undoOf: 'approved:req-1',
      }),
    ]);
    expect(out).toEqual([
      { type: 'proposal.undoable', seq: seq - 1, at: AT, id: 'req-1' },
      { type: 'proposal.decided', seq, at: AT, id: 'req-1', outcome: 'undone' },
    ]);
  });

  it('sends nothing for an act that was not an accepted proposal', () => {
    expect(
      sent([
        system({
          kind: 'act.completed',
          refId: 'call-1',
          toolset: 'product',
          tool: 'area_create',
          summary: 'Created area area-77',
          undo: { tool: 'area_archive', args: { areaId: 'area-77' } },
        }),
      ]),
    ).toEqual([]);
  });

  it('sends the live state as one of four words, each change once', () => {
    const out = sent([
      system({ kind: 'session.status', status: 'started', providerSessionId: 'sess-abc' }),
      system({ kind: 'session.status', status: 'thinking' }),
      agent({
        kind: 'tool.started',
        refId: 'tool-1',
        toolName: 'Read',
        category: 'read',
        label: 'read src/auth/session.ts',
      }),
      agent({
        kind: 'tool.started',
        refId: 'tool-2',
        toolName: 'Grep',
        category: 'search',
        label: 'grep secret',
      }),
      system({
        kind: 'session.status',
        status: 'waiting_owner',
        waitingOn: [{ kind: 'question', refId: 'batch-1' }],
        reason: 'harness asked',
      }),
    ]);
    expect(out.map((event) => (event.type === 'state' ? event.state : event.type))).toEqual([
      'thinking',
      'working',
      'waiting_for_you',
    ]);
    const text = JSON.stringify(out);
    for (const hidden of ['sess-abc', 'Read', 'session.ts', 'harness asked', 'batch-1']) {
      expect(text).not.toContain(hidden);
    }
  });

  it('says a turn the agent could not take, without its reason, each time it fails', () => {
    const out = sent([
      system({ kind: 'session.status', status: 'reopening' }),
      system({
        kind: 'session.status',
        status: 'error',
        reason: 'authMode="subscription" requires CLAUDE_CODE_OAUTH_TOKEN',
      }),
      system({ kind: 'session.status', status: 'error', reason: 'busy elsewhere, try again' }),
    ]);
    expect(
      out.map((event) =>
        event.type === 'state'
          ? event.state
          : event.type === 'answer' && event.notAnswered && event.text,
      ),
    ).toEqual(['thinking', SITE_NOT_ANSWERED, 'waiting_for_you', SITE_NOT_ANSWERED]);
    const text = JSON.stringify(out);
    for (const hidden of ['CLAUDE_CODE_OAUTH_TOKEN', 'subscription', 'busy elsewhere']) {
      expect(text).not.toContain(hidden);
    }
  });

  it('reads the state of a conversation: ended once closed, else its last state', () => {
    const events = [
      system({ kind: 'session.status', status: 'thinking' }),
      system({ kind: 'session.status', status: 'idle' }),
    ];
    expect(siteStateOf(events, false)).toBe('waiting_for_you');
    expect(siteStateOf(events.slice(0, 1), false)).toBe('thinking');
    expect(siteStateOf([], false)).toBe('waiting_for_you');
    expect(siteStateOf(events.slice(0, 1), true)).toBe('ended');
  });

  it('sends nothing for every stored kind that is not on the list', () => {
    const others: SessionEvent[] = [
      agent({
        kind: 'tool.ended',
        refId: 'tool-1',
        outcome: 'ok',
        durationMs: 12,
        summary: 'read 40 lines of src/auth/session.ts',
      }),
      agent({ kind: 'tool.run.summary', summary: 'read 3 files', toolRefIds: ['tool-1'] }),
      agent({
        kind: 'permission.requested',
        refId: 'perm-1',
        toolName: 'Bash',
        input: { command: 'cat .env' },
        status: 'pending',
      }),
      agent({ kind: 'permission.decided', refId: 'perm-1', decision: 'deny' }),
      system({ kind: 'system.note', text: 'model claude-opus, cost $0.40', level: 'info' }),
      system({
        kind: 'usage.tick',
        scope: 'turn',
        inputTokens: 10,
        outputTokens: 20,
        costUsd: 0.4,
      }),
    ].filter((event) => !SITE_EVENT_KINDS.includes(event.kind));
    expect(others.length).toBeGreaterThan(0);
    expect(sent(others)).toEqual([]);
  });

  it('sends nothing for a transient event', () => {
    const event = { ...owner({ kind: 'owner.text', text: 'hello' }), seq: 0 };
    expect(siteEventsOf([event])).toEqual([]);
  });

  it('keeps the allow-list to the eleven kinds the design names', () => {
    expect([...SITE_EVENT_KINDS].toSorted(byText)).toEqual(
      [
        'act.completed',
        'agent.questions',
        'agent.text',
        'approval.decided',
        'approval.requested',
        'owner.answer',
        'owner.text',
        'purpose.event',
        'session.status',
        'system.note',
        'tool.started',
      ].toSorted(byText),
    );
  });
});

describe('withoutCodeBlocks', () => {
  it('removes fenced blocks, closed or left open, and keeps the words around them', () => {
    expect(withoutCodeBlocks('One.\n\n```js\nx()\n```\n\nTwo.\n\n~~~\ny\n~~~\n\nThree.')).toBe(
      'One.\n\nTwo.\n\nThree.',
    );
    expect(withoutCodeBlocks('Start.\n\n```\nnever closed')).toBe('Start.');
    expect(withoutCodeBlocks('Plain `inline` words.')).toBe('Plain `inline` words.');
  });
});

it('shows the order of proposed parts without exposing their project ids', () => {
  const result = sent([
    card('product_work_create', {
      draft: { kind: 'request', title: 'Export' },
      parts: [
        { projectId: 'private-api', title: 'Collect', after: [] },
        { projectId: 'private-web', title: 'Display', after: ['private-api'] },
      ],
    }),
  ]);
  expect(result[0]).toMatchObject({
    summary: 'Create the request “Export” · “Collect” · “Display” waits for “Collect”',
  });
  expect(JSON.stringify(result)).not.toContain('private-');
});
