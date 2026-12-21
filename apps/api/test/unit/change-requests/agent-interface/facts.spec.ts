import { stopPointExplanation } from '../../../../src/change-requests/core/next-actions/stop-point.js';
// The in-flight adapter (_plans/change-request-agent-interface.md, 1.3): every attention kind
// becomes a cause with its identity and next action; a state without attention has none; a
// change of target within one kind is a different key; and the signal map of 5.2.

import type {
  Attention,
  AttentionKind,
  CrCauseKind,
  InFlightChangeRequest,
  InFlightState,
} from '@rogo/api-schemas';
import { crFactsSchema } from '@rogo/api-schemas';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  type CrSignalKind,
  causeKeyOf,
  type FactsExtra,
  factsOf,
  signalCauseOf,
} from '../../../../src/change-requests/core/agent-interface/facts.js';
import {
  type FactsExtraSources,
  factsExtraOf,
} from '../../../../src/change-requests/core/agent-interface/facts-extra.js';

const CR_ID = '11111111-1111-4111-8111-111111111111';
const TICKET_A = '22222222-2222-4222-8222-222222222222';
const TICKET_B = '33333333-3333-4333-8333-333333333333';
const ENDED_CR = '44444444-4444-4444-8444-444444444444';

const STATUS_OF = new Map<InFlightState, InFlightChangeRequest['status']>([
  ['yours', 'blocked'],
  ['stuck', 'blocked'],
  ['moving', 'design'],
  ['queued', 'draft'],
  ['held', 'design'],
  ['paused', 'paused'],
  ['done', 'completed'],
]);

function attentionNamed(name: string): Attention {
  const found = CASES.find((c) => c.name === name);
  if (found === undefined) throw new Error(`no case ${name}`);
  return found.attention;
}

const failedOn = (attemptNumber: number): FactsExtra => ({
  failedRecord: { id: 'rec-1', attemptNumber },
});

function item(
  state: InFlightState,
  attention: Attention | null,
  step: Partial<InFlightChangeRequest['step']> = {},
): InFlightChangeRequest {
  return {
    projection: { generation: 0, seq: 1, updatedAt: new Date(0).toISOString() },
    id: CR_ID,
    number: 12,
    displayNumber: 'CR-12',
    repositoryId: '55555555-5555-4555-8555-555555555555',
    title: 'Add the thing',
    status: STATUS_OF.get(state) ?? 'blocked',
    station: 'design',
    step: { activityType: 'solution_architect', label: 'Design', ...step },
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
    done:
      state === 'done'
        ? { merged: true, prUrl: 'https://example.test/pr/1', mergeSha: 'abc', at: 'x' }
        : null,
    areas: { declared: [], changed: [], unclaimed: 0 },
    basis: { briefSha: null, baseSha: null, createdAt: 'x', startedAt: null },
  };
}

const ticket = (
  kind: 'ticket_review' | 'ticket_task' | 'ticket_session' | 'ticket_editor' | 'ticket_ask',
  ticketId = TICKET_A,
  editorHref: string | null = null,
): Attention => ({
  kind,
  ticketId,
  activityType: 'design_review',
  href: `/change-requests/${CR_ID}?step=design_review`,
  editorHref,
});

const gate: Attention = {
  kind: 'gate_parked',
  reason: 'ran out of cycles',
  gateLabel: 'Design review',
  producer: 'solution_architect',
};

// Every kind, its state, its next tool and its signal (plan 5.2).
const CASES: {
  name: string;
  state: InFlightState;
  attention: Attention;
  tool: string | null;
  signal: CrSignalKind;
}[] = [
  {
    name: 'ticket_review',
    state: 'yours',
    attention: ticket('ticket_review'),
    tool: 'approve',
    signal: 'needs_you',
  },
  {
    name: 'ticket_task',
    state: 'yours',
    attention: ticket('ticket_task'),
    tool: 'answer_ticket',
    signal: 'needs_you',
  },
  {
    name: 'ticket_session',
    state: 'yours',
    attention: ticket('ticket_session'),
    tool: null,
    signal: 'needs_you',
  },
  // 05-asking-the-person: the person's answer, on their card (`answer_ask`) or the CR page.
  {
    name: 'ticket_ask',
    state: 'yours',
    attention: ticket('ticket_ask'),
    tool: 'answer_ask',
    signal: 'needs_you',
  },
  {
    name: 'ticket_editor',
    state: 'yours',
    attention: ticket('ticket_editor'),
    tool: null,
    signal: 'needs_you',
  },
  {
    name: 'draft_ready',
    state: 'yours',
    attention: { kind: 'draft_ready' },
    tool: 'start_ready_draft',
    signal: 'ready',
  },
  { name: 'gate_parked', state: 'stuck', attention: gate, tool: 'approve', signal: 'needs_you' },
  {
    name: 'step_failed',
    state: 'stuck',
    attention: { kind: 'step_failed', reason: 'boom' },
    tool: 'retry_step',
    signal: 'failed',
  },
  {
    name: 'session_capped',
    state: 'stuck',
    attention: { kind: 'session_capped', reason: 'Session capped: turns' },
    tool: 'retry_step',
    signal: 'needs_you',
  },
  {
    name: 'base_conflict',
    state: 'stuck',
    attention: { kind: 'base_conflict', reason: 'Merge conflict with main in a.ts' },
    tool: 'resolve_conflict',
    signal: 'needs_you',
  },
  {
    name: 'quiet',
    state: 'stuck',
    attention: { kind: 'quiet', quietForMs: 30 * 60_000, correlationId: 'corr-1' },
    tool: 'explain_cr',
    signal: 'stuck',
  },
  {
    name: 'not_picked_up',
    state: 'stuck',
    attention: { kind: 'not_picked_up', waitingForMs: 10 * 60_000 },
    tool: 'recover_cr',
    signal: 'stranded',
  },
  {
    name: 'cannot_replay',
    state: 'stuck',
    attention: { kind: 'cannot_replay', reason: 'nondeterminism' },
    tool: 'recover_cr',
    signal: 'stranded',
  },
  {
    name: 'after_ended',
    state: 'stuck',
    attention: {
      kind: 'after_ended',
      ended: [
        {
          kind: 'change_request',
          id: ENDED_CR,
          displayNumber: 'CR-9',
          status: 'failed',
          endedAt: '2026-10-14T00:00:00.000Z',
        },
      ],
    },
    tool: 'start_cr',
    signal: 'ready',
  },
  {
    name: 'paused_long',
    state: 'stuck',
    attention: { kind: 'paused_long', pausedForMs: 3 * 3_600_000 },
    tool: 'resume_cr',
    signal: 'stuck',
  },
];

describe('factsOf — every attention kind', () => {
  it('covers all fifteen kinds, and the cause kinds are the attention kinds', () => {
    expect(new Set(CASES.map((c) => c.name)).size).toBe(15);
    expectTypeOf<CrCauseKind>().toEqualTypeOf<AttentionKind>();
  });

  for (const c of CASES) {
    it(`${c.name}: cause, sentence, next action, and ${c.signal}`, () => {
      const facts = factsOf(item(c.state, c.attention));
      expect(crFactsSchema.parse(facts)).toEqual(facts);
      expect(facts.cause?.kind).toBe(c.name);
      expect(facts.cause?.key.startsWith(`${CR_ID}:${c.name}:`)).toBe(true);
      expect(facts.says).toMatch(/^CR-12/);
      expect(facts.nextAction.tool).toBe(c.tool);
      expect(causeKeyOf(facts)).toBe(facts.cause?.key);
      expect(signalCauseOf(facts)).toEqual({
        key: facts.cause?.key,
        kind: c.name,
        signal: c.signal,
      });
    });
  }

  it('an owner hold names the hold, leaves it to the product owner and raises no signal', () => {
    const facts = factsOf(
      item('queued', { kind: 'owner_hold', heldAt: '2026-10-15T09:00:00.000Z' }),
    );
    expect(crFactsSchema.parse(facts)).toEqual(facts);
    expect(facts.cause?.identity).toEqual({
      changeRequestId: CR_ID,
      heldAt: '2026-10-15T09:00:00.000Z',
    });
    expect(facts.says).toMatch(/^CR-12 .*on hold by the product owner/);
    expect(facts.nextAction.tool).toBeNull();
    expect(signalCauseOf(facts)).toBeNull();
  });

  it('a ticket carries its id; a session and an editor hand over their link', () => {
    const review = factsOf(item('yours', ticket('ticket_review')));
    expect(review.cause?.identity).toEqual({ ticketId: TICKET_A, activityType: 'design_review' });
    expect(review.nextAction.also).toEqual(['reject']);

    const session = factsOf(item('yours', ticket('ticket_session')));
    expect(session.nextAction.link).toBe(`/change-requests/${CR_ID}?step=design_review`);
    expect(session.nextAction.also).toEqual(['cancel_session']);

    const editor = factsOf(item('yours', ticket('ticket_editor', TICKET_A, 'vscode://x')));
    expect(editor.nextAction.link).toBe('vscode://x');
  });

  it('an ask is answered with answer_ask, the step’s page beside it', () => {
    const ask = factsOf(item('yours', ticket('ticket_ask')));
    expect(ask.cause?.identity).toEqual({ ticketId: TICKET_A, activityType: 'design_review' });
    expect(ask.says).toContain("waits for a person to answer the agent's question");
    expect(ask.nextAction.tool).toBe('answer_ask');
    expect(ask.nextAction.link).toBe(`/change-requests/${CR_ID}?step=design_review`);
  });

  it('a parked gate names its producer, label, cycle and phase', () => {
    const facts = factsOf(
      item('stuck', gate, { phase: { number: 2, of: 3 }, cycle: { number: 3, of: 3 } }),
      { phaseId: 'phase-2' },
    );
    expect(facts.cause?.identity).toEqual({
      activityType: 'solution_architect',
      phase: 2,
      producer: 'solution_architect',
      phaseId: 'phase-2',
      gateLabel: 'Design review',
      cycle: 3,
    });
    expect(facts.nextAction.also).toContain('reject');
  });

  it('a failed step takes its record and attempt from the caller, else the step alone', () => {
    const attention: Attention = { kind: 'step_failed', reason: null };
    const bare = factsOf(item('stuck', attention));
    expect(bare.cause?.identity).toEqual({
      activityType: 'solution_architect',
      phase: null,
      failedRecordId: null,
      attempt: null,
    });
    const known = factsOf(item('stuck', attention), {
      failedRecord: { id: 'rec-1', attemptNumber: 2 },
    });
    expect(known.cause?.identity).toMatchObject({ failedRecordId: 'rec-1', attempt: 2 });
    expect(known.says).toContain('attempt 2');
  });

  it('a failed step takes the record its attention names over the caller’s', () => {
    const attention: Attention = {
      kind: 'step_failed',
      reason: null,
      failedRecord: {
        id: 'rec-9',
        attemptNumber: 3,
        failureClass: { kind: 'infrastructure', source: 'provider_error', detail: 'rate_limited' },
      },
    };
    const facts = factsOf(item('stuck', attention), {
      failedRecord: { id: 'rec-1', attemptNumber: 1 },
    });
    expect(facts.cause?.identity).toMatchObject({ failedRecordId: 'rec-9', attempt: 3 });
    expect(facts.says).toContain('attempt 3');
    // A null record on the attention falls back to the caller's.
    const named = factsOf(item('stuck', { ...attention, failedRecord: null }), {
      failedRecord: { id: 'rec-1', attemptNumber: 1 },
    });
    expect(named.cause?.identity).toMatchObject({ failedRecordId: 'rec-1', attempt: 1 });
  });

  it('cannot_replay and not_picked_up carry the workflow run', () => {
    const attention: Attention = { kind: 'cannot_replay', reason: null };
    const facts = factsOf(item('stuck', attention), { workflowRunId: 'run-1' });
    expect(facts.cause?.identity).toMatchObject({ workflowRunId: 'run-1' });
  });

  it('quiet carries the correlation id; after_ended the ended ids', () => {
    const quiet = factsOf(item('stuck', attentionNamed('quiet')));
    expect(quiet.cause?.identity).toEqual({
      correlationId: 'corr-1',
      activityType: 'solution_architect',
      quietSince: '2026-10-15T10:00:00.000Z',
    });
    expect(quiet.says).toContain('30 minutes');
    const ended = factsOf(item('stuck', attentionNamed('after_ended')));
    expect(ended.cause?.identity).toEqual({ changeRequestId: CR_ID, ended: [ENDED_CR] });
  });
});

// A done item whose close recorded `done`.
const doneWith = (done: { merged: boolean; prUrl: string | null }) => ({
  ...item('done', null),
  done: { ...done, mergeSha: done.merged ? 'abc' : null, at: 'x' },
});

describe('factsOf — a state without attention', () => {
  for (const state of ['moving', 'queued', 'held', 'paused', 'done'] as const) {
    it(`${state}: no cause, no tool, no signal`, () => {
      const facts = factsOf(item(state, null));
      expect(crFactsSchema.parse(facts)).toEqual(facts);
      expect(facts.cause).toBeNull();
      expect(facts.nextAction.tool).toBeNull();
      expect(causeKeyOf(facts)).toBeNull();
      expect(signalCauseOf(facts)).toBeNull();
      expect(facts.says).toMatch(/^CR-12 /);
    });
  }

  it('done names the PR', () => {
    expect(factsOf(item('done', null)).says).toContain('https://example.test/pr/1');
  });

  // closer-lands-on-workflow-verdict 4.1: what the close landed, as its record says — prod
  // nexus-pipeline CR-5 ended with nothing merged and no PR, and was reported "PR open".
  describe('done says what landed', () => {
    it('merged, with its PR', () => {
      expect(factsOf(doneWith({ merged: true, prUrl: 'https://example.test/pr/1' })).says).toBe(
        'CR-12 is done: merged, PR https://example.test/pr/1.',
      );
    });

    it('merged with no PR (a local repository)', () => {
      expect(factsOf(doneWith({ merged: true, prUrl: null })).says).toBe('CR-12 is done: merged.');
    });

    it('its PR left open', () => {
      expect(factsOf(doneWith({ merged: false, prUrl: 'https://example.test/pr/2' })).says).toBe(
        'CR-12 is done: completed, PR https://example.test/pr/2 open.',
      );
    });

    it('nothing landed: no merge, no PR — never "PR open"', () => {
      const says = factsOf(doneWith({ merged: false, prUrl: null })).says;
      expect(says).toBe('CR-12 is done: completed, nothing landed (branch pushed).');
      expect(says).not.toContain('PR');
    });
  });

  // _plans/mvp-rework/10-cr-orchestration.md: waiting at its stop point is no person's pause.
  it('agent text uses the same stop explanation as the UI and never promises automatic release', () => {
    const explanation = stopPointExplanation({
      source: { kind: 'unknown' },
      arrivedAt: '2026-11-12T12:00:00.000Z',
      releasedAt: null,
      releaseClaimed: false,
      dispatcherActs: false,
      paused: false,
      personReleaseOffered: true,
    });
    const result = factsOf({
      ...item('paused', null),
      stop: {
        after: 'detailed_design',
        stoppedAt: explanation.arrivedAt,
        releasedAt: null,
        explanation,
      },
    });
    expect(JSON.stringify(result.nextAction)).toContain(explanation.explanation);
    expect(JSON.stringify(result)).not.toContain('Dispatcher releases it once');
  });

  it('paused at its stop point: waiting for implementation, never resume_cr', () => {
    const paused = factsOf(item('paused', null));
    expect(paused.says).toContain('was paused by a person');
    expect(paused.nextAction.also).toContain('resume_cr');
    const waiting = factsOf({
      ...item('paused', null),
      stop: { after: 'detailed_design', stoppedAt: '2026-10-18T10:00:00.000Z', releasedAt: null },
    });
    expect(crFactsSchema.parse(waiting)).toEqual(waiting);
    expect(waiting.says).toContain('is waiting for implementation since 2026-10-18T10:00:00.000Z');
    expect(waiting.says).not.toContain('paused by a person');
    expect(waiting.nextAction.tool).toBeNull();
    expect(waiting.nextAction.also).not.toContain('resume_cr');
  });
});

// _plans/dispatcher-keeps-work-moving.md 5.3: a Dispatcher pause reads as the Dispatcher's, with
// its reason and what clears it — never "paused by a person".
describe('a pause the Dispatcher made', () => {
  it('names the Dispatcher and what it waits for, and offers no Resume', () => {
    const facts = factsOf(item('paused', null), { dispatcherPause: { waitsFor: ['CR-17'] } });
    expect(crFactsSchema.parse(facts)).toEqual(facts);
    expect(facts.says).toContain('was paused by the Dispatcher');
    expect(facts.says).toContain('it overlaps CR-17, which runs first');
    expect(facts.says).not.toContain('by a person');
    expect(facts.nextAction.also).not.toContain('resume_cr');
  });

  it('held only by what landed: says it waits for its design’s redo, and next_to_run', () => {
    const facts = factsOf(item('paused', null), { dispatcherPause: { waitsFor: [] } });
    expect(facts.says).toContain('waits for its design to be redone');
    expect(facts.nextAction.says).toContain('next_to_run');
  });

  it('a long one is the Dispatcher’s too', () => {
    const long = factsOf(item('stuck', { kind: 'paused_long', pausedForMs: 3 * 3_600_000 }), {
      dispatcherPause: { waitsFor: ['CR-15'] },
    });
    expect(long.says).toContain('has been paused by the Dispatcher');
    expect(long.nextAction.tool).toBeNull();
  });

  it('without one it is a person’s pause, as before', () => {
    expect(factsOf(item('paused', null), { dispatcherPause: null }).says).toContain(
      'was paused by a person',
    );
  });
});

describe('cause keys — a new target is a new cause', () => {
  it('the same kind on another ticket', () => {
    const a = factsOf(item('yours', ticket('ticket_review', TICKET_A)));
    const b = factsOf(item('yours', ticket('ticket_review', TICKET_B)));
    expect(causeKeyOf(a)).not.toBe(causeKeyOf(b));
  });

  it('the same ticket under another kind', () => {
    const a = factsOf(item('yours', ticket('ticket_review')));
    const b = factsOf(item('yours', ticket('ticket_task')));
    expect(causeKeyOf(a)).not.toBe(causeKeyOf(b));
  });

  it('a gate on cycle 1, then cycle 2', () => {
    const one = factsOf(item('stuck', gate, { cycle: { number: 1, of: 3 } }));
    const two = factsOf(item('stuck', gate, { cycle: { number: 2, of: 3 } }));
    expect(causeKeyOf(one)).not.toBe(causeKeyOf(two));
  });

  it('a failed step on attempt 1, then attempt 2', () => {
    const attention: Attention = { kind: 'step_failed', reason: null };
    const one = factsOf(item('stuck', attention), failedOn(1));
    const two = factsOf(item('stuck', attention), failedOn(2));
    expect(causeKeyOf(one)).not.toBe(causeKeyOf(two));
  });

  it('a quiet step, then progress, then a new quiet spell on the same step', () => {
    const quiet = attentionNamed('quiet');
    const one = factsOf({ ...item('stuck', quiet), since: '2026-10-15T10:00:00.000Z' });
    const again = factsOf({ ...item('stuck', quiet), since: '2026-10-15T10:00:00.000Z' });
    const two = factsOf({ ...item('stuck', quiet), since: '2026-10-15T11:00:00.000Z' });
    expect(causeKeyOf(one)).toBe(causeKeyOf(again));
    expect(causeKeyOf(one)).not.toBe(causeKeyOf(two));
  });

  it('a stranded step in one run, then the same step in a new run', () => {
    const attention: Attention = { kind: 'not_picked_up', waitingForMs: 600_000 };
    const one = factsOf(item('stuck', attention), { workflowRunId: 'run-1' });
    const two = factsOf(item('stuck', attention), { workflowRunId: 'run-2' });
    expect(causeKeyOf(one)).not.toBe(causeKeyOf(two));
  });

  it('the same facts give the same key', () => {
    const a = factsOf(item('stuck', gate, { cycle: { number: 2, of: 3 } }));
    const b = factsOf(item('stuck', gate, { cycle: { number: 2, of: 3 } }));
    expect(causeKeyOf(a)).toBe(causeKeyOf(b));
  });
});

describe('signalCauseOf — held raises nothing', () => {
  it('a held CR is not signalled even with a cause', () => {
    const facts = factsOf(item('held', { kind: 'step_failed', reason: null }));
    expect(facts.cause).not.toBeNull();
    expect(signalCauseOf(facts)).toBeNull();
  });
});

// Sources that answer, and the reads they were asked for.
function sources() {
  const asked: string[] = [];
  const src: FactsExtraSources = {
    workflowRunId: (id) => {
      asked.push(`run:${id}`);
      return Promise.resolve('run-7');
    },
    phaseIdOf: (id, n) => {
      asked.push(`phase:${id}:${String(n)}`);
      return Promise.resolve(`phase-${String(n)}`);
    },
  };
  return { asked, src };
}

describe('factsExtraOf — what a cause key needs beyond the item', () => {
  it('a stranded step reads its run; a parked gate its phase; nothing else reads anything', async () => {
    const stranded = sources();
    expect(
      await factsExtraOf(item('stuck', attentionNamed('cannot_replay')), stranded.src),
    ).toEqual({ workflowRunId: 'run-7' });
    expect(stranded.asked).toEqual([`run:${CR_ID}`]);

    const gated = sources();
    expect(
      await factsExtraOf(item('stuck', gate, { phase: { number: 2, of: 3 } }), gated.src),
    ).toEqual({ phaseId: 'phase-2' });
    expect(gated.asked).toEqual([`phase:${CR_ID}:2`]);

    const outsideBuild = sources();
    expect(await factsExtraOf(item('stuck', gate), outsideBuild.src)).toEqual({ phaseId: null });
    expect(outsideBuild.asked).toEqual([]);

    const ticketed = sources();
    expect(await factsExtraOf(item('yours', ticket('ticket_review')), ticketed.src)).toEqual({});
    expect(ticketed.asked).toEqual([]);
  });
});

// _plans/cr-diagnosis-finds-the-cause.md 2.3: the `step_failed` sentence names the failed
// record's innermost cause when `extra` carries it, and only then; the key never moves with it.
const failedWith = (reason: string | null): InFlightChangeRequest =>
  item('stuck', { kind: 'step_failed', reason });

describe('step_failed names the innermost cause', () => {
  const lost = 'Interrupted: the run lost its session lease while the step ran';
  const failed = failedWith;

  it('appends the cause when the reason does not say it', () => {
    const facts = factsOf(failed(lost), {
      ...failedOn(1),
      innermostCause: 'new row violates check constraint "hosted_sessions_end_reason_known"',
    });
    expect(facts.says).toBe(
      `CR-12 is parked: a step failed at Design on attempt 1: ${lost}. The cause: new row violates check constraint "hosted_sessions_end_reason_known".`,
    );
  });

  it('says nothing more when the reason already names it, or none was given', () => {
    const reason = "Interrupted: the run's session could not be saved after it ran: db down";
    const named = factsOf(failed(reason), { ...failedOn(1), innermostCause: 'db down' });
    const without = factsOf(failed(reason), failedOn(1));
    expect(named.says).toBe(`CR-12 is parked: a step failed at Design on attempt 1: ${reason}.`);
    expect(named.says).toBe(without.says);
    expect(factsOf(failed(lost), { ...failedOn(1), innermostCause: null }).says).toBe(
      factsOf(failed(lost), failedOn(1)).says,
    );
  });

  it('keeps the cause key as it was', () => {
    const plain = factsOf(failed(lost), failedOn(2));
    const caused = factsOf(failed(lost), { ...failedOn(2), innermostCause: 'db down' });
    expect(causeKeyOf(caused)).toBe(causeKeyOf(plain));
    expect(crFactsSchema.parse(caused)).toBeTruthy();
  });
});
