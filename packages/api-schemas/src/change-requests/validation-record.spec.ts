import { describe, expect, it } from 'vitest';

import {
  joinReadyAnswers,
  readValidationRecord,
  validationRecordSchema,
} from './validation-record.js';

const RESULT = {
  round: 1,
  obligationId: 'docs/x.md#1',
  documentId: 'docs/x.md',
  level: 'must',
  locator: 'src/a.ts:3',
  workDigest: 'w1',
  result: 'contradicts',
  sentence: 'the cited line says otherwise',
  at: '2026-11-01T10:00:00.000Z',
};

const RECORD = {
  version: 1,
  activityRecordId: 'rec-1',
  judge: {
    rounds: [
      {
        round: 1,
        startedAt: '2026-11-01T10:00:00.000Z',
        finishedAt: '2026-11-01T10:00:05.000Z',
        calls: 1,
        asked: [
          {
            obligationId: 'docs/x.md#1',
            documentId: 'docs/x.md',
            level: 'must',
            locator: 'src/a.ts:3',
            workDigest: 'w1',
          },
        ],
        exchange: 'sent',
      },
    ],
    results: [RESULT],
    replies: [
      {
        obligationId: 'docs/x.md#1',
        round: 1,
        workDigest: 'w1',
        reply: 'line 3 is the new one',
        at: '2026-11-01T10:01:00.000Z',
      },
    ],
  },
  readyCheck: [{ issuedAt: '2026-11-01T10:02:00.000Z', questions: [{ ref: 'docs/x.md#1' }] }],
  droppedFollowUps: [
    { checkId: 'judge', bound: 'host', trigger: 'cap', at: '2026-11-01T10:03:00.000Z' },
  ],
  repoChecks: [
    {
      judgeRound: 1,
      at: '2026-11-01T10:04:00.000Z',
      seconds: 3,
      skipped: false,
      outcome: 'passed',
    },
  ],
};

describe('readValidationRecord — the stored validation record read for showing', () => {
  it('on a record the writer kept, gives what the strict schema gives', () => {
    expect(readValidationRecord(RECORD)).toEqual(validationRecordSchema.parse(RECORD));
  });

  it('leaves out an entry that does not parse and keeps the rest', () => {
    const read = readValidationRecord({
      ...RECORD,
      judge: { ...RECORD.judge, results: [{ obligationId: 'docs/x.md#2' }, RESULT] },
      droppedFollowUps: [{ checkId: 'judge', bound: 'elsewhere', trigger: 't', at: 'a' }],
    });
    expect(read?.judge.results).toEqual([RESULT]);
    expect(read?.droppedFollowUps).toEqual([]);
    expect(read?.judge.rounds).toHaveLength(1);
  });

  it('keeps an entry whose identity reads, giving every other field its empty value', () => {
    const read = readValidationRecord({
      version: 1,
      judge: {
        rounds: [{ round: 'one' }, { round: 1, calls: 2 }],
        results: [
          { round: 1, obligationId: 'docs/y.md#4', level: 'must', result: 'supports', call: 'x' },
          { round: 1, obligationId: 'a#1', level: 'must', result: 'maybe' },
        ],
        replies: [{ obligationId: 'a#1', round: 1, reply: 'see line 2' }],
      },
      readyCheck: [{ questions: [{ ref: '' }, { ref: 'a#1', level: 'nope' }] }],
      droppedFollowUps: [{ checkId: 'judge', bound: 'runner' }],
    });
    expect(read?.judge.rounds).toEqual([{ round: 1, startedAt: '', calls: 2, asked: [] }]);
    expect(read?.judge.results).toEqual([
      {
        round: 1,
        obligationId: 'docs/y.md#4',
        documentId: 'docs/y.md',
        level: 'must',
        locator: '',
        workDigest: '',
        result: 'supports',
        at: '',
      },
    ]);
    expect(read?.judge.replies).toEqual([
      { obligationId: 'a#1', round: 1, workDigest: '', reply: 'see line 2', at: '' },
    ]);
    expect(read?.readyCheck).toEqual([{ issuedAt: '', questions: [{ ref: 'a#1' }] }]);
    expect(read?.droppedFollowUps).toEqual([
      { checkId: 'judge', bound: 'runner', trigger: '', at: '' },
    ]);
  });

  it('reads no list as none, keeps an absent optional list absent, and reads a foreign id as null', () => {
    const read = readValidationRecord({ version: 1, activityRecordId: 7, judge: 'nope' });
    expect(read).toEqual({
      version: 1,
      activityRecordId: null,
      judge: { rounds: [], results: [], replies: [] },
      readyCheck: [],
      droppedFollowUps: [],
    });
    expect(read).not.toHaveProperty('repoChecks');
  });

  it('is null for anything but a version-1 record, and never throws', () => {
    expect(readValidationRecord(null)).toBeNull();
    expect(readValidationRecord([RECORD])).toBeNull();
    expect(readValidationRecord({ ...RECORD, version: 2 })).toBeNull();
    expect(readValidationRecord({ judge: RECORD.judge })).toBeNull();
  });
});

const turn = (questions: unknown[]) => ({ issuedAt: '2026-12-26T10:00:00.000Z', questions });

const record = (readyCheck: unknown[]) => ({
  version: 1,
  activityRecordId: 'rec-1',
  judge: { rounds: [], results: [], replies: [] },
  readyCheck,
});

describe('a step question keeps what it was about', () => {
  it('stores and reads the subject, and a record from before it has none', () => {
    const stored = record([
      turn([{ ref: 'risk:RK1', subject: 'The list is lost after Close' }, { ref: 'std.naming#1' }]),
    ]);
    const written = validationRecordSchema.parse(stored);
    expect(written.readyCheck[0]?.questions).toEqual([
      { ref: 'risk:RK1', subject: 'The list is lost after Close' },
      { ref: 'std.naming#1' },
    ]);
    const read = readValidationRecord(stored);
    expect(read?.readyCheck[0]?.questions[0]?.subject).toBe('The list is lost after Close');
    expect(read?.readyCheck[0]?.questions[1]?.subject).toBeUndefined();

    const before = readValidationRecord(record([turn([{ ref: 'risk:RK1' }])]));
    expect(before?.readyCheck[0]?.questions).toEqual([{ ref: 'risk:RK1' }]);
  });

  it('reads a question whose subject is not text without losing the question', () => {
    const read = readValidationRecord(record([turn([{ ref: 'risk:RK1', subject: 7 }])]));
    expect(read?.readyCheck[0]?.questions[0]?.ref).toBe('risk:RK1');
    expect(read?.readyCheck[0]?.questions[0]?.subject).toBeUndefined();
  });
});

const answer = (ref: string) => ({ ref, outcome: 'confirmed', proof: `proof of ${ref}` });

describe('an answer joins the turn that asked it', () => {
  it('goes to the last turn that issued its ref, never to an earlier one', () => {
    const turns = [
      { questions: [{ ref: 'risk:RK1' }, { ref: 'guess:1' }] },
      { questions: [{ ref: 'risk:RK1' }, { ref: 'std.naming#1' }] },
    ];
    const joined = joinReadyAnswers(turns, [answer('risk:RK1'), answer('guess:1')]);
    expect(joined).toEqual([
      [null, answer('guess:1')],
      [answer('risk:RK1'), null],
    ]);
  });

  it('leaves a question with no answer, and an answer no turn asked, unpaired', () => {
    const joined = joinReadyAnswers([{ questions: [{ ref: 'risk:RK1' }] }], [answer('risk:RK9')]);
    expect(joined).toEqual([[null]]);
    expect(joinReadyAnswers([], [answer('risk:RK1')])).toEqual([]);
  });
});
