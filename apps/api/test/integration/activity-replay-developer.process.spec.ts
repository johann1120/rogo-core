import { spawnSync } from 'node:child_process';
import { promises as disk } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { dryPair } from '../../scripts/activity-bench/runner.js';
import { developerContract } from '../../src/change-requests/core/activities/developer/contract.js';
import {
  publish,
  readAttemptStart,
} from '../../src/run-insights/infrastructure/bench/activity-replay/attempt-start.js';
import { sha256 } from '../../src/shared/core/domain/content-digest.js';
import {
  developerFixture,
  requirement,
} from '../unit/run-insights/activity-replay/developer-fixture.js';

import { reviewerFixture } from '../unit/run-insights/activity-replay/reviewer-fixture.js';

it.for([
  { activity: developerContract.activityType, fixture: developerFixture },
  { activity: 'code_review_l3', fixture: reviewerFixture },
])(
  'prepares identical $activity requests in registered Git worktrees without a provider',
  { timeout: 240_000 },
  async ({ activity, fixture }, { skip }) => {
    if (
      spawnSync('docker', ['image', 'inspect', 'pgvector/pgvector:pg18', 'redis:8-alpine'], {
        timeout: 10_000,
      }).status !== 0
    )
      skip('Needs local PostgreSQL and Redis images');
    const root = await disk.mkdtemp(path.join(await disk.realpath(tmpdir()), 'activity-test-'));
    try {
      const start = await fixture();
      expect(start.input.activityType).toBe(activity);
      if (activity === 'code_review_l3') {
        expect(start.workspace?.['tree']).not.toBe(start.workspace?.['indexTree']);
        expect(start.input['reviewed']).toEqual({
          level: 'developer',
          recordId: start.attempts.at(-1)?.id,
        });
      } else expect(developerContract.writesWorktree).toBe(true);
      await publish(root, start);
      expect(
        await readAttemptStart(root, {
          cr: start.cr,
          record: start.record,
          attempt: start.attempt,
        }),
      ).toEqual(start);
      const pair = await dryPair(
        root,
        path.resolve(import.meta.dirname, '../../../..'),
        start,
        AbortSignal.timeout(180_000),
      );
      expect(pair.requests).toHaveLength(1);
      expect(pair.routing).toEqual([
        {
          model: start.execution['model'],
          effort: start.execution['effort'],
          auth: 'subscription',
          worktree: true,
          continuation: false,
        },
      ]);
      expect(pair.requests[0]).toEqual({
        system: expect.any(String),
        user: expect.any(String),
        session: expect.any(String),
        settings: expect.any(String),
        tools: expect.any(String),
        ...(activity === developerContract.activityType && { isolated: expect.any(String) }),
      });
      expect(pair.documents).toHaveLength(2);
      expect(pair.documents).toContain(sha256(requirement));
      expect(pair.tree).toBe(start.workspace?.['tree']);
      expect(await disk.readdir(root)).toEqual(['starts']);
    } finally {
      await disk.rm(root, { recursive: true, force: true });
    }
  },
);
