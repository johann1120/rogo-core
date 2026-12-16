// The adapter's one promise beyond the contract: a bump never fails the
// write it follows. The row is bumped even when the publish is lost, and a
// database error resolves null instead of throwing.

import type { PrismaClient } from '@prisma/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PrismaCrChangeNotifier } from '../../../src/change-requests/infrastructure/data/prisma/PrismaCrChangeNotifier.js';
import {
  registerEventPublisher,
  resetEventPublisher,
} from '../../../src/shared/core/ports/EventPublisher.port.js';

vi.mock('../../../src/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/logger.js')>();
  return { ...actual, getLogger: () => ({ debug: vi.fn(), warn: vi.fn() }) };
});

function prismaWith(update: (...args: unknown[]) => Promise<unknown>): PrismaClient {
  return { changeRequest: { update } } as unknown as PrismaClient;
}

afterEach(() => {
  resetEventPublisher();
});

describe('PrismaCrChangeNotifier', () => {
  it('returns the revision the database wrote even when the publish fails', async () => {
    registerEventPublisher({ publish: () => Promise.reject(new Error('redis down')) });
    const notifier = new PrismaCrChangeNotifier(
      prismaWith(() => Promise.resolve({ revision: 42 })),
    );
    await expect(notifier.bump('cr-1', 'activity.completed')).resolves.toBe(42);
  });

  it('resolves null on a database error instead of failing the caller', async () => {
    const publish = vi.fn(() => Promise.resolve());
    registerEventPublisher({ publish });
    const notifier = new PrismaCrChangeNotifier(
      prismaWith(() => Promise.reject(new Error('connection reset'))),
    );
    await expect(notifier.bump('cr-1', 'cr.status')).resolves.toBeNull();
    expect(publish).not.toHaveBeenCalled();
  });

  it('resolves null for a change request that is gone (P2025), publishing nothing', async () => {
    const publish = vi.fn(() => Promise.resolve());
    registerEventPublisher({ publish });
    const notifier = new PrismaCrChangeNotifier(
      prismaWith(() => Promise.reject(Object.assign(new Error('not found'), { code: 'P2025' }))),
    );
    await expect(notifier.bump('cr-gone', 'ticket.cancelled')).resolves.toBeNull();
    expect(publish).not.toHaveBeenCalled();
  });

  it('publishes cr.changed with the new revision, the reason and the phase', async () => {
    const publish = vi.fn(() => Promise.resolve());
    registerEventPublisher({ publish });
    const update = vi.fn(() => Promise.resolve({ revision: 7 }));
    const notifier = new PrismaCrChangeNotifier(prismaWith(update));
    await notifier.bump('cr-1', 'phase.status', 'phase-2');
    expect(update).toHaveBeenCalledWith({
      where: { id: 'cr-1' },
      data: { revision: { increment: 1 } },
      select: { revision: true },
    });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'cr.changed',
        changeRequestId: 'cr-1',
        phaseId: 'phase-2',
        data: { revision: 7, reason: 'phase.status' },
      }),
    );
  });
});
