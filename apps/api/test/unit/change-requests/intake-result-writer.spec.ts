// `IntakeResultWriter` (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4c): the one place an intake result is written on a CR. The record it
// leaves is the one a finished intake inside the CR left, so every reader of
// the `request_intake` record — `payload` first, then `submitted` — reads it.

import { describe, expect, it } from 'vitest';

import { nullRequestIntakePayload } from '../../../src/change-requests/core/activities/request-intake/null-payload.js';
import { areasFromPriorOutputs } from '../../../src/change-requests/core/domain/cr-areas.js';
import {
  classificationOf,
  indexSimilarity,
  recordOf,
} from '../../../src/change-requests/core/pipeline/intake-result-writer.js';
import { priorPayload } from '../../../src/change-requests/core/structured-contract/prior-outputs.js';

describe('IntakeResultWriter', () => {
  const result = {
    ...nullRequestIntakePayload('minimal'),
    areas: [
      { area: 'payments', role: 'primary' as const, reason: 'it records payments' },
      { area: 'invoices', role: 'touched' as const, reason: 'it reads invoices' },
    ],
  };

  it("records the result as the contract's output, under both keys the readers take", () => {
    const record = recordOf(result);

    expect(record).toMatchObject({
      contractId: 'request_intake@1',
      payload: result,
      submitted: result,
      kind: result.request.kind,
      verdict: 'proceed',
      requirementIds: ['R1'],
      areas: result.areas,
      documents: [],
    });
  });

  it('reads back through what later steps read: the payload and the areas', () => {
    const priorOutputs = { request_intake: recordOf(result) };

    expect(priorPayload(priorOutputs, 'request_intake')).toEqual(result);
    expect(areasFromPriorOutputs(priorOutputs)).toEqual({
      primary: 'payments',
      touched: ['invoices'],
    });
  });

  // Intended change (15-functional-domain-gates, 15.3): the areas leave the metadata — the
  // functional area list's projection puts them there — and come back as revision 1 of the list.
  it("classifies by the requester's stated kind first, then the analyst's; the list's revision 1", () => {
    expect(classificationOf(result, 'bug')).toEqual({
      kind: 'bug',
      metadata: { kind: 'bug' },
      functionalAreas: [
        {
          status: 'existing',
          functionalAreaId: 'payments',
          role: 'primary',
          reason: 'it records payments',
        },
        {
          status: 'existing',
          functionalAreaId: 'invoices',
          role: 'touched',
          reason: 'it reads invoices',
        },
      ],
    });
    expect(classificationOf(result, null).kind).toBe(result.request.kind);
  });

  it('indexes for similarity best-effort: a failing or missing index is only a warning', async () => {
    const cr = { id: 'cr-1', title: 'Record payments', description: null };
    const upserts: string[] = [];
    const warned: unknown[] = [];

    expect(
      await indexSimilarity(
        () => ({
          upsert: (doc) => {
            upserts.push(doc.changeRequestId);
            return Promise.resolve();
          },
          query: () => Promise.resolve([]),
        }),
        cr,
        result,
        (error) => warned.push(error),
      ),
    ).toBe(true);
    expect(upserts).toEqual(['cr-1']);

    expect(
      await indexSimilarity(
        () => {
          throw new Error('not wired');
        },
        cr,
        result,
        (error) => warned.push(error),
      ),
    ).toBe(false);
    expect(warned).toHaveLength(1);
  });
});
