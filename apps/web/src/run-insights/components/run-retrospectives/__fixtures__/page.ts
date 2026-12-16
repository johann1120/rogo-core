// Run retrospective wire fixtures for the page's specs.

import type {
  RetrospectiveFollowUpWire,
  RunFindingWire,
  RunRetrospectivesPageWire,
  RunRetrospectiveWire,
} from '@rogo/api-schemas';

export const CR = 'cr-1';

export function finding(over: Partial<RunFindingWire> = {}): RunFindingWire {
  return {
    id: 'f-1',
    fingerprint: 'a'.repeat(64),
    category: 'failed_attempt',
    target: 'target_documents',
    severity: 'major',
    step: 'developer',
    key: 'max-turns',
    title: 'The developer ran out of turns',
    suggestion: 'Raise the cap for this step',
    evidence: [{ attempt: 'act-1#1' }],
    decision: null,
    decidedAt: null,
    decidedBy: null,
    decisionNote: null,
    workItemId: null,
    workItemRef: null,
    filing: null,
    filingError: null,
    seenInCrs: 1,
    scopeDecision: null,
    scopeDecisionAt: null,
    scopeWorkItemId: null,
    scopeWorkItemRef: null,
    canAccept: true,
    proposals: [],
    fixedIn: null,
    scopeFixedIn: null,
    scopeFixedAt: null,
    raisedAfterFix: false,
    ...over,
    // As the server says it: an accepted finding unless told otherwise (an accept then `fixed`).
    accepted: over.accepted ?? over.decision === 'accepted',
  };
}

export function followUp(over: Partial<RetrospectiveFollowUpWire> = {}): RetrospectiveFollowUpWire {
  return {
    seq: 1,
    askedBy: { kind: 'person', id: 'ada@example.com' },
    analysisId: 'an-q1',
    conversationId: 'conv-1',
    question: 'Why did it run out?',
    state: 'answered',
    answer: 'It read the same files again.',
    citationsChecked: false,
    error: null,
    createdAt: '2026-10-05T10:00:00.000Z',
    endedAt: '2026-10-05T10:01:00.000Z',
    ...over,
  };
}

export function retro(over: Partial<RunRetrospectiveWire> = {}): RunRetrospectiveWire {
  return {
    id: 'r-1',
    changeRequestId: CR,
    typeId: 'cost@1',
    title: 'Cost',
    trigger: 'auto',
    requestedBy: { kind: 'service', id: 'run-retrospectives' },
    note: null,
    onSnapshot: false,
    recordId: 'rec-1',
    state: 'finished',
    synopsis: 'Most of the cost was one failed developer attempt.',
    failure: null,
    cost: {
      costUsd: 0.4,
      tokensInput: 1000,
      tokensOutput: 100,
      durationMs: 65_000,
      model: 'claude-opus-5-5',
      harness: 'claude_code',
    },
    analysisId: 'an-1',
    createdAt: '2026-10-05T09:00:00.000Z',
    endedAt: '2026-10-05T09:05:00.000Z',
    findings: [finding()],
    followUps: [],
    ...over,
  };
}

export function page(over: Partial<RunRetrospectivesPageWire> = {}): RunRetrospectivesPageWire {
  return {
    changeRequestId: CR,
    crStatus: 'completed',
    record: 'final',
    types: [
      {
        id: 'workflow_improvement@1',
        title: 'Workflow improvement',
        purpose: 'What in the workflow can be improved.',
        trigger: 'auto',
      },
      { id: 'cost@1', title: 'Cost', purpose: 'Where the cost went.', trigger: 'auto' },
    ],
    offer: [],
    retrospectives: [],
    ...over,
  };
}
