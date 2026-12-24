/* eslint-disable @typescript-eslint/require-await -- Async port fakes keep thrown errors as rejected promises. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HarnessId } from '../../../src/agent-execution/core/domain/execution-profile.js';
import {
  type RoundSessions,
  type SessionSeat,
  seatSessionKey,
} from '../../../src/agent-execution/core/domain/session-anchor.js';
import { InMemorySessionLeaseStore } from '../../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';
import {
  type IHeadlessAgentRunner,
  ResumeRefusedError,
  type RunParams,
  type RunResult,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  type HeadlessDrive,
  HeadlessSessionDriver,
} from '../../../src/agent-execution/infrastructure/agents/sessions/HeadlessSessionDriver.js';
import { InMemoryHostedSessionStore } from '../../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import { WorkerInterruptedError } from '../../../src/change-requests/core/domain/cancellation.js';
import { earlierRoundsOf } from '../../../src/change-requests/infrastructure/agents/execution/round-sessions.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../src/platform/core/ports/AuditEmitter.port.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';

const BRIEF = 'Round brief: the findings, the answers and the work as they are now.';
const MODEL = 'claude-opus-5-5';

function seat(over: Partial<SessionSeat> = {}): SessionSeat {
  return {
    changeRequestId: 'cr',
    stepId: 'phases--P1--developer',
    phaseId: 'P1',
    cycle: 1,
    activityType: 'developer',
    member: null,
    ...over,
  };
}

const REVIEWER = { stepId: 'phases--P1--code_review_l2', activityType: 'code_review_l2' };

interface Line {
  fields: Record<string, unknown>;
  msg: string;
}

interface Script {
  harness?: HarnessId;
  lookOnly?: boolean;
  cwd?: string;
  outcomes?: ('deliver' | 'fail' | 'interrupt' | 'refuse_late')[];
  contextTokens?: number;
}

function rig(script: Script = {}) {
  const leases = new InMemorySessionLeaseStore();
  const anchors = new InMemoryHostedSessionStore(() => leases);
  const lines: Line[] = [];
  const log = (fields: Record<string, unknown>, msg: string): void => {
    lines.push({ fields, msg });
  };
  const driver = new HeadlessSessionDriver({
    anchors: () => anchors,
    leases: () => leases,
    logger: { info: log, warn: log, debug: log } as never,
    sleep: () => Promise.resolve(),
  });
  const calls: RunParams[] = [];
  const gone = new Set<string>();
  const outcomes = [...(script.outcomes ?? [])];
  let made = 0;
  const harness = script.harness ?? 'claude_code';
  const inner: IHeadlessAgentRunner = {
    run: async (params) => {
      calls.push(params);
      if (params.resume !== undefined && gone.has(params.resume)) {
        throw new ResumeRefusedError(params.resume);
      }
      made += 1;
      const session =
        params.resume === undefined || params.forkSession === true
          ? `session-${String(made)}`
          : params.resume;
      const inCopy =
        script.lookOnly === true ||
        (script.lookOnly === undefined && params.subscription?.lookOnlyCopy !== undefined);
      await params.onSessionStarted?.({
        providerSessionId: session,
        link: {
          harness,
          model: params.model,
          cwd: inCopy ? (script.cwd ?? params.cwd) : params.cwd,
          lookOnly: inCopy,
        },
      });
      const how = outcomes.shift() ?? 'deliver';
      if (how === 'fail') throw new Error('the model stopped answering');
      if (how === 'interrupt') throw new WorkerInterruptedError();
      if (how === 'refuse_late') throw new ResumeRefusedError(session);
      const tokens = script.contextTokens ?? 1000;
      return {
        finalText: 'done',
        sessionId: session,
        model: params.model,
        usage: { inputTokens: tokens, outputTokens: 10, totalTokens: tokens + 10 },
        totalCostUsd: 0,
        numTurns: 1,
        durationMs: 5,
        stopReason: 'end_turn',
        transcript: [],
        turns: [],
        requests: [
          { uncachedInputTokens: tokens - 10, cachedInputTokens: 0, outputTokens: 10 },
        ] as never,
      } satisfies RunResult;
    },
  };
  const unaccepted = new Set<string>();
  const rounds = (at: SessionSeat): RoundSessions => ({
    earlier: earlierRoundsOf(at),
    accepted: async (record) => !unaccepted.has(record),
  });
  let records = 0;
  const run = async (
    at: SessionSeat,
    mode: 'fresh' | 'resume',
    over: Partial<RunParams> = {},
    drive: Partial<HeadlessDrive> = {},
  ): Promise<{ result: RunResult; record: string; params: RunParams }> => {
    records += 1;
    const record = `rec-${String(records)}`;
    const before = calls.length;
    const result = await driver.drive(
      inner,
      {
        seat: at,
        agentId: 'agent',
        harness,
        activityRecordId: record,
        ...(mode === 'resume' && { rounds: rounds(at) }),
        ...drive,
      },
      { prompt: BRIEF, cwd: '/wt', model: MODEL, authMode: 'none', ...over },
    );
    const params = calls.at(-1);
    if (params === undefined || calls.length === before) throw new Error('the runner never ran');
    return { result, record, params };
  };
  const skipped = () =>
    lines.filter((line) => line.msg === 'session.resume_skipped').map((line) => line.fields);
  return { anchors, driver, calls, gone, unaccepted, run, skipped, lines };
}

let audit: FakeAuditEmitter;
beforeEach(() => {
  audit = new FakeAuditEmitter();
  registerAuditEmitter(audit);
});
afterEach(() => {
  resetAuditEmitter();
});

const resumedEvents = () =>
  audit.events.filter((event) => event.type === 'session.resumed').map((event) => event.payload);

describe('a role frozen fresh', () => {
  it('starts every round fresh and lets its delivered session go', async () => {
    const r = rig();
    await r.run(seat(), 'fresh');
    expect((await r.anchors.get(seatSessionKey(seat())))?.providerSessionId).toBeNull();
    const second = await r.run(seat({ cycle: 2 }), 'fresh');
    expect(second.params.resume).toBeUndefined();
    expect(second.params.prompt).toBe(BRIEF);
    expect(r.skipped()).toEqual([]);
    expect(resumedEvents()).toEqual([]);
  });
});

describe('a role frozen resume', () => {
  it('runs round 1 fresh and keeps the delivered session with how full it was', async () => {
    const r = rig({ contextTokens: 4200 });
    const first = await r.run(seat(), 'resume');
    expect(first.params.resume).toBeUndefined();
    expect(first.params.prompt).toBe(BRIEF);
    expect(await r.anchors.get(seatSessionKey(seat()))).toMatchObject({
      providerSessionId: 'session-1',
      endReason: 'delivered',
      status: 'ended',
      baseline: { contextTokens: 4200 },
    });
    expect(r.skipped()).toEqual([]);
  });

  it('resumes its last accepted session in the next round, as a fork, on the whole current brief', async () => {
    const r = rig();
    const first = await r.run(seat(), 'resume');
    const second = await r.run(seat({ cycle: 2 }), 'resume');
    expect(second.params).toMatchObject({
      resume: 'session-1',
      forkSession: true,
      resumeLink: { harness: 'claude_code', model: MODEL },
      freshPrompt: BRIEF,
    });
    expect(second.params.prompt.endsWith(BRIEF)).toBe(true);
    expect(second.params.prompt).toContain('the brief is right');
    expect((await r.anchors.get(seatSessionKey(seat({ cycle: 2 }))))?.providerSessionId).toBe(
      'session-2',
    );
    expect((await r.anchors.get(seatSessionKey(seat())))?.providerSessionId).toBe('session-1');
    expect(resumedEvents()).toEqual([
      expect.objectContaining({
        trigger: 'next_round',
        fromCycle: 1,
        providerSessionId: 'session-1',
        previousActivityRecordId: first.record,
        fork: true,
        endReason: 'delivered',
      }),
    ]);
  });

  it('a tool that does not fork carries the same session on', async () => {
    const r = rig({ harness: 'dsh' });
    await r.run(seat(), 'resume');
    const second = await r.run(seat({ cycle: 2 }), 'resume');
    expect(second.params.resume).toBe('session-1');
    expect(second.params.forkSession).toBeUndefined();
    const third = await r.run(seat({ cycle: 3 }), 'resume');
    expect(third.params.resume).toBe('session-1');
    expect(resumedEvents().map((payload) => payload.fromCycle)).toEqual([1, 2]);
  });

  it.each([
    ['fresh', 'fresh'],
    ['fresh', 'resume'],
    ['resume', 'fresh'],
    ['resume', 'resume'],
  ] as const)('doer %s, reviewer %s: each role resumes only its own session', async (doer, reviewer) => {
    const r = rig();
    await r.run(seat(), doer);
    await r.run(seat(REVIEWER), reviewer);
    const doerNext = await r.run(seat({ cycle: 2 }), doer);
    const reviewerNext = await r.run(seat({ ...REVIEWER, cycle: 2 }), reviewer);
    expect(doerNext.params.resume).toBe(doer === 'resume' ? 'session-1' : undefined);
    expect(reviewerNext.params.resume).toBe(reviewer === 'resume' ? 'session-2' : undefined);
  });

  it('another phase and another panel member are other seats: nothing to resume', async () => {
    const r = rig();
    await r.run(seat(), 'resume');
    const otherPhase = await r.run(
      seat({ stepId: 'phases--P2--developer', phaseId: 'P2', cycle: 2 }),
      'resume',
    );
    const member = await r.run(
      seat({ stepId: 'phases--P1--developer~m2', member: 'm2', cycle: 2 }),
      'resume',
    );
    expect(otherPhase.params.resume).toBeUndefined();
    expect(member.params.resume).toBeUndefined();
    expect(r.skipped().map((fields) => fields['reason'])).toEqual(['no_anchor', 'no_anchor']);
  });

  it('a round the role did not run in leaves its session for the round after', async () => {
    const r = rig();
    await r.run(seat(), 'resume');
    const third = await r.run(seat({ cycle: 3 }), 'resume');
    expect(third.params.resume).toBe('session-1');
    expect(resumedEvents()).toEqual([expect.objectContaining({ fromCycle: 1 })]);
  });

  it('a retry of a delivered attempt of the same round starts fresh', async () => {
    const r = rig();
    await r.run(seat(), 'resume');
    await r.run(seat({ cycle: 2 }), 'resume');
    const again = await r.run(seat({ cycle: 2 }), 'resume');
    expect(again.params.resume).toBeUndefined();
    expect(again.params.prompt).toBe(BRIEF);
  });

  it('a session whose record was not accepted is not resumed', async () => {
    const r = rig();
    const first = await r.run(seat(), 'resume');
    r.unaccepted.add(first.record);
    const second = await r.run(seat({ cycle: 2 }), 'resume');
    expect(second.params.resume).toBeUndefined();
    expect(second.params.prompt).toBe(BRIEF);
    expect(r.skipped()).toEqual([
      expect.objectContaining({
        reason: 'not_accepted',
        requested: 'resume',
        trigger: 'next_round',
        fromCycle: 1,
      }),
    ]);
  });

  it('a changed model starts fresh', async () => {
    const r = rig();
    await r.run(seat(), 'resume');
    const second = await r.run(seat({ cycle: 2 }), 'resume', { model: 'claude-sonnet-5-6' });
    expect(second.params.resume).toBeUndefined();
    expect(r.skipped()).toEqual([expect.objectContaining({ reason: 'tuple_mismatch' })]);
  });

  it('a tool that cannot resume starts fresh, and says so', async () => {
    const r = rig({ harness: 'grok' });
    await r.run(seat(), 'resume');
    const second = await r.run(seat({ cycle: 2 }), 'resume');
    expect(second.params.resume).toBeUndefined();
    expect(r.skipped()).toEqual([expect.objectContaining({ reason: 'harness_cannot_resume' })]);
  });

  it('a session grown past the model’s window starts fresh', async () => {
    const r = rig({ contextTokens: 200_000 });
    await r.run(seat(), 'resume', { contextWindow: 200_000 });
    const second = await r.run(seat({ cycle: 2 }), 'resume', { contextWindow: 200_000 });
    expect(second.params.resume).toBeUndefined();
    expect(second.params.prompt).toBe(BRIEF);
    expect(r.skipped()).toEqual([expect.objectContaining({ reason: 'context_window' })]);
  });

  it('a session still inside the window is resumed', async () => {
    const r = rig({ contextTokens: 150_000 });
    await r.run(seat(), 'resume', { contextWindow: 200_000 });
    const second = await r.run(seat({ cycle: 2 }), 'resume', { contextWindow: 200_000 });
    expect(second.params.resume).toBe('session-1');
  });

  it('a failed next attempt leaves the accepted session for the attempt after it', async () => {
    const r = rig({ outcomes: ['deliver', 'fail', 'deliver'] });
    await r.run(seat(), 'resume');
    await expect(r.run(seat({ cycle: 2 }), 'resume')).rejects.toThrow(
      'the model stopped answering',
    );
    expect(await r.anchors.get(seatSessionKey(seat({ cycle: 2 })))).toMatchObject({
      providerSessionId: null,
      endReason: 'failed',
    });
    expect((await r.anchors.get(seatSessionKey(seat())))?.providerSessionId).toBe('session-1');
    const recovered = await r.run(seat({ cycle: 2 }), 'resume');
    expect(recovered.params).toMatchObject({ resume: 'session-1', forkSession: true });
    expect((await r.anchors.get(seatSessionKey(seat({ cycle: 2 }))))?.endReason).toBe('delivered');
  });

  it('an interruption in the round resumes the round’s own session, by the interruption’s rule', async () => {
    const r = rig({ outcomes: ['deliver', 'interrupt', 'deliver'] });
    await r.run(seat(), 'resume');
    await expect(r.run(seat({ cycle: 2 }), 'resume')).rejects.toBeInstanceOf(
      WorkerInterruptedError,
    );
    const carried = await r.run(seat({ cycle: 2 }), 'resume');
    expect(carried.params.resume).toBe('session-2');
    expect(carried.params.prompt).toContain('interrupted');
    expect(carried.params.freshPrompt).toBe(BRIEF);
    expect(resumedEvents().map((payload) => payload.trigger)).toEqual(['next_round', undefined]);
  });

  it('a person’s carry-on keeps its own rule: its message, or its fresh section', async () => {
    const r = rig();
    await r.run(seat(), 'resume');
    const decided: boolean[] = [];
    const carried = await r.run(
      seat({ cycle: 2 }),
      'resume',
      {},
      {
        continuation: {
          message: 'carry on as we agreed',
          freshSection: 'What the person said: carry on.',
          onResumeDecided: (resumed) => decided.push(resumed),
        },
      },
    );
    expect(carried.params.resume).toBeUndefined();
    expect(carried.params.prompt).toBe(`${BRIEF}\n\nWhat the person said: carry on.`);
    expect(decided).toEqual([false]);
  });

  it('a redo clears the kept sessions: the step starts fresh again', async () => {
    const r = rig();
    await r.run(seat(), 'resume');
    expect(await r.driver.clearChangeRequest('cr')).toBe(1);
    const second = await r.run(seat({ cycle: 2 }), 'resume');
    expect(second.params.resume).toBeUndefined();
    expect(r.skipped()).toEqual([expect.objectContaining({ reason: 'no_anchor' })]);
  });
});

describe('a resume the provider refuses', () => {
  it('falls back once to a fresh run on the full brief: one delivery, one anchor', async () => {
    const r = rig();
    await r.run(seat(), 'resume');
    r.gone.add('session-1');
    const second = await r.run(seat({ cycle: 2 }), 'resume');
    expect(r.calls.slice(1).map((call) => [call.resume, call.prompt === BRIEF])).toEqual([
      ['session-1', false],
      [undefined, true],
    ]);
    expect(second.params.freshPrompt).toBeUndefined();
    expect(second.params.forkSession).toBeUndefined();
    expect(second.result.sessionId).toBe('session-2');
    expect(await r.anchors.get(seatSessionKey(seat({ cycle: 2 })))).toMatchObject({
      providerSessionId: 'session-2',
      endReason: 'delivered',
      activityRecordId: second.record,
    });
    expect(r.skipped()).toEqual([
      expect.objectContaining({
        reason: 'resume_refused',
        requested: 'resume',
        providerSessionId: 'session-1',
      }),
    ]);
  });

  it('an interrupted session the provider lost starts fresh too', async () => {
    const r = rig({ outcomes: ['interrupt', 'deliver'] });
    await expect(r.run(seat(), 'fresh')).rejects.toBeInstanceOf(WorkerInterruptedError);
    r.gone.add('session-1');
    const again = await r.run(seat(), 'fresh');
    expect(r.calls.map((call) => call.resume)).toEqual([undefined, 'session-1', undefined]);
    expect(again.params.prompt).toBe(BRIEF);
  });

  it('never runs again once a session started: a late refusal is the run’s error', async () => {
    const r = rig({ outcomes: ['deliver', 'refuse_late'] });
    await r.run(seat(), 'resume');
    await expect(r.run(seat({ cycle: 2 }), 'resume')).rejects.toBeInstanceOf(ResumeRefusedError);
    expect(r.calls).toHaveLength(2);
  });
});

describe('a look-only role on a tool that checks instead of holding', () => {
  const COPY = '/wt.look-only/kept';
  const kept = (isKept: boolean): Partial<RunParams> => ({
    subscription: {
      holder: 'rec',
      links: [],
      lookOnlyCopy: {
        open: async () => ({ path: COPY, start: { head: 'h', tree: 't', index: 'i' }, refs: 'r' }),
        changes: async () => ({ paths: [], indexMoved: false, headMoved: false }),
        remove: () => Promise.resolve(),
        ...(isKept && { kept: true }),
      },
    },
  });

  it.each([
    ['fresh', 'fresh'],
    ['fresh', 'resume'],
    ['resume', 'fresh'],
    ['resume', 'resume'],
  ] as const)('doer %s, reviewer %s: the doer in the worktree, the reviewer in its copy', async (doer, reviewer) => {
    const r = rig({ harness: 'codex', cwd: COPY });
    await r.run(seat(), doer);
    await r.run(seat(REVIEWER), reviewer, kept(reviewer === 'resume'));
    expect((await r.anchors.get(seatSessionKey(seat())))?.tuple).toMatchObject({
      lookOnly: false,
      cwd: '/wt',
    });
    const doerNext = await r.run(seat({ cycle: 2 }), doer);
    const reviewerNext = await r.run(
      seat({ ...REVIEWER, cycle: 2 }),
      reviewer,
      kept(reviewer === 'resume'),
    );
    expect(doerNext.params.resume).toBe(doer === 'resume' ? 'session-1' : undefined);
    expect(reviewerNext.params.resume).toBe(reviewer === 'resume' ? 'session-2' : undefined);
    expect(doerNext.params.forkSession).toBeUndefined();
  });

  it('resumes the session it ran in its kept copy', async () => {
    const r = rig({ harness: 'codex', lookOnly: true, cwd: COPY });
    await r.run(seat(REVIEWER), 'resume', kept(true));
    expect((await r.anchors.get(seatSessionKey(seat(REVIEWER))))?.tuple).toMatchObject({
      lookOnly: true,
      cwd: COPY,
    });
    const second = await r.run(seat({ ...REVIEWER, cycle: 2 }), 'resume', kept(true));
    expect(second.params.resume).toBe('session-1');
    expect(second.params.forkSession).toBeUndefined();
  });

  it('never resumes a look-only session whose copy is not kept', async () => {
    const r = rig({ harness: 'codex', lookOnly: true, cwd: COPY });
    await r.run(seat(REVIEWER), 'resume', kept(false));
    const second = await r.run(seat({ ...REVIEWER, cycle: 2 }), 'resume', kept(false));
    expect(second.params.resume).toBeUndefined();
    expect(r.skipped()).toEqual([expect.objectContaining({ reason: 'tuple_mismatch' })]);
  });
});
