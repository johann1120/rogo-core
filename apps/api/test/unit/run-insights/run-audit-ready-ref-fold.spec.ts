import { expect, it } from 'vitest';
import type { Analysis } from '../../../src/run-insights/core/run-analysis/domain/analysis.js';
import { foldAudit } from '../../../src/run-insights/core/run-audit/domain.js';

it('folds repeated ready refs once per attempt, preserving the final row and other attempts', () => {
  const first = {
    attemptId: 'a',
    activityType: 'coder',
    role: 'doer',
    ref: 'std#1',
    kind: 'obligation',
    outcome: 'confirmed',
    caughtBy: 'none',
    caughtByGate: false,
    caughtByReadyCheck: false,
    caughtByJudge: false,
    judgeDropped: false,
    disputedLater: false,
    disputedBy: null,
  };
  const last = { ...first, outcome: 'changed', caughtBy: 'ready_check', caughtByReadyCheck: true };
  const date = new Date('2026-11-12T12:00:00Z');
  const analysis: Analysis = {
    id: 'analysis',
    asker: { kind: 'service', name: 'audit' },
    customerId: null,
    changeRequestId: null,
    conversationId: null,
    scopeRequest: { recordIds: ['record'] },
    recordIds: ['record'],
    analyst: 'rules',
    checks: ['review.ready_check@2'],
    kind: null,
    question: null,
    primer: null,
    state: 'answered',
    answerText: null,
    answer: {
      outcomes: [
        {
          recordId: 'record',
          checkId: 'review.ready_check@2',
          status: 'pass',
          findings: 0,
          metrics: {},
          rows: [first, last, { ...first, attemptId: 'b' }],
        },
      ],
      records: [
        {
          recordId: 'record',
          changeRequestId: 'cr',
          crNumber: 1,
          customerId: null,
          repositoryId: null,
          kind: 'final',
          crStatus: 'completed',
          asOf: date.toISOString(),
          sealedAt: date.toISOString(),
        },
      ],
    },
    evidence: null,
    error: null,
    model: null,
    harness: null,
    subscriptionLink: null,
    tokensInput: null,
    tokensOutput: null,
    costUsd: null,
    durationMs: null,
    authMode: null,
    tokensCachedInput: null,
    createdAt: date,
    startedAt: date,
    endedAt: date,
  };
  const audit = foldAudit({
    id: 'audit',
    recordId: 'record',
    analysis,
    set: { name: 'audit@6', version: 6, checkIds: ['review.ready_check@2'] },
    severityOf: () => 'advisory',
    rebuild: false,
  });
  expect(audit.readyChecks).toHaveLength(2);
  expect(audit.readyChecks[0]).toMatchObject({
    attemptId: 'a',
    ref: 'std#1',
    outcome: 'changed',
    caughtByReadyCheck: true,
  });
  expect(audit.readyChecks[1]).toMatchObject({
    attemptId: 'b',
    ref: 'std#1',
    outcome: 'confirmed',
  });
});
