// BASELINE — the issue-text row of `env.ts` (byte-identity-issue-text.baseline.spec.ts, from
// _plans/one-citation-reader-and-shared-helpers.md, Phase 0, step 0.3): `env.ts` formats its
// schema issues at module load and exits, so its row runs in a child process — the `real`
// project, out of the gate (`test/_helpers/real-process-specs.ts`). Stored in
// test/fixtures/byte-identity/issue-text-env.json; `ROGO_BASELINE_WRITE=1` rewrites it.

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

import { type Row, storedBaseline } from '../../fixtures/byte-identity/rows.js';

const rows: Row[] = [
  {
    id: 'apps/api/src/env.ts:(module load)',
    run: () => {
      const apiRoot = fileURLToPath(new URL('../../../', import.meta.url));
      const child = spawnSync(
        process.execPath,
        ['--import', 'tsx', '-e', "await import('./src/env.ts')"],
        {
          cwd: apiRoot,
          encoding: 'utf8',
          env: {
            PATH: process.env['PATH'] ?? '',
            HOME: process.env['HOME'] ?? '',
            TMPDIR: process.env['TMPDIR'] ?? '',
            DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
            REDIS_URL: 'redis://localhost:6379',
            TEMPORAL_ADDRESS: 'localhost:7233',
            AUTH0_ISSUER: 'https://test.example.com/',
            AUTH0_AUDIENCE: 'https://api.test.local',
            WEB_ORIGIN: 'http://localhost:3000',
            HEALTH_TOKEN: 'test-health-token',
            GITHUB_WEBHOOK_SECRET: 'test-webhook-secret',
            WEBHOOK_RECONCILE_INTERVAL_MS: '300000',
            PORT: 'abc',
            LOG_LEVEL: 'loud',
          },
        },
      );
      return { status: String(child.status), stderr: child.stderr };
    },
  },
];

const baseline = storedBaseline('issue-text-env');

describe('byte identity — issue-text, env.ts at module load', () => {
  afterAll(() => {
    baseline.flush(rows);
  });

  it('names each row once, and every stored row has its row', () => {
    const { ids, stored } = baseline.idsOf(rows);
    expect(stored).toEqual(ids);
  });

  it.each(rows)('$id', async (row) => {
    const { actual, stored } = await baseline.outputOf(row);
    expect(actual).toEqual(stored);
  });
});
