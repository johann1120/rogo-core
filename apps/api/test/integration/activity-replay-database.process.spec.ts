import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { Client } from 'pg';
import { expect, it } from 'vitest';
import { withReplayDatabase } from '../../scripts/activity-bench/database.js';
import { trialDatabase } from '../../src/change-requests/infrastructure/data/prisma/PrismaCrStoreReplay.js';
import { replayFixture } from '../unit/run-insights/activity-replay/database-fixture.js';

const available =
  spawnSync('docker', ['image', 'inspect', 'pgvector/pgvector:pg18'], { timeout: 10_000 })
    .status === 0;
it('migrates an isolated replay and removes its database after cancellation', async ({ skip }) => {
  if (!available) skip('Needs local pgvector:pg18 image and Docker');
  const { start, paths } = replayFixture();
  let container = '';
  const run = withReplayDatabase(
    { apiDir: path.resolve(import.meta.dirname, '../..'), start, ...paths },
    async (trial) => {
      container = trialDatabase(trial.trialId);
      const db = new Client({ connectionString: trial.databaseUrl });
      await db.connect();
      try {
        const result = await db.query(
          'select current_database() as db, c.generation, c.version, a.attempt_number, a.input_data from change_requests.cr c join change_requests.activity_records a on a.change_request_id=c.cr_id',
        );
        const docs = await db.query(
          'select r.sequence, r.path, d.kind from change_requests.produced_document_revisions r join shared.blob_refs b on b.digest=r.content_hash and b.owner_id=r.change_request_id::text join shared.blobs d on d.scope=b.scope and d.digest=b.digest',
        );
        expect(docs.rows).toEqual([
          {
            sequence: 17,
            path: '_rogo/change-requests/CR-1-test/requirements.md',
            kind: 'document',
          },
        ]);
        expect(result.rows).toEqual([
          {
            db: container,
            generation: 3,
            version: 10,
            attempt_number: 1,
            input_data: { evidence: 'before' },
          },
        ]);
      } finally {
        await db.end();
      }
      throw new Error('cancelled trial');
    },
  );
  await expect(run).rejects.toThrow('cancelled trial');
  expect(container).not.toEqual('');
  expect(spawnSync('docker', ['container', 'inspect', container]).status).not.toBe(0);
}, 240_000);
