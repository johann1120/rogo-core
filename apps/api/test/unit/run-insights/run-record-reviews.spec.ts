// The run record's review part (design-review-convergence 8.9): the `review_threads` assembler
// reads the CR's threads and review follow-ups from its one source into one json part, and the
// record view hands them to the audit's checks as `reviews` — null on a record made before the
// part, so a check can tell "no threads recorded" from "no threads".

import { describe, expect, it } from 'vitest';

import { RecordViewBuilder } from '../../../src/run-insights/core/run-analysis/checks/view-builder.js';
import {
  REVIEW_THREADS_KIND,
  REVIEW_THREADS_ROLE,
  reviewsAssembler,
} from '../../../src/run-insights/core/run-record/assemble/reviews.js';
import type { ReviewRows } from '../../../src/run-insights/core/run-record/domain/sources.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { writeFixtureRecord } from '../../_helpers/run-records.js';
import {
  REVIEW_FOLLOW_UPS,
  REVIEW_THREADS,
} from '../../fixtures/run-records/review-threads-view.js';

const CUSTOMER = '6f1d1c1e-0000-4000-8000-000000000001';
const ROWS: ReviewRows = { threads: REVIEW_THREADS, followUps: REVIEW_FOLLOW_UPS };

describe('the review_threads part', () => {
  it('is one json part of the CR’s threads and follow-ups, read for the CR asked', async () => {
    const asked: string[] = [];
    const assembler = reviewsAssembler({
      reviewsOf: (changeRequestId) => {
        asked.push(changeRequestId);
        return Promise.resolve(ROWS);
      },
    });
    expect(assembler.kind).toBe(REVIEW_THREADS_KIND);
    const assembled = await assembler.assemble({
      changeRequestId: 'cr-1',
      kind: 'final',
      run: { generation: 0, runId: null, endedAt: null },
      cr: null,
      identity: null,
      attempts: [],
      finalHead: null,
    });
    expect(asked).toEqual(['cr-1']);
    expect(assembled.gaps).toEqual([]);
    expect(assembled.parts).toHaveLength(1);
    const [{ role, part } = { role: '', part: null }] = assembled.parts;
    expect(role).toBe(REVIEW_THREADS_ROLE);
    expect(part).toMatchObject({ kind: REVIEW_THREADS_KIND, encoding: 'json' });
    expect(part?.json).toEqual(structuredClone(ROWS));
  });

  it('is the same part for the same rows: a record that holds it shares it', async () => {
    const assembler = reviewsAssembler({ reviewsOf: () => Promise.resolve(ROWS) });
    const input = {
      changeRequestId: 'cr-1',
      kind: 'final' as const,
      run: { generation: 0, runId: null, endedAt: null },
      cr: null,
      identity: null,
      attempts: [],
      finalHead: null,
    };
    const a = await assembler.assemble(input);
    const b = await assembler.assemble(input);
    expect(a.parts[0]?.part.digest).toBe(b.parts[0]?.part.digest);
  });

  it('reaches the record view as `reviews`, and is null on a record without it', async () => {
    const store = new InMemoryRunRecordStore();
    const assembled = await reviewsAssembler({ reviewsOf: () => Promise.resolve(ROWS) }).assemble({
      changeRequestId: 'cr-1',
      kind: 'final',
      run: { generation: 0, runId: null, endedAt: null },
      cr: null,
      identity: null,
      attempts: [],
      finalHead: null,
    });
    const withPart = await writeFixtureRecord(store, {
      customerId: CUSTOMER,
      parts: assembled.parts,
    });
    const without = await writeFixtureRecord(store, { customerId: CUSTOMER });
    const builder = new RecordViewBuilder(store);

    const view = await builder.build(withPart.recordId);
    expect(view?.partRoles).toContain(REVIEW_THREADS_ROLE);
    expect(view?.reviews?.threads.map((t) => t['threadId'])).toEqual(['T1', 'T2', 'T3', 'T4']);
    expect(view?.reviews?.followUps.map((f) => f['key'])).toEqual([
      'review/cr-1/default-cr-5/T4',
      'review/cr-1/default-cr-9/i2',
    ]);
    expect((await builder.build(without.recordId))?.reviews).toBeNull();
  });
});
