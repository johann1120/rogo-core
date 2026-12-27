// The session anchor's rules (_plans/mvp-rework/01-session-resume.md, Decisions 2 and 3), and the
// in-memory anchor store's fenced writes and boot recovery on the in-memory lease store:
//
//   - a seat's key is stable; two activity types in one gate and cycle, a panel member and a
//     revise cycle each get their own key; a run with no workflow step id has no seat
//   - `resumableAfter` matches Decision 3's table; `matchesTuple` and `decideResume` say why not
//   - `writeAnchor` lands only under the lease's epoch, creating a missing row; fenced otherwise
//   - `parkAbandoned` parks the rows no live holder holds, and leaves another holder's alone

import { describe, expect, it } from 'vitest';
import {
  decideResume,
  decideSeatResume,
  matchesTuple,
  resumableAfter,
  SESSION_END_REASONS,
  type SessionEndReason,
  type SessionTuple,
  seatOf,
  seatSessionKey,
} from '../../../src/agent-execution/core/domain/session-anchor.js';
import {
  featureOfSessionKey,
  stepSessionKey,
  ticketIdOfSessionKey,
} from '../../../src/agent-execution/core/domain/session-key.js';
import { holderOf } from '../../../src/agent-execution/core/domain/session-lease.js';
import { InMemorySessionLeaseStore } from '../../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';
import { InMemoryHostedSessionStore } from '../../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import { activityStepId } from '../../../src/change-requests/core/deliverables/layout.js';
import { memberStepSuffix } from '../../../src/change-requests/core/domain/activity-panel.js';
import { nameBasedUuid } from '../../../src/shared/core/domain/name-based-uuid.js';

const CR = '7a0c3c2e-6c1f-4a55-9a43-0d6b1b9a0a01';
const GATE = 'phase-1-step-4';

function seat(activityType: string, over: { cycle?: number | null; member?: string } = {}) {
  const base = activityStepId(GATE, activityType);
  const stepId = over.member === undefined ? base : `${base}${memberStepSuffix(over.member)}`;
  const made = seatOf({
    changeRequestId: CR,
    workflowStepId: GATE,
    runStepId: stepId,
    phaseId: 'phase-1',
    cycle: over.cycle === undefined ? 1 : over.cycle,
    activityType,
    member: over.member ?? null,
  });
  if (made === null) throw new Error('a run with a workflow step id has a seat');
  return made;
}

describe('the seat and its key', () => {
  it('is stable: the same seat gives the same `step:` key, a feature key with no ticket', () => {
    const key = seatSessionKey(seat('design_review_l2'));
    expect(seatSessionKey(seat('design_review_l2'))).toBe(key);
    expect(key).toMatch(
      /^step:[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
    expect(featureOfSessionKey(key)).toBe('step');
    expect(ticketIdOfSessionKey(key)).toBeNull();
  });

  it('gives two activity types in one gate and cycle, a panel member and a revise cycle their own keys', () => {
    const keys = [
      seatSessionKey(seat('design_review_l1')),
      seatSessionKey(seat('design_review_l2')),
      seatSessionKey(seat('design_review_l2', { member: 'm1' })),
      seatSessionKey(seat('design_review_l2', { member: 'm2' })),
      seatSessionKey(seat('solution_architect', { cycle: 1 })),
      seatSessionKey(seat('solution_architect', { cycle: 2 })),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('reads a seat with no cycle as cycle 1, and another change request as another key', () => {
    const one = seat('solution_architect', { cycle: null });
    expect(seatSessionKey(one)).toBe(seatSessionKey(seat('solution_architect', { cycle: 1 })));
    expect(stepSessionKey({ ...one, changeRequestId: 'another' })).not.toBe(seatSessionKey(one));
  });

  // activity-data-model Phase 6: a restart keeps the earlier run's conversation and anchor, so a
  // later run's seat gets its own key; run 1's is the key it always was.
  it('keeps run 1’s key exactly as before run history, and gives run 2 its own', () => {
    const before = seat('solution_architect', { cycle: 1 });
    const legacy = `step:${nameBasedUuid(
      'rogo:session-step\0',
      `${before.changeRequestId}/${before.stepId}/1`,
    )}`;
    expect(seatSessionKey(before)).toBe(legacy);
    expect(seatSessionKey({ ...before, run: 1 })).toBe(legacy);
    expect(seatSessionKey({ ...before, run: null })).toBe(legacy);
    const two = seatSessionKey({ ...before, run: 2 });
    expect(two).not.toBe(legacy);
    expect(two).toMatch(/^step:[0-9a-f-]{36}$/u);
    expect(featureOfSessionKey(two)).toBe('step');
    expect(seatSessionKey({ ...before, run: 3 })).not.toBe(two);
  });

  it('has no seat for a run with no workflow step id', () => {
    expect(
      seatOf({
        changeRequestId: CR,
        workflowStepId: undefined,
        runStepId: 'record-1--solution_architect',
        phaseId: null,
        cycle: null,
        activityType: 'solution_architect',
        member: null,
      }),
    ).toBeNull();
  });
});

describe('when the next drive resumes (Decision 3)', () => {
  it.each([
    ['idle', true],
    ['interrupted', true],
    ['interrupted_submitted', true],
    ['stepped_in', true],
    // 05-asking-the-person: the answer resumes the asking session.
    ['asked', true],
    ['budget_continuation', true],
    ['failed', false],
    ['delivered', false],
    ['cancelled', false],
  ] as const)('after %s: %s', (reason, resumes) => {
    expect(resumableAfter(reason)).toBe(resumes);
  });

  it('covers every end reason, and resumes after none written (a hard death, an old row)', () => {
    expect([...SESSION_END_REASONS].toSorted((a, b) => a.localeCompare(b))).toEqual(
      [
        'cancelled',
        'delivered',
        'failed',
        'idle',
        'interrupted',
        'interrupted_submitted',
        'stepped_in',
        'asked',
        'budget_continuation',
      ].toSorted((a, b) => a.localeCompare(b)),
    );
    expect(resumableAfter(null)).toBe(true);
  });
});

const TUPLE: SessionTuple = {
  agentId: 'agent-1',
  harness: 'dsh',
  model: 'qwen3.8',
  cwd: '/data/worktrees/cr-1',
  lookOnly: false,
};
const WANTED = {
  agentId: 'agent-1',
  harness: 'dsh',
  model: 'qwen3.8',
  cwd: '/data/worktrees/cr-1',
};

describe('matchesTuple', () => {
  it('matches agent, harness, requested model and cwd', () => {
    expect(matchesTuple(TUPLE, WANTED)).toEqual({ matches: true });
  });

  it.each([
    ['agent', { agentId: 'agent-2' }],
    ['harness', { harness: 'claude_code' }],
    ['model', { model: 'qwen3.9' }],
    ['cwd', { cwd: '/data/worktrees/cr-2' }],
  ])('refuses another %s', (_label, change) => {
    expect(matchesTuple(TUPLE, { ...WANTED, ...change })).toEqual({
      matches: false,
      reason: 'tuple_mismatch',
    });
  });

  it('never resumes a look-only copy', () => {
    expect(matchesTuple({ ...TUPLE, lookOnly: true }, WANTED)).toEqual({
      matches: false,
      reason: 'look_only',
    });
  });

  it('lets a row from before the tuple resume, whatever is asked', () => {
    const legacy = { agentId: null, harness: null, model: null, cwd: null, lookOnly: false };
    expect(matchesTuple(legacy, WANTED)).toEqual({ matches: true });
  });
});

function anchor(endReason: SessionEndReason | null, providerSessionId: string | null = 'p-1') {
  return { providerSessionId, endReason, tuple: TUPLE };
}

describe('decideResume', () => {
  const wanted = { ...WANTED, lookOnly: false };

  it('resumes an interrupted session on its tuple', () => {
    expect(decideResume(anchor('interrupted'), wanted, true)).toEqual({
      resume: true,
      providerSessionId: 'p-1',
      endReason: 'interrupted',
    });
  });

  it.each([
    ['no anchor', null, wanted, true, 'no_anchor'],
    ['no provider id', anchor('interrupted', null), wanted, true, 'no_anchor'],
    ['a harness that cannot resume', anchor('interrupted'), wanted, false, 'harness_cannot_resume'],
    ['a look-only run', anchor('interrupted'), { ...wanted, lookOnly: true }, true, 'look_only'],
    ['a failed drive', anchor('failed'), wanted, true, 'not_resumable'],
    ['a cancelled drive', anchor('cancelled'), wanted, true, 'not_resumable'],
    ['another model', anchor('interrupted'), { ...wanted, model: 'other' }, true, 'tuple_mismatch'],
  ] as const)('starts fresh on %s', (_label, a, w, resumes, reason) => {
    expect(decideResume(a, w, resumes)).toEqual({ resume: false, reason });
  });
});

const resumes = () => true;

describe('decideSeatResume over an agent’s links', () => {
  const main = { harness: WANTED.harness, model: WANTED.model };
  const other = { harness: 'grok', model: 'grok-3' };
  const run = (links: { main: typeof main; fallbacks: (typeof main)[] }) => ({
    agentId: WANTED.agentId,
    cwd: WANTED.cwd,
    ...links,
  });
  it('resumes on the fallback the session ran on', () => {
    expect(
      decideSeatResume(anchor('interrupted'), run({ main: other, fallbacks: [main] }), resumes),
    ).toMatchObject({ link: main, decision: { resume: true } });
  });

  it('takes the main link when the session ran on none of them, and starts fresh', () => {
    expect(
      decideSeatResume(anchor('interrupted'), run({ main: other, fallbacks: [] }), resumes),
    ).toEqual({ link: other, decision: { resume: false, reason: 'tuple_mismatch' } });
    expect(decideSeatResume(null, run({ main, fallbacks: [other] }), resumes)).toEqual({
      link: main,
      decision: { resume: false, reason: 'no_anchor' },
    });
  });
});

describe('decideResume for the next round of a review pair', () => {
  const wanted = { ...WANTED, lookOnly: false };
  const open = { contextWindow: null, contextTokens: null, lookOnlyCopyKept: false };

  it('resumes a delivered session, which no other drive may', () => {
    expect(decideResume(anchor('delivered'), wanted, true)).toEqual({
      resume: false,
      reason: 'not_resumable',
    });
    expect(decideResume(anchor('delivered'), wanted, true, open)).toEqual({
      resume: true,
      providerSessionId: 'p-1',
      endReason: 'delivered',
    });
  });

  it.each([
    ['no provider id', anchor('delivered', null), wanted, true, open, 'no_anchor'],
    [
      'a harness that cannot resume',
      anchor('delivered'),
      wanted,
      false,
      open,
      'harness_cannot_resume',
    ],
    ['a session that did not deliver', anchor('interrupted'), wanted, true, open, 'not_resumable'],
    ['a failed session', anchor('failed'), wanted, true, open, 'not_resumable'],
    [
      'another model',
      anchor('delivered'),
      { ...wanted, model: 'other' },
      true,
      open,
      'tuple_mismatch',
    ],
    [
      'another agent',
      anchor('delivered'),
      { ...wanted, agentId: 'a-2' },
      true,
      open,
      'tuple_mismatch',
    ],
    [
      'another worktree',
      anchor('delivered'),
      { ...wanted, cwd: '/elsewhere' },
      true,
      open,
      'tuple_mismatch',
    ],
    [
      'a session at the model’s window',
      anchor('delivered'),
      wanted,
      true,
      { ...open, contextWindow: 1000, contextTokens: 1000 },
      'context_window',
    ],
  ] as const)('starts fresh on %s', (_label, a, w, resumes, round, reason) => {
    expect(decideResume(a, w, resumes, round)).toEqual({ resume: false, reason });
  });

  it('a session under the window, or of unknown size, is resumed', () => {
    for (const round of [
      { ...open, contextWindow: 1000, contextTokens: 999 },
      { ...open, contextWindow: 1000 },
      { ...open, contextTokens: 5000 },
    ]) {
      expect(decideResume(anchor('delivered'), wanted, true, round).resume).toBe(true);
    }
  });

  it('a look-only session resumes only in a copy kept at one path, whatever the worktree', () => {
    const lookOnly = { ...anchor('delivered'), tuple: { ...TUPLE, lookOnly: true, cwd: '/copy' } };
    expect(decideResume(lookOnly, wanted, true, open)).toEqual({
      resume: false,
      reason: 'tuple_mismatch',
    });
    expect(decideResume(lookOnly, wanted, true, { ...open, lookOnlyCopyKept: true }).resume).toBe(
      true,
    );
    expect(
      decideResume(lookOnly, { ...wanted, model: 'other' }, true, {
        ...open,
        lookOnlyCopyKept: true,
      }),
    ).toEqual({ resume: false, reason: 'tuple_mismatch' });
  });
});

function stores() {
  let now = 1_000_000;
  const leases = new InMemorySessionLeaseStore(() => now);
  const store = new InMemoryHostedSessionStore(
    () => leases,
    () => new Date(now),
  );
  return {
    leases,
    store,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('InMemoryHostedSessionStore — fenced anchor writes and boot recovery', () => {
  const me = { driver: 'worker' as const, hostname: 'box', bootId: 'boot-2' };

  it('creates a missing row under the lease, and writes nothing once the lease is lost', async () => {
    const { leases, store, advance } = stores();
    const grant = await leases.acquire('step:k', holderOf({ ...me, runId: 'r1' }), 60_000);
    expect(grant?.epoch).toBe(1);

    expect(
      await store.writeAnchor('step:k', 1, {
        providerSessionId: 'p-1',
        tuple: TUPLE,
        driver: 'worker',
        changeRequestId: CR,
        seat: seat('solution_architect'),
      }),
    ).toBe(true);
    expect(await store.get('step:k')).toMatchObject({
      status: 'live',
      providerSessionId: 'p-1',
      tuple: TUPLE,
      driver: 'worker',
      leaseEpoch: 1,
      endReason: null,
    });

    advance(60_001);
    expect(await store.writeAnchor('step:k', 1, { endReason: 'interrupted' })).toBe(false);
    expect((await store.get('step:k'))?.endReason).toBeNull();
    expect(await store.writeAnchor('step:new', 1, { providerSessionId: 'p-2' })).toBe(false);
    expect(await store.get('step:new')).toBeNull();
  });

  it('parks the rows no live holder holds, and leaves another holder’s alone', async () => {
    const { leases, store } = stores();
    const live = async (key: string, holder: string | null, driver: 'api' | 'worker' | null) => {
      const grant = await leases.acquire(key, holder ?? holderOf({ ...me, runId: key }), 60_000);
      if (grant === null) throw new Error('acquire');
      await store.writeAnchor(key, grant.epoch, { status: 'live', driver });
      if (holder === null) await leases.release(key, grant.epoch);
    };
    await live('released', null, 'worker');
    await live('older-boot', 'worker:box:boot-1:r', 'worker');
    await live('other-host', 'worker:other:boot-9:r', 'worker');
    await live('this-boot', 'worker:box:boot-2:r', 'worker');
    await live('api-row', null, 'api');

    const parked = await store.parkAbandoned(me);
    expect(parked.map((row) => row.key).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'older-boot',
      'released',
    ]);
    expect((await store.get('other-host'))?.status).toBe('live');
    expect((await store.get('this-boot'))?.status).toBe('live');
    expect((await store.get('api-row'))?.status).toBe('live');
  });
});
