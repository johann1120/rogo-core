import type { AuditEventInput } from '@rogo/audit-events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScopeContext } from '../../../src/change-requests/core/domain/workflow.js';
import type {
  CrProjectionWrite,
  ICrStateProjection,
} from '../../../src/change-requests/core/ports/CrStateProjection.port.js';
import type { IScopeContextResolver } from '../../../src/change-requests/core/ports/ScopeContextResolver.port.js';
import { createDraftState } from '../../../src/change-requests/core/state/index.js';
import { projectionEvent } from '../../../src/change-requests/core/state/projection.js';
import { AuditingCrStateProjection } from '../../../src/platform/core/audit/AuditingCrStateProjection.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../src/platform/core/ports/AuditEmitter.port.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';

const SCOPE: ScopeContext = {
  changeRequestId: 'cr_1',
  repositoryId: 'repo_1',
  repositoryName: 'ledgerly',
  projectId: 'proj_1',
  projectName: 'Ledgerly',
  productId: 'prod_1',
  productName: 'Ledgerly',
  customerId: 'cust_1',
  customerName: 'shyfox',
  clientId: 'client_1',
  clientName: 'shyfox',
};
const state = { ...createDraftState({ crId: 'cr_1' }), seq: 1 };
function write(
  outcome: CrProjectionWrite['outcome'] = 'applied',
  from = 'implementation',
  to = 'completed',
  reason?: string,
): CrProjectionWrite {
  return {
    outcome,
    title: 'Add a ledger',
    projection: { state, generation: 0, seq: 1, updatedAt: '2026-10-23T12:00:00Z' },
    event: projectionEvent(state, from, to, '2026-10-23T12:00:00Z', 'corr', reason),
  };
}
function inner(result: CrProjectionWrite | Error) {
  const apply = () => (result instanceof Error ? Promise.reject(result) : Promise.resolve(result));
  return {
    project: vi.fn(apply),
    cancelDraft: vi.fn(apply),
    reserveRestart: vi.fn(apply),
    // The workflow's checkpoint (one-cr-store 8.3): the committed write's event, as the store
    // returns it.
    applyChanges: vi.fn(() =>
      result instanceof Error
        ? Promise.reject(result)
        : Promise.resolve({
            outcome: result.outcome === 'applied' ? ('applied' as const) : ('repeated' as const),
            applied: {
              view: {},
              generation: 0,
              version: 1,
              outcome: 'applied' as const,
              appliedAt: 1,
            },
            title: result.title,
            events: result.event === undefined ? [] : [result.event],
          }),
    ),
  } satisfies ICrStateProjection;
}
const resolver =
  (scope: ScopeContext | Error): (() => IScopeContextResolver) =>
  () => ({
    resolve: () => (scope instanceof Error ? Promise.reject(scope) : Promise.resolve(scope)),
  });
let audit: FakeAuditEmitter;
beforeEach(() => {
  audit = new FakeAuditEmitter();
  registerAuditEmitter(audit);
});
afterEach(() => {
  resetAuditEmitter();
});

describe('AuditingCrStateProjection', () => {
  it('emits the exact committed status event, org and title digest after the writer resolves', async () => {
    const result = write('applied', 'implementation', 'completed', 'pipeline finished');
    let commit!: (value: CrProjectionWrite) => void;
    const pending = new Promise<CrProjectionWrite>((resolve) => {
      commit = resolve;
    });
    const port = inner(result);
    vi.spyOn(port, 'project').mockReturnValue(pending);
    const saved = new AuditingCrStateProjection(port, resolver(SCOPE)).project(
      state,
      'caller-corr',
      'caller reason',
    );
    expect(audit.events).toEqual([]);
    commit(result);
    await expect(saved).resolves.toBe(result);
    expect(audit.events).toEqual([
      {
        type: 'cr.status_changed',
        subject: { changeRequestId: 'cr_1' },
        payload: {
          fromStatus: 'implementation',
          toStatus: 'completed',
          reason: 'pipeline finished',
          projectionEventId: result.event?.eventId,
          org: {
            clientId: 'client_1',
            customerId: 'cust_1',
            customerName: 'shyfox',
            productId: 'prod_1',
            projectId: 'proj_1',
            repositoryId: 'repo_1',
          },
          titleDigest: expect.stringMatching(/^[0-9a-f]{16}$/),
        },
      },
    ]);
  });
  it.each([
    'idempotent',
    'stale',
  ] as const)('%s retry emits no duplicate status fact', async (outcome) => {
    await new AuditingCrStateProjection(inner(write(outcome)), resolver(SCOPE)).project(
      state,
      'corr',
    );
    expect(audit.events).toEqual([]);
  });
  it('a new checkpoint with unchanged status emits nothing', async () => {
    await new AuditingCrStateProjection(
      inner(write('applied', 'design', 'design')),
      resolver(SCOPE),
    ).project(state, 'corr');
    expect(audit.events).toEqual([]);
  });
  it('a failed transaction emits nothing and preserves its error', async () => {
    await expect(
      new AuditingCrStateProjection(inner(new Error('serialization')), resolver(SCOPE)).project(
        state,
        'corr',
      ),
    ).rejects.toThrow('serialization');
    expect(audit.events).toEqual([]);
  });
  it('audits generation reservation through the same committed event', async () => {
    const port = inner(write('applied', 'blocked', 'draft', 'recovery restart'));
    await new AuditingCrStateProjection(port, resolver(SCOPE)).reserveRestart(0, state, 'corr');
    expect(vi.mocked(port.reserveRestart).mock.calls).toEqual([[0, state, 'corr']]);
    expect(audit.ofType('cr.status_changed')[0]?.payload).toMatchObject({
      toStatus: 'draft',
      reason: 'recovery restart',
    });
  });
  it('failed or unwired scope emits without org', async () => {
    for (const scope of [
      resolver(new Error('gone')),
      () => {
        throw new Error('unwired');
      },
    ]) {
      await new AuditingCrStateProjection(inner(write()), scope).project(state, 'corr');
    }
    expect(audit.events).toHaveLength(2);
    for (const event of audit.events) expect(event.payload).not.toHaveProperty('org');
  });
  it('a throwing emitter cannot fail the committed write', async () => {
    registerAuditEmitter({
      emit: (_event: AuditEventInput) => {
        throw new Error('record down');
      },
    });
    const result = write();
    await expect(
      new AuditingCrStateProjection(inner(result), resolver(SCOPE)).project(state, 'corr'),
    ).resolves.toBe(result);
  });
  it('scrubs and bounds the committed reason', async () => {
    await new AuditingCrStateProjection(
      inner(
        write('applied', 'design', 'failed', `token=sk-ant-${'a'.repeat(40)} ${'x'.repeat(900)}`),
      ),
      resolver(SCOPE),
    ).project(state, 'corr');
    const reason = audit.ofType('cr.status_changed')[0]?.payload.reason ?? '';
    expect(reason.length).toBeLessThanOrEqual(500);
    expect(reason).not.toContain('sk-ant-aaaa');
  });
  it('the workflow’s checkpoint (applyChanges) emits its committed status change, a repeat none', async () => {
    const result = write('applied', 'design', 'implementation', 'step entered');
    await new AuditingCrStateProjection(inner(result), resolver(SCOPE)).applyChanges(
      state.crId,
      { generation: 0, version: 0, opId: 'op' },
      [],
    );
    expect(audit.ofType('cr.status_changed')).toHaveLength(1);
    expect(audit.ofType('cr.status_changed')[0]?.payload).toMatchObject({
      fromStatus: 'design',
      toStatus: 'implementation',
    });
    await new AuditingCrStateProjection(
      inner(write('idempotent', 'design', 'implementation')),
      resolver(SCOPE),
    ).applyChanges(state.crId, { generation: 0, version: 0, opId: 'op' }, []);
    expect(audit.ofType('cr.status_changed')).toHaveLength(1);
  });
});
