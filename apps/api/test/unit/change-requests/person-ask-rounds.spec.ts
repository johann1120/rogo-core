// A step's ask budget is its round's (_plans/activity-data-model/readers.md §13,
// `person-ask-attempt.ts` → `askPersonRunOf`): an in-run redo opens a new round of the same step key
// (the gate cycle resets, so the key repeats), and the asks of the round before it no longer count
// against the cap; the asks of the attempt's own round still do. An unplaced attempt (from before
// run history) counts every ask of the step key, as before rounds.

import { describe, expect, it } from 'vitest';

import type { AskPersonSettings } from '../../../src/change-requests/core/human-loop/asks/ask-person-for.js';
import { askPersonRunOf } from '../../../src/change-requests/core/human-loop/asks/ask-person-for.js';
import { askRoundsOf } from '../../../src/change-requests/core/human-loop/asks/ask-rounds.js';
import type { PersonAskRow } from '../../../src/change-requests/core/ports/PersonAsks.port.js';
import type { IRunHistory } from '../../../src/change-requests/core/ports/RunHistory.port.js';
import {
  placeFakeRecord,
  seedFakeRound,
  seedFakeRun,
} from '../../../src/shared/core/ports/__fakes__/fake-cr-runs.js';
import { storeRuns } from '../../_helpers/store-runs.js';

const CR = 'cr-1';
const STEP_KEY = 'design--solution_architect/cycle-1';
const SETTINGS: AskPersonSettings = {
  maxPerStep: 2,
  judgeDeadlineMs: 1000,
  judgeMaxAttempts: 1,
  judgeMaxFallbacks: 0,
  judgeSlotWaitMs: 0,
};

function ask(id: string, activityRecordId: string): PersonAskRow {
  return {
    id,
    changeRequestId: CR,
    phaseId: null,
    activityType: 'solution_architect',
    stepKey: STEP_KEY,
    activityRecordId,
    state: 'asked',
    ticketId: null,
    sessionId: null,
    sessionKey: null,
    items: [],
    judge: {} as PersonAskRow['judge'],
    answers: null,
    claimedAt: null,
    answeredBy: null,
    answeredAt: null,
    deliveredAt: null,
    createdAt: new Date(0),
  };
}

// Run 1's design step: round 1 asked twice (rec-a, rec-b); a redo opened round 2 (rec-c asked
// once), and rec-d is round 2's next attempt.
function history(): IRunHistory {
  const runs = storeRuns();
  const memory = runs.memory;
  const at = new Date(0);
  seedFakeRun(
    memory,
    {
      id: 'run-1',
      changeRequestId: CR,
      number: 1,
      reason: 'start',
      redoRequestId: null,
      startedAt: at,
      startedBy: null,
      endedAt: null,
      endReason: null,
      source: 'workflow',
    },
    { current: true },
  );
  for (const [roundId, number] of [
    ['round-1', 1],
    ['round-2', 2],
  ] as const) {
    seedFakeRound(memory, {
      step: {
        id: 'step-design',
        runId: 'run-1',
        parentRoundId: null,
        stepKey: 'design',
        phaseNumber: null,
        stepIndex: 2,
        kind: 'gate_cycle',
      },
      round: {
        id: roundId,
        runId: 'run-1',
        number,
        openedBy: number === 1 ? 'first' : 'redo',
        redoRequestId: null,
        gateCycle: 1,
        phaseId: null,
        openedAt: at,
        source: 'workflow',
      },
    });
  }
  const placed = (id: string, roundId: string | null): void => {
    memory.activityRecords.set(id, {
      id,
      changeRequestId: CR,
      phaseId: null,
      activityType: 'solution_architect',
      agentId: null,
      status: 'success',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: null,
      outputData: null,
      errorMessage: null,
      correlationId: null,
      runId: 'run-1',
      startedAt: at,
      completedAt: at,
      createdAt: at,
      updatedAt: at,
    });
    if (roundId !== null) {
      placeFakeRecord(memory, id, {
        runId: 'run-1',
        roundId,
        seat: { kind: 'single', key: 'main' },
      });
    }
  };
  placed('rec-a', 'round-1');
  placed('rec-b', 'round-1');
  placed('rec-c', 'round-2');
  placed('rec-d', 'round-2');
  placed('rec-x', null);
  return runs.history;
}

const ASKS = [ask('ask-a', 'rec-a'), ask('ask-b', 'rec-b'), ask('ask-c', 'rec-c')];

describe('the ask budget is the round’s', () => {
  it('a redo round’s budget starts fresh: the earlier round’s asks do not count', async () => {
    const rounds = await askRoundsOf(CR, 'rec-d', history());
    expect(rounds?.roundId).toBe('round-2');
    expect(askPersonRunOf(SETTINGS, ASKS, STEP_KEY, rounds)?.askedSoFar).toBe(1);
  });

  it('the same round still counts every ask it made', async () => {
    const rounds = await askRoundsOf(CR, 'rec-b', history());
    expect(askPersonRunOf(SETTINGS, ASKS, STEP_KEY, rounds)?.askedSoFar).toBe(2);
  });

  it('an unplaced attempt, or no run history, counts the step key’s asks, as before rounds', async () => {
    const unplaced = await askRoundsOf(CR, 'rec-x', history());
    expect(unplaced?.roundId).toBeNull();
    expect(askPersonRunOf(SETTINGS, ASKS, STEP_KEY, unplaced)?.askedSoFar).toBe(3);
    // Nothing wired in this file: no run history.
    expect(await askRoundsOf(CR, 'rec-d')).toBeUndefined();
    expect(askPersonRunOf(SETTINGS, ASKS, STEP_KEY)?.askedSoFar).toBe(3);
  });
});
