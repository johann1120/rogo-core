import { spawnSync } from 'node:child_process';
import { promises as disk } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { dryPair } from '../../scripts/activity-bench/runner.js';
import {
  publish,
  readAttemptStart,
} from '../../src/run-insights/infrastructure/bench/activity-replay/attempt-start.js';
import { sha256 } from '../../src/shared/core/domain/content-digest.js';
import { developmentFixture } from '../unit/run-insights/activity-replay/development-fixture.js';

it('prepares identical design triage requests in fresh executors without a provider', async ({
  skip,
}) => {
  if (
    spawnSync('docker', ['image', 'inspect', 'pgvector/pgvector:pg18', 'redis:8-alpine'], {
      timeout: 10_000,
    }).status !== 0
  )
    skip('Needs local PostgreSQL and Redis images');
  const root = await disk.mkdtemp(path.join(await disk.realpath(tmpdir()), 'activity-test-'));
  try {
    const start = await developmentFixture();
    await publish(root, start);
    expect(
      await readAttemptStart(root, { cr: start.cr, record: start.record, attempt: start.attempt }),
    ).toEqual(start);
    const pair = await dryPair(
      root,
      path.resolve(import.meta.dirname, '../../../..'),
      start,
      AbortSignal.timeout(180_000),
    );
    expect(pair.requests).toHaveLength(1);
    expect(pair.requests[0]).toEqual({
      system: expect.any(String),
      user: expect.any(String),
      session: expect.any(String),
      settings: expect.any(String),
      tools: expect.any(String),
    });
    expect(pair.documents).toEqual([sha256('original input')]);
    expect(pair.tree).toBe(start.workspace?.['tree']);
    expect(await disk.readdir(root)).toEqual(['starts']);
  } finally {
    await disk.rm(root, { recursive: true, force: true });
  }
}, 240_000);

it('rejects a link redirecting the restored CR folder before provisioning a database', async () => {
  const root = await disk.mkdtemp(path.join(await disk.realpath(tmpdir()), 'activity-test-'));
  try {
    const start = await developmentFixture({ rogoLink: 'assets' });
    await expect(
      dryPair(
        root,
        path.resolve(import.meta.dirname, '../../../..'),
        start,
        AbortSignal.timeout(20_000),
      ),
    ).rejects.toThrow('Unsafe CR folder');
    expect(await disk.readdir(root)).toEqual([]);
  } finally {
    await disk.rm(root, { recursive: true, force: true });
  }
}, 30_000);
