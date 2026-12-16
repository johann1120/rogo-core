// Intake Phase 4 — similarity. The indexed surface of a CR, and the backfill
// proven idempotent on the lexical adapter (the substitute
// PgVectorSimilarityIndex has to be behind the same port): run twice, same
// rows.

import type { SubmitAssessmentInput } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { backfillSimilarityIndex } from '../../../scripts/similarity-backfill.js';
import { buildSimilarityText } from '../../../src/change-requests/core/intake/similarity/SimilarCrFinder.js';
import { LexicalSimilarityIndex } from '../../../src/platform/infrastructure/data/similarity/LexicalSimilarityIndex.js';
import type { ChangeRequest } from '../../../src/shared/core/domain/types.js';

function cr(
  over: Partial<ChangeRequest> & Pick<ChangeRequest, 'id' | 'crNumber' | 'title'>,
): ChangeRequest {
  return {
    repositoryId: 'repo-1',
    slug: 'slug',
    description: null,
    status: 'draft',
    targetBranch: 'develop',
    autoMerge: true,
    featureBranchName: null,
    worktreePath: null,
    kind: null,
    prUrl: null,
    createdBy: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    revision: 0,
    ...over,
  };
}

const CSV_EXPORT = cr({
  id: '11111111-1111-4111-8111-111111111111',
  crNumber: 42,
  title: 'CSV export for the reporting dashboard',
  description: 'Users need to download the dashboard table as a CSV file for finance.',
  status: 'completed',
  prUrl: 'https://github.com/acme/repo/pull/7',
});

const LOGIN_REDIRECT = cr({
  id: '22222222-2222-4222-8222-222222222222',
  crNumber: 43,
  title: 'Login redirect loops on expired session',
  description: 'An expired session bounces between the login page and the dashboard forever.',
  status: 'in_progress',
});

describe('buildSimilarityText', () => {
  it('prefers the submitted assessment surface over the raw description', () => {
    const submitted = {
      request: { restated: ['Export the dashboard table.'], kind: 'feature' },
      requirements: [
        {
          id: 'R1',
          type: 'functional',
          title: 'CSV download on the dashboard',
          statement: ['The dashboard offers a CSV download.'],
          acceptanceCriteria: [
            { id: 'R1-AC1', criterion: 'the button always appears', shape: 'invariant' },
          ],
        },
      ],
      areas: [{ area: 'reporting', role: 'primary', reason: 'the dashboard lives here' }],
    } as unknown as SubmitAssessmentInput;

    const text = buildSimilarityText(CSV_EXPORT, submitted);
    expect(text).toContain('Export the dashboard table.');
    expect(text).toContain('The dashboard offers a CSV download.');
    expect(text).toContain('reporting');
    // The raw description is NOT part of the assessed surface.
    expect(text).not.toContain('finance');
  });
});

describe('similarity backfill', () => {
  const rows = [
    {
      id: CSV_EXPORT.id,
      title: CSV_EXPORT.title,
      description: CSV_EXPORT.description,
      outputData: null,
    },
    {
      id: LOGIN_REDIRECT.id,
      title: LOGIN_REDIRECT.title,
      description: LOGIN_REDIRECT.description,
      outputData: null,
    },
  ];

  it('is idempotent — running twice indexes the same rows, not duplicates', async () => {
    const fresh = new LexicalSimilarityIndex();
    const deps = {
      index: fresh,
      loadRows: () => Promise.resolve(rows),
      onError: (id: string, error: unknown) => {
        throw new Error(`unexpected backfill failure for ${id}: ${String(error)}`);
      },
    };

    const first = await backfillSimilarityIndex(deps);
    const afterFirst = await fresh.query('download the dashboard table as CSV', 10);
    const second = await backfillSimilarityIndex(deps);
    const afterSecond = await fresh.query('download the dashboard table as CSV', 10);

    expect(first).toEqual({ indexed: 2, failed: 0 });
    expect(second).toEqual({ indexed: 2, failed: 0 });
    expect(afterFirst.map((m) => m.changeRequestId)).toContain(CSV_EXPORT.id);
    expect(afterSecond).toEqual(afterFirst);
  });

  it('counts a failing upsert instead of aborting the run', async () => {
    const failures: string[] = [];
    const flaky = new LexicalSimilarityIndex();
    const result = await backfillSimilarityIndex({
      index: {
        upsert: (doc) =>
          doc.changeRequestId === CSV_EXPORT.id
            ? Promise.reject(new Error('embedding provider down'))
            : flaky.upsert(doc),
        query: (text, limit, exclude) => flaky.query(text, limit, exclude),
      },
      loadRows: () => Promise.resolve(rows),
      onError: (id) => failures.push(id),
    });

    expect(result).toEqual({ indexed: 1, failed: 1 });
    expect(failures).toEqual([CSV_EXPORT.id]);
  });
});
