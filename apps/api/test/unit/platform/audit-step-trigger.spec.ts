// The trigger rule of `step.attempt_started` (_plans/cr-retro/detailed-design.md §4, 1.3).

import { describe, expect, it } from 'vitest';

import { roundAttemptTrigger, stepTrigger } from '../../../src/platform/core/audit/step-trigger.js';

const T = (minutes: number) => new Date(Date.UTC(2026, 9, 3, 10, minutes));
const prior = (status: string, startedAt = T(0)) => ({ id: 'rec_prev', status, startedAt });

describe('stepTrigger', () => {
  it('the first record of a step, on cycle 1, is first', () => {
    expect(stepTrigger({ previous: null, cycle: 1, redos: [] })).toEqual({ trigger: 'first' });
  });

  it('a later cycle with no redo is a send-back', () => {
    expect(stepTrigger({ previous: prior('success'), cycle: 2, redos: [] })).toEqual({
      trigger: 'send_back',
    });
  });

  it('after a failed or cancelled record it is a resume, whatever the cycle or redo', () => {
    const redos = [{ number: 1, appliedAt: T(5) }];
    expect(stepTrigger({ previous: prior('failed'), cycle: 1, redos })).toEqual({
      trigger: 'resume',
    });
    expect(stepTrigger({ previous: prior('cancelled'), cycle: 3, redos })).toEqual({
      trigger: 'resume',
    });
  });

  it('a redo applied after the previous record started is a redo — with or without instructions', () => {
    expect(
      stepTrigger({
        previous: prior('success'),
        cycle: 1,
        redos: [{ number: 2, appliedAt: T(5) }],
      }),
    ).toEqual({ trigger: 'redo', redoNumber: 2 });
  });

  it('a later step the redo runs again is a redo too, naming the latest redo', () => {
    const redos = [
      { number: 1, appliedAt: T(5) },
      { number: 2, appliedAt: T(9) },
    ];
    expect(stepTrigger({ previous: prior('success', T(1)), cycle: 1, redos })).toEqual({
      trigger: 'redo',
      redoNumber: 2,
    });
  });

  it('a redo older than the previous record does not count', () => {
    expect(
      stepTrigger({
        previous: prior('success', T(10)),
        cycle: 2,
        redos: [{ number: 1, appliedAt: T(5) }],
      }),
    ).toEqual({ trigger: 'send_back' });
  });

  // 04-join-any-session: an attempt that claimed a carried-on step-in carries that session on,
  // whatever came before it.
  it('a carried-on step-in is carry_on, over every other rule', () => {
    const redos = [{ number: 1, appliedAt: T(5) }];
    expect(
      stepTrigger({ previous: prior('stepped_in'), cycle: 1, redos: [], carriedOn: true }),
    ).toEqual({
      trigger: 'carry_on',
    });
    expect(stepTrigger({ previous: prior('failed'), cycle: 2, redos, carriedOn: true })).toEqual({
      trigger: 'carry_on',
    });
  });
});

// _plans/activity-data-model.md 3.5: a record placed in a round takes its reason from the round.
describe('roundAttemptTrigger', () => {
  it("a seat's first attempt in the round is why the round opened — the redo with its number", () => {
    for (const openedBy of ['first', 'send_back'] as const) {
      expect(roundAttemptTrigger({ opening: { openedBy }, previous: null })).toEqual({
        trigger: openedBy,
      });
    }
    expect(
      roundAttemptTrigger({ opening: { openedBy: 'redo', redoNumber: 3 }, previous: null }),
    ).toEqual({ trigger: 'redo', redoNumber: 3 });
  });

  it('a redo round after a failed record is a redo, never a resume (D4)', () => {
    // The failed record is the round BEFORE the redo's; in its own round the seat has no previous.
    expect(
      roundAttemptTrigger({ opening: { openedBy: 'redo', redoNumber: 1 }, previous: null }),
    ).toEqual({ trigger: 'redo', redoNumber: 1 });
  });

  it('a later attempt of the seat in the same round is a resume, whatever ended the earlier one', () => {
    for (const status of ['failed', 'success', 'blocked']) {
      expect(
        roundAttemptTrigger({ opening: { openedBy: 'send_back' }, previous: prior(status) }),
      ).toEqual({ trigger: 'resume' });
    }
  });

  it('a carry-on and an answer win over the round', () => {
    expect(
      roundAttemptTrigger({
        opening: { openedBy: 'redo' },
        previous: prior('stepped_in'),
        carriedOn: true,
      }),
    ).toEqual({ trigger: 'carry_on' });
    expect(
      roundAttemptTrigger({
        opening: { openedBy: 'first' },
        previous: prior('success'),
        answerTo: 'ask-1',
      }),
    ).toEqual({ trigger: 'answer' });
  });
});
