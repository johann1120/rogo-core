// The readers of what a doer's run went through before it delivered (in-session-doer-validation
// 11.0): the refused submits, the validation record and its delivered view, the ready-check
// answers — each defensive, so a record stored before them, or one that does not read, is absent.

import { describe, expect, it } from 'vitest';

import { record } from '../../shared/lib/__fixtures__/snapshot';
import {
  checkedDoerRecord,
  DELIVERED_VALIDATION,
  LAST_REJECTION,
} from '../components/cr-detail/__fixtures__/doerChecks';
import {
  deliveredValidationOf,
  lastRejectionOf,
  readyCheckAnswersOf,
  submitRefusalsOf,
  validationRecordOf,
} from './validationRecord';

describe('validationRecord readers', () => {
  it('reads the raw record and the delivered view off the output', () => {
    const rec = checkedDoerRecord();
    const raw = validationRecordOf(rec);
    expect(raw?.judge.rounds.map((r) => [r.round, r.exchange])).toEqual([
      [1, 'sent'],
      [2, undefined],
    ]);
    expect(raw?.judge.results.map((r) => `${r.obligationId}:${r.result}`)).toEqual([
      'check.harness-change#1:contradicts',
      'check.harness-change#2:unsupported',
      'check.harness-change#1:supports',
    ]);
    expect(raw?.judge.replies).toHaveLength(1);
    expect(raw?.readyCheck[0]?.questions.map((q) => q.ref)).toEqual([
      'check.harness-change#1',
      'weakest-1',
    ]);
    expect(deliveredValidationOf(rec)).toEqual(DELIVERED_VALIDATION);
  });

  it('reads the refusals in order, a schema refusal coded by its zod codes', () => {
    const refusals = submitRefusalsOf(checkedDoerRecord());
    expect(refusals).toEqual([
      {
        n: 1,
        kind: 'gate',
        codes: ['quote_line_mismatch'],
        issues: [],
        obligationIds: ['check.harness-change#1'],
      },
      {
        n: 2,
        kind: 'schema',
        codes: ['too_big'],
        issues: [{ path: 'documentConformance.0.items.1.locator', code: 'too_big' }],
        obligationIds: [],
      },
    ]);
    expect(lastRejectionOf(checkedDoerRecord())).toBe(LAST_REJECTION);
    expect(readyCheckAnswersOf(checkedDoerRecord()).map((a) => a.outcome)).toEqual([
      'changed',
      'confirmed',
    ]);
  });

  it('is absent on a record stored before them, and drops what does not read', () => {
    const old = record({ outputData: { payload: {} } });
    expect(validationRecordOf(old)).toBeNull();
    expect(deliveredValidationOf(old)).toBeNull();
    expect(submitRefusalsOf(old)).toEqual([]);
    expect(submitRefusalsOf(record({ submitRejections: null }))).toEqual([]);
    expect(lastRejectionOf(record({ lastRejection: '  ' }))).toBeNull();
    expect(readyCheckAnswersOf(null)).toEqual([]);
    expect(validationRecordOf(record({ outputData: { validationRecord: { version: 2 } } }))).toBe(
      null,
    );

    const partial = validationRecordOf(
      record({
        outputData: {
          validationRecord: {
            version: 1,
            judge: {
              rounds: [{ round: 'one' }, { round: 1, calls: 2 }],
              results: [{ round: 1, obligationId: 'a#1', level: 'must', result: 'maybe' }],
            },
            readyCheck: 'nope',
          },
        },
      }),
    );
    expect(partial?.judge.rounds).toEqual([{ round: 1, startedAt: '', calls: 2, asked: [] }]);
    expect(partial?.judge.results).toEqual([]);
    expect(partial?.judge.replies).toEqual([]);
    expect(partial?.readyCheck).toEqual([]);
    expect(partial?.activityRecordId).toBeNull();
  });
});
