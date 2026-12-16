// labelDecision (_plans/jev/jev-pilots-implementation.md 3.1, 3.5): one label per decision,
// question and source; a person's never replaced, another source's replaced by its next; by
// subject or by id; a question the decision never asked refused; never throws.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { labelDecision } from '../../../../src/change-requests/core/decide/labels.js';
import { FakeDecisionLog } from '../../../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionLog.js';
import {
  registerDecisionLog,
  resetDecisionLog,
} from '../../../../src/change-requests/core/decide/ports/DecisionLog.port.js';

const SUBJECT = { kind: 'park', key: 'wf-1:7' };
const AT = new Date('2026-10-08T12:00:00Z');

describe('labelDecision', () => {
  let log: FakeDecisionLog;

  beforeEach(async () => {
    log = new FakeDecisionLog();
    registerDecisionLog(log);
    await log.claim({
      id: 'd1',
      purpose: 'park_triage',
      questionVersion: 1,
      mode: 'advise',
      subject: SUBJECT,
      clientId: null,
      customerId: null,
      repositoryId: null,
      changeRequestId: 'cr-1',
      correlationId: null,
      questions: [
        {
          id: 'next_action',
          kind: 'choice',
          instructions: 'What clears it?',
          options: [{ key: 'resume', criterion: 'r' }],
        },
        { id: 'resume_alone_passes', kind: 'noul', instructions: 'Would Resume pass?' },
      ],
      stateSummary: 'reason: x',
      state: null,
      createdAt: AT,
    });
  });
  afterEach(() => {
    resetDecisionLog();
  });

  const values = () =>
    [...log.labels.values()]
      .map((l) => `${l.questionId}/${l.source}=${JSON.stringify(l.value)} by ${l.labelledBy}`)
      .toSorted((a, b) => a.localeCompare(b));

  it('keeps one label per question and source, a person never replaced', async () => {
    const target = { purpose: 'park_triage' as const, subject: SUBJECT };
    expect(await labelDecision(target, 'next_action', 'resume', 'person', 'auth0|ada', AT)).toEqual(
      {
        written: true,
        decisionId: 'd1',
      },
    );
    // A second person — or the same one — never replaces the first.
    expect(
      await labelDecision(target, 'next_action', 'redo:design', 'person', 'auth0|bob', AT),
    ).toEqual({
      written: false,
      reason: 'person_kept',
    });
    // An outcome sits beside it, and the next outcome replaces the last.
    await labelDecision(target, 'resume_alone_passes', false, 'outcome', 'outcome:re-parked', AT);
    await labelDecision(target, 'resume_alone_passes', true, 'outcome', 'outcome:completed', AT);
    // Another source of the same question is its own row.
    await labelDecision({ decisionId: 'd1' }, 'resume_alone_passes', true, 'weak', 'weak:rule', AT);
    // A cancel is kept as it happened, though no option says it.
    await labelDecision(
      { decisionId: 'd1' },
      'next_action',
      'cancel',
      'outcome',
      'outcome:cancel',
      AT,
    );
    expect(values()).toEqual([
      'next_action/outcome="cancel" by outcome:cancel',
      'next_action/person="resume" by auth0|ada',
      'resume_alone_passes/outcome=true by outcome:completed',
      'resume_alone_passes/weak=true by weak:rule',
    ]);
    expect([...log.labels.values()].every((l) => l.labelledAt === AT)).toBe(true);
  });

  it('says why nothing was written: no decision, or a question it never asked', async () => {
    expect(
      await labelDecision(
        { purpose: 'park_triage', subject: { kind: 'park', key: 'other' } },
        'next_action',
        'resume',
        'person',
        'a',
      ),
    ).toEqual({ written: false, reason: 'no_decision' });
    expect(
      await labelDecision(
        { purpose: 'park_triage', subject: SUBJECT },
        'cause',
        'provider',
        'person',
        'a',
      ),
    ).toEqual({ written: false, reason: 'unknown_question' });
    expect(log.labels.size).toBe(0);
  });

  it('never throws: a log that fails, or a decision id that is not there, is `failed`', async () => {
    expect(
      await labelDecision({ decisionId: 'nope' }, 'next_action', 'resume', 'person', 'a'),
    ).toEqual({
      written: false,
      reason: 'failed',
    });
    resetDecisionLog();
    expect(
      await labelDecision({ decisionId: 'd1' }, 'next_action', 'resume', 'person', 'a'),
    ).toEqual({
      written: false,
      reason: 'failed',
    });
  });
});
