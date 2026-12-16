// The revise and re-check stamps read off a record (obligation-list-review-and-scoped-revision
// 3.2-3.4, 4.3): a reviewer's carried confirms, a doer's carried answers, and a revise's changed
// parts — its `fixes` rows merged with its `outOfBounds` parts. A record stored before them reads
// as none; an entry that does not read is left out.

import { describe, expect, it } from 'vitest';

import {
  carriedAnswersOf,
  carriedConfirmsOf,
  failedEntryLabel,
  revisedPartsOf,
} from './reviseStamps';

const out = (outputData: Record<string, unknown> | null) => ({ outputData });

describe('carriedConfirmsOf', () => {
  it('reads each carried confirm, dropping one that does not read', () => {
    expect(
      carriedConfirmsOf(
        out({
          carriedConfirms: [
            { producer: 'solution_architect', obligationId: 'a#1', fromRecordId: 'r1', round: 1 },
            { producer: 'solution_architect', obligationId: 'a#2' },
            'not an entry',
          ],
        }),
      ),
    ).toEqual([
      { producer: 'solution_architect', obligationId: 'a#1', fromRecordId: 'r1', round: 1 },
    ]);
  });

  it('is [] on a record without the stamp', () => {
    expect(carriedConfirmsOf(null)).toEqual([]);
    expect(carriedConfirmsOf(out(null))).toEqual([]);
    expect(carriedConfirmsOf(out({ carriedConfirms: 'x' }))).toEqual([]);
  });
});

describe('carriedAnswersOf', () => {
  it('reads the base and the carried obligations, keeping only the ids that are text', () => {
    expect(
      carriedAnswersOf(out({ carriedAnswers: { from: 'rec-0', obligations: ['a#1', 7, 'b#2'] } })),
    ).toEqual({ from: 'rec-0', obligations: ['a#1', 'b#2'] });
  });

  it('is null when the record is no revise, or names no base', () => {
    expect(carriedAnswersOf(out({}))).toBeNull();
    expect(carriedAnswersOf(out({ carriedAnswers: { obligations: [] } }))).toBeNull();
  });
});

describe('revisedPartsOf', () => {
  const fixes = [
    { part: 'narrative rollback', entries: ['reviewer:sa:a#1'], reason: 'Fixed the rollback.' },
    { part: 'component P2', entries: ['reviewer:sa:a#1'], reason: 'P2 had to go.' },
  ];

  it('lists each fixes row, marking the one outOfBounds names with what it re-owes', () => {
    expect(
      revisedPartsOf(
        out({
          payload: { fixes },
          carriedAnswers: { from: 'rec-0', obligations: [] },
          outOfBounds: [
            {
              part: 'component P2',
              entries: ['reviewer:sa:a#1'],
              reason: 'P2 had to go.',
              reowes: ['b#1'],
            },
          ],
        }),
      ),
    ).toEqual({
      base: 'rec-0',
      parts: [
        { ...fixes[0], outOfBounds: null },
        { ...fixes[1], outOfBounds: { reowes: ['b#1'] } },
      ],
    });
  });

  it('adds an out-of-bounds part no fixes row names (a person’s), after the rows', () => {
    const parts = revisedPartsOf(
      out({
        submitted: { fixes: [fixes[0]] },
        outOfBounds: [{ part: 'goals', entries: [], reason: 'changed by hand', reowes: [] }],
      }),
    )?.parts;
    expect(parts?.map((p) => [p.part, p.outOfBounds !== null])).toEqual([
      ['narrative rollback', false],
      ['goals', true],
    ]);
  });

  // No writer ever hoisted `fixes` (the revise envelope keeps them on the payload) and no part of
  // the record holds them: the delivery reader reads the payload's.
  it('reads `fixes` off the payload, never a top-level key no part holds', () => {
    expect(
      revisedPartsOf(out({ fixes: [fixes[1]], payload: { fixes: [fixes[0]] } }))?.parts.map(
        (p) => p.part,
      ),
    ).toEqual(['narrative rollback']);
  });

  it('is null for a record with neither — no revise, or stored before', () => {
    expect(revisedPartsOf(null)).toBeNull();
    expect(revisedPartsOf(out({ payload: { goals: [] } }))).toBeNull();
    expect(revisedPartsOf(out({ payload: { fixes: [] }, outOfBounds: [] }))).toBeNull();
  });
});

describe('failedEntryLabel', () => {
  it('names a reviewer’s entry by its obligation and any other entry as it is', () => {
    expect(failedEntryLabel('reviewer:solution_architect@phase-1:rule.logger-only#1')).toBe(
      'rule.logger-only#1',
    );
    expect(failedEntryLabel('verifier:local_verification:2')).toBe('verifier:local_verification:2');
    expect(failedEntryLabel('reviewer:broken')).toBe('reviewer:broken');
  });
});
