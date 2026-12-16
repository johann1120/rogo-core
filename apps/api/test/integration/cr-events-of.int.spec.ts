// `eventsOf` — the CR event read behind `/:id/events` and the agent
// interface's `cr_events`. The route always passes `since` and a validated
// limit (snapshot-routes.int.spec.ts covers it); this covers what only a
// caller outside HTTP reaches: no `since` reads the whole replay window, and
// a limit out of 1..1000 is brought back into it.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eventsOf } from '../../src/change-requests/features/snapshot.js';
import { EVENTS_REPLAY_MAX_AGE_HOURS } from '../../src/platform/core/domain/settings/events-plumbing.js';
import { EventReplayWindowError } from '../../src/shared/core/domain/errors.js';
import type { EventLogRow } from '../../src/shared/core/domain/event-log.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const HOUR = 60 * 60 * 1000;

function row(crId: string, id: string, occurredAt: Date): EventLogRow {
  return {
    id,
    eventType: 'cr.state.changed',
    changeRequestId: crId,
    correlationId: `corr-${id}`,
    occurredAt,
    entityType: 'change_request',
    entityId: crId,
    eventData: { id },
    createdAt: occurredAt,
  };
}

describe('eventsOf', () => {
  let harness: TestHarness;
  let crId: string;
  beforeEach(async () => {
    harness = buildTestApp();
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'events of', requirements: '# reqs\n' },
      'tester',
    );
    crId = cr.id;
    await harness.settings.override(EVENTS_REPLAY_MAX_AGE_HOURS, 10);
    const now = Date.now();
    harness.store.eventLog.push(
      row(crId, 'too-old', new Date(now - 11 * HOUR)),
      row(crId, 'in-window', new Date(now - 9 * HOUR)),
      row(crId, 'recent', new Date(now - 1000)),
    );
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('with no `since`, reads the whole replay window and nothing older, as wire rows', async () => {
    const events = await eventsOf(crId);
    expect(events.map((e) => e.data['id'])).toEqual(['in-window', 'recent']);
    expect(events[0]).toMatchObject({
      type: 'cr.state.changed',
      correlationId: 'corr-in-window',
      changeRequestId: crId,
      phaseId: null,
    });
    expect(typeof events[0]?.occurredAt).toBe('string');
  });

  it('takes `since` as a Date or a string, and still refuses one older than the window', async () => {
    const since = new Date(Date.now() - HOUR);
    expect((await eventsOf(crId, { since })).map((e) => e.data['id'])).toEqual(['recent']);
    expect((await eventsOf(crId, { since: since.toISOString() })).length).toBe(1);
    await expect(
      eventsOf(crId, { since: new Date(Date.now() - 20 * HOUR) }),
    ).rejects.toBeInstanceOf(EventReplayWindowError);
    await expect(eventsOf(crId, { since: 'not a date' })).rejects.toMatchObject({
      statusCode: 400,
      code: 'INVALID_SINCE',
    });
  });

  it('holds `limit` to 1..1000: below 1 or not finite reads the default', async () => {
    expect(await eventsOf(crId, { limit: 1 })).toHaveLength(1);
    expect(await eventsOf(crId, { limit: 0 })).toHaveLength(2);
    expect(await eventsOf(crId, { limit: Number.NaN })).toHaveLength(2);
    expect(await eventsOf(crId, { limit: 5000 })).toHaveLength(2);
  });

  it('throws not-found for an unknown CR', async () => {
    await expect(eventsOf('00000000-0000-4000-8000-deadbeefbeef')).rejects.toMatchObject({
      statusCode: 404,
    });
  });
});
