import { activitySchema } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { registerReviewsAsNonReviews } from '../_helpers/reviews-as-non-reviews.js';
import { buildTestApp, resetAllPorts, SEEDED_ACTIVITIES, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };

describe('/api/activities', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('exposes all seeded activities', async () => {
    const res = await request(harness.app).get('/api/activities?limit=100').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(SEEDED_ACTIVITIES.length);
    // Every row is the wire shape the web reads (the e2e's `activitySchema.parse` per row).
    for (const a of res.body.data as unknown[]) activitySchema.parse(a);
    // One page holds them all: no cursor to a next one.
    expect(res.body.nextCursor).toBeNull();
  });

  it('returns a single activity by type', async () => {
    const res = await request(harness.app).get('/api/activities/developer').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.activityType).toBe('developer');
  });

  // Code-derived like `stage` (_plans/review-panels.md 1.2): a type whose
  // contract declares a consolidate mode can take a new panel — unless the
  // contract reviews, since a review runs one reviewer
  // (obligation-list-review-and-scoped-revision 1.4). Every such type today is
  // a review, so none is panel-capable.
  it('serves panelCapable from the code, on the list and on one activity', async () => {
    const list = await request(harness.app).get('/api/activities?limit=100').set(auth);
    expect(list.status).toBe(200);
    const byType = new Map(
      (list.body.data as { activityType: string; panelCapable: unknown }[]).map((a) => [
        a.activityType,
        a.panelCapable,
      ]),
    );
    expect(byType.get('design_review_l2')).toBe(false);
    expect(byType.get('cr_reviewer')).toBe(false);
    // The two designs declare a consolidate mode (mvp-rework 09): a doer's panel.
    expect(byType.get('solution_architect')).toBe(true);
    expect(byType.get('detailed_design')).toBe(true);
    for (const value of byType.values()) expect(typeof value).toBe('boolean');

    const one = await request(harness.app).get('/api/activities/design_review_l2').set(auth);
    expect(one.status).toBe(200);
    expect(one.body.data.panelCapable).toBe(false);

    // Keyed on the contract's capabilities, not the type: the same type, its contract no
    // reviewer's, is panel-capable again.
    registerReviewsAsNonReviews();
    const again = await request(harness.app).get('/api/activities/design_review_l2').set(auth);
    expect(again.body.data.panelCapable).toBe(true);
  });

  it('404s on unknown activity type', async () => {
    const res = await request(harness.app).get('/api/activities/made_up').set(auth);
    expect(res.status).toBe(404);
  });
});
