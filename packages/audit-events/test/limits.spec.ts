// The line budget (rogo-mvp `_plans/cr-retro/detailed-design.md` §4): every type 0.5.0 added,
// built at its caps and through `fitPayload`, serialises within AUDIT_LINE_MAX_BYTES and still
// parses — and 0.8.0's merge, and 0.15.0's in-session checks with the obligation ids a refusal
// names. The other types from before 0.5.0 are outside it; 0.6.0's were retired in 0.7.0.

import { describe, expect, it } from 'vitest';

import {
  AUDIT_LINE_MAX_BYTES,
  AUDIT_PAYLOAD_MAX_BYTES,
  type AuditEventInput,
  capList,
  capText,
  fitPayload,
  JUDGED_OBLIGATIONS_MAX,
  MERGE_DECISIONS_MAX,
  MODEL_TEXT_MAX,
  PERSON_TEXT_MAX,
  parseAuditEvent,
  READY_CHECK_REFS_MAX,
  SCHEMA_VERSION,
  SUBMIT_OBLIGATION_IDS_MAX,
} from '../src/index.js';

const LONG = 'x'.repeat(50_000);
const PATH = `src/${'deeply/nested/'.repeat(12)}file.ts`;
const ID = '8b1e2f3a-4c5d-4e6f-9a7b-8c9d0e1f2a3b';
const SUBJECT = {
  changeRequestId: ID,
  activityRecordId: ID,
  activityType: 'implementation_review_l3',
  phaseId: ID,
  ticketId: ID,
};

function line(input: AuditEventInput): string {
  return JSON.stringify({
    level: 30,
    time: '2026-10-03T10:00:00.000Z',
    service: 'rogo-api',
    env: 'development',
    kind: 'audit',
    schemaVersion: SCHEMA_VERSION,
    eventId: ID,
    type: input.type,
    occurredAt: '2026-10-03T10:00:00.000Z',
    subject: input.subject,
    traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
    spanId: '00f067aa0ba902b7',
    correlationId: `corr_${ID}`,
    source: { service: 'rogo-api', process: 'worker', deploySha: '45acc3c', stack: 'rogo-develop' },
    payload: input.payload,
    msg: `audit ${input.type}`,
  });
}

const paths = capList(
  Array.from({ length: 400 }, () => PATH),
  100,
);
const tools = capList(
  Array.from({ length: 90 }, (_, i) => ({
    name: `mcp__rogo_session_tools__submit_${'implementation_review'.repeat(2)}_${String(i)}`,
    calls: 1000,
    errors: 1000,
    durationMs: 9_999_999,
  })),
  40,
);
const errorTurns = capList(
  Array.from({ length: 300 }, (_, i) => ({
    i: i + 1,
    at: '2026-10-03T10:00:00.000Z',
    tool: 'mcp__rogo_session_tools__submit_implementation_review',
  })),
  20,
);

// An obligation id as long as a real one gets: a deep document id and a two-digit item.
const OBLIGATION = (i: number) =>
  `check.${'a-long-document-name-'.repeat(4)}${String(i)}#${String(i)}`;
const obligations = (max: number) => Array.from({ length: max }, (_, i) => OBLIGATION(i + 1));

const AT_CAPS: AuditEventInput[] = [
  {
    type: 'cr.status_changed',
    subject: SUBJECT,
    payload: {
      fromStatus: 'implementation',
      toStatus: 'completed',
      reason: capText(LONG, MODEL_TEXT_MAX),
      org: {
        clientId: ID,
        customerId: ID,
        customerName: 'A customer with a long name'.repeat(4),
        productId: ID,
        projectId: ID,
        repositoryId: ID,
      },
      titleDigest: '0123456789abcdef',
    },
  },
  {
    type: 'cr.control_requested',
    subject: SUBJECT,
    payload: {
      action: 'override_review',
      by: 'ops@example.com',
      reason: capText(LONG, PERSON_TEXT_MAX),
    },
  },
  {
    type: 'cr.redo_requested',
    subject: SUBJECT,
    payload: {
      redoNumber: 9,
      stepIndex: 12,
      stepKey: 'implementation-12--developer',
      label: 'Implementation, phase 12',
      updateBase: true,
      by: 'ops@example.com',
      instructions: capText(LONG, PERSON_TEXT_MAX),
      instructionsChars: LONG.length,
    },
  },
  {
    type: 'step.attempt_started',
    subject: SUBJECT,
    payload: {
      stepId: 'implementation-12--developer',
      stepKey: 'implementation-12--developer/cycle-9',
      cycle: 9,
      attemptOfStep: 30,
      trigger: 'resume',
      temporalAttempt: 5,
      previousRecordId: ID,
      previousError: capText(LONG, MODEL_TEXT_MAX),
      redoNumber: 9,
      priorCommentCount: 40,
    },
  },
  {
    type: 'review.decided',
    subject: SUBJECT,
    payload: {
      verdict: 'reject',
      by: 'committed',
      cycle: 9,
      reviewedActivityType: 'developer',
      commentCount: 40,
      evidenceCount: 40,
      reason: capText(LONG, MODEL_TEXT_MAX),
      attestations: {
        confirmed: 9999,
        confirmedWithoutReason: 9999,
        disputed: 9999,
        memberDisputesConfirmed: 9999,
      },
    },
  },
  {
    type: 'harness.error',
    subject: SUBJECT,
    payload: {
      harness: 'claude_code',
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      errorClass: 'rate_limited',
      stopReason: 'rejected_submits',
      link: 3,
      failedOver: true,
      message: capText(LONG, MODEL_TEXT_MAX),
      tokensInput: 9_999_999,
      tokensOutput: 9_999_999,
      costUsd: 999.99,
    },
  },
  {
    type: 'run.failed_over',
    subject: SUBJECT,
    payload: {
      fromLink: 2,
      fromHarness: 'codex',
      fromModel: 'gpt-5.5',
      errorClass: 'exhausted',
      durationMs: 9_999_999,
      tokensInput: 9_999_999,
      tokensCachedInput: 9_999_999,
      tokensOutput: 9_999_999,
      costUsd: null,
      skipped: Array.from({ length: 10 }, () => ({
        harness: 'grok',
        model: 'grok-4.7',
        reason: 'same_family_as_producer',
      })),
    },
  },
  {
    type: 'agent.trace',
    subject: SUBJECT,
    payload: fitPayload(
      {
        sessionId: ID,
        harness: 'claude_code',
        model: 'claude-sonnet-5-5',
        turns: 400,
        toolCalls: 4000,
        toolErrors: 300,
        upstreamRetries: 12,
        byTool: tools.items,
        byToolTotal: tools.total,
        errorTurns: errorTurns.items,
        errorTurnsTotal: errorTurns.total,
      },
      ['byTool', 'errorTurns'],
    ),
  },
  {
    type: 'git.delivered',
    subject: SUBJECT,
    payload: fitPayload(
      { headAtStart: ID, deliveredSha: ID, files: paths.items, filesTotal: paths.total },
      ['files'],
    ),
  },
  {
    type: 'phase.committed',
    subject: SUBJECT,
    payload: fitPayload(
      {
        phaseId: ID,
        commitSha: ID,
        files: paths.items,
        filesTotal: paths.total,
        additions: 99_999,
        deletions: 99_999,
        outOfScope: paths.items.slice(0, 50),
        outOfScopeTotal: paths.total,
        unexpectedAreas: Array.from({ length: 20 }, (_, i) => `area-with-a-long-name-${String(i)}`),
        coherenceBreaches: 99,
      },
      ['files', 'outOfScope', 'unexpectedAreas'],
    ),
  },
  {
    type: 'ticket.cancelled',
    subject: SUBJECT,
    payload: { ticketId: ID, reason: capText(LONG, MODEL_TEXT_MAX), openForMs: 9_999_999_999 },
  },
  {
    type: 'cr.merge_resolved',
    subject: SUBJECT,
    payload: fitPayload(
      {
        baseConflictId: ID,
        source: 'redo',
        activityType: 'implementation_review_l3',
        targetBranch: 'develop',
        targetSha: ID,
        oursSha: ID,
        mergeSha: ID,
        by: 'ops@example.com',
        repeated: true,
        decisions: Array.from({ length: MERGE_DECISIONS_MAX }, (_, i) => ({
          conflict: `c${String(i + 1)}`,
          path: PATH,
          outcome: 'edited' as const,
          by: 'auth0|a-person-with-a-long-subject-0123456789',
        })),
        decisionsTotal: MERGE_DECISIONS_MAX,
      },
      ['decisions'],
    ),
  },
  // 0.15.0 — the in-session checks (in-session-doer-validation 10.1).
  {
    type: 'ready_check.completed',
    subject: SUBJECT,
    payload: fitPayload(
      {
        contractId: 'solution_design',
        turns: 9,
        asked: 1000,
        mustAsked: 1000,
        confirmed: 1000,
        changed: 1000,
        unanswered: 1000,
        changedRefs: obligations(READY_CHECK_REFS_MAX),
      },
      ['changedRefs'],
    ),
  },
  {
    type: 'obligation.judged',
    subject: SUBJECT,
    payload: fitPayload(
      {
        contractId: 'solution_design',
        round: 9,
        calls: 40,
        exchange: 'dropped' as const,
        interrupted: true,
        counts: {
          supports: 400,
          contradicts: 400,
          unsupported: 400,
          notChecked: 400,
          dropped: 400,
        },
        supports: obligations(JUDGED_OBLIGATIONS_MAX),
        contradicts: obligations(JUDGED_OBLIGATIONS_MAX).map((obligationId) => ({
          obligationId,
          reply: 'answered' as const,
        })),
        unsupported: obligations(JUDGED_OBLIGATIONS_MAX).map((obligationId) => ({
          obligationId,
          reply: 'fixed' as const,
        })),
        notChecked: obligations(JUDGED_OBLIGATIONS_MAX).map((obligationId) => ({
          obligationId,
          reason: 'no_independent_model',
        })),
        dropped: obligations(JUDGED_OBLIGATIONS_MAX).map((obligationId) => ({
          obligationId,
          call: 'contradicts' as const,
          bound: 'runner',
          reply: 'none' as const,
        })),
      },
      ['supports', 'contradicts', 'unsupported', 'notChecked', 'dropped'],
    ),
  },
  {
    type: 'submit.rejected',
    subject: SUBJECT,
    payload: {
      contractId: 'solution_design',
      submitTool: 'submit_design',
      layer: 'engine',
      kind: 'gate',
      attempt: 99,
      issues: [],
      codes: ['citation_line_out_of_range', 'quote_line_mismatch', 'obligation_citation_missing'],
      obligationIds: obligations(SUBMIT_OBLIGATION_IDS_MAX),
      obligationIdsTotal: 400,
      reason: capText(LONG, MODEL_TEXT_MAX),
    },
  },
  {
    type: 'ticket.resolved',
    subject: SUBJECT,
    payload: {
      ticketId: ID,
      outcome: 'rejected',
      openForMs: 9_999_999_999,
      resolvedBy: 'ops@example.com',
      comment: capText(LONG, PERSON_TEXT_MAX),
    },
  },
];

describe('the line budget', () => {
  it.each(
    AT_CAPS.map((input) => [input.type, input] as const),
  )('%s at its caps fits the line and parses', (_type, input) => {
    const raw = line(input);
    expect(Buffer.byteLength(raw, 'utf8')).toBeLessThanOrEqual(AUDIT_LINE_MAX_BYTES);
    const parsed = parseAuditEvent(raw);
    expect(parsed.ok ? 'ok' : parsed.error).toBe('ok');
  });

  it('fitPayload halves the named arrays until the payload fits, and says so', () => {
    const fitted = fitPayload({ files: paths.items, filesTotal: paths.total, other: [1, 2, 3] }, [
      'files',
    ]);
    expect(Buffer.byteLength(JSON.stringify(fitted), 'utf8')).toBeLessThanOrEqual(
      AUDIT_PAYLOAD_MAX_BYTES,
    );
    expect(fitted).toMatchObject({ truncated: true, filesTotal: 400, other: [1, 2, 3] });
    expect(fitted.files.length).toBeLessThan(100);
    expect(fitted.files.length).toBeGreaterThan(0);
  });

  it('fitPayload leaves a payload that fits as it is', () => {
    const small = { files: ['a.ts'], filesTotal: 1 };
    expect(fitPayload(small, ['files'])).toBe(small);
  });

  it('capText marks a cut, and leaves short text alone', () => {
    expect(capText('short', 10)).toBe('short');
    expect(capText('x'.repeat(20), 10)).toBe(`${'x'.repeat(9)}…`);
  });
});
