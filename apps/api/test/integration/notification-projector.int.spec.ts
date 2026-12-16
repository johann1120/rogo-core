// Phase 10 — the NotificationProjectorConsumer maps lifecycle events to
// notifications for the CR creator, ignores human-wait blocks, and every
// create() pushes a live `notification.created` to the user's room.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { WorkflowEvent } from '../../src/change-requests/core/domain/workflow.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { NotificationProjectorConsumer } from '../../src/platform/infrastructure/events/frozen/NotificationProjectorConsumer.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

// The CR's creator: the one its notifications are for.
const CREATOR = 'creator-1';

// A draft whose creator is the notified user. Made through the service: the
// create route is gone (stage 2, chunk 4f) and nothing here needs an intake.
async function createCr(): Promise<{ id: string; crNumber: number }> {
  const cr = await getChangeRequestService().create(
    { repositoryId: TEST_IDS.repositoryId, title: 'projector cr', requirements: 'r' },
    CREATOR,
  );
  return { id: cr.id, crNumber: cr.crNumber };
}

function event(type: WorkflowEvent['type'], changeRequestId: string, data: object): WorkflowEvent {
  return {
    type,
    correlationId: 'corr-1',
    changeRequestId,
    occurredAt: '2026-06-06T00:00:00.000Z',
    data: data as Record<string, unknown>,
  };
}

describe('NotificationProjectorConsumer', () => {
  let harness: TestHarness;
  const projector = new NotificationProjectorConsumer();

  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('completed → info notification for the creator + live push', async () => {
    const { id, crNumber } = await createCr();
    await projector.consume(event('cr.workflow.completed', id, { phasesCompleted: 2 }));

    const rows = [...harness.store.notifications.values()];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      recipientUserId: 'creator-1',
      type: 'workflow_complete',
      severity: 'info',
      title: `CR-${String(crNumber)} completed`,
    });
    // create() pushed live to the creator's room.
    expect(harness.store.userBroadcasts).toContainEqual(
      expect.objectContaining({ userId: 'creator-1', name: 'notification.created' }),
    );
  });

  it('failed → error notification carrying the reason', async () => {
    const { id, crNumber } = await createCr();
    await projector.consume(event('cr.workflow.failed', id, { error: 'boom' }));

    const rows = [...harness.store.notifications.values()];
    expect(rows[0]).toMatchObject({
      severity: 'error',
      title: `CR-${String(crNumber)} failed`,
      message: 'boom',
    });
  });

  it('blocked (error) → blocker notification', async () => {
    const { id } = await createCr();
    await projector.consume(
      event('cr.blocked', id, { blockKind: 'error', reason: 'max cycles', stepIndex: 3 }),
    );
    const rows = [...harness.store.notifications.values()];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: 'blocker', severity: 'blocker' });
    expect(rows[0]?.message).toContain('max cycles');
  });

  it('blocked (human) → ignored (no double-notify)', async () => {
    const { id } = await createCr();
    await projector.consume(
      event('cr.blocked', id, { blockKind: 'human', reason: null, stepIndex: 1 }),
    );
    expect(harness.store.notifications.size).toBe(0);
  });

  it('ignores unrelated events', async () => {
    const { id } = await createCr();
    await projector.consume(event('cr.phase.started', id, {}));
    expect(harness.store.notifications.size).toBe(0);
  });
});
