import { describe, expect, it, vi } from 'vitest';

import { IntakeWorkItemConsumer } from '../../../src/change-requests/infrastructure/events/IntakeWorkItemConsumer.js';

describe('IntakeWorkItemConsumer', () => {
  it('passes a work item signal to the intake and skips other subjects', async () => {
    const workItemChanged = vi.fn(() => Promise.resolve());
    const consumer = new IntakeWorkItemConsumer({ workItemChanged, logger: { warn: vi.fn() } });

    await consumer.signal({ customerId: 'c1', subject: { type: 'work_item', id: 'w1' } });
    await consumer.signal({ customerId: 'c1', subject: { type: 'intake', id: 'i1' } });

    expect(workItemChanged).toHaveBeenCalledTimes(1);
    expect(workItemChanged).toHaveBeenCalledWith('c1', 'w1');
  });

  it('logs a failure and never throws, so the loop goes on', async () => {
    const warn = vi.fn();
    const consumer = new IntakeWorkItemConsumer({
      workItemChanged: () => Promise.reject(new Error('down')),
      logger: { warn },
    });

    await expect(
      consumer.signal({ customerId: 'c1', subject: { type: 'work_item', id: 'w1' } }),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ workItemId: 'w1' }),
      'cr_intake.work_item_changed.failed',
    );
  });
});
