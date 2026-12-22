// The Dispatcher's grant, revoke and dismiss as services (_plans/change-request-agent-interface.md,
// 4.7), for the routes and the agent interface's `allow_together`, `revoke_permission` and
// `dismiss`:
// - grant keeps the permission and signals the room; without an audit context a second identical
//   grant writes again (a person's grant, as before); with one it is `reused` and nothing is
//   written; a changed scope is a new grant; a refusal throws `PermissionRefusedError`;
// - revoke answers `revoked` once, then `absent` with nothing signalled;
// - each logs its audit context (no reason copied) only when it has one.

import { beforeEach, describe, expect, it } from 'vitest';
import {
  DispatchService,
  PermissionRefusedError,
} from '../../../src/dispatch/core/DispatchService.js';
import type { ActionAuditContext } from '../../../src/shared/core/domain/action-audit.js';
import { CUSTOMER, crId, dispatchRig, type Rig } from '../../_helpers/dispatch.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const audit = (executionId: string): ActionAuditContext => ({
  tool: 'allow_together',
  decision: 'approval',
  reason: 'they touch different rows',
  requestedBy: 'system:ops',
  approvedBy: 'auth0|ops',
  requestId: 'req-1',
  executionId,
});

describe('DispatchService — grant, revoke, dismiss (4.7)', () => {
  let rig: Rig;
  let service: DispatchService;
  let notes: { message: string; fields: Record<string, unknown> }[];

  beforeEach(async () => {
    notes = [];
    rig = await dispatchRig();
    service = new DispatchService({
      ...rig.deps,
      note: (message, fields) => notes.push({ message, fields }),
    });
    rig.cr(1, { status: 'design', declared: ['payments'] });
    rig.cr(2, { status: 'draft', declared: ['payments'] });
  });

  const body = {
    customerId: CUSTOMER,
    earlierChangeRequestId: crId(1),
    laterChangeRequestId: crId(2),
  };
  const live = async () => rig.store.permissionsOf(CUSTOMER);

  it('grants as a person did: a second identical grant writes again, nothing is logged', async () => {
    const first = await service.grant(body, 'auth0|ops', EVERYONE);
    const second = await service.grant(body, 'auth0|ops', EVERYONE);
    expect(first.outcome).toBe('done');
    expect(second.outcome).toBe('done');
    expect(second.permission.id).not.toBe(first.permission.id);
    expect((await live()).map((p) => p.id)).toEqual([second.permission.id]);
    expect(notes).toEqual([]);
    expect(rig.signal.signals.length).toBeGreaterThan(0);
  });

  it('with an audit context, a grant identical to the one in force is reused and writes nothing', async () => {
    const first = await service.grant(body, 'system:ops', EVERYONE, audit('exec-1'));
    const signals = rig.signal.signals.length;
    const again = await service.grant(body, 'system:ops', EVERYONE, audit('exec-1'));
    expect(again).toEqual({ permission: first.permission, outcome: 'reused' });
    expect((await live()).map((p) => p.id)).toEqual([first.permission.id]);
    expect(rig.signal.signals.length).toBe(signals);
    expect(
      notes.map((n) => [n.message, (n.fields['agent'] as { outcome: string }).outcome]),
    ).toEqual([
      ['dispatch.permission_granted', 'done'],
      ['dispatch.permission_granted', 'reused'],
    ]);
    expect(notes[0]?.fields).toMatchObject({
      customerId: CUSTOMER,
      permissionId: first.permission.id,
      by: 'system:ops',
      agent: {
        tool: 'allow_together',
        decision: 'approval',
        requestedBy: 'system:ops',
        approvedBy: 'auth0|ops',
        requestId: 'req-1',
        executionId: 'exec-1',
      },
    });
    expect(JSON.stringify(notes)).not.toContain('different rows');
  });

  it('refuses through PermissionRefusedError', async () => {
    rig.cr(3, { status: 'draft', declared: ['payments'] });
    await expect(
      service.grant(
        { ...body, earlierChangeRequestId: crId(3) },
        'system:ops',
        EVERYONE,
        audit('exec-2'),
      ),
    ).rejects.toBeInstanceOf(PermissionRefusedError);
    expect(notes).toEqual([]);
  });

  it('revokes once, then answers absent with nothing signalled', async () => {
    const { permission } = await service.grant(body, 'auth0|ops', EVERYONE);
    expect(await service.revoke(CUSTOMER, permission.id, 'system:ops', audit('exec-3'))).toBe(
      'revoked',
    );
    const signals = rig.signal.signals.length;
    expect(await service.revoke(CUSTOMER, permission.id, 'system:ops', audit('exec-3'))).toBe(
      'absent',
    );
    expect(rig.signal.signals.length).toBe(signals);
    expect(await live()).toEqual([]);
    expect(notes.map((n) => [n.message, n.fields['live']])).toEqual([
      ['dispatch.permission_revoked', true],
      ['dispatch.permission_revoked', false],
    ]);
  });

  it('dismisses, idempotently, and logs only with an audit context', async () => {
    await service.dismiss(CUSTOMER, 'landed:x', 'auth0|ops');
    await service.dismiss(CUSTOMER, 'landed:x', 'system:ops', {
      ...audit('exec-4'),
      tool: 'dismiss',
    });
    expect([...(await rig.store.dismissals(CUSTOMER))]).toEqual(['landed:x']);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.message).toBe('dispatch.finding_dismissed');
    expect(notes[0]?.fields).toMatchObject({ findingKey: 'landed:x', agent: { tool: 'dismiss' } });
  });
});
