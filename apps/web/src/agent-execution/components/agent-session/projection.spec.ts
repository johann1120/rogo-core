// The pure fold from session log → timeline. This is where the CR-2 bug is
// pinned: both actors in one ordered list, and stateful things merging by
// refId instead of stacking rows.

import type { SessionEvent } from '@rogo/api-schemas';
import { afterEach, describe, expect, it } from 'vitest';

import { registerPurposeEvent } from '../conversation/purposeEvents';
import { filterForLevel, projectSession, type TimelineItem } from './projection';

let seq = 0;

// Stamp a body into the wire shape the socket delivers. `transient: true`
// bodies get seq 0, matching what the bridge emits.
function ev(body: Record<string, unknown>): SessionEvent {
  const transient = body['transient'] === true;
  if (!transient) seq += 1;
  return {
    id: `evt-${String(seq)}-${String(body['kind'])}`,
    seq: transient ? 0 : seq,
    ticketId: 'ticket-1',
    turnId: (body['turnId'] as string | undefined) ?? 't1',
    ts: '2026-08-26T10:00:00.000Z',
    ...body,
  } as SessionEvent;
}

function fresh(): void {
  seq = 0;
}

const OWNER = { actor: 'owner' } as const;
const AGENT = { actor: 'agent' } as const;
const SYSTEM = { actor: 'system' } as const;

function kinds(items: readonly TimelineItem[]): string[] {
  return items.map((item) => item.kind);
}

// The held rule's transcript pieces (02 U1).
const heldBatch = (status = 'asked') =>
  ev({
    ...AGENT,
    kind: 'agent.questions',
    refId: 'b1',
    status,
    questions: [
      { id: 'q1', question: 'Which?' },
      { id: 'q2', question: 'When?' },
    ],
  });
const heldText = (text: string) =>
  ev({
    ...OWNER,
    kind: 'owner.text',
    text,
    clientId: `l-${text}`,
    held: { reason: 'questions', batchRefId: 'b1' },
  });
const heldAnswer = (questionId: string) =>
  ev({
    ...OWNER,
    kind: 'owner.answer',
    questionBatchId: 'b1',
    answers: [{ questionId, text: 'x' }],
    partial: questionId === 'q1',
  });
const heldOf = (items: readonly TimelineItem[]) =>
  items.flatMap((item) => (item.kind === 'owner.text' ? [item.held ?? null] : []));

// An act's card (11-rogo-toolsets A1): one item per request, its outcome merged in by refId.
const approvalAsked = (refId = 'req-1') =>
  ev({
    kind: 'approval.requested',
    ...AGENT,
    refId,
    requestId: refId,
    toolset: 'rogo-cr',
    tool: 'cancel_cr',
    toolSays: 'Cancel change request CR-7.',
    args: { changeRequestId: 'cr-7', reason: 'the person asked' },
    reason: 'the person asked',
    policy: 'Asks first: cancelling is never done alone.',
  });

// A version the agent drafted, not yet submitted.
const drafted = (version: number) =>
  ev({
    kind: 'deliverable.drafted',
    ...AGENT,
    refId: 'proposal',
    deliverableType: 'cr_intake_proposal',
    version,
    changed: version === 1 ? [] : ['C1.requirements'],
  });

describe('projectSession', () => {
  it('is empty for no events', () => {
    fresh();
    const p = projectSession([]);
    expect(p.items).toEqual([]);
    expect(p.status).toBe('unknown');
    expect(p.lastSeq).toBe(0);
  });

  it('puts BOTH actors in one ordered list', () => {
    fresh();
    const p = projectSession([
      ev({ kind: 'owner.text', ...OWNER, text: 'add a license file' }),
      ev({ kind: 'agent.text', ...AGENT, refId: 'a1', text: 'On it.', state: 'done' }),
      ev({ kind: 'owner.text', ...OWNER, text: 'MIT please' }),
    ]);
    expect(kinds(p.items)).toEqual(['owner.text', 'agent.text', 'owner.text']);
    const first = p.items[0];
    if (first?.kind !== 'owner.text') throw new Error('expected an owner row');
    expect(first.text).toBe('add a license file');
  });

  it('folds deltas into the message they build, by refId — one row, not many', () => {
    fresh();
    const p = projectSession([
      ev({ kind: 'agent.text.delta', ...AGENT, refId: 'a1', delta: 'Hel', transient: true }),
      ev({ kind: 'agent.text.delta', ...AGENT, refId: 'a1', delta: 'lo', transient: true }),
      ev({ kind: 'agent.text', ...AGENT, refId: 'a1', text: 'Hello there', state: 'done' }),
    ]);
    expect(p.items).toHaveLength(1);
    const message = p.items[0];
    if (message?.kind !== 'agent.text') throw new Error('expected the message');
    // The final event's text is authoritative — the deltas were a preview.
    expect(message.text).toBe('Hello there');
    expect(message.streaming).toBe(false);
  });

  it('shows streaming text before the final event lands', () => {
    fresh();
    const p = projectSession([
      ev({ kind: 'agent.text.delta', ...AGENT, refId: 'a1', delta: 'Rea', transient: true }),
      ev({ kind: 'agent.text.delta', ...AGENT, refId: 'a1', delta: 'ding', transient: true }),
    ]);
    const message = p.items[0];
    if (message?.kind !== 'agent.text') throw new Error('expected the message');
    expect(message.text).toBe('Reading');
    expect(message.streaming).toBe(true);
  });

  it('keeps ONE question card and updates its status in place', () => {
    fresh();
    const questions = [{ id: 'q1', question: 'Which one?' }];
    const p = projectSession([
      ev({ kind: 'agent.questions', ...AGENT, refId: 'b1', questions, status: 'asked' }),
      ev({ kind: 'agent.questions', ...AGENT, refId: 'b1', questions, status: 'answered' }),
    ]);
    expect(p.items).toHaveLength(1);
    const card = p.items[0];
    if (card?.kind !== 'questions') throw new Error('expected the card');
    expect(card.status).toBe('answered');
  });

  it('writes an answer as an owner row quoting the option LABEL', () => {
    fresh();
    const p = projectSession([
      ev({
        kind: 'agent.questions',
        ...AGENT,
        refId: 'b1',
        status: 'asked',
        questions: [
          {
            id: 'q1',
            question: 'Who gets the backfill?',
            options: [
              { id: 'a', label: 'Only new accounts' },
              { id: 'b', label: 'Backfill everyone' },
            ],
          },
        ],
      }),
      ev({
        kind: 'owner.answer',
        ...OWNER,
        questionBatchId: 'b1',
        answers: [{ questionId: 'q1', optionId: 'b' }],
        partial: false,
      }),
    ]);
    expect(kinds(p.items)).toEqual(['questions', 'owner.answer']);
    const answer = p.items[1];
    if (answer?.kind !== 'owner.answer') throw new Error('expected the answer row');
    // Months later this has to read as an answer, not as an option id.
    expect(answer.lines).toEqual(['Backfill everyone']);
    // And by question, so a folded question set shows each one's own answer.
    expect(answer.answers).toEqual([{ questionId: 'q1', optionId: 'b' }]);
    // The card stays above it, marked answered.
    const card = p.items[0];
    if (card?.kind !== 'questions') throw new Error('expected the card');
    expect(card.answered).toEqual(['q1']);
  });

  it('carries free-text answers through verbatim', () => {
    fresh();
    const p = projectSession([
      ev({
        kind: 'agent.questions',
        ...AGENT,
        refId: 'b1',
        status: 'asked',
        questions: [{ id: 'q1', question: 'Which one?' }],
      }),
      ev({
        kind: 'owner.answer',
        ...OWNER,
        questionBatchId: 'b1',
        answers: [{ questionId: 'q1', text: 'neither — use Apache 2' }],
        partial: false,
      }),
    ]);
    const answer = p.items[1];
    if (answer?.kind !== 'owner.answer') throw new Error('expected the answer row');
    expect(answer.lines).toEqual(['neither — use Apache 2']);
    expect(answer.answers).toEqual([{ questionId: 'q1', text: 'neither — use Apache 2' }]);
  });

  it('renders each tool call as its own row, where it happened', () => {
    fresh();
    const p = projectSession([
      ev({
        kind: 'tool.started',
        ...AGENT,
        refId: 't1',
        toolName: 'Read',
        category: 'read',
        label: 'Read a.ts',
        input: { file_path: 'a.ts' },
      }),
      ev({
        kind: 'tool.ended',
        ...AGENT,
        refId: 't1',
        outcome: 'ok',
        summary: 'ok',
        durationMs: 12,
      }),
      ev({ kind: 'agent.text', ...AGENT, refId: 'a1', text: 'found it', state: 'done' }),
      ev({
        kind: 'tool.started',
        ...AGENT,
        refId: 't2',
        toolName: 'Grep',
        category: 'search',
        label: 'Grep auth',
      }),
    ]);
    // In order, interleaved with the prose — not collapsed into one block.
    expect(kinds(p.items)).toEqual(['tool', 'agent.text', 'tool']);
    const first = p.items[0];
    if (first?.kind !== 'tool') throw new Error('expected a tool row');
    expect(first.state).toBe('ok');
    expect(first.output).toBe('ok');
    expect(first.durationMs).toBe(12);
    // What it was called with, so the call can be checked and not just named.
    expect(first.input).toEqual({ file_path: 'a.ts' });
    const second = p.items[2];
    if (second?.kind !== 'tool') throw new Error('expected the second tool row');
    expect(second.state).toBe('running');
  });

  it('tracks a live elapsed counter from the transient progress event', () => {
    fresh();
    const p = projectSession([
      ev({
        kind: 'tool.started',
        ...AGENT,
        refId: 't1',
        toolName: 'Bash',
        category: 'exec',
        label: 'Bash pnpm test',
      }),
      ev({ kind: 'tool.progress', ...AGENT, refId: 't1', elapsedMs: 4000, transient: true }),
    ]);
    const tool = p.items[0];
    if (tool?.kind !== 'tool') throw new Error('expected a tool row');
    expect(tool.elapsedMs).toBe(4000);
    // A transient event never advances the cursor a reconnect would send.
    expect(p.lastSeq).toBe(1);
  });

  it('merges a permission request and its decision into one card', () => {
    fresh();
    const p = projectSession([
      ev({
        kind: 'permission.requested',
        ...AGENT,
        refId: 'p1',
        toolName: 'Bash',
        input: { command: 'rm -rf /' },
        status: 'pending',
      }),
      ev({
        kind: 'permission.decided',
        ...AGENT,
        refId: 'p1',
        decision: 'deny',
        message: 'too dangerous',
      }),
    ]);
    expect(p.items).toHaveLength(1);
    const card = p.items[0];
    if (card?.kind !== 'permission') throw new Error('expected the permission card');
    expect(card.decision).toBe('deny');
    expect(card.message).toBe('too dangerous');
  });

  it('folds an act’s request and its decision into one card, waiting on it meanwhile', () => {
    fresh();
    const waiting = projectSession([
      approvalAsked(),
      ev({
        kind: 'session.status',
        ...SYSTEM,
        status: 'waiting_owner',
        waitingOn: [{ kind: 'approval', refId: 'req-1' }],
      }),
    ]);
    expect(kinds(waiting.items)).toEqual(['approval']);
    expect(waiting.waitingOn).toEqual([{ kind: 'approval', refId: 'req-1' }]);
    const card = waiting.items[0];
    if (card?.kind !== 'approval') throw new Error('expected the approval card');
    expect(card).toMatchObject({
      requestId: 'req-1',
      toolset: 'rogo-cr',
      tool: 'cancel_cr',
      toolSays: 'Cancel change request CR-7.',
      policy: 'Asks first: cancelling is never done alone.',
      decided: null,
    });

    fresh();
    const decided = projectSession([
      approvalAsked(),
      // A repeat of the same pending request is the same card, never a second.
      approvalAsked(),
      ev({
        kind: 'approval.decided',
        ...SYSTEM,
        refId: 'req-1',
        status: 'approved',
        decidedBy: 'auth0|ada',
        resultCode: 'done',
        says: 'Done: Cancel change request CR-7.',
      }),
    ]);
    expect(kinds(decided.items)).toEqual(['approval']);
    const done = decided.items[0];
    if (done?.kind !== 'approval') throw new Error('expected the approval card');
    expect(done.decided).toEqual({
      status: 'approved',
      decidedBy: 'auth0|ada',
      resultCode: 'done',
      says: 'Done: Cancel change request CR-7.',
    });
  });

  it('a decision whose card is outside the window is one quiet row', () => {
    fresh();
    const p = projectSession([
      ev({
        kind: 'approval.decided',
        ...SYSTEM,
        refId: 'req-old',
        status: 'expired',
        decidedBy: null,
      }),
    ]);
    expect(p.items).toHaveLength(1);
    expect(p.items[0]).toMatchObject({
      kind: 'system',
      text: 'A request the assistant made was left to expire',
      tone: 'warning',
    });
  });

  it("renders the owner's edits as system rows in their own voice", () => {
    fresh();
    const p = projectSession([
      ev({ kind: 'owner.document.revised', ...OWNER, documentId: 'request', revision: 3 }),
      ev({
        kind: 'attachment.added',
        ...OWNER,
        attachmentId: 'a1',
        name: 'screenshot.png',
        mediaType: 'image/png',
        size: 100,
        status: 'ready',
      }),
      ev({
        kind: 'session.meta.changed',
        ...OWNER,
        areas: { added: ['auth'], removed: [] },
      }),
      ev({ kind: 'owner.confirm', ...OWNER, action: 'amend' }),
    ]);
    expect(p.items.map((item) => (item.kind === 'system' ? item.text : item.kind))).toEqual([
      'You revised the request (v3)',
      'You attached screenshot.png',
      'You changed areas: +auth',
      'You asked for changes',
    ]);
  });

  // 02-base-conversation A5: an unregistered purpose event and a record change outside a session
  // render nothing — never the owner-edit fallback's blank row (U2: registered ones fold, below).
  it('renders nothing for an unregistered purpose event or a conversation change', () => {
    fresh();
    const { items } = projectSession([
      ev({ ...AGENT, kind: 'agent.text', refId: 'a1', text: 'Hi.' }),
      ev({
        ...AGENT,
        kind: 'purpose.event',
        purpose: 'cr_intake',
        name: 'draft',
        payload: { v: 1 },
      }),
      ev({ ...SYSTEM, kind: 'conversation.changed', conversationId: 'i-1', transient: true }),
    ]);
    expect(kinds(items)).toEqual(['agent.text']);
  });

  // U2: a registered purpose event folds into one row per refId; an unregistered one, and a kind
  // this web does not know, still render nothing (the owner-edit fallback no longer catches them).
  describe('purpose events through the registry (02 U2)', () => {
    const undo: (() => void)[] = [];
    afterEach(() => {
      for (const fn of undo.splice(0)) fn();
    });

    it('folds a registered event into one row per refId, in order', () => {
      fresh();
      undo.push(
        registerPurposeEvent<{ count: number; last: string }>('cr_intake', 'draft', {
          fold: (payload, prior) => ({
            count: (prior?.count ?? 0) + 1,
            last: (payload as { v: string }).v,
          }),
          render: (value) => value.last,
        }),
      );
      const { items } = projectSession([
        ev({
          ...AGENT,
          kind: 'purpose.event',
          purpose: 'cr_intake',
          name: 'draft',
          refId: 'd1',
          payload: { v: 'one' },
        }),
        ev({ ...AGENT, kind: 'agent.text', refId: 'a1', text: 'Hi.', state: 'done' }),
        ev({
          ...AGENT,
          kind: 'purpose.event',
          purpose: 'cr_intake',
          name: 'draft',
          refId: 'd1',
          payload: { v: 'two' },
        }),
        ev({
          ...AGENT,
          kind: 'purpose.event',
          purpose: 'cr_intake',
          name: 'draft',
          refId: 'd2',
          payload: { v: 'other' },
        }),
        ev({ ...AGENT, kind: 'purpose.event', purpose: 'cr_intake', name: 'unknown', payload: {} }),
      ]);
      expect(kinds(items)).toEqual(['purpose', 'agent.text', 'purpose']);
      const [first, , second] = items;
      expect(first).toMatchObject({
        kind: 'purpose',
        purpose: 'cr_intake',
        name: 'draft',
        refId: 'd1',
        value: { count: 2, last: 'two' },
      });
      expect(second).toMatchObject({ refId: 'd2', value: { count: 1, last: 'other' } });
    });

    it('a fold that answers null adds no row', () => {
      fresh();
      undo.push(
        registerPurposeEvent('target_chat', 'noise', { fold: () => null, render: () => 'x' }),
      );
      const { items } = projectSession([
        ev({ ...AGENT, kind: 'purpose.event', purpose: 'target_chat', name: 'noise', payload: 1 }),
      ]);
      expect(items).toEqual([]);
    });

    it('a kind this web does not know renders nothing', () => {
      fresh();
      const { items } = projectSession([
        ev({ ...OWNER, kind: 'owner.from.the.future', text: 'x' }),
        ev({ ...AGENT, kind: 'agent.text', refId: 'a1', text: 'Hi.', state: 'done' }),
      ]);
      expect(kinds(items)).toEqual(['agent.text']);
    });
  });

  // The held rule (02, U1): a message typed while a batch is open shows as held until that batch
  // closes — answered, skipped (every question answered `Skipped: …`) or dismissed.
  describe('held messages', () => {
    it('is held while the batch is open, partial answers included', () => {
      fresh();
      const { items } = projectSession([heldBatch(), heldText('also this'), heldAnswer('q1')]);
      expect(heldOf(items)).toEqual([{ batchRefId: 'b1' }]);
      const row = items.find((item) => item.kind === 'owner.text');
      expect(row).toMatchObject({ localId: 'l-also this' });
    });

    it('is a plain message once every question is answered', () => {
      fresh();
      const { items } = projectSession([
        heldBatch(),
        heldText('also this'),
        heldAnswer('q1'),
        heldAnswer('q2'),
      ]);
      expect(heldOf(items)).toEqual([null]);
    });

    it('is a plain message once the batch is dismissed', () => {
      fresh();
      const { items } = projectSession([
        heldBatch(),
        heldText('also this'),
        heldBatch('dismissed'),
      ]);
      expect(heldOf(items)).toEqual([null]);
    });

    it('with its batch out of the window there is nothing above to wait for', () => {
      fresh();
      const { items } = projectSession([heldText('also this')]);
      expect(heldOf(items)).toEqual([null]);
    });
  });

  it('keeps status, waitingOn and usage off the timeline', () => {
    fresh();
    const p = projectSession([
      ev({
        kind: 'session.status',
        ...SYSTEM,
        status: 'waiting_owner',
        waitingOn: [{ kind: 'question', refId: 'b1' }],
      }),
      ev({
        kind: 'usage.tick',
        ...SYSTEM,
        scope: 'session',
        inputTokens: 10,
        outputTokens: 5,
        costUsd: 0.41,
      }),
    ]);
    expect(p.items).toEqual([]);
    expect(p.status).toBe('waiting_owner');
    expect(p.waitingOn).toEqual([{ kind: 'question', refId: 'b1' }]);
    expect(p.usage).toEqual({ inputTokens: 10, outputTokens: 5, costUsd: 0.41 });
  });

  it('folds the base statuses: received and reopening are the latest status (02 S1)', () => {
    fresh();
    const received = projectSession([
      ev({ kind: 'owner.text', ...OWNER, text: 'hi' }),
      ev({ kind: 'session.status', ...SYSTEM, status: 'received' }),
    ]);
    expect(received.status).toBe('received');
    expect(received.paused).toBe(false);
    fresh();
    const reopening = projectSession([
      ev({ kind: 'session.status', ...SYSTEM, status: 'paused' }),
      ev({ kind: 'owner.text', ...OWNER, text: 'back again' }),
      ev({ kind: 'session.status', ...SYSTEM, status: 'reopening' }),
    ]);
    expect(reopening.status).toBe('reopening');
    expect(reopening.paused).toBe(false);
  });

  it('keeps waitingOn on received and reopening, so a base status never empties an open batch', () => {
    fresh();
    const waiting = [{ kind: 'question', refId: 'b1' }];
    const p = projectSession([
      ev({ kind: 'session.status', ...SYSTEM, status: 'waiting_owner', waitingOn: waiting }),
      ev({
        kind: 'owner.text',
        ...OWNER,
        text: 'held',
        held: { reason: 'questions', batchRefId: 'b1' },
      }),
      ev({ kind: 'session.status', ...SYSTEM, status: 'received' }),
    ]);
    expect(p.status).toBe('received');
    expect(p.waitingOn).toEqual(waiting);
    fresh();
    const reopened = projectSession([
      ev({ kind: 'session.status', ...SYSTEM, status: 'waiting_owner', waitingOn: waiting }),
      ev({ kind: 'session.status', ...SYSTEM, status: 'reopening' }),
    ]);
    expect(reopened.waitingOn).toEqual(waiting);
    // A harness status still says what it waits on: `idle` with none empties it.
    fresh();
    const idle = projectSession([
      ev({ kind: 'session.status', ...SYSTEM, status: 'waiting_owner', waitingOn: waiting }),
      ev({ kind: 'session.status', ...SYSTEM, status: 'received' }),
      ev({ kind: 'session.status', ...SYSTEM, status: 'idle' }),
    ]);
    expect(idle.waitingOn).toEqual([]);
  });

  it("a failed relay's error keeps its reason: no paused follows it (02 S1)", () => {
    fresh();
    const p = projectSession([
      ev({ kind: 'session.status', ...SYSTEM, status: 'started' }),
      ev({ kind: 'session.status', ...SYSTEM, status: 'error', reason: 'adapter crashed' }),
    ]);
    expect(p.status).toBe('error');
    expect(p.errorReason).toBe('adapter crashed');
    expect(p.paused).toBe(false);
  });

  it('usage replaces, never accumulates', () => {
    fresh();
    const p = projectSession([
      ev({ kind: 'usage.tick', ...SYSTEM, scope: 'session', inputTokens: 10, outputTokens: 5 }),
      ev({ kind: 'usage.tick', ...SYSTEM, scope: 'session', inputTokens: 40, outputTokens: 20 }),
    ]);
    expect(p.usage).toEqual({ inputTokens: 40, outputTokens: 20 });
  });

  it('reports the terminal states the composer branches on', () => {
    fresh();
    expect(projectSession([ev({ kind: 'session.status', ...SYSTEM, status: 'ended' })]).ended).toBe(
      true,
    );
    fresh();
    const errored = projectSession([
      ev({ kind: 'session.status', ...SYSTEM, status: 'error', reason: 'sdk crashed' }),
    ]);
    expect(errored.errorReason).toBe('sdk crashed');
    fresh();
    expect(
      projectSession([ev({ kind: 'session.status', ...SYSTEM, status: 'paused' })]).paused,
    ).toBe(true);
  });

  it('collects decisions off the timeline, upserted by id', () => {
    fresh();
    const p = projectSession([
      ev({
        kind: 'decision.recorded',
        ...AGENT,
        refId: 'd1',
        total: 1,
        decision: {
          id: 'd1',
          decision: 'License',
          chosen: 'MIT',
          reason: 'default',
          source: 'default',
        },
      }),
      ev({
        kind: 'decision.recorded',
        ...AGENT,
        refId: 'd1',
        total: 1,
        decision: {
          id: 'd1',
          decision: 'License',
          chosen: 'Apache 2',
          reason: 'owner said',
          source: 'owner',
        },
      }),
    ]);
    expect(p.items).toEqual([]);
    expect(p.decisions).toEqual([
      { id: 'd1', decision: 'License', chosen: 'Apache 2', reason: 'owner said', source: 'owner' },
    ]);
  });

  it('marks deliverable versions in the thread and lists them', () => {
    fresh();
    const p = projectSession([
      ev({
        kind: 'deliverable.submitted',
        ...AGENT,
        refId: 'a-v1',
        deliverableType: 'assessment',
        version: 1,
      }),
    ]);
    expect(kinds(p.items)).toEqual(['deliverable']);
    expect(p.deliverables).toEqual([{ type: 'assessment', version: 1 }]);
  });

  // A draft is not a submitted version, and must not fall to the empty owner-edit row an
  // unhandled kind gets.
  it('adds no row and no deliverable for a drafted version, and still advances the cursor', () => {
    fresh();
    const p = projectSession([drafted(1), drafted(2)]);
    expect(p.items).toEqual([]);
    expect(p.deliverables).toEqual([]);
    expect(p.lastSeq).toBe(2);
  });

  it('drops a malformed question rather than rendering half a card', () => {
    fresh();
    const p = projectSession([
      ev({
        kind: 'agent.questions',
        ...AGENT,
        refId: 'b1',
        status: 'asked',
        questions: [{ id: 'q1', question: 'Real one' }, { nonsense: true }],
      }),
    ]);
    const card = p.items[0];
    if (card?.kind !== 'questions') throw new Error('expected the card');
    expect(card.questions.map((q) => q.id)).toEqual(['q1']);
  });
});

describe('filterForLevel', () => {
  fresh();
  const items = projectSession([
    ev({ kind: 'owner.text', ...OWNER, text: 'go' }),
    ev({
      kind: 'tool.started',
      ...AGENT,
      refId: 't1',
      toolName: 'Read',
      category: 'read',
      label: 'Read a.ts',
    }),
    ev({ kind: 'agent.text', ...AGENT, refId: 'a1', text: 'done', state: 'done' }),
  ]).items;

  it('Focus hides the tool calls, keeping the conversation', () => {
    expect(kinds(filterForLevel(items, 'focus'))).toEqual(['owner.text', 'agent.text']);
  });

  it('Normal shows every tool call in place', () => {
    expect(kinds(filterForLevel(items, 'normal'))).toEqual(['owner.text', 'tool', 'agent.text']);
  });

  it('Verbose is the same list — the level expands the row, it does not add rows', () => {
    expect(kinds(filterForLevel(items, 'verbose'))).toEqual(kinds(filterForLevel(items, 'normal')));
  });
});

// ── A recorded log, folded whole (target-chat-and-attachments, Phase 0) ──────
//
// Characterization: one representative session log — the owner's words, a
// streamed answer, a tool call through its progress and end, an attachment, a
// note, and a target chat's proposal and its decision — and the exact
// timeline it folds to. Pinned at Phase 0 when the fold had no rule for the
// two `target.*` kinds (each fell to an empty system row); Phase 5.2 changed
// exactly those two rows, deliberately: the proposal is one `proposal` item
// and its decision merges into it, so the decision takes no row of its own.

describe('projectSession — a recorded log (characterization)', () => {
  it('folds every kind into its row; a decision merges into its proposal', () => {
    fresh();
    const p = projectSession([
      ev({ kind: 'owner.text', ...OWNER, text: 'the export times out', clientId: 'c1' }),
      ev({ kind: 'agent.text.delta', ...AGENT, refId: 'a1', delta: 'Look', transient: true }),
      ev({ kind: 'agent.text', ...AGENT, refId: 'a1', text: 'Looking at it.', state: 'done' }),
      ev({
        kind: 'tool.started',
        ...AGENT,
        refId: 'tool-1',
        toolName: 'Read',
        category: 'read',
        label: 'Read export.ts',
        input: { file_path: 'export.ts' },
      }),
      ev({ kind: 'tool.progress', ...AGENT, refId: 'tool-1', elapsedMs: 900, transient: true }),
      ev({
        kind: 'tool.ended',
        ...AGENT,
        refId: 'tool-1',
        outcome: 'ok',
        summary: '120 lines',
        durationMs: 950,
      }),
      ev({
        kind: 'attachment.added',
        ...OWNER,
        attachmentId: 'att-1',
        name: 'timeout.png',
        mediaType: 'image/png',
        size: 2048,
        status: 'ready',
      }),
      ev({ kind: 'system.note', ...SYSTEM, level: 'warn', text: 'Context is getting long.' }),
      ev({
        kind: 'target.proposal',
        ...AGENT,
        proposalId: 'prop-1',
        changes: { title: 'Export times out on large invoices' },
        rationale: 'The title names the symptom.',
      }),
      ev({
        kind: 'target.proposal.decided',
        ...OWNER,
        proposalId: 'prop-1',
        field: 'title',
        outcome: 'accepted',
      }),
      ev({ kind: 'agent.text', ...AGENT, refId: 'a2', text: 'Drafted the title.', state: 'done' }),
    ]);

    const TS = '2026-08-26T10:00:00.000Z';
    expect(p.items).toEqual([
      {
        kind: 'owner.text',
        id: 'evt-1-owner.text',
        seq: 1,
        turnId: 't1',
        ts: TS,
        text: 'the export times out',
        unconfirmed: false,
        // 02 U2: the echo key rides on the row, so a base conversation matches its optimistic row.
        localId: 'c1',
      },
      {
        kind: 'agent.text',
        id: 'evt-2-agent.text',
        seq: 2,
        turnId: 't1',
        ts: TS,
        refId: 'a1',
        text: 'Looking at it.',
        streaming: false,
      },
      {
        kind: 'tool',
        id: 'evt-3-tool.started',
        seq: 3,
        turnId: 't1',
        ts: TS,
        refId: 'tool-1',
        toolName: 'Read',
        category: 'read',
        label: 'Read export.ts',
        state: 'ok',
        input: { file_path: 'export.ts' },
        elapsedMs: 900,
        output: '120 lines',
        durationMs: 950,
      },
      {
        kind: 'system',
        id: 'evt-5-attachment.added',
        seq: 5,
        turnId: 't1',
        ts: TS,
        text: 'You attached timeout.png',
        tone: 'neutral',
      },
      {
        kind: 'system',
        id: 'evt-6-system.note',
        seq: 6,
        turnId: 't1',
        ts: TS,
        text: 'Context is getting long.',
        tone: 'warning',
      },
      {
        kind: 'proposal',
        id: 'evt-7-target.proposal',
        seq: 7,
        turnId: 't1',
        ts: TS,
        proposalId: 'prop-1',
        changes: { title: 'Export times out on large invoices' },
        rationale: 'The title names the symptom.',
        decisions: [{ field: 'title', outcome: 'accepted' }],
        status: 'decided',
      },
      {
        kind: 'agent.text',
        id: 'evt-9-agent.text',
        seq: 9,
        turnId: 't1',
        ts: TS,
        refId: 'a2',
        text: 'Drafted the title.',
        streaming: false,
      },
    ]);
    // Off the timeline, nothing moved: no status, no usage, no deliverable,
    // and the cursor is the last persisted seq.
    expect(p).toMatchObject({
      status: 'unknown',
      waitingOn: [],
      usage: null,
      decisions: [],
      deliverables: [],
      lastSeq: 9,
      ended: false,
      errorReason: null,
      terminalSeq: 0,
      paused: false,
      settledAssumptions: [],
    });
    // Focus drops only the tool row.
    expect(filterForLevel(p.items, 'focus').map((item) => item.id)).toEqual([
      'evt-1-owner.text',
      'evt-2-agent.text',
      'evt-5-attachment.added',
      'evt-6-system.note',
      'evt-7-target.proposal',
      'evt-9-agent.text',
    ]);
  });
});

// ── Target chat proposals (target-chat-and-attachments, 5.2) ────────────────

function proposalEvent(proposalId: string, changes: Record<string, unknown>): SessionEvent {
  return ev({ kind: 'target.proposal', ...AGENT, proposalId, changes, rationale: '' });
}

function decidedEvent(
  proposalId: string,
  field: string,
  outcome: 'accepted' | 'dismissed',
): SessionEvent {
  return ev({ kind: 'target.proposal.decided', ...OWNER, proposalId, field, outcome });
}

describe('projectSession — proposals', () => {
  it('is one pending item until every field has a decision', () => {
    fresh();
    const p = projectSession([
      proposalEvent('p1', { title: 'T', doneWhen: ['a', 'b'] }),
      decidedEvent('p1', 'title', 'dismissed'),
    ]);
    expect(kinds(p.items)).toEqual(['proposal']);
    expect(p.items[0]).toMatchObject({
      proposalId: 'p1',
      decisions: [{ field: 'title', outcome: 'dismissed' }],
      status: 'pending',
    });

    const done = projectSession([
      proposalEvent('p1', { title: 'T', doneWhen: ['a', 'b'] }),
      decidedEvent('p1', 'title', 'dismissed'),
      decidedEvent('p1', 'doneWhen', 'accepted'),
    ]);
    expect(done.items[0]).toMatchObject({ status: 'decided' });
  });

  it("a field decided again keeps the later decision, and proposals don't merge into each other", () => {
    fresh();
    const p = projectSession([
      proposalEvent('p1', { title: 'T' }),
      proposalEvent('p2', { title: 'U' }),
      decidedEvent('p1', 'title', 'dismissed'),
      decidedEvent('p1', 'title', 'accepted'),
    ]);
    expect(p.items.map((item) => item.kind === 'proposal' && item.decisions)).toEqual([
      [{ field: 'title', outcome: 'accepted' }],
      [],
    ]);
  });

  it('a decision on a proposal the window does not hold is one quiet row naming it', () => {
    fresh();
    const p = projectSession([decidedEvent('p-old', 'title', 'accepted')]);
    expect(p.items).toEqual([
      expect.objectContaining({
        kind: 'system',
        text: 'You accepted the proposed title',
        tone: 'neutral',
        proposalId: 'p-old',
      }),
    ]);
  });
});

it('replays action previews and a single Undo chain without re-enabling the original', () => {
  fresh();
  const original = ev({
    ...SYSTEM,
    kind: 'act.completed',
    refId: 'action',
    toolset: 'rogo-work',
    tool: 'edit',
    summary: 'Changed document',
    undo: { tool: 'edit', args: { body: 'old', baseVersion: 2 } },
    preview: { before: 'old', after: 'new' },
  });
  const undo = ev({
    ...SYSTEM,
    kind: 'act.completed',
    refId: 'inverse',
    toolset: 'rogo-work',
    tool: 'edit',
    summary: 'Undid document',
    undoOf: 'action',
    undo: { tool: 'edit', args: { body: 'new', baseVersion: 3 } },
  });
  const duplicate = { ...original, id: 'duplicate', seq: undo.seq + 1 };
  const result = projectSession([original, undo, duplicate]);
  expect(result.items.filter((item) => item.kind === 'act')).toHaveLength(2);
  expect(result.items.find((item) => item.kind === 'act' && item.refId === 'action')).toMatchObject(
    { undoneBy: 'inverse', preview: { before: 'old', after: 'new' } },
  );
  expect(
    result.items.find((item) => item.kind === 'act' && item.refId === 'inverse'),
  ).toMatchObject({ undoOf: 'action', undo: { args: { baseVersion: 3 } } });
});
