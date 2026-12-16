// The provider-error check in core (_plans/jev/jev-pilots-implementation.md 6.3, 6.6), on fakes:
// the Noul valid as sent; the state (the activity, how the turn ended, its final text cut to keep
// the tail); one row per turn, by its subject; a turn with no text asks nothing; the run's end
// asks its last turn only when no turn end did; and with no route nothing at all.

import { afterEach, describe, expect, it } from 'vitest';

import {
  ProviderErrorCheck,
  providerErrorCheckFor,
  providerErrorQuestion,
  providerErrorState,
} from '../../../../src/change-requests/core/decide/agent-loop/provider-error.js';
import { registerDecisionModel } from '../../../../src/change-requests/core/decide/ports/DecisionModel.port.js';
import { decidePurpose } from '../../../../src/change-requests/core/decide/purposes.js';
import { questionProblems } from '../../../../src/change-requests/core/decide/types.js';
import { NullDecisionModel } from '../../../../src/models/infrastructure/providers/NullDecisionModel.js';
import {
  countingScope,
  RUN_CONTEXT,
  resetDecideFakes,
  wireDecideFakes,
} from '../../../_helpers/decide-fakes.js';

afterEach(() => {
  resetDecideFakes();
});

const RATE_LIMIT = 'stream error: 429 Too Many Requests — rate limit reached, retry after 20s';

describe('the question and its state', () => {
  it('is one Noul, valid as sent', () => {
    const question = providerErrorQuestion();
    expect(question).toMatchObject({ kind: 'noul', id: 'provider_error' });
    expect(questionProblems([question])).toEqual([]);
    expect(decidePurpose('provider_error_text').maxQuestions).toBe(1);
  });

  it('says how the turn ended and keeps the tail of a long text', () => {
    expect(
      providerErrorState(
        RUN_CONTEXT,
        { turn: 2, finalText: RATE_LIMIT, toolCalls: 0 },
        { kind: 'turn_end' },
      ),
    ).toEqual({
      activity: 'developer',
      ended: 'the model ended its turn without delivering (turn 2, 0 tool calls in the turn)',
      final_text: RATE_LIMIT,
    });
    const long = `${'work. '.repeat(2000)}${RATE_LIMIT}`;
    const state = providerErrorState(
      RUN_CONTEXT,
      { turn: 4, finalText: long, toolCalls: 1 },
      { kind: 'run_end', stopReason: 'max_turns' },
    );
    expect(state['ended']).toBe(
      'the run stopped without delivering, stop reason max_turns (turn 4, 1 tool call in the turn)',
    );
    expect(state['final_text']?.length).toBeLessThanOrEqual(4000);
    expect(state['final_text']?.endsWith(RATE_LIMIT)).toBe(true);
  });
});

describe('asking', () => {
  it('asks per turn by its subject; the run’s end only for a turn not asked', async () => {
    const { model, log } = wireDecideFakes();
    countingScope();
    const check = new ProviderErrorCheck(RUN_CONTEXT, { correlationId: 'corr-1' });
    check.turnEnded({ turn: 1, finalText: 'I looked at the retry.', toolCalls: 3 });
    check.turnEnded({ turn: 2, finalText: '   ', toolCalls: 0 });
    check.turnEnded({ turn: 3, finalText: RATE_LIMIT, toolCalls: 0 });
    // The run returns on turn 3 without a submit: asked already.
    check.runEnded({ turn: 3, finalText: RATE_LIMIT, toolCalls: 0 }, 'end_turn');
    await check.settled();
    expect(model.requests).toHaveLength(2);
    expect(model.requests.map((r) => r.state['final_text'])).toEqual([
      'I looked at the retry.',
      RATE_LIMIT,
    ]);
    const rows = [...log.rows.values()];
    expect(rows.map((r) => r.subject)).toEqual([
      { kind: 'provider_error', key: 'rec-1:1' },
      { kind: 'provider_error', key: 'rec-1:3' },
    ]);
    expect(rows[0]).toMatchObject({
      purpose: 'provider_error_text',
      mode: 'shadow',
      outcome: 'ok',
      changeRequestId: 'cr-7',
      customerId: 'cust-1',
      clientId: 'client-1',
      correlationId: 'corr-1',
    });
    // No weak label: the error-class patterns read thrown errors, not a turn's text.
    expect(log.labels.size).toBe(0);
  });

  it('the run’s end asks a turn no turn end reached (follow-ups ran out, or none were asked)', async () => {
    const { model, log } = wireDecideFakes();
    const check = new ProviderErrorCheck(RUN_CONTEXT);
    check.turnEnded({ turn: 1, finalText: 'Reading.', toolCalls: 2 });
    check.runEnded({ turn: 4, finalText: RATE_LIMIT, toolCalls: 0 }, 'end_turn');
    await check.settled();
    expect(model.requests).toHaveLength(2);
    expect(model.requests[1]?.state['ended']).toContain('stop reason end_turn (turn 4');
    expect([...log.rows.values()].map((r) => r.subject.key)).toEqual(['rec-1:1', 'rec-1:4']);
  });

  it('never throws: a model that fails leaves a failed row', async () => {
    const { model, log } = wireDecideFakes();
    model.script('typesafe/jev-1.13.0', new Error('boom'));
    const check = new ProviderErrorCheck(RUN_CONTEXT);
    check.turnEnded({ turn: 1, finalText: RATE_LIMIT, toolCalls: 0 });
    await check.settled();
    expect([...log.rows.values()].map((r) => r.outcome)).toEqual(['failed']);
  });
});

describe('a box with no route', () => {
  it('asks nothing and reads no scope', async () => {
    const { log, useReads } = wireDecideFakes();
    registerDecisionModel(new NullDecisionModel());
    const resolves = countingScope();
    const check = new ProviderErrorCheck(RUN_CONTEXT);
    for (let turn = 1; turn <= 5; turn += 1) {
      check.turnEnded({ turn, finalText: RATE_LIMIT, toolCalls: 0 });
      await check.settled();
    }
    check.runEnded({ turn: 6, finalText: RATE_LIMIT, toolCalls: 0 }, 'end_turn');
    await check.settled();
    expect(useReads()).toBe(1);
    expect(resolves()).toBe(0);
    expect(log.rows.size).toBe(0);
  });

  it('no decision context, no check', () => {
    expect(providerErrorCheckFor()).toBeNull();
    expect(providerErrorCheckFor(RUN_CONTEXT)).toBeInstanceOf(ProviderErrorCheck);
  });
});
