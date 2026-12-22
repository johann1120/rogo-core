// The signal watch and the agent signals over the in-memory outbox
// (_plans/change-request-agent-interface.md, 5.2, 5.3, 5.9): every row of the map, the events it
// reads, dedupe on the cause key, two source events of one cause written once, the terminal
// transitions, the relay's retry and its one-at-a-time lock, and the sweep's backstops.

import { randomUUID } from 'node:crypto';

import type {
  Attention,
  CrSignalType,
  FailureKind,
  InFlightChangeRequest,
  InFlightState,
} from '@rogo/api-schemas';
import { crSignalDataSchema } from '@rogo/api-schemas';
import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { newCrSignal } from '../../../../src/change-requests/core/agent-interface/cr-signal-rows.js';
import {
  AgentSignals,
  type AgentSignalsDeps,
  type CrEndingRow,
} from '../../../../src/change-requests/core/agent-interface/signals.js';
import {
  type SignalBefore,
  sourceOf,
  watchCause,
  watchEnding,
} from '../../../../src/change-requests/core/agent-interface/watch.js';
import type { WorkflowEvent } from '../../../../src/change-requests/core/domain/workflow.js';
import { InMemorySignalOutbox } from '../../../../src/platform/core/agent-signals/__fakes__/InMemorySignalOutbox.js';
import { EVERYONE } from '../../../_helpers/tool-call.js';

const CR_ID = '11111111-1111-4111-8111-111111111111';
const DRAFT_ID = '66666666-6666-4666-8666-666666666666';
const CUSTOMER = '77777777-7777-4777-8777-777777777777';
const TICKET_A = '22222222-2222-4222-8222-222222222222';
const TICKET_B = '33333333-3333-4333-8333-333333333333';
const ENDED_CR = '44444444-4444-4444-8444-444444444444';

function item(
  state: InFlightState,
  attention: Attention | null,
  over: Partial<InFlightChangeRequest> = {},
): InFlightChangeRequest {
  return {
    projection: { generation: 0, seq: 1, updatedAt: new Date(0).toISOString() },
    id: CR_ID,
    number: 12,
    displayNumber: 'CR-12',
    repositoryId: '55555555-5555-4555-8555-555555555555',
    title: 'Add the thing',
    status: state === 'queued' ? 'draft' : 'blocked',
    station: 'design',
    step: { activityType: 'solution_architect', label: 'Design' },
    state,
    attention,
    since: '2026-10-15T10:00:00.000Z',
    enteredAt: '2026-10-15T09:00:00.000Z',
    lastProgressAt: null,
    slow: null,
    stationSteps: [],
    history: [],
    holder: null,
    costUsd: null,
    done: null,
    areas: { declared: [], changed: [], unclaimed: 0 },
    basis: { briefSha: null, baseSha: null, createdAt: 'x', startedAt: null },
    ...over,
  };
}

const ticket = (
  kind: 'ticket_review' | 'ticket_task' | 'ticket_session' | 'ticket_editor' | 'ticket_ask',
  ticketId = TICKET_A,
): Attention => ({
  kind,
  ticketId,
  activityType: 'design_review',
  href: `/change-requests/${CR_ID}?step=design_review`,
  editorHref: null,
});

const failed = (kind: FailureKind | null, attemptNumber = 1): Attention => ({
  kind: 'step_failed',
  reason: 'boom',
  failedRecord: {
    id: `rec-${String(attemptNumber)}`,
    attemptNumber,
    failureClass: kind === null ? null : { kind, source: 'thrown', detail: 'd' },
  },
});

// Every row of the map (plan 5.2), with the state the in-flight read gives each.
const ROWS: { name: string; state: InFlightState; attention: Attention; type: CrSignalType }[] = [
  {
    name: 'ticket_review',
    state: 'yours',
    attention: ticket('ticket_review'),
    type: 'cr.signal.needs_you',
  },
  {
    name: 'ticket_task',
    state: 'yours',
    attention: ticket('ticket_task'),
    type: 'cr.signal.needs_you',
  },
  {
    name: 'ticket_session',
    state: 'yours',
    attention: ticket('ticket_session'),
    type: 'cr.signal.needs_you',
  },
  // 05-asking-the-person: like every other wait for a person.
  {
    name: 'ticket_ask',
    state: 'yours',
    attention: ticket('ticket_ask'),
    type: 'cr.signal.needs_you',
  },
  {
    name: 'ticket_editor',
    state: 'yours',
    attention: ticket('ticket_editor'),
    type: 'cr.signal.needs_you',
  },
  {
    name: 'gate_parked',
    state: 'stuck',
    attention: {
      kind: 'gate_parked',
      reason: null,
      gateLabel: 'Design review',
      producer: 'solution_architect',
    },
    type: 'cr.signal.needs_you',
  },
  {
    name: 'session_capped',
    state: 'stuck',
    attention: { kind: 'session_capped', reason: 'turns' },
    type: 'cr.signal.needs_you',
  },
  {
    name: 'base_conflict',
    state: 'stuck',
    attention: { kind: 'base_conflict', reason: 'Merge conflict with main' },
    type: 'cr.signal.needs_you',
  },
  {
    name: 'quiet',
    state: 'stuck',
    attention: { kind: 'quiet', quietForMs: 3_600_000, correlationId: 'corr-1' },
    type: 'cr.signal.stuck',
  },
  {
    name: 'paused_long',
    state: 'stuck',
    attention: { kind: 'paused_long', pausedForMs: 86_400_000 },
    type: 'cr.signal.stuck',
  },
  // 04-join-any-session: a forgotten step-in.
  {
    name: 'stepped_in_long',
    state: 'stuck',
    attention: {
      kind: 'stepped_in_long',
      stepInId: 'si-1',
      by: 'ann',
      steppedInForMs: 86_400_000,
      conversationId: null,
    },
    type: 'cr.signal.stuck',
  },
  {
    name: 'step_failed (retryable)',
    state: 'stuck',
    attention: failed('infrastructure'),
    type: 'cr.signal.failed',
  },
  {
    name: 'step_failed (the model)',
    state: 'stuck',
    attention: failed('model'),
    type: 'cr.signal.needs_you',
  },
  {
    name: 'step_failed (unclassified)',
    state: 'stuck',
    attention: failed(null),
    type: 'cr.signal.needs_you',
  },
  {
    name: 'not_picked_up',
    state: 'stuck',
    attention: { kind: 'not_picked_up', waitingForMs: 600_000 },
    type: 'cr.signal.stranded',
  },
  {
    name: 'cannot_replay',
    state: 'stuck',
    attention: { kind: 'cannot_replay', reason: 'nondeterminism' },
    type: 'cr.signal.stranded',
  },
  {
    name: 'draft_ready',
    state: 'yours',
    attention: { kind: 'draft_ready' },
    type: 'cr.signal.ready',
  },
  {
    name: 'after_ended',
    state: 'yours',
    attention: {
      kind: 'after_ended',
      ended: [
        {
          kind: 'change_request',
          id: ENDED_CR,
          displayNumber: 'CR-3',
          status: 'failed',
          endedAt: '2026-10-15T09:30:00.000Z',
        },
      ],
    },
    type: 'cr.signal.ready',
  },
];

// The newest signal written, as the outbox hands it to the watch.
const newest = (causeKey: string): SignalBefore => ({ id: 'sig-0', causeKey });

const ended = (ending: 'failed' | 'cancelled' | 'completed', prUrl: string | null = null) =>
  watchEnding(null, { changeRequestId: CR_ID, customerId: CUSTOMER, ending, prUrl });

const event = (
  type: WorkflowEvent['type'],
  data: Record<string, unknown> = {},
  changeRequestId = CR_ID,
): WorkflowEvent => ({
  type,
  correlationId: 'c',
  changeRequestId,
  occurredAt: '2026-10-15T10:00:00.000Z',
  data,
});

describe('the signal map (5.2)', () => {
  it.each(ROWS)('$name → $type', ({ state, attention, type }) => {
    const draft = watchCause(null, { customerId: CUSTOMER, item: item(state, attention) });
    expect(draft?.type).toBe(type);
    expect(draft?.data).toMatchObject({
      changeRequestId: CR_ID,
      customerId: CUSTOMER,
      state,
      causeKind: attention.kind,
      outcome: null,
      prUrl: null,
      approvalRequestId: null,
      approveUrl: null,
    });
    expect(draft?.causeKey).toBe(draft?.data.causeKey);
    expect(crSignalDataSchema.safeParse({ signalId: randomUUID(), ...draft?.data }).success).toBe(
      true,
    );
  });

  // 04-join-any-session: the person who stepped in is there — no signal.
  it('a step-in raises none', () => {
    const attention = {
      kind: 'stepped_in' as const,
      stepInId: 'si-1',
      by: 'ann',
      since: '2026-10-15T10:00:00.000Z',
      conversationId: null,
    };
    expect(watchCause(null, { customerId: CUSTOMER, item: item('yours', attention) })).toBeNull();
  });

  it('held raises none, and neither does a change request with nothing holding it', () => {
    expect(
      watchCause(null, { customerId: CUSTOMER, item: item('held', ticket('ticket_review')) }),
    ).toBeNull();
    expect(watchCause(null, { customerId: CUSTOMER, item: item('moving', null) })).toBeNull();
  });

  it('names the suggested tool, and the pending approval with its page', () => {
    const draft = watchCause(null, {
      customerId: CUSTOMER,
      item: item('yours', ticket('ticket_review')),
      approval: { id: TICKET_B, url: 'http://web.test/approvals/x' },
    });
    expect(draft?.data).toMatchObject({
      suggestedTool: 'approve',
      approvalRequestId: TICKET_B,
      approveUrl: 'http://web.test/approvals/x',
    });
  });

  it('workflow failed or cancelled → ended with the outcome; completed → finished with its PR', () => {
    expect(ended('failed')).toMatchObject({
      type: 'cr.signal.ended',
      data: { outcome: 'failed', state: 'done', causeKind: null, prUrl: null },
    });
    expect(ended('cancelled', 'https://pr/1')).toMatchObject({
      type: 'cr.signal.ended',
      data: { outcome: 'cancelled', prUrl: null },
    });
    expect(ended('completed', 'https://pr/1')).toMatchObject({
      type: 'cr.signal.finished',
      data: { outcome: null, prUrl: 'https://pr/1' },
    });
    expect(ended('completed')).toMatchObject({
      type: 'cr.signal.finished',
      data: { outcome: null, prUrl: null },
    });
  });
});

describe('dedupe on the cause key (5.2, 5.3)', () => {
  it('the same cause again is no signal; another target of one kind is', () => {
    const first = watchCause(null, {
      customerId: CUSTOMER,
      item: item('yours', ticket('ticket_review')),
    });
    expect(first).not.toBeNull();
    const key = first?.causeKey ?? '';
    expect(
      watchCause(newest(key), {
        customerId: CUSTOMER,
        item: item('yours', ticket('ticket_review')),
      }),
    ).toBeNull();
    const next = watchCause(newest(key), {
      customerId: CUSTOMER,
      item: item('yours', ticket('ticket_review', TICKET_B)),
    });
    expect(next?.causeKey).not.toBe(key);
    // The failed step's next attempt is another cause.
    const one = watchCause(null, {
      customerId: CUSTOMER,
      item: item('stuck', failed('infrastructure', 1)),
    });
    const two = watchCause(newest(one?.causeKey ?? ''), {
      customerId: CUSTOMER,
      item: item('stuck', failed('infrastructure', 2)),
    });
    expect(two?.type).toBe('cr.signal.failed');
  });

  it('an ending already signalled is no signal; after a redo and another cause it is', () => {
    const input = {
      changeRequestId: CR_ID,
      customerId: CUSTOMER,
      ending: 'failed' as const,
      prUrl: null,
    };
    const first = watchEnding(newest('x:ticket_review'), input);
    expect(first?.causeKey).toBe(`${CR_ID}:failed:after=sig-0`);
    expect(watchEnding({ id: 'sig-1', causeKey: first?.causeKey ?? '' }, input)).toBeNull();
    expect(watchEnding({ id: 'sig-2', causeKey: 'y:step_failed' }, input)?.causeKey).toBe(
      `${CR_ID}:failed:after=sig-2`,
    );
  });
});

describe('the events the watch reads (5.1)', () => {
  it('a ticket opened, a person asked, a park and a gate out of rounds are causes; the three ends are endings', () => {
    expect(sourceOf(event('cr.changed', { reason: 'ticket.opened', revision: 3 }))).toEqual({
      kind: 'cause',
      changeRequestId: CR_ID,
    });
    for (const type of ['cr.human.requested', 'cr.blocked', 'cr.gate.max_cycles'] as const) {
      expect(sourceOf(event(type))).toEqual({ kind: 'cause', changeRequestId: CR_ID });
    }
    expect(sourceOf(event('cr.workflow.completed'))).toMatchObject({ ending: 'completed' });
    expect(sourceOf(event('cr.workflow.failed'))).toMatchObject({ ending: 'failed' });
    expect(sourceOf(event('cr.workflow.cancelled'))).toMatchObject({ ending: 'cancelled' });
  });

  it('passes over every other event — another cr.changed and its own signals among them', () => {
    expect(sourceOf(event('cr.changed', { reason: 'activity.started' }))).toBeNull();
    expect(sourceOf(event('cr.signal.needs_you'))).toBeNull();
    expect(sourceOf(event('cr.activity.started'))).toBeNull();
    expect(sourceOf(event('cr.blocked', {}, ''))).toBeNull();
  });
});

// ── the agent signals over the in-memory outbox ──

interface Rig {
  signals: AgentSignals;
  outbox: InMemorySignalOutbox;
  published: WorkflowEvent[];
  items: InFlightChangeRequest[];
  endings: Map<string, CrEndingRow>;
  failPublish: { times: number };
  approval: { value: { id: string; url: string } | null };
  now: { at: Date };
  // The workflow run the change request is in, and the id its phases' numbers map to.
  run: { id: string | null };
  phaseIds: Map<number, string>;
}

function rig(over: Partial<AgentSignalsDeps> = {}): Rig {
  const outbox = new InMemorySignalOutbox();
  const published: WorkflowEvent[] = [];
  const items: InFlightChangeRequest[] = [];
  const endings = new Map<string, CrEndingRow>();
  const failPublish = { times: 0 };
  const approval: Rig['approval'] = { value: null };
  const now = { at: new Date('2026-10-15T12:00:00.000Z') };
  const run: Rig['run'] = { id: 'run-1' };
  const phaseIds = new Map<number, string>();
  const signals = new AgentSignals({
    outbox,
    publish: (e) => {
      if (failPublish.times > 0) {
        failPublish.times -= 1;
        return Promise.reject(new Error('redis is down'));
      }
      published.push(e);
      return Promise.resolve();
    },
    customerOf: () => Promise.resolve(CUSTOMER),
    customers: () => Promise.resolve([CUSTOMER]),
    inFlight: () => Promise.resolve(items),
    endingOf: (id) => Promise.resolve(endings.get(id) ?? null),
    endedSince: (since) =>
      Promise.resolve(
        [...endings.values()].filter((e) => e.updatedAt.getTime() >= since.getTime()),
      ),
    pendingApproval: () => Promise.resolve(approval.value),
    factsExtra: {
      workflowRunId: () => Promise.resolve(run.id),
      phaseIdOf: (_id, n) => Promise.resolve(phaseIds.get(n) ?? null),
    },
    logger: pino({ level: 'silent' }),
    now: () => now.at,
    ...over,
  });
  return { signals, outbox, published, items, endings, failPublish, approval, now, run, phaseIds };
}

describe('the agent signals (5.1, 5.3)', () => {
  it('two source events at once still write one row (the unique cause key)', async () => {
    const r = rig();
    r.items.push(item('yours', ticket('ticket_review')));
    await Promise.all([
      r.signals.onEvent(event('cr.changed', { reason: 'ticket.opened' }), EVERYONE),
      r.signals.onEvent(event('cr.human.requested', { ticketId: TICKET_A }), EVERYONE),
    ]);
    await r.signals.relay();
    expect(r.outbox.rows).toHaveLength(1);
    expect(r.published).toHaveLength(1);
  });

  it('carries the pending approval with its page', async () => {
    const r = rig();
    r.items.push(item('stuck', failed('model')));
    r.approval.value = { id: TICKET_B, url: 'http://web.test/approvals/1' };
    await r.signals.onEvent(event('cr.blocked'), EVERYONE);
    expect(r.published[0]?.data).toMatchObject({
      approvalRequestId: TICKET_B,
      approveUrl: 'http://web.test/approvals/1',
    });
  });

  it('one relay at a time: a second while the first runs publishes nothing', async () => {
    const r = rig();
    await r.outbox.write(
      newCrSignal({
        id: randomUUID(),
        type: 'cr.signal.stuck',
        changeRequestId: CR_ID,
        customerId: CUSTOMER,
        causeKey: 'k',
        data: {
          signalId: 'x',
          changeRequestId: CR_ID,
          customerId: CUSTOMER,
          state: 'stuck',
          causeKind: 'quiet',
          causeKey: 'k',
          suggestedTool: 'explain_cr',
          approvalRequestId: null,
          approveUrl: null,
          outcome: null,
          prUrl: null,
        },
        at: r.now.at,
      }),
    );
    const [a, b] = await Promise.all([r.signals.relay(), r.signals.relay()]);
    expect([a, b].toSorted((x, y) => x - y)).toEqual([0, 1]);
    expect(r.published).toHaveLength(1);
  });

  it('an ending: its event and the sweep are one signal; a draft whose predecessor ended is signalled too', async () => {
    const r = rig();
    r.endings.set(CR_ID, {
      changeRequestId: CR_ID,
      status: 'failed',
      prUrl: null,
      updatedAt: r.now.at,
    });
    r.items.push(
      item(
        'yours',
        {
          kind: 'after_ended',
          ended: [
            {
              kind: 'change_request',
              id: CR_ID,
              displayNumber: 'CR-12',
              status: 'failed',
              endedAt: '2026-10-15T11:00:00.000Z',
            },
          ],
        },
        { id: DRAFT_ID, displayNumber: 'CR-13' },
      ),
    );
    expect(await r.signals.onEvent(event('cr.workflow.failed'), EVERYONE)).toBe(2);
    await r.signals.sweep(EVERYONE);
    expect(r.published.map((e) => [e.type, e.changeRequestId])).toEqual([
      ['cr.signal.ended', CR_ID],
      ['cr.signal.ready', DRAFT_ID],
    ]);
    expect(r.published[0]?.data).toMatchObject({ outcome: 'failed', state: 'done' });
  });

  it('the sweep signals an ending the consumer missed, and a time-based cause', async () => {
    const r = rig();
    r.endings.set(ENDED_CR, {
      changeRequestId: ENDED_CR,
      status: 'completed',
      prUrl: 'https://pr/9',
      updatedAt: r.now.at,
    });
    r.items.push(item('stuck', { kind: 'quiet', quietForMs: 3_600_000, correlationId: 'c' }));
    expect(await r.signals.sweep(EVERYONE)).toEqual({ written: 2, published: 2 });
    expect(r.published.map((e) => e.type).toSorted((x, y) => x.localeCompare(y))).toEqual([
      'cr.signal.finished',
      'cr.signal.stuck',
    ]);
    expect(r.published.find((e) => e.type === 'cr.signal.finished')?.data).toMatchObject({
      prUrl: 'https://pr/9',
    });
    // The next sweep reads from where this one began: nothing again.
    r.now.at = new Date(r.now.at.getTime() + 60_000);
    expect(await r.signals.sweep(EVERYONE)).toEqual({ written: 0, published: 0 });
  });

  it('a new quiet spell on the same step, after progress, is a second signal', async () => {
    const r = rig();
    const quiet = (since: string) =>
      item('stuck', { kind: 'quiet', quietForMs: 3_600_000, correlationId: 'c' }, { since });
    r.items.push(quiet('2026-10-15T10:00:00.000Z'));
    expect(await r.signals.sweep(EVERYONE)).toEqual({ written: 1, published: 1 });
    expect(await r.signals.sweep(EVERYONE)).toEqual({ written: 0, published: 0 });
    r.items.splice(0, 1, item('moving', null));
    await r.signals.sweep(EVERYONE);
    r.items.splice(0, 1, quiet('2026-10-15T11:00:00.000Z'));
    expect(await r.signals.sweep(EVERYONE)).toEqual({ written: 1, published: 1 });
    expect(r.published.map((e) => e.type)).toEqual(['cr.signal.stuck', 'cr.signal.stuck']);
  });

  it('a parked gate is keyed by its phase, read through the sources', async () => {
    const r = rig();
    r.phaseIds.set(2, 'phase-2');
    r.items.push(
      item(
        'stuck',
        { kind: 'gate_parked', reason: null, gateLabel: 'Code review', producer: 'code_review' },
        {
          step: { activityType: 'code_review', label: 'Code review', phase: { number: 2, of: 3 } },
        },
      ),
    );
    await r.signals.sweep(EVERYONE);
    expect(r.outbox.rows[0]?.causeKey).toContain('phaseId=phase-2');
  });

  it('never throws: a read that fails is logged and nothing is written', async () => {
    const r = rig({ inFlight: () => Promise.reject(new Error('db down')) });
    await expect(r.signals.onEvent(event('cr.blocked'), EVERYONE)).resolves.toBe(0);
    await expect(r.signals.sweep(EVERYONE)).resolves.toEqual({ written: 0, published: 0 });
  });
});
