// Phase 9 — every signal payload is validated at the handler. These are the
// pure guards; the sim proves a rejected signal never fails a workflow task.

import { describe, expect, it } from 'vitest';

import {
  parseAskAnswerMessage,
  parseConversationEndedMessage,
  parseGateOverrideMessage,
  parseHumanVerdictMessage,
  parseRedoFromStepMessage,
} from '../../../src/change-requests/infrastructure/temporal/workflows/signals-queries.js';

describe('signal payload guards', () => {
  it('accepts a well-formed human verdict and drops absent optionals', () => {
    const r = parseHumanVerdictMessage({
      activityType: 'cr_reviewer',
      phaseId: null,
      outcome: 'approved',
    });
    expect(r).toEqual({
      ok: true,
      value: { activityType: 'cr_reviewer', phaseId: null, outcome: 'approved' },
    });
  });

  it('keeps comments and routing when present', () => {
    const r = parseHumanVerdictMessage({
      activityType: 'design_review_l1',
      phaseId: 'p1',
      outcome: 'rejected',
      comments: 'no',
      routing: { decision: 'rejected' },
    });
    expect(r.ok && r.value.routing).toEqual({ decision: 'rejected' });
    expect(r.ok && r.value.comments).toBe('no');
  });

  it('rejects a verdict with an unknown outcome, a bad phaseId, a non-object routing', () => {
    const r = parseHumanVerdictMessage({
      activityType: 'x',
      phaseId: 7,
      outcome: 'maybe',
      routing: 'yes',
    });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.issues).toEqual([
      'phaseId: expected a non-empty string or null',
      'outcome: expected one of approved, rejected, completed, abandoned',
      'routing: expected an object',
    ]);
  });

  it('accepts a gate override naming its gate, its operator and a reason', () => {
    expect(
      parseGateOverrideMessage({ stepIndex: 8, phaseId: null, by: 'u-1', reason: 'wrong blocker' }),
    ).toEqual({
      ok: true,
      value: { stepIndex: 8, phaseId: null, by: 'u-1', reason: 'wrong blocker' },
    });
  });

  it('preserves a closer attempt identity and rejects malformed identities', () => {
    const msg = { stepIndex: 4, phaseId: 'p1', by: 'u', reason: 'accept', activityRecordId: 'r1' };
    expect(parseGateOverrideMessage(msg)).toEqual({ ok: true, value: msg });
    expect(parseGateOverrideMessage({ ...msg, activityRecordId: '' }).ok).toBe(false);
    expect(parseGateOverrideMessage({ ...msg, activityRecordId: 7 }).ok).toBe(false);
  });

  it('rejects a gate override with no reason, no operator, or no phase named', () => {
    const r = parseGateOverrideMessage({ stepIndex: -1, by: '', reason: '' });
    expect(!r.ok && r.issues).toEqual([
      'stepIndex: expected a non-negative integer',
      'phaseId: expected a non-empty string or null',
      'by: expected a non-empty string',
      'reason: expected a non-empty string',
    ]);
  });

  it('rejects non-objects outright', () => {
    for (const payload of [null, undefined, 'approved', 3, ['a']]) {
      expect(parseHumanVerdictMessage(payload).ok).toBe(false);
      expect(parseRedoFromStepMessage(payload).ok).toBe(false);
      expect(parseGateOverrideMessage(payload).ok).toBe(false);
    }
  });

  it('redo needs a non-negative integer stepIndex', () => {
    // No `phaseId` at all is the original CR-level redo — every signal
    // recorded before the phase-scoped redo existed looked exactly like
    // this, and must still parse to `phaseId: null` so an in-flight
    // workflow replays it the same way under this code.
    expect(parseRedoFromStepMessage({ stepIndex: 2 })).toEqual({
      ok: true,
      value: { stepIndex: 2, phaseId: null },
    });
    expect(parseRedoFromStepMessage({ stepIndex: -1 }).ok).toBe(false);
    expect(parseRedoFromStepMessage({ stepIndex: 1.5 }).ok).toBe(false);
    expect(parseRedoFromStepMessage({ stepIndex: '2' }).ok).toBe(false);
  });

  it('redo into a phase step carries the phaseId; explicit null behaves like omitted', () => {
    expect(parseRedoFromStepMessage({ stepIndex: 1, phaseId: 'phase-1' })).toEqual({
      ok: true,
      value: { stepIndex: 1, phaseId: 'phase-1' },
    });
    expect(parseRedoFromStepMessage({ stepIndex: 1, phaseId: null })).toEqual({
      ok: true,
      value: { stepIndex: 1, phaseId: null },
    });
    expect(parseRedoFromStepMessage({ stepIndex: 1, phaseId: '' }).ok).toBe(false);
    expect(parseRedoFromStepMessage({ stepIndex: 1, phaseId: 7 }).ok).toBe(false);
  });

  it('conversationEnded is enum-checked', () => {
    const cap = {
      reason: 'budget',
      activityType: 'developer',
      phaseId: 'p1',
      stepKey: 's1/cycle-1',
    };
    expect(parseConversationEndedMessage(cap)).toEqual({ ok: true, value: cap });
    expect(parseConversationEndedMessage({ ...cap, phaseId: null, stepKey: null }).ok).toBe(true);
    expect(parseConversationEndedMessage({ ...cap, reason: 'bored' }).ok).toBe(false);
    // The slot is required: a cap that names no step cannot be routed.
    expect(parseConversationEndedMessage({ reason: 'budget' }).ok).toBe(false);
  });

  // 05-asking-the-person: the answer names its slot and its ask, two non-empty strings.
  it('answerAsk needs a step key and an ask id', () => {
    const msg = { stepKey: 'design--solution_architect/cycle-1', askId: 'ask-1' };
    expect(parseAskAnswerMessage(msg)).toEqual({ ok: true, value: msg });
    expect(parseAskAnswerMessage({ ...msg, askId: '' }).ok).toBe(false);
    expect(parseAskAnswerMessage({ stepKey: 'k' }).ok).toBe(false);
    expect(parseAskAnswerMessage({ ...msg, stepKey: 3 }).ok).toBe(false);
    expect(parseAskAnswerMessage('ask-1').ok).toBe(false);
  });
});
