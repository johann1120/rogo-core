// _plans/cr-diagnosis-finds-the-cause.md 2.2-2.3: the failed attempt's story, made from the rows
// `CrAttemptReader` reads — the run's end, turns, submits and cost, the cause chain, and
// `failedAfterRun` decided from what is stored.

import { crAttemptSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  attemptOf,
  attemptSentence,
  causeChainOf,
  innermostCauseOf,
} from '../../../../src/change-requests/core/agent-interface/attempt.js';
import type {
  CrAttemptRead,
  CrAttemptSession,
} from '../../../../src/change-requests/core/agent-interface/CrAttemptReader.port.js';

const RECORD = 'ar-1';

// CR-12's chain: the interruption, the anchor-write failure, the store's error.
const SAVE_FAILED = [
  { name: 'AbortError', message: 'Interrupted: the run lost its session lease while the step ran' },
  {
    name: 'SessionAnchorWriteError',
    message: 'session lease lost for k (epoch 1): the session could not be saved after the run',
  },
  { name: 'PrismaClientKnownRequestError', message: 'check constraint violated', code: 'P2010' },
];

function session(over: Partial<CrAttemptSession> = {}): CrAttemptSession {
  return {
    harness: 'claude_code',
    model: 'claude-sonnet-5-5',
    stopReason: 'end_turn',
    numTurns: 61,
    costUsd: 3.7,
    startedAt: new Date('2026-10-27T10:00:00Z'),
    ...over,
  };
}

function read(over: Partial<CrAttemptRead> = {}): CrAttemptRead {
  return {
    activityRecordId: RECORD,
    status: 'failed',
    errorDetail: SAVE_FAILED,
    submitAttempts: null,
    submitRejections: null,
    sessions: [session()],
    turnsRecorded: 61,
    toolCalls: [
      {
        activityRecordId: RECORD,
        name: 'mcp__rogo_developer__submit_file_changes',
        calls: 1,
        rejected: 0,
      },
      { activityRecordId: RECORD, name: 'Read', calls: 40, rejected: 2 },
    ],
    ...over,
  };
}

describe('attemptOf', () => {
  it('CR-12: a run that ended end_turn and a save that failed after it', () => {
    const attempt = attemptOf(read());
    expect(attempt).toEqual({
      activityRecordId: RECORD,
      harness: 'claude_code',
      model: 'claude-sonnet-5-5',
      stopReason: 'end_turn',
      turns: 61,
      turnsRecorded: 61,
      submits: 1,
      rejectedSubmits: 0,
      costUsd: 3.7,
      failedAfterRun: true,
    });
    expect(crAttemptSchema.parse(attempt)).toEqual(attempt);
    if (attempt === null) throw new Error('no attempt');
    expect(attemptSentence(attempt)).toBe(
      'Its run (claude_code, claude-sonnet-5-5) ended end_turn after 61 turns, 1 submit, $3.70; the failure came after the run.',
    );
  });

  it('sums turns and cost over the sessions; the latest names harness, model and stop reason', () => {
    const attempt = attemptOf(
      read({
        sessions: [
          session({ stopReason: 'budget', numTurns: 40, costUsd: 2 }),
          session({ harness: 'dsh', model: 'qwen', numTurns: 21, costUsd: null }),
        ],
      }),
    );
    expect(attempt).toMatchObject({
      harness: 'dsh',
      model: 'qwen',
      stopReason: 'end_turn',
      turns: 61,
      costUsd: 2,
    });
  });

  it("the executor's own submit counts win over the turns'", () => {
    expect(attemptOf(read({ submitAttempts: 3, submitRejections: 2 }))).toMatchObject({
      submits: 3,
      rejectedSubmits: 2,
    });
  });

  it('nothing reported reads null, never zero', () => {
    const attempt = attemptOf(
      read({
        sessions: [session({ stopReason: null, numTurns: null, costUsd: null })],
        turnsRecorded: 0,
        toolCalls: [],
      }),
    );
    expect(attempt).toMatchObject({
      stopReason: null,
      turns: null,
      turnsRecorded: 0,
      submits: 0,
      costUsd: null,
      failedAfterRun: false,
    });
    if (attempt === null) throw new Error('no attempt');
    expect(attemptSentence(attempt)).toBe(
      'Its run (claude_code, claude-sonnet-5-5) ended after 0 submits.',
    );
  });

  it('null for a record that did not fail, or one with no session', () => {
    expect(attemptOf(read({ status: 'success' }))).toBeNull();
    expect(attemptOf(read({ sessions: [] }))).toBeNull();
  });

  describe('failedAfterRun', () => {
    it('false for a run that returned failed (no thrown error, so no error_detail)', () => {
      expect(attemptOf(read({ errorDetail: null }))?.failedAfterRun).toBe(false);
    });

    it('false when the run itself died (a HeadlessRunError in the chain), even reading end_turn', () => {
      const died = [
        { name: 'HeadlessRunError', message: 'harness crashed' },
        { name: 'Error', message: 'socket hang up' },
      ];
      expect(attemptOf(read({ errorDetail: died }))?.failedAfterRun).toBe(false);
    });

    it('false for a cancel or a worker shutdown (the innermost error an AbortError)', () => {
      const cancelled = [{ name: 'AbortError', message: 'activity cancelled' }];
      expect(attemptOf(read({ errorDetail: cancelled }))?.failedAfterRun).toBe(false);
    });

    it('false for a run that ended on an error or was cancelled, or reported no stop reason', () => {
      for (const stopReason of ['error', 'cancelled', null]) {
        expect(attemptOf(read({ sessions: [session({ stopReason })] }))?.failedAfterRun).toBe(
          false,
        );
      }
    });

    it('true after a run that ended on a ceiling and a check after it threw', () => {
      const after = [{ name: 'CompletionCheckError', message: 'no commit' }];
      const attempt = attemptOf(
        read({ errorDetail: after, sessions: [session({ stopReason: 'max_turns' })] }),
      );
      expect(attempt?.failedAfterRun).toBe(true);
    });

    // one-citation-reader-and-shared-helpers 1.4: the host's stop on no progress is a run that
    // ended on its own, as a ceiling is.
    it('true after a run stopped for making no progress and a step after it threw', () => {
      const after = [{ name: 'Error', message: 'session save failed' }];
      const attempt = attemptOf(
        read({ errorDetail: after, sessions: [session({ stopReason: 'no_progress' })] }),
      );
      expect(attempt?.failedAfterRun).toBe(true);
    });
  });
});

describe('causeChainOf', () => {
  it('reads the stored chain, outermost first; the innermost is what failed', () => {
    const chain = causeChainOf(SAVE_FAILED);
    expect(chain).toEqual(SAVE_FAILED);
    expect(innermostCauseOf(chain)).toBe('check constraint violated');
  });

  it('null for nothing stored, or nothing that parses; a bad entry is skipped', () => {
    expect(causeChainOf(null)).toBeNull();
    expect(causeChainOf({ message: 'x' })).toBeNull();
    expect(causeChainOf([{ nope: 1 }])).toBeNull();
    expect(causeChainOf([{ nope: 1 }, { name: 'Error', message: 'm' }])).toEqual([
      { name: 'Error', message: 'm' },
    ]);
    expect(innermostCauseOf(null)).toBeNull();
    expect(innermostCauseOf([{ name: 'Error', message: '' }])).toBeNull();
  });
});
