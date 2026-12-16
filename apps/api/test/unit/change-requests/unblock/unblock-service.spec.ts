// `unblock_cr` on the fakes (_plans/dispatcher-keeps-work-moving.md, Phase 3 verification): one spec
// per table row; a transient error retried within its allowance and the same failure moving to
// escalate sooner; the same act on an unchanged block moving to the next act; a row switched off
// recording and not acting; an unknown class never acting alone; the interrupted row as the
// Dispatcher's rule 3 did it (its owner, its bound, once per park, re-read before the signal,
// unrecorded never sent, held new work); the gates of 3.8 (grace, a person's touch, a provider
// cooling down, a review gate's park, a person's turn); the read and the act naming the same
// action; concurrent callers sending once; and the history read before, written, and shown.

import { describe, expect, it, vi } from 'vitest';

import type { RedoRequest } from '../../../../src/change-requests/core/ports/RedoRequests.port.js';
import type { UnblockResult } from '../../../../src/change-requests/core/ports/Unblock.port.js';
import { DISPATCH_MAX_INTERRUPT_RESUMES } from '../../../../src/platform/core/domain/settings/dispatcher.js';
import { frozenValue } from '../../../../src/platform/core/domain/settings/frozen.js';
import { GLOBAL_SCOPE } from '../../../../src/platform/core/domain/settings/setting.js';
import { FakeFrozenSettings } from '../../../../src/shared/core/ports/__fakes__/FakeFrozenSettings.js';
import { FakeSettings } from '../../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { CR, failure, harness, MIN, park, stuck, T0 } from './_helpers.js';

const DISPATCHER = 'system:dispatcher';
const SAFE_ON = { rows: { interrupted: true, transient: true, provider_down: true } } as const;

function act(
  h: ReturnType<typeof harness>,
  o: { by?: string; approvedBy?: string; held?: string } = {},
) {
  return h.service.unblock({
    changeRequestId: CR,
    mode: 'act',
    by: o.by ?? DISPATCHER,
    ...(o.approvedBy !== undefined && { approvedBy: o.approvedBy }),
    ...(o.held !== undefined && { held: o.held }),
  });
}

function read(h: ReturnType<typeof harness>) {
  return h.service.unblock({ changeRequestId: CR, mode: 'read', by: 'person-1' });
}

// A later failure of the same step: a new park, a new failed record.
function failedAgain(h: ReturnType<typeof harness>, n: number, message: string, at: Date): void {
  h.clock.now = new Date(at.getTime() + 10 * MIN);
  h.state.facts = stuck({
    attention: { kind: 'step_failed', since: at },
    park: park({ eventId: `cr-wf-1:${String(41 + n)}`, at, reason: message }),
    failure: failure(undefined, {
      recordId: `rec-${String(n + 1)}`,
      attemptNumber: n + 1,
      message,
      causeChain: [message],
    }),
  });
}

describe('unblock_cr: not its own', () => {
  it.each([
    ['a ticket', stuck({ attention: { kind: 'ticket_review', since: T0 } })],
    ['a step-in', stuck({ steppedIn: true })],
    [
      "a person's pause",
      stuck({ status: 'paused', attention: { kind: 'paused_long', since: T0 } }),
    ],
    ['a running change request', stuck({ status: 'implementation', attention: null, park: null })],
    ['a completed one', stuck({ status: 'completed', attention: null, park: null })],
  ])('%s: nothing, and nothing sent', async (_name, facts) => {
    const h = harness(SAFE_ON, facts);
    const out = await act(h);
    expect(out.mine).toBe(false);
    expect(out.action).toBe('none');
    expect(out.outcome).toBe('nothing');
    expect(h.acts.calls).toEqual([]);
    expect(h.resumer.sent).toEqual([]);
  });

  it('a change request that does not exist: nothing, nothing recorded', async () => {
    const h = harness(SAFE_ON, null);
    const out = await read(h);
    expect(out.mine).toBe(false);
    expect(out.why).toBe('no such change request');
    expect(h.history.entries).toEqual([]);
  });
});

describe('unblock_cr: one spec per table row', () => {
  it('interrupted → resumes the park as the Dispatcher', async () => {
    const h = harness(SAFE_ON, stuck({ park: park({ cause: 'interrupted' }), failure: null }));
    const out = await act(h);
    expect(out.row).toBe('interrupted');
    expect(out.action).toBe('resume_interrupted');
    expect(out.alone).toBe(true);
    expect(out.outcome).toBe('acted');
    expect(h.resumer.sent).toEqual([{ changeRequestId: CR, by: DISPATCHER }]);
    expect(h.history.entries[0]).toMatchObject({
      service: 'unblock_cr',
      mode: 'act',
      action: 'resume_interrupted',
      outcome: 'done',
      claimKey: `unblock_cr:${CR}:park:cr-wf-1:41:resume_interrupted`,
    });
  });

  it('transient → retry_step on the failed record, as the caller', async () => {
    const h = harness(SAFE_ON);
    const out = await act(h);
    expect(out.classification?.class).toBe('transient');
    expect(out.action).toBe('retry_step');
    expect(h.acts.calls).toEqual([
      {
        act: 'retry_step',
        changeRequestId: CR,
        by: DISPATCHER,
        request: { failedRecordId: 'rec-1', feedback: null },
      },
    ]);
  });

  it('provider_down → waits while the provider cools down, uses no budget, then retries', async () => {
    const down = failure({ kind: 'unknown', source: 'provider_error', detail: 'exhausted' });
    const h = harness(
      SAFE_ON,
      stuck({ failure: down, provider: { cooling: 'claude_code: exhausted', degraded: null } }),
    );
    const waiting = await act(h);
    expect(waiting.row).toBe('provider_down');
    expect(waiting.action).toBe('wait');
    expect(waiting.outcome).toBe('waiting');
    expect(h.acts.calls).toEqual([]);
    h.state.facts = stuck({ failure: down });
    const back = await act(h);
    expect(back.action).toBe('retry_step');
    expect(back.outcome).toBe('acted');
    expect(back.budget.allowance).toBe(5);
  });

  it('submit_rejected → a suggestion: retry with the refusal fed in, sent once approved', async () => {
    const rejected = failure(
      { kind: 'validation', source: 'submit_rejected', detail: 'rejected_submits' },
      { lastRejection: 'plan.yaml: P1.S5 is not a step' },
    );
    const h = harness(SAFE_ON, stuck({ failure: rejected }));
    const alone = await act(h);
    expect(alone.action).toBe('retry_with_feedback');
    expect(alone.needsApproval).toBe(true);
    expect(alone.outcome).toBe('suggested');
    expect(h.acts.calls).toEqual([]);
    const approved = await act(h, { approvedBy: 'person-1' });
    expect(approved.outcome).toBe('acted');
    expect(h.acts.calls).toEqual([
      {
        act: 'retry_step',
        changeRequestId: CR,
        by: 'person-1',
        request: { failedRecordId: 'rec-1', feedback: 'plan.yaml: P1.S5 is not a step' },
      },
    ]);
  });

  it('session_capped → resume once, approved', async () => {
    const h = harness(
      SAFE_ON,
      stuck({
        attention: { kind: 'session_capped', since: T0 },
        park: park({ reason: 'session capped (max turns)' }),
        failure: null,
      }),
    );
    expect((await act(h)).outcome).toBe('suggested');
    const out = await act(h, { approvedBy: 'person-1' });
    expect(out.action).toBe('resume_session');
    expect(h.resumer.sent).toEqual([{ changeRequestId: CR, by: 'person-1' }]);
  });

  it('base_conflict → merge_resolution, approved', async () => {
    const h = harness(
      SAFE_ON,
      stuck({ attention: { kind: 'base_conflict', since: T0 }, failure: null }),
    );
    const out = await act(h, { approvedBy: 'person-1' });
    expect(out.action).toBe('merge_resolution');
    expect(h.acts.calls.map((c) => c.act)).toEqual(['merge_resolution']);
  });

  it('quiet → reconcile_cr, then the step again, then escalate: the ladder on an unchanged block', async () => {
    const quiet = stuck({
      status: 'implementation',
      attention: { kind: 'quiet', since: T0 },
      park: null,
      failure: null,
    });
    const h = harness(SAFE_ON, quiet);
    expect((await act(h, { approvedBy: 'person-1' })).action).toBe('reconcile');
    expect((await act(h, { approvedBy: 'person-1' })).action).toBe('rerun_step');
    const third = await act(h, { approvedBy: 'person-1' });
    expect(third.action).toBe('escalate');
    expect(third.why).toContain('reconcile, rerun_step already tried');
    expect(h.acts.calls.map((c) => c.act)).toEqual(['reconcile', 'rerun_step']);
  });

  it('not_picked_up → recover_cr, then the step again', async () => {
    const h = harness(
      SAFE_ON,
      stuck({
        status: 'design',
        attention: { kind: 'not_picked_up', since: T0 },
        park: null,
        failure: null,
      }),
    );
    expect((await act(h, { approvedBy: 'person-1' })).action).toBe('recover');
    expect(h.acts.calls[0]).toMatchObject({ act: 'recover', request: { cause: 'not_picked_up' } });
    expect((await act(h, { approvedBy: 'person-1' })).action).toBe('rerun_step');
  });

  it.each([
    ['cannot_replay', 'cannot_replay'],
    ['gate_parked', 'gate_exhausted'],
  ] as const)('%s → escalate, never automatic, approval or not', async (kind, row) => {
    const h = harness(SAFE_ON, stuck({ attention: { kind, since: T0 }, failure: null }));
    const out = await act(h, { approvedBy: 'person-1' });
    expect(out.row).toBe(row);
    expect(out.action).toBe('escalate');
    expect(out.needsApproval).toBe(true);
    expect(out.outcome).toBe('escalated');
    expect(h.acts.calls).toEqual([]);
    expect(h.resumer.sent).toEqual([]);
  });

  it('unknown → escalate when no model classed it', async () => {
    const h = harness(
      SAFE_ON,
      stuck({ failure: failure({ kind: 'model', source: 'no_submit', detail: 'no_submit' }) }),
    );
    const out = await act(h);
    expect(out.classification?.class).toBe('unknown');
    expect(out.action).toBe('escalate');
    expect(h.acts.calls).toEqual([]);
  });
});

describe('unblock_cr: budgets (3.5)', () => {
  it('retries a transient error within its allowance, with backoff, then escalates', async () => {
    const h = harness({ ...SAFE_ON, retryAllowance: 2, backoffMs: 30 * MIN });
    // At T0 + 10 min.
    expect((await act(h)).outcome).toBe('acted');
    // Another transient failure of the step, with another fingerprint, at T0 + 15 min.
    failedAgain(
      h,
      1,
      'developer failed: 503 Service Unavailable',
      new Date(T0.getTime() + 15 * MIN),
    );
    const waiting = await act(h);
    expect(waiting.action).toBe('wait');
    expect(waiting.why).toContain('backing off');
    expect(waiting.waitUntil).toBe(new Date(T0.getTime() + 40 * MIN).toISOString());
    expect(waiting.needsApproval).toBe(false);
    h.clock.now = new Date(T0.getTime() + 41 * MIN);
    expect((await act(h)).outcome).toBe('acted');
    // A third, again another fingerprint: the allowance of two is spent.
    failedAgain(h, 2, 'developer failed: socket hang up', new Date(T0.getTime() + 50 * MIN));
    h.clock.now = new Date(T0.getTime() + 200 * MIN);
    const spent = await act(h);
    expect(spent.action).toBe('escalate');
    expect(spent.budget).toMatchObject({ allowance: 2, used: 2 });
    expect(h.acts.calls).toHaveLength(2);
  });

  it('the same failure again with nothing changed moves to escalate sooner', async () => {
    const h = harness({ ...SAFE_ON, retryAllowance: 2, backoffMs: 0 });
    expect((await act(h)).outcome).toBe('acted');
    // The same error on the next attempt: only the numbers moved.
    failedAgain(h, 1, 'connect ECONNREFUSED 10.0.0.9:8443', h.clock.now);
    const out = await act(h);
    expect(out.action).toBe('escalate');
    expect(out.budget.used).toBe(2);
    expect(h.acts.calls).toHaveLength(1);
  });

  it('never twice on one park: the second call waits for what came of the first', async () => {
    const h = harness(SAFE_ON);
    expect((await act(h)).outcome).toBe('acted');
    const again = await act(h);
    expect(again.action).toBe('wait');
    expect(h.acts.calls).toHaveLength(1);
  });
});

describe('unblock_cr: not aggressive (3.8)', () => {
  it('a row switched off records what it would have done and does not act', async () => {
    const h = harness({}, stuck({ park: park({ cause: 'interrupted' }), failure: null }));
    const out = await act(h);
    expect(out.action).toBe('resume_interrupted');
    expect(out.alone).toBe(false);
    expect(out.switchedOn).toBe(false);
    expect(out.outcome).toBe('suggested');
    expect(out.why).toContain('switched off');
    expect(h.resumer.sent).toEqual([]);
    expect(h.history.entries).toHaveLength(1);
    expect(h.history.entries[0]).toMatchObject({
      mode: 'act',
      outcome: 'suggested',
      claimKey: null,
    });
  });

  it('waits out the grace period after a failure before acting alone', async () => {
    const h = harness({ ...SAFE_ON, graceMs: 15 * MIN });
    const early = await act(h);
    expect(early.action).toBe('wait');
    expect(early.waitUntil).toBe(new Date(T0.getTime() + 15 * MIN).toISOString());
    expect(h.acts.calls).toEqual([]);
    // A person's approval does not wait for it.
    expect((await act(h, { approvedBy: 'person-1' })).outcome).toBe('acted');
  });

  it('never alone on a change request a person touched since it got stuck', async () => {
    const h = harness(
      SAFE_ON,
      stuck({ personTouch: { by: 'person-1', at: new Date(T0.getTime() + MIN), what: 'redo 2' } }),
    );
    const out = await act(h);
    expect(out.alone).toBe(false);
    expect(out.why).toContain('person-1 touched it');
    expect(h.acts.calls).toEqual([]);
  });

  it("never alone on a review gate's park", async () => {
    const h = harness(SAFE_ON, stuck({ park: park({ gate: true }) }));
    const out = await act(h);
    expect(out.alone).toBe(false);
    expect(out.why).toContain("review gate's park");
    expect(h.acts.calls).toEqual([]);
  });

  it('never while its provider cools down or its route is degraded — approved or not', async () => {
    const h = harness(
      SAFE_ON,
      stuck({ provider: { cooling: null, degraded: 'splash: probe down' } }),
    );
    const out = await act(h, { approvedBy: 'person-1' });
    expect(out.action).toBe('wait');
    expect(out.why).toContain('splash: probe down');
    expect(h.acts.calls).toEqual([]);
  });

  it("bounds the automatic acts per stuck spell; past it the next is a person's", async () => {
    const h = harness({ ...SAFE_ON, maxActsPerSpell: 1 });
    // Park triage's Resume was claimed on this very park already.
    await h.history.claim({
      customerId: 'customer-1',
      changeRequestId: CR,
      service: 'unblock_cr',
      mode: 'act',
      action: 'park_resume',
      reason: null,
      by: 'system:decisions',
      stepKey: 'cr:cr:4',
      fingerprint: 'other',
      detail: { row: 'park_resume', spell: 'park:cr-wf-1:41' },
      claimKey: 'earlier',
    });
    const out = await act(h);
    expect(out.budget.actsThisSpell).toBe(1);
    expect(out.alone).toBe(false);
    expect(out.needsApproval).toBe(true);
    expect(out.why).toContain("acted 1 time while stuck this way: the next is a person's");
    expect(h.acts.calls).toEqual([]);
  });

  it.each([
    'switched_off',
    'no_new_work',
  ])('nothing acts alone while the caller holds new work (%s)', async (held) => {
    const h = harness(SAFE_ON, stuck({ park: park({ cause: 'interrupted' }), failure: null }));
    const out = await act(h, { held });
    expect(out.alone).toBe(false);
    expect(out.why).toContain(held);
    expect(h.resumer.sent).toEqual([]);
  });
});

// An interrupted park of these fields.
function at(over: Parameters<typeof park>[0]) {
  return stuck({ park: park({ cause: 'interrupted', ...over }), failure: null });
}

function interrupted(n = 0) {
  return stuck({ park: park({ cause: 'interrupted', interruptResumes: n }), failure: null });
}

describe('unblock_cr: the interrupted row, as the Dispatcher’s rule 3 did it (3.6)', () => {
  it('past maxInterruptResumes the park stays for a person', async () => {
    const h = harness({ ...SAFE_ON, maxInterruptResumes: 2 }, interrupted(2));
    const out = await act(h);
    expect(out.action).toBe('escalate');
    expect(out.why).toContain('resumed 2 of 2 times');
    expect(h.resumer.sent).toEqual([]);
  });

  it('reads the bound per change request', async () => {
    const h = harness(
      { ...SAFE_ON, maxInterruptResumes: (id) => Promise.resolve(id === CR ? 0 : 5) },
      interrupted(),
    );
    expect((await act(h)).action).toBe('escalate');
  });

  it('a park that is over by the signal: refused, settled, nothing sent', async () => {
    const h = harness(SAFE_ON, interrupted());
    // The park's re-read (`parkStaleness`) finds it resumed by a person meanwhile.
    const of = h.parks.of;
    let calls = 0;
    h.parks.of = (id: string) => {
      calls += 1;
      h.state.facts = stuck({ status: 'implementation', attention: null, park: null });
      return of(id);
    };
    const out = await act(h);
    expect(calls).toBe(1);
    expect(out.outcome).toBe('refused');
    expect(out.outcomeDetail).toContain('no longer blocked');
    expect(h.resumer.sent).toEqual([]);
    expect(h.history.entries[0]).toMatchObject({ outcome: 'refused' });
  });

  it("the Resume's own checks refusing: refused, settled", async () => {
    const h = harness(SAFE_ON, interrupted());
    h.resumer.refuse = 'a person paused it';
    const out = await act(h);
    expect(out.outcome).toBe('refused');
    expect(h.history.entries[0]?.outcome).toBe('refused');
  });

  it('unrecorded is never sent', async () => {
    const h = harness(SAFE_ON, interrupted());
    h.history.claim = () => Promise.reject(new Error('database down'));
    const out = await act(h);
    expect(out.outcome).toBe('failed');
    expect(out.outcomeDetail).toContain('not recorded, so not sent');
    expect(h.resumer.sent).toEqual([]);
  });

  it('a claim never settled is never sent again', async () => {
    const h = harness(SAFE_ON, interrupted());
    h.history.settle = () => Promise.reject(new Error('database down'));
    const warn = vi.spyOn(h.logger, 'warn');
    expect((await act(h)).outcome).toBe('acted');
    expect(h.history.entries[0]?.outcome).toBe('pending');
    // Rule 3's `dispatch.action.settle_failed`, now the row's: logged with `err`, the outcome still
    // reported.
    expect(warn.mock.calls.some((c) => c[1] === 'unblock.settle.failed')).toBe(true);
    const line = warn.mock.calls.find((c) => c[1] === 'unblock.settle.failed')?.[0] as Record<
      string,
      unknown
    >;
    expect(line['err']).toBeInstanceOf(Error);
    const again = await act(h);
    expect(again.action).toBe('wait');
    expect(h.resumer.sent).toHaveLength(1);
  });

  // The cases below were rule 3's (`act-interrupted.spec.ts`), now the interrupted row's (6.7).

  it('claims `pending` before the signal, sends as the Dispatcher, settles done', async () => {
    const h = harness(SAFE_ON, interrupted());
    const atSend: (string | undefined)[] = [];
    const resume = h.resumer.resume.bind(h.resumer);
    h.resumer.resume = (id, by) => {
      // What the history said when the signal went: the claim is written before anything is sent.
      atSend.push(h.history.entries[0]?.outcome);
      return resume(id, by);
    };
    const out = await act(h);
    expect(out.outcome).toBe('acted');
    expect(atSend).toEqual(['pending']);
    expect(h.resumer.sent).toEqual([{ changeRequestId: CR, by: DISPATCHER }]);
    expect(h.history.entries).toMatchObject([
      { action: 'resume_interrupted', outcome: 'done', by: DISPATCHER, stepKey: 'cr:cr:4' },
    ]);
  });

  it('acting twice on one unchanged park sends once', async () => {
    const h = harness(SAFE_ON, interrupted());
    expect((await act(h)).outcome).toBe('acted');
    const again = await act(h);
    expect(again.outcome).not.toBe('acted');
    expect(h.resumer.sent).toHaveLength(1);
  });

  it('each change request’s frozen allowance holds after later policy changes', async () => {
    const frozen = new FakeFrozenSettings();
    const policy = new FakeSettings({ settings: [DISPATCH_MAX_INTERRUPT_RESUMES] });
    await policy.set(DISPATCH_MAX_INTERRUPT_RESUMES.key, GLOBAL_SCOPE, 0, 'operator');
    await frozen.record('cr-0', await policy.snapshot(GLOBAL_SCOPE));
    await policy.set(DISPATCH_MAX_INTERRUPT_RESUMES.key, GLOBAL_SCOPE, 2, 'operator');
    await frozen.record(CR, await policy.snapshot(GLOBAL_SCOPE));
    await policy.set(DISPATCH_MAX_INTERRUPT_RESUMES.key, GLOBAL_SCOPE, 20, 'operator');
    expect(await policy.get(DISPATCH_MAX_INTERRUPT_RESUMES)).toBe(20);
    const read = vi.fn(async (id: string) =>
      frozenValue(await frozen.read(id), DISPATCH_MAX_INTERRUPT_RESUMES),
    );
    // Frozen at 2: resumed twice already, a later policy of 20 does not let a third through.
    const spent = harness({ ...SAFE_ON, maxInterruptResumes: read }, interrupted(2));
    expect((await act(spent)).action).toBe('escalate');
    const fresh = harness({ ...SAFE_ON, maxInterruptResumes: read }, interrupted(1));
    expect((await act(fresh)).outcome).toBe('acted');
    // Frozen at 0: never resumed.
    const none = harness(
      { ...SAFE_ON, maxInterruptResumes: (id) => read(id === CR ? 'cr-0' : id) },
      interrupted(),
    );
    expect((await act(none)).action).toBe('escalate');
    expect(new Set(read.mock.calls.map(([id]) => id))).toEqual(new Set([CR, 'cr-0']));
  });

  it('a redo clears the step’s count: a new park of the same step resumes again', async () => {
    const h = harness({ ...SAFE_ON, maxInterruptResumes: 1 }, interrupted(1));
    expect((await act(h)).action).toBe('escalate');
    // The workflow's redo clears the step's counter; the step is interrupted again.
    h.state.facts = stuck({
      park: park({ eventId: 'cr-wf-1:60', cause: 'interrupted', interruptResumes: 0 }),
      failure: null,
    });
    expect((await act(h)).outcome).toBe('acted');
    expect(h.resumer.sent).toHaveLength(1);
  });

  it('each step has its own count and key: another step, a phase’s step, the change request’s', async () => {
    const spent = harness({ ...SAFE_ON, maxInterruptResumes: 1 }, at({ interruptResumes: 1 }));
    expect((await act(spent)).action).toBe('escalate');
    const keys: string[] = [];
    for (const over of [
      { eventId: 'e-1', stepIndex: 5 },
      { eventId: 'e-2', stepIndex: 1, phaseId: 'phase-a' },
      { eventId: 'e-3', stepIndex: 1, phaseId: 'phase-b' },
      { eventId: 'e-4', stepIndex: 1 },
    ]) {
      const h = harness({ ...SAFE_ON, maxInterruptResumes: 1 }, at(over));
      const out = await act(h);
      expect(out.outcome).toBe('acted');
      keys.push(out.classification?.stepKey ?? '');
    }
    expect(keys).toEqual(['cr:cr:5', 'phase:phase-a:1', 'phase:phase-b:1', 'cr:cr:1']);
  });

  it('a park that is not interrupted is not the interrupted row’s: nothing resumed', async () => {
    const h = harness(SAFE_ON, stuck({ park: park({ cause: null }), failure: null }));
    const out = await act(h);
    expect(out.row).not.toBe('interrupted');
    expect(out.outcome).not.toBe('acted');
    expect(h.resumer.sent).toEqual([]);
  });

  it('a redo asked since the park makes it stale: refused, settled, nothing sent', async () => {
    const h = harness(SAFE_ON, interrupted());
    h.redos.push({
      number: 3,
      appliedAt: null,
      outcome: null,
      requestedAt: new Date(T0.getTime() + MIN),
      requestedBy: 'system:dispatcher',
    } as unknown as RedoRequest);
    const out = await act(h);
    expect(out.outcome).toBe('refused');
    expect(out.outcomeDetail).toContain('redo 3');
    expect(h.resumer.sent).toEqual([]);
    expect(h.history.entries[0]).toMatchObject({ outcome: 'refused' });
  });

  it('a send that fails: logged with its error, settled failed, and that park never sent again', async () => {
    const h = harness(SAFE_ON, interrupted());
    const boom = new Error('temporal unreachable');
    h.resumer.fail = boom;
    const settle = vi.spyOn(h.history, 'settle');
    const warn = vi.spyOn(h.logger, 'warn').mockImplementation(() => {
      // Logged before the claim is settled.
      expect(settle).not.toHaveBeenCalled();
    });
    const out = await act(h);
    expect(out.outcome).toBe('failed');
    expect(out.outcomeDetail).toBe('temporal unreachable');
    expect(warn).toHaveBeenCalledWith(
      { action: 'resume_interrupted', err: boom },
      'unblock.act.failed',
    );
    expect(h.history.entries[0]).toMatchObject({ outcome: 'failed' });
    h.resumer.fail = null;
    expect((await act(h)).outcome).not.toBe('acted');
    expect(h.resumer.sent).toEqual([]);
  });

  it('past the bound, the escalation is recorded once per park, not on every pass', async () => {
    const h = harness({ ...SAFE_ON, maxInterruptResumes: 2 }, interrupted(2));
    await act(h);
    await act(h);
    expect(h.history.entries).toHaveLength(1);
    expect(h.history.entries[0]).toMatchObject({ action: 'escalate', mode: 'act' });
  });
});

describe('unblock_cr: one code path (3.7) and its history (3.9)', () => {
  it('the read and the act of one state name the same action', async () => {
    for (const facts of [
      stuck(),
      stuck({ park: park({ cause: 'interrupted' }), failure: null }),
      stuck({ attention: { kind: 'base_conflict', since: T0 }, failure: null }),
    ]) {
      const reading = await read(harness(SAFE_ON, facts));
      const acting = await act(harness(SAFE_ON, facts));
      expect(acting.action).toBe(reading.action);
      expect(acting.row).toBe(reading.row);
    }
  });

  it('the act re-reads before its signal: a block that changed under it is not acted on', async () => {
    const h = harness(SAFE_ON);
    const of = h.reader.of;
    h.reader.of = async (id: string) => {
      const first = await of(id);
      // From the second read on (the act's re-read) a later failure holds it.
      if (h.state.reads > 1) return stuck({ park: park({ eventId: 'cr-wf-1:99' }) });
      return first;
    };
    const out = await act(h);
    expect(out.outcome).toBe('refused');
    expect(out.outcomeDetail).toContain('changed under it');
    expect(h.acts.calls).toEqual([]);
  });

  it('two callers at once on the same allowance: one sends, the other finds it claimed', async () => {
    const h = harness(SAFE_ON, stuck({ park: park({ cause: 'interrupted' }), failure: null }));
    const [a, b] = await Promise.all([act(h), act(h)]);
    const outcomes = [a.outcome, b.outcome].toSorted((x, y) => x.localeCompare(y));
    expect(outcomes).toEqual(['acted', 'claimed']);
    expect(h.resumer.sent).toHaveLength(1);
  });

  it('notes what came next on its last act: the same block back, or moved', async () => {
    const h = harness({ ...SAFE_ON, retryAllowance: 5, backoffMs: 0 });
    await act(h);
    failedAgain(h, 1, 'connect ECONNREFUSED 10.0.0.4:443', h.clock.now);
    await read(h);
    const first = h.history.entries.find((e) => e.mode === 'act');
    expect(first?.next).toBe('same');
    await act(h);
    h.state.facts = stuck({ status: 'implementation', attention: null, park: null });
    await read(h);
    const second = h.history.entries.findLast((e) => e.mode === 'act');
    expect(second?.next).toBe('moved');
  });

  it('noteMoved marks its latest act moved', async () => {
    const h = harness(SAFE_ON);
    await act(h);
    await h.service.noteMoved(CR);
    expect(h.history.entries[0]?.next).toBe('moved');
  });

  it('a repeated read is written once; the result carries the history, serialisable', async () => {
    const h = harness(SAFE_ON);
    await read(h);
    const out: UnblockResult = await read(h);
    expect(h.history.entries).toHaveLength(1);
    expect(out.history).toHaveLength(1);
    expect(out.history[0]).toMatchObject({ mode: 'read', action: 'retry_step', by: 'person-1' });
    // Plain JSON: what goes over the wire comes back equal (no Date, no class).
    const wire = JSON.stringify(out);
    expect(JSON.parse(wire) as unknown).toEqual(out);
    expect(out.evidence).toMatchObject({
      cause: 'step_failed',
      failure: { recordId: 'rec-1', failureClass: { kind: 'infrastructure' } },
    });
  });

  it('a history that cannot be read decides nothing', async () => {
    const h = harness(SAFE_ON);
    h.history.of = () => Promise.reject(new Error('database down'));
    const out = await act(h);
    expect(out.outcome).toBe('failed');
    expect(h.acts.calls).toEqual([]);
  });
});
