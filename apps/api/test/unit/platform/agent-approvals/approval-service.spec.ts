// The approval service on fakes (_plans/change-request-agent-interface.md, 2.2–2.4, 2.6, 2.8):
// request → approve runs once; reject; withdraw; expiry; dedupe; two concurrent approves; approve
// vs. reject; approve vs. expiry; a crash after the side effect and before the result is recorded,
// recovered once; stale — the subject moved between two otherwise valid targets.

import { randomUUID } from 'node:crypto';

import { approvalRequestWireSchema, needsApprovalResultSchema } from '@rogo/api-schemas';
import { beforeEach, describe, expect, it } from 'vitest';

import { InMemoryApprovalRequests } from '../../../../src/platform/core/agent-approvals/__fakes__/InMemoryApprovalRequests.js';
import type { ApprovalResult } from '../../../../src/platform/core/agent-approvals/ApprovalRequests.port.js';
import {
  type ApprovalCall,
  ApprovalForbiddenError,
  ApprovalNotFoundError,
  ApprovalService,
  ApprovalUnknownToolError,
  approvalRequesterSub,
} from '../../../../src/platform/core/agent-approvals/ApprovalService.js';
import {
  type ApprovalEffect,
  type ApprovalExecution,
  ApprovalExecutionError,
  type ApprovalExecutor,
  ApprovalExecutorRegistry,
  assertFactsUnchanged,
} from '../../../../src/platform/core/agent-approvals/executors.js';
import { EVERYONE } from '../../../_helpers/tool-call.js';

const MINUTE = 60_000;
const SYSTEM = 'system-ops';
const PERSON = 'person-1';

// A subject whose parked gate moves: the redo the tool files is keyed by the execution id, so a
// repeat finds its own outcome.
class Subject {
  gate = { step: 'plan_review', cycle: 1 };
  readonly redos = new Map<string, { step: string }>();
  runs = 0;
  // Throws once, after the effect, when set.
  throwAfterEffect = false;
  // Throws once, before any effect, when set.
  throwBeforeEffect: Error | null = null;
  effectCheckThrows = false;
}

function redoExecutor(subject: Subject): ApprovalExecutor {
  return {
    describe: (request) => `Redo ${String(request.args['step'])} of ${request.subject.id}`,
    run: (execution: ApprovalExecution) => {
      subject.runs += 1;
      if (subject.throwBeforeEffect !== null) {
        const error = subject.throwBeforeEffect;
        subject.throwBeforeEffect = null;
        return Promise.reject(error);
      }
      assertFactsUnchanged(execution.request.facts, { gate: subject.gate });
      const existing = subject.redos.get(execution.executionId);
      if (existing !== undefined) return Promise.resolve({ redo: existing, reused: true });
      const redo = { step: String(execution.request.args['step']) };
      subject.redos.set(execution.executionId, redo);
      if (subject.throwAfterEffect) {
        subject.throwAfterEffect = false;
        return Promise.reject(new Error('connection reset after the write'));
      }
      return Promise.resolve({ redo });
    },
    effectOf: (execution): Promise<ApprovalEffect> => {
      if (subject.effectCheckThrows) return Promise.reject(new Error('cannot tell'));
      const redo = subject.redos.get(execution.executionId);
      return Promise.resolve(
        redo === undefined ? { status: 'not_done' } : { status: 'done', output: { redo } },
      );
    },
  };
}

// The store with a crash between the side effect and the recorded result: `finish` fails while
// `crashOnFinish` is set.
class CrashingStore extends InMemoryApprovalRequests {
  crashOnFinish = false;

  override finish(
    id: string,
    executionId: string,
    outcome: { status: 'approved' | 'failed'; result: ApprovalResult; at: Date },
  ) {
    if (this.crashOnFinish) return Promise.reject(new Error('process died'));
    return super.finish(id, executionId, outcome);
  }
}

describe('ApprovalService', () => {
  let clock: number;
  let store: CrashingStore;
  let registry: ApprovalExecutorRegistry;
  let subject: Subject;
  let service: ApprovalService;
  const subjectId = randomUUID();

  function call(overrides: Partial<ApprovalCall> = {}): ApprovalCall {
    return {
      subject: { kind: 'change_request', id: subjectId },
      tool: 'redo_from_step',
      args: { step: 'plan_review' },
      facts: { gate: { step: 'plan_review', cycle: 1 } },
      reason: 'the plan review parked on a flaky check',
      requestedBy: SYSTEM,
      ...overrides,
    };
  }

  function makeService(holder = 'api-1'): ApprovalService {
    return new ApprovalService({
      store,
      executors: registry,
      linkOf: (id) => `http://web.test/approvals/${id}`,
      holder,
      ttlMs: 60 * MINUTE,
      recoverAfterMs: 5 * MINUTE,
      now: () => new Date(clock),
    });
  }

  beforeEach(() => {
    clock = Date.parse('2026-10-15T12:00:00.000Z');
    store = new CrashingStore();
    registry = new ApprovalExecutorRegistry();
    subject = new Subject();
    registry.register('redo_from_step', redoExecutor(subject));
    service = makeService();
  });

  it('a gated call is stored and answered needs_approval; nothing runs', async () => {
    const { result, request, created } = await service.request(call());
    expect(created).toBe(true);
    expect(needsApprovalResultSchema.parse(result)).toEqual({
      status: 'needs_approval',
      requestId: request.id,
      summary: `Redo plan_review of ${subjectId}`,
      approveUrl: `http://web.test/approvals/${request.id}`,
    });
    expect(request.status).toBe('pending');
    expect(request.expiresAt.getTime()).toBe(clock + 60 * MINUTE);
    expect(subject.runs).toBe(0);
  });

  it('request → approve runs the stored call once and records it', async () => {
    const { request } = await service.request(call());
    const decision = await service.approve(request.id, PERSON, EVERYONE);
    expect(decision.changed).toBe(true);
    expect(decision.request).toMatchObject({
      status: 'approved',
      decidedBy: PERSON,
      result: { code: 'done', output: { redo: { step: 'plan_review' } } },
    });
    expect(decision.request.executionId).not.toBeNull();
    expect(subject.runs).toBe(1);
    expect([...subject.redos.keys()]).toEqual([decision.request.executionId]);

    // Approving or rejecting it again is a no-op that returns the outcome.
    const again = await service.approve(request.id, 'person-2', EVERYONE);
    expect(again).toMatchObject({ changed: false, request: { status: 'approved' } });
    const rejected = await service.reject(request.id, 'person-2');
    expect(rejected).toMatchObject({ changed: false, request: { status: 'approved' } });
    expect(subject.runs).toBe(1);
  });

  it('the view is the wire shape, with the tool in words', async () => {
    const { request } = await service.request(call());
    const { request: approved } = await service.approve(request.id, PERSON, EVERYONE);
    const view = approvalRequestWireSchema.parse(service.view(approved));
    expect(view).toMatchObject({
      id: request.id,
      subject: { kind: 'change_request', id: subjectId },
      tool: 'redo_from_step',
      toolSays: `Redo plan_review of ${subjectId}`,
      approveUrl: `http://web.test/approvals/${request.id}`,
      status: 'approved',
      decidedBy: PERSON,
      requestedBy: SYSTEM,
    });
  });

  it('dedupe: an identical call while pending returns the same request; different args a new one', async () => {
    const first = await service.request(call());
    const again = await service.request(call());
    expect(again.created).toBe(false);
    expect(again.result.requestId).toBe(first.request.id);

    const other = await service.request(call({ args: { step: 'implementation' } }));
    expect(other.created).toBe(true);
    expect(other.request.id).not.toBe(first.request.id);
    // Nothing merged: both wait, each with its own args.
    expect((await service.list({ status: ['pending'] })).map((r) => r.args)).toEqual(
      expect.arrayContaining([{ step: 'plan_review' }, { step: 'implementation' }]),
    );

    // Once decided, the same call is a new request.
    await service.reject(first.request.id, PERSON);
    const after = await service.request(call());
    expect(after.created).toBe(true);
  });

  it('a tool with no executor is refused, and nothing is stored', async () => {
    await expect(service.request(call({ tool: 'nope' }))).rejects.toBeInstanceOf(
      ApprovalUnknownToolError,
    );
    expect(store.all()).toHaveLength(0);
  });

  it('reject: nothing runs, and a later approve is a no-op', async () => {
    const { request } = await service.request(call());
    const rejected = await service.reject(request.id, PERSON);
    expect(rejected).toMatchObject({
      changed: true,
      request: { status: 'rejected', decidedBy: PERSON },
    });
    const approve = await service.approve(request.id, PERSON, EVERYONE);
    expect(approve).toMatchObject({ changed: false, request: { status: 'rejected' } });
    expect(subject.runs).toBe(0);
  });

  it('withdraw: only the requester, only while pending', async () => {
    const { request } = await service.request(call());
    await expect(service.withdraw(request.id, 'another-system')).rejects.toBeInstanceOf(
      ApprovalForbiddenError,
    );
    const withdrawn = await service.withdraw(request.id, SYSTEM);
    expect(withdrawn).toMatchObject({
      changed: true,
      request: { status: 'withdrawn', decidedBy: SYSTEM },
    });
    expect(await service.approve(request.id, PERSON, EVERYONE)).toMatchObject({ changed: false });
    expect(subject.runs).toBe(0);

    // An approved request is not withdrawn.
    const next = await service.request(call({ args: { step: 'x' } }));
    await service.approve(next.request.id, PERSON, EVERYONE);
    expect(await service.withdraw(next.request.id, SYSTEM)).toMatchObject({
      changed: false,
      request: { status: 'approved' },
    });
  });

  describe('the person behind a requester', () => {
    const sub = 'auth0|tenant:ada:team';
    const conversation = 'ABCDEFAB-1234-5678-9ABC-ABCDEFABCDEF';
    const origins = [
      { way: 'raw', id: sub },
      { way: 'Claude Code', id: `via:editor:claude_code:${sub}` },
      { way: 'Codex', id: `via:editor:codex:${sub}` },
      { way: 'conversation', id: `via:${conversation}:${sub}` },
    ];

    it.each([
      ...origins.map((origin) => ({ id: origin.id, expected: sub })),
      { id: 'system:ops:tenant', expected: null },
      { id: '', expected: null },
      { id: `via:editor:unknown:${sub}`, expected: null },
      { id: 'via:editor:codex:', expected: null },
      { id: `via:not-a-uuid:${sub}`, expected: null },
      { id: `via:${conversation}:`, expected: null },
    ])('decodes $id without guessing a malformed encoding', ({ id, expected }) => {
      expect(approvalRequesterSub(id)).toBe(expected);
    });

    it.each(
      origins,
    )('withdraws a request from $way through every other origin as the same person', async (origin) => {
      for (const caller of origins) {
        const { request } = await service.request(call({ requestedBy: origin.id }));
        expect(request.requestedBySub).toBe(sub);
        expect(await service.withdraw(request.id, caller.id)).toMatchObject({
          changed: true,
          request: {
            status: 'withdrawn',
            requestedBy: origin.id,
            requestedBySub: sub,
            decidedBy: sub,
          },
        });
      }
      expect(subject.runs).toBe(0);
    });

    it('refuses another person, a suffix match and a malformed via requester without changing the request', async () => {
      const { request } = await service.request(
        call({ requestedBy: `via:${conversation}:${sub}` }),
      );
      for (const caller of [
        `via:editor:codex:other:${sub}`,
        'auth0|ada:team',
        `via:editor:unknown:${sub}`,
      ]) {
        await expect(service.withdraw(request.id, caller)).rejects.toBeInstanceOf(
          ApprovalForbiddenError,
        );
      }
      expect(await service.get(request.id)).toEqual(request);
      const malformed = await service.request(call({ requestedBy: `via:not-a-uuid:${sub}` }));
      expect(malformed.request.requestedBySub).toBeNull();
      await expect(
        service.withdraw(malformed.request.id, malformed.request.requestedBy),
      ).rejects.toBeInstanceOf(ApprovalForbiddenError);
      await expect(
        service.withdraw(malformed.request.id, `via:editor:codex:${sub}`),
      ).rejects.toBeInstanceOf(ApprovalForbiddenError);
      expect(await service.get(malformed.request.id)).toEqual(malformed.request);
    });

    it('keeps System ownership exact, with no person subject and its own decidedBy', async () => {
      const requestedBy = 'system:ops:tenant';
      const { request } = await service.request(call({ requestedBy }));
      expect(request.requestedBySub).toBeNull();
      await expect(
        service.withdraw(request.id, `via:editor:codex:${requestedBy}`),
      ).rejects.toBeInstanceOf(ApprovalForbiddenError);
      await expect(service.withdraw(request.id, 'system:another')).rejects.toBeInstanceOf(
        ApprovalForbiddenError,
      );
      expect(await service.withdraw(request.id, requestedBy)).toMatchObject({
        changed: true,
        request: { status: 'withdrawn', decidedBy: requestedBy },
      });
    });

    it('passes a person filter and tied-timestamp cursor through the service', async () => {
      const mine = [];
      for (const origin of origins)
        mine.push((await service.request(call({ requestedBy: origin.id }))).request);
      const ordered = mine.toSorted((a, b) => b.id.localeCompare(a.id));
      const page = await service.list({ requestedBySub: sub, limit: 2 });
      expect(page.map((row) => row.id)).toEqual(ordered.slice(0, 2).map((row) => row.id));
      const last = page.at(-1);
      if (last === undefined) throw new Error('no first page');
      const next = await service.list({
        requestedBySub: sub,
        limit: 2,
        before: { createdAt: last.createdAt, id: last.id },
      });
      expect(next.map((row) => row.id)).toEqual(ordered.slice(2).map((row) => row.id));
    });
  });

  it('an unknown request is not found', async () => {
    await expect(service.approve(randomUUID(), PERSON, EVERYONE)).rejects.toBeInstanceOf(
      ApprovalNotFoundError,
    );
  });

  it('expiry: the sweep expires pending requests past expiresAt; approve then does nothing', async () => {
    const { request } = await service.request(call());
    const live = await service.request(call({ args: { step: 'y' }, ttlMs: 120 * MINUTE }));
    clock += 61 * MINUTE;
    expect(await service.sweep()).toEqual({ expired: 1, recovered: 0 });
    expect((await service.get(request.id))?.status).toBe('expired');
    expect((await service.get(live.request.id))?.status).toBe('pending');
    expect(await service.approve(request.id, PERSON, EVERYONE)).toMatchObject({
      changed: false,
      request: { status: 'expired' },
    });
    expect(subject.runs).toBe(0);
  });

  it('approve vs. expiry: a request past its time that the sweep has not reached expires on approve', async () => {
    const { request } = await service.request(call());
    clock += 60 * MINUTE;
    const decision = await service.approve(request.id, PERSON, EVERYONE);
    expect(decision).toMatchObject({ changed: false, request: { status: 'expired' } });
    expect(subject.runs).toBe(0);
  });

  it('approve vs. expiry, racing: one outcome', async () => {
    const { request } = await service.request(call());
    clock += 60 * MINUTE - 1;
    const sweeper = makeService('api-2');
    const [approved] = await Promise.all([
      service.approve(request.id, PERSON, EVERYONE),
      (async () => {
        clock += 1;
        await sweeper.expireDue();
      })(),
    ]);
    const stored = await service.get(request.id);
    expect(['approved', 'expired']).toContain(stored?.status);
    expect(subject.runs).toBe(stored?.status === 'approved' ? 1 : 0);
    expect(approved.request.status).toBe(stored?.status);
  });

  it('two concurrent approves: the call runs once, both see the outcome', async () => {
    const { request } = await service.request(call());
    const decisions = await Promise.all([
      service.approve(request.id, PERSON, EVERYONE),
      service.approve(request.id, 'person-2', EVERYONE),
      service.approve(request.id, 'person-3', EVERYONE),
    ]);
    expect(decisions.filter((decision) => decision.changed)).toHaveLength(1);
    expect(subject.runs).toBe(1);
    expect(subject.redos.size).toBe(1);
    const stored = await service.get(request.id);
    expect(stored?.status).toBe('approved');
  });

  it('approve vs. reject: one outcome', async () => {
    const { request } = await service.request(call());
    const [approved, rejected] = await Promise.all([
      service.approve(request.id, PERSON, EVERYONE),
      service.reject(request.id, 'person-2'),
    ]);
    expect([approved, rejected].filter((decision) => decision.changed)).toHaveLength(1);
    const stored = await service.get(request.id);
    expect(subject.runs).toBe(stored?.status === 'approved' ? 1 : 0);
    expect(['approved', 'rejected']).toContain(stored?.status);
  });

  it('stale: the subject moved between two valid targets — refused, nothing done', async () => {
    const { request } = await service.request(call());
    // The gate re-parked on the next cycle: still a valid redo target, but not the one asked for.
    subject.gate = { step: 'plan_review', cycle: 2 };
    const decision = await service.approve(request.id, PERSON, EVERYONE);
    expect(decision.changed).toBe(true);
    expect(decision.request.status).toBe('failed');
    expect(decision.request.result).toMatchObject({
      code: 'stale',
      expected: { gate: { step: 'plan_review', cycle: 1 } },
      actual: { gate: { step: 'plan_review', cycle: 2 } },
    });
    expect(subject.redos.size).toBe(0);
  });

  it('a crash after the side effect and before the result is recorded is recovered once', async () => {
    const { request } = await service.request(call());
    store.crashOnFinish = true;
    await expect(service.approve(request.id, PERSON, EVERYONE)).rejects.toThrow('process died');
    store.crashOnFinish = false;
    const claimed = await service.get(request.id);
    expect(claimed?.status).toBe('claimed');
    expect(subject.redos.size).toBe(1);

    // Too fresh for the sweep: an execution takes seconds, so a young claim may still be running.
    expect(await service.recover()).toBe(0);

    clock += 6 * MINUTE;
    // Two api processes boot at once: one recovers it.
    const other = makeService('api-2');
    const recovered = await Promise.all([service.recover(), other.recover()]);
    expect(recovered.reduce((a, b) => a + b, 0)).toBe(1);
    const stored = await service.get(request.id);
    expect(stored).toMatchObject({
      status: 'approved',
      executionId: claimed?.executionId,
      result: { code: 'done', recovered: true, output: { redo: { step: 'plan_review' } } },
    });
    // The effect happened once; recovery did not run the call again.
    expect(subject.runs).toBe(1);
    expect(subject.redos.size).toBe(1);
    expect(await service.recover(0)).toBe(0);
  });

  it('a claim interrupted before the side effect is run by recovery, with the same execution id', async () => {
    const { request } = await service.request(call());
    // The claim is made, then the process dies before the executor runs.
    const executionId = randomUUID();
    await store.claim(request.id, { decidedBy: PERSON, executionId, at: new Date(clock) });
    clock += 6 * MINUTE;
    expect(await service.sweep()).toEqual({ expired: 0, recovered: 1 });
    expect(await service.get(request.id)).toMatchObject({
      status: 'approved',
      executionId,
      result: { code: 'done', recovered: true },
    });
    expect([...subject.redos.keys()]).toEqual([executionId]);
  });

  it('a call that throws after its effect is recorded approved, from effectOf', async () => {
    const { request } = await service.request(call());
    subject.throwAfterEffect = true;
    const decision = await service.approve(request.id, PERSON, EVERYONE);
    expect(decision.request).toMatchObject({ status: 'approved', result: { code: 'done' } });
    expect(subject.redos.size).toBe(1);
  });

  it('a call that throws before any effect is failed, with no effect recorded', async () => {
    const { request } = await service.request(call());
    subject.throwBeforeEffect = new Error('temporal unavailable');
    const decision = await service.approve(request.id, PERSON, EVERYONE);
    expect(decision.request.status).toBe('failed');
    expect(decision.request.result).toEqual({ code: 'failed', message: 'temporal unavailable' });
  });

  it('a partial failure is failed, and the row says what happened', async () => {
    const { request } = await service.request(call());
    subject.throwBeforeEffect = new ApprovalExecutionError('the redo was filed but not signalled', {
      redoRequestId: 'r-1',
    });
    const decision = await service.approve(request.id, PERSON, EVERYONE);
    expect(decision.request).toMatchObject({
      status: 'failed',
      result: {
        code: 'failed',
        message: 'the redo was filed but not signalled',
        effect: { redoRequestId: 'r-1' },
      },
    });
  });

  it('when neither the call nor the effect check can say, the request stays claimed for recovery', async () => {
    const { request } = await service.request(call());
    subject.throwBeforeEffect = new Error('boom');
    subject.effectCheckThrows = true;
    const decision = await service.approve(request.id, PERSON, EVERYONE);
    expect(decision.request.status).toBe('claimed');
    subject.effectCheckThrows = false;
    clock += 6 * MINUTE;
    expect(await service.recover()).toBe(1);
    expect((await service.get(request.id))?.status).toBe('approved');
  });

  it('a claim whose tool has no executor in this process is left claimed', async () => {
    const { request } = await service.request(call());
    await store.claim(request.id, {
      decidedBy: PERSON,
      executionId: randomUUID(),
      at: new Date(clock),
    });
    const bare = new ApprovalService({
      store,
      executors: new ApprovalExecutorRegistry(),
      linkOf: (id) => id,
      holder: 'api-3',
      now: () => new Date(clock),
    });
    clock += 6 * MINUTE;
    expect(await bare.recover()).toBe(0);
    expect((await service.get(request.id))?.status).toBe('claimed');
  });

  it('one sweep at a time across processes', async () => {
    expect(await store.takeLease('api-2', MINUTE)).toBe(true);
    expect(await service.sweep()).toBeNull();
    await store.releaseLease('api-2');
    expect(await service.sweep()).toEqual({ expired: 0, recovered: 0 });
  });

  it('a second registration of a tool name is refused', () => {
    expect(() => {
      registry.register('redo_from_step', redoExecutor(subject));
    }).toThrow(/already registered/);
  });

  // 11-rogo-toolsets A2–A3: the terminal-status observer and the wait on a decision.
  describe('onSettled and awaitDecision', () => {
    it('tells each listener once per final status — approve, reject, expiry, recovery — never for a no-op', async () => {
      const told: { id: string; status: string }[] = [];
      service.onSettled((request) => {
        told.push({ id: request.id, status: request.status });
      });
      const approved = (await service.request(call())).request;
      await service.approve(approved.id, PERSON, EVERYONE);
      await service.approve(approved.id, PERSON, EVERYONE);
      const rejected = (await service.request(call({ args: { step: 'other' } }))).request;
      await service.reject(rejected.id, PERSON);
      await service.reject(rejected.id, PERSON);
      const expiring = (await service.request(call({ args: { step: 'late' } }))).request;
      clock += 61 * MINUTE;
      await service.expireDue();
      const recovering = (await service.request(call({ args: { step: 'cut' } }))).request;
      await store.claim(recovering.id, {
        decidedBy: PERSON,
        executionId: randomUUID(),
        at: new Date(clock - 10 * MINUTE),
      });
      await service.recover();
      await Promise.resolve();
      await Promise.resolve();
      expect(told).toEqual([
        { id: approved.id, status: 'approved' },
        { id: rejected.id, status: 'rejected' },
        { id: expiring.id, status: 'expired' },
        { id: recovering.id, status: 'approved' },
      ]);
    });

    it('a listener that throws is logged, and the decision stands', async () => {
      service.onSettled(() => {
        throw new Error('listener down');
      });
      const { request } = await service.request(call());
      const decision = await service.approve(request.id, PERSON, EVERYONE);
      expect(decision.request.status).toBe('approved');
    });

    it('awaitDecision answers the decision made while it waits', async () => {
      const { request } = await service.request(call());
      const waiting = service.awaitDecision(request.id, { maxMs: 60_000 });
      await service.reject(request.id, PERSON);
      expect(await waiting).toMatchObject({ id: request.id, status: 'rejected' });
    });

    it('awaitDecision answers a request already decided at once, and the request as it stands at its cap', async () => {
      const decided = (await service.request(call())).request;
      await service.approve(decided.id, PERSON, EVERYONE);
      expect(await service.awaitDecision(decided.id, { maxMs: 60_000 })).toMatchObject({
        status: 'approved',
      });
      const open = (await service.request(call({ args: { step: 'open' } }))).request;
      expect(await service.awaitDecision(open.id, { maxMs: 5 })).toMatchObject({
        status: 'pending',
      });
      expect(await service.awaitDecision(randomUUID(), { maxMs: 5 })).toBeNull();
    });

    it('awaitDecision sees a decision made in another process through the store', async () => {
      const other = new ApprovalService({
        store,
        executors: registry,
        linkOf: (id) => `http://web.test/approvals/${id}`,
        holder: 'api-2',
        decisionPollMs: 5,
        now: () => new Date(clock),
      });
      const { request } = await service.request(call());
      const waiting = other.awaitDecision(request.id, { maxMs: 60_000 });
      await service.reject(request.id, PERSON);
      expect(await waiting).toMatchObject({ status: 'rejected' });
    });
  });
});
