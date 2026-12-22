// The Dispatcher's targeted operations (_plans/change-request-agent-interface.md, 3.3): one change
// request at a time, for the operations System's `resume_cr` and `start_ready_draft`.
// - resume: owned and clear resumes it through the control and closes its record; still waiting
//   for started work, a redo waited for, or a live run that is parked refuses; a person's pause
//   (no record of the Dispatcher's) is never owned and nothing is sent;
// - start: admitted starts it as the caller and logs a `start` by the caller that counts toward
//   the hourly cap; an overlap holds it; the hourly cap holds it; with the switch off it is still
//   admitted but `actsOn` is false; the acting lock held elsewhere refuses it with nothing tried;
//   the audit context lands on the log row and a repeat of its execution is `reused`.

import { beforeEach, describe, expect, it } from 'vitest';
import type { DispatchDeps } from '../../../src/dispatch/core/DispatchService.js';
import type { ResumeRefusal } from '../../../src/dispatch/core/ports/DispatcherControl.port.js';
import type { ActionAuditContext } from '../../../src/shared/core/domain/action-audit.js';
import { actorId, type SystemActor } from '../../../src/shared/core/domain/actor.js';
import { CUSTOMER, crId, dispatchRig, REPO, type Rig, wiId } from '../../_helpers/dispatch.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const OPS: SystemActor = {
  kind: 'system',
  systemId: 'ops',
  name: 'Operations',
  customerId: CUSTOMER,
};

const audit = (executionId: string | null): ActionAuditContext => ({
  tool: 'start_ready_draft',
  decision: 'alone',
  reason: 'its turn has come',
  requestedBy: actorId(OPS),
  approvedBy: null,
  requestId: null,
  executionId,
});

describe('DispatchService — resume one change request (3.3)', () => {
  let rig: Rig;
  let live: ResumeRefusal;
  let sent: { id: string; by: string; audit: ActionAuditContext | undefined }[];
  let first: ReturnType<Rig['cr']>;
  let second: ReturnType<Rig['cr']>;

  beforeEach(async () => {
    live = null;
    sent = [];
    const control: NonNullable<DispatchDeps['control']> = {
      pause: () => Promise.resolve({ sent: true }),
      resume: (id, by, a) => {
        sent.push({ id, by, audit: a });
        return Promise.resolve({ sent: true });
      },
      resumable: () => Promise.resolve(live),
    };
    rig = await dispatchRig({ control });
    await rig.store.setActs(CUSTOMER, true, 'auth0|ops');
    first = rig.cr(1, {
      status: 'implementation',
      declared: ['payments'],
      basis: { baseSha: rig.init, startedAt: '2026-09-29T08:00:00.000Z' },
    });
    second = rig.cr(2, {
      status: 'implementation',
      workItemId: wiId(2),
      declared: ['refunds'],
      basis: { baseSha: rig.init, startedAt: '2026-09-29T09:00:00.000Z' },
    });
  });

  const pausedByDispatcher = () =>
    rig.store.recordDispatcherPause({
      changeRequestId: second.id,
      customerId: CUSTOMER,
      waitsFor: [first.id],
    });

  it('owned and clear: resumes it as the caller, logs the resume, and closes its pause', async () => {
    await pausedByDispatcher();
    rig.gateway.setStatus(first.id, 'cancelled');

    const check = await rig.service.resumeCheck(second.id, EVERYONE);
    expect(check).toMatchObject({
      changeRequestId: second.id,
      customerId: CUSTOMER,
      owned: true,
      clear: true,
      actsOn: true,
      waitsFor: [],
      needsRedo: false,
      live: null,
      reasons: [],
    });

    const context = { ...audit('exec-1'), tool: 'resume_cr' };
    const outcome = await rig.service.resumeOne(second.id, { by: OPS, audit: context }, EVERYONE);
    expect(outcome).toMatchObject({ kind: 'resume', outcome: 'done', reason: null });
    expect(outcome.actionId).not.toBeNull();
    expect(sent).toEqual([{ id: second.id, by: 'system:ops', audit: context }]);
    expect(await rig.store.dispatcherPauses(CUSTOMER)).toEqual([]);
    expect(rig.store.actions.at(-1)).toMatchObject({
      kind: 'resume',
      changeRequestId: second.id,
      outcome: 'done',
      by: 'system:ops',
      reason: expect.stringContaining('execution exec-1') as unknown,
    });

    // A repeat of the execution: reused, nothing sent again.
    await pausedByDispatcher();
    expect(
      await rig.service.resumeOne(second.id, { by: OPS, audit: context }, EVERYONE),
    ).toMatchObject({
      outcome: 'reused',
      actionId: outcome.actionId,
    });
    expect(sent).toHaveLength(1);
  });

  it('still waiting for started work it has no permission to run beside: not clear, refused', async () => {
    await pausedByDispatcher();
    const check = await rig.service.resumeCheck(second.id, EVERYONE);
    expect(check).toMatchObject({ owned: true, clear: false, waitsFor: [first.id] });
    expect(check.reasons).toContain('it still waits for CR-1');

    expect(await rig.service.resumeOne(second.id, { by: OPS }, EVERYONE)).toMatchObject({
      outcome: 'refused',
      actionId: null,
    });
    expect(sent).toEqual([]);
    expect(await rig.store.dispatcherPauses(CUSTOMER)).toMatchObject([
      { changeRequestId: second.id },
    ]);
  });

  it('what landed waits for a redo: not clear, refused', async () => {
    await pausedByDispatcher();
    rig.gateway.setStatus(first.id, 'completed');
    first.done = { merged: true, prUrl: 'https://example.com/pull/1', mergeSha: null };
    rig.baseMoves.merge(REPO, [['payments/charge.ts']], undefined, first.id);
    await rig.baseMoves.refresh(REPO);

    const check = await rig.service.resumeCheck(second.id, EVERYONE);
    expect(check).toMatchObject({ owned: true, clear: false, waitsFor: [], needsRedo: true });
    expect(await rig.service.resumeOne(second.id, { by: OPS }, EVERYONE)).toMatchObject({
      outcome: 'refused',
    });
    expect(sent).toEqual([]);
  });

  it('the live run is parked: the check says so, and the resume asks the control, which refuses', async () => {
    await pausedByDispatcher();
    rig.gateway.setStatus(first.id, 'cancelled');
    live = { refused: 'the workflow is parked: a Resume would release its park' };
    const check = await rig.service.resumeCheck(second.id, EVERYONE);
    expect(check).toMatchObject({
      owned: true,
      clear: false,
      live: 'the workflow is parked: a Resume would release its park',
    });

    // The act's own control refuses it as well; the record stays.
    rig.deps.control = {
      pause: () => Promise.resolve({ sent: true }),
      resume: () => Promise.resolve({ sent: false, refused: 'the workflow is parked' }),
    };
    expect(await rig.service.resumeOne(second.id, { by: OPS }, EVERYONE)).toMatchObject({
      outcome: 'refused',
      reason: 'the workflow is parked',
    });
    expect(rig.store.actions.at(-1)).toMatchObject({ kind: 'resume', outcome: 'refused' });
    expect(await rig.store.dispatcherPauses(CUSTOMER)).toMatchObject([
      { changeRequestId: second.id },
    ]);
  });

  it("a person's pause (no record of the Dispatcher's) is never owned, and nothing is sent", async () => {
    rig.gateway.setStatus(first.id, 'cancelled');
    const check = await rig.service.resumeCheck(second.id, EVERYONE);
    expect(check).toMatchObject({ owned: false, clear: false, live: null });
    expect(await rig.service.resumeOne(second.id, { by: OPS }, EVERYONE)).toMatchObject({
      outcome: 'refused',
      actionId: null,
    });
    expect(sent).toEqual([]);
    expect(rig.store.actions.filter((a) => a.kind === 'resume')).toEqual([]);
  });

  it('switched off: owned but not clear (the tool needs approval); the approved resume still goes', async () => {
    await pausedByDispatcher();
    rig.gateway.setStatus(first.id, 'cancelled');
    await rig.store.setActs(CUSTOMER, false, 'auth0|ops');
    expect(await rig.service.resumeCheck(second.id, EVERYONE)).toMatchObject({
      owned: true,
      clear: false,
      actsOn: false,
      reasons: ['the Dispatcher is switched off for the customer'],
    });
    expect(await rig.service.resumeOne(second.id, { by: OPS }, EVERYONE)).toMatchObject({
      outcome: 'done',
    });
    expect(await rig.store.dispatcherPauses(CUSTOMER)).toEqual([]);
  });
});

describe('DispatchService — start one draft (3.3)', () => {
  let rig: Rig;
  let starts: { id: string; by: string }[];

  const withStarter = (r: Rig): void => {
    const startLinked = r.deps.starter.startLinked;
    r.deps.starter = {
      startLinked: (id, options) => {
        starts.push({ id, by: actorId(options.by) });
        return startLinked(id, options, EVERYONE);
      },
    };
  };

  beforeEach(async () => {
    starts = [];
    rig = await dispatchRig({ settings: { maxStartsPerHour: 1 } });
    withStarter(rig);
    await rig.store.setActs(CUSTOMER, true, 'auth0|ops');
  });

  it('admitted: starts it as the caller, logs a start by the caller, which counts toward the cap', async () => {
    const draft = rig.cr(1);
    rig.cr(2, { workItemId: wiId(2), declared: ['ledger'] });
    expect(await rig.service.startCheck(draft.id, EVERYONE)).toEqual({
      changeRequestId: draft.id,
      customerId: CUSTOMER,
      admitted: true,
      actsOn: true,
      held: null,
      waitsFor: [],
      reasons: [],
    });

    const outcome = await rig.service.startOne(
      draft.id,
      { by: OPS, audit: audit('exec-9') },
      EVERYONE,
    );
    expect(outcome).toMatchObject({ kind: 'start', changeRequestId: draft.id, outcome: 'done' });
    expect(starts).toEqual([{ id: draft.id, by: 'system:ops' }]);
    expect(rig.store.actions.at(-1)).toMatchObject({
      kind: 'start',
      changeRequestId: draft.id,
      workItemId: wiId(1),
      outcome: 'done',
      by: 'system:ops',
      reason: 'start_ready_draft (alone); requested by system:ops; execution exec-9',
    });

    // The cap (1 an hour) is reached by the caller's start.
    expect(await rig.service.startCheck(crId(2), EVERYONE)).toMatchObject({
      admitted: false,
      held: 'hourly_cap',
    });
    expect(await rig.service.startOne(crId(2), { by: OPS }, EVERYONE)).toMatchObject({
      outcome: 'refused',
      actionId: null,
    });

    // A repeat of the first execution is reused, not started again.
    expect(
      await rig.service.startOne(draft.id, { by: OPS, audit: audit('exec-9') }, EVERYONE),
    ).toMatchObject({ outcome: 'reused', actionId: outcome.actionId });
    expect(starts).toHaveLength(1);
  });

  it('held by an overlap with started work: not admitted, nothing tried', async () => {
    rig.cr(1, {
      status: 'implementation',
      declared: ['payments'],
      basis: { startedAt: '2026-09-29T08:00:00.000Z' },
    });
    const draft = rig.cr(2, { workItemId: wiId(2), declared: ['refunds'] });
    const check = await rig.service.startCheck(draft.id, EVERYONE);
    expect(check).toMatchObject({ admitted: false, actsOn: true, waitsFor: [crId(1)] });
    expect(check.reasons[0]).toMatch(/CR-1/);
    expect(await rig.service.startOne(draft.id, { by: OPS }, EVERYONE)).toMatchObject({
      outcome: 'refused',
      actionId: null,
    });
    expect(starts).toEqual([]);
  });

  it('the hourly cap reached by the Dispatcher’s own starts holds it', async () => {
    await rig.store.recordAction({
      customerId: CUSTOMER,
      kind: 'start',
      changeRequestId: crId(9),
      workItemId: null,
      outcome: 'done',
      reason: null,
      by: 'system:dispatcher',
    });
    const draft = rig.cr(1);
    expect(await rig.service.startCheck(draft.id, EVERYONE)).toMatchObject({
      admitted: false,
      held: 'hourly_cap',
    });
    expect(starts).toEqual([]);
  });

  it('switched off: admitted by the rules, `actsOn` false (the tool needs approval); an approved start still goes', async () => {
    await rig.store.setActs(CUSTOMER, false, 'auth0|ops');
    const draft = rig.cr(1);
    const check = await rig.service.startCheck(draft.id, EVERYONE);
    expect(check).toMatchObject({ admitted: true, actsOn: false });
    expect(check.reasons).toEqual(['the Dispatcher is switched off for the customer']);
    expect(
      await rig.service.startOne(
        draft.id,
        {
          by: OPS,
          audit: {
            ...audit('exec-2'),
            decision: 'approval',
            approvedBy: 'auth0|jo',
            requestId: 'r1',
          },
        },
        EVERYONE,
      ),
    ).toMatchObject({ outcome: 'done' });
    expect(rig.store.actions.at(-1)?.reason).toBe(
      'start_ready_draft (approval); requested by system:ops; approved by auth0|jo; request r1; execution exec-2',
    );
  });

  it('a draft whose turn has not come is not admitted', async () => {
    const draft = rig.cr(1, { readiness: { kind: 'waits', on: [] } });
    expect(await rig.service.startCheck(draft.id, EVERYONE)).toMatchObject({ admitted: false });
  });

  it('the acting lock held elsewhere: refused, nothing tried and nothing logged', async () => {
    const locked = await dispatchRig({ withActingLock: () => Promise.resolve(null) });
    withStarter(locked);
    await locked.store.setActs(CUSTOMER, true, 'auth0|ops');
    const draft = locked.cr(1);
    expect(await locked.service.startOne(draft.id, { by: OPS }, EVERYONE)).toEqual({
      kind: 'start',
      changeRequestId: draft.id,
      outcome: 'refused',
      reason: 'another evaluation of the customer holds its acting lock',
      actionId: null,
    });
    expect(starts).toEqual([]);
    expect(locked.store.actions.filter((a) => a.kind === 'start')).toEqual([]);
  });

  it('the start throws: failed, and logged by the caller', async () => {
    const draft = rig.cr(1);
    rig.deps.starter = {
      startLinked: () => Promise.reject(new Error('boom')),
    };
    expect(await rig.service.startOne(draft.id, { by: OPS }, EVERYONE)).toMatchObject({
      outcome: 'failed',
      reason: 'boom',
    });
    expect(rig.store.actions.at(-1)).toMatchObject({
      kind: 'start',
      outcome: 'failed',
      by: 'system:ops',
    });
  });
});
