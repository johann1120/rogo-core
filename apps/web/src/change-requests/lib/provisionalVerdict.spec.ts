// A reviewer's provisional verdict (one that asked the doer questions) and the record its re-run
// superseded are told apart from the verdict that stands (design-review-convergence 8.4).

import { describe, expect, it } from 'vitest';

import { record } from '../../shared/lib/__fixtures__/snapshot';

import { questionsAsked, supersededRecordIds, verdictStanding } from './provisionalVerdict';

const asking = record({
  id: 'r1',
  outputData: { verdict: 'revise', questions: [{ id: 'q1', text: 'Is the key stable?' }] },
});
const rerun = record({
  id: 'r2',
  inputData: { parameters: { cycle: 1, supersedesRecordId: 'r1' } },
  outputData: { verdict: 'approve' },
});

describe('verdictStanding', () => {
  it('names every record a later record supersedes', () => {
    expect([...supersededRecordIds([asking, rerun])]).toEqual(['r1']);
    expect(supersededRecordIds([record({ inputData: null })]).size).toBe(0);
    expect(
      supersededRecordIds([record({ inputData: { parameters: { supersedesRecordId: '' } } })]).size,
    ).toBe(0);
  });

  it('a superseded record is superseded, the asking one before its re-run provisional, the re-run final', () => {
    const superseded = supersededRecordIds([asking, rerun]);
    expect(verdictStanding(asking, superseded)).toBe('superseded');
    expect(verdictStanding(rerun, superseded)).toBe('final');
    expect(verdictStanding(asking, new Set())).toBe('provisional');
    expect(verdictStanding(record({ outputData: { verdict: 'approve' } }), new Set())).toBe(
      'final',
    );
  });

  it('counts the questions a record asked, none for a final verdict', () => {
    expect(questionsAsked(asking)).toBe(1);
    expect(questionsAsked(rerun)).toBe(0);
  });
});
