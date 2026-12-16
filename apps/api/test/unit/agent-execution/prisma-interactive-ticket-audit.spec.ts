// The ticket adapter's audit facts (audit-pipeline Phase 2): `ticket.opened`
// on create and `ticket.resolved` on a resolve that actually won its
// compare-and-set. Both the human path and the session path go through this
// one adapter, so this is the one place the record learns an interactive
// step exists — the workflow is parked on a condition meanwhile and no
// activity runs.

import type { PrismaClient } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { PrismaInteractiveTicketService } from '../../../src/agent-execution/infrastructure/data/prisma/PrismaInteractiveTicketService.js';
import {
  registerCrChangeNotifier,
  resetCrChangeNotifier,
} from '../../../src/change-requests/core/ports/CrChangeNotifier.port.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../src/platform/core/ports/AuditEmitter.port.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';

const OPENED_AT = new Date('2026-09-16T09:00:00.000Z');
const RESOLVED_AT = new Date('2026-09-16T11:30:00.000Z');

function row(over: Record<string, unknown> = {}) {
  return {
    id: 'tk_1',
    changeRequestId: 'cr_1',
    phaseId: 'ph_1',
    activityType: 'solution_design',
    activityRecordId: 'rec_1',
    kind: 'user_session',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: 7,
    crSlug: 'seven',
    repositoryId: 'repo_1',
    worktreePath: '/wt',
    branch: 'cr/7',
    stepKey: 'design.solution_design',
    promptSeed: null,
    priorComments: [],
    assigneeUserId: null,
    correlationId: 'corr_open',
    createdAt: OPENED_AT,
    resolvedAt: null,
    resolvedByUserId: null,
    ...over,
  };
}

function prismaWith(over: Record<string, unknown>): PrismaClient {
  return {
    changeRequest: { findUnique: vi.fn(() => Promise.resolve({ id: 'cr_1' })) },
    interactiveTicket: over,
  } as unknown as PrismaClient;
}

const CONTEXT = {
  changeRequestId: 'cr_1',
  changeRequestNumber: 7,
  changeRequestSlug: 'seven',
  repositoryId: 'repo_1',
  worktreePath: '/wt',
  changeRequestBranch: 'cr/7',
  correlationId: 'corr_open',
} as unknown as AgentContext;

let audit: FakeAuditEmitter;

beforeEach(() => {
  audit = new FakeAuditEmitter();
  registerAuditEmitter(audit);
  registerCrChangeNotifier({ bump: () => Promise.resolve(null) });
});

afterEach(() => {
  resetAuditEmitter();
  resetCrChangeNotifier();
});

describe('PrismaInteractiveTicketService audit facts', () => {
  it.each([
    'human',
    'auto_session',
    'user_session',
  ] as const)('create → ticket.opened for a %s ticket, on the record that opened it', async (kind) => {
    const service = new PrismaInteractiveTicketService(
      prismaWith({ create: vi.fn(() => Promise.resolve(row({ kind }))) }),
    );
    await service.create({
      slot: {
        changeRequestId: 'cr_1',
        phaseId: 'ph_1',
        activityType: 'solution_design',
        stepKey: 'design.solution_design',
      },
      activityRecordId: 'rec_1',
      kind,
      context: CONTEXT,
      promptSeed: null,
      priorComments: [],
    });
    expect(audit.events).toEqual([
      {
        type: 'ticket.opened',
        correlationId: 'corr_open',
        subject: {
          changeRequestId: 'cr_1',
          activityRecordId: 'rec_1',
          activityType: 'solution_design',
          phaseId: 'ph_1',
          ticketId: 'tk_1',
        },
        payload: { ticketId: 'tk_1', kind, stepKey: 'design.solution_design' },
      },
    ]);
  });

  it('resolve → ticket.resolved with how long it was open', async () => {
    const resolved = row({
      status: 'resolved',
      outcome: 'approved',
      resolvedAt: RESOLVED_AT,
      resolvedByUserId: 'user_1',
    });
    const service = new PrismaInteractiveTicketService(
      prismaWith({
        updateMany: vi.fn(() => Promise.resolve({ count: 1 })),
        findUnique: vi.fn(() => Promise.resolve(resolved)),
      }),
    );
    await service.resolve('tk_1', { outcome: 'approved', resolvedByUserId: 'user_1' });
    expect(audit.events).toEqual([
      {
        type: 'ticket.resolved',
        correlationId: 'corr_open',
        subject: {
          changeRequestId: 'cr_1',
          activityRecordId: 'rec_1',
          activityType: 'solution_design',
          phaseId: 'ph_1',
          ticketId: 'tk_1',
        },
        payload: {
          ticketId: 'tk_1',
          outcome: 'approved',
          openForMs: RESOLVED_AT.getTime() - OPENED_AT.getTime(),
          // 0.5.0 (_plans/cr-retro/detailed-design.md 1.9b): who answered.
          resolvedBy: 'user_1',
        },
      },
    ]);
  });

  it('resolve carries the comment, scrubbed and capped', async () => {
    const resolved = row({
      status: 'resolved',
      outcome: 'rejected',
      comments: `Missing the rollback plan. token=sk-ant-${'a'.repeat(40)} ${'x'.repeat(3000)}`,
      resolvedAt: RESOLVED_AT,
      resolvedByUserId: 'user_1',
    });
    const service = new PrismaInteractiveTicketService(
      prismaWith({
        updateMany: vi.fn(() => Promise.resolve({ count: 1 })),
        findUnique: vi.fn(() => Promise.resolve(resolved)),
      }),
    );
    await service.resolve('tk_1', { outcome: 'rejected', resolvedByUserId: 'user_1' });
    const comment = audit.ofType('ticket.resolved')[0]?.payload.comment ?? '';
    expect(comment.startsWith('Missing the rollback plan.')).toBe(true);
    expect(comment.length).toBeLessThanOrEqual(2000);
    expect(comment).not.toContain('sk-ant-aaaa');
  });

  it('cancel of a pending ticket → ticket.cancelled with how long it waited', async () => {
    const cancelledAt = new Date('2026-09-16T10:00:00.000Z');
    const service = new PrismaInteractiveTicketService(
      prismaWith({
        findUnique: vi.fn(() => Promise.resolve(row())),
        update: vi.fn(() =>
          Promise.resolve(
            row({ status: 'cancelled', comments: 'cr cancelled', resolvedAt: cancelledAt }),
          ),
        ),
      }),
    );
    await service.cancel('tk_1', 'cr cancelled');
    expect(audit.ofType('ticket.cancelled')).toEqual([
      {
        type: 'ticket.cancelled',
        correlationId: 'corr_open',
        subject: {
          changeRequestId: 'cr_1',
          activityRecordId: 'rec_1',
          activityType: 'solution_design',
          phaseId: 'ph_1',
          ticketId: 'tk_1',
        },
        payload: {
          ticketId: 'tk_1',
          reason: 'cr cancelled',
          openForMs: cancelledAt.getTime() - OPENED_AT.getTime(),
        },
      },
    ]);
  });

  it('cancel of a ticket that was already resolved emits nothing', async () => {
    const service = new PrismaInteractiveTicketService(
      prismaWith({
        findUnique: vi.fn(() => Promise.resolve(row({ status: 'resolved', outcome: 'approved' }))),
        update: vi.fn(() => Promise.resolve(row({ status: 'cancelled' }))),
      }),
    );
    await service.cancel('tk_1', 'cr cancelled');
    expect(audit.ofType('ticket.cancelled')).toEqual([]);
  });

  it('cancelPending → one ticket.cancelled per ticket it cancelled', async () => {
    const findMany = vi
      .fn()
      .mockResolvedValueOnce([{ id: 'tk_1' }, { id: 'tk_2' }])
      .mockResolvedValueOnce([
        row({ status: 'cancelled', resolvedAt: RESOLVED_AT }),
        row({ id: 'tk_2', status: 'cancelled', resolvedAt: RESOLVED_AT }),
      ]);
    const service = new PrismaInteractiveTicketService(
      prismaWith({ findMany, updateMany: vi.fn(() => Promise.resolve({ count: 2 })) }),
    );
    await service.cancelPending('cr_1', 'superseded');
    expect(audit.ofType('ticket.cancelled').map((e) => e.payload.ticketId)).toEqual([
      'tk_1',
      'tk_2',
    ]);
  });

  it('a resolve that lost the compare-and-set emits nothing', async () => {
    const service = new PrismaInteractiveTicketService(
      prismaWith({
        updateMany: vi.fn(() => Promise.resolve({ count: 0 })),
        findUnique: vi.fn(() => Promise.resolve(row({ status: 'resolved', outcome: 'rejected' }))),
      }),
    );
    await expect(
      service.resolve('tk_1', { outcome: 'approved', resolvedByUserId: null }),
    ).resolves.toBeNull();
    expect(audit.events).toEqual([]);
  });

  it('a CR-level ticket carries no phase in its subject', async () => {
    const service = new PrismaInteractiveTicketService(
      prismaWith({ create: vi.fn(() => Promise.resolve(row({ phaseId: null }))) }),
    );
    await service.create({
      slot: {
        changeRequestId: 'cr_1',
        phaseId: null,
        activityType: 'solution_design',
        stepKey: 'k',
      },
      activityRecordId: 'rec_1',
      kind: 'human',
      context: CONTEXT,
      promptSeed: null,
      priorComments: [],
    });
    expect(audit.events[0]?.subject).not.toHaveProperty('phaseId');
  });
});
