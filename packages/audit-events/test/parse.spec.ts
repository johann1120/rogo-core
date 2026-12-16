// Round trips and rejections of the parser — the contract's behaviour,
// independent of the frozen fixtures.

import { describe, expect, it } from 'vitest';

import {
  type AuditEvent,
  type AuditEventInput,
  auditEventSchema,
  parseAuditEvent,
  SCHEMA_VERSION,
  stepTriggerSchema,
} from '../src/index.js';

const SUBJECT = {
  changeRequestId: 'cr_1',
  activityRecordId: '3b1f6c2e-9d4a-5e7b-8c1d-2a3b4c5d6e7f',
  activityType: 'solution_design',
} as const;

const STARTED: AuditEventInput = {
  type: 'activity.started',
  subject: SUBJECT,
  payload: {
    temporal: { workflowId: 'wf', runId: 'run', activityId: '1', attempt: 1 },
    activityFn: 'executeActivity',
  },
};
const DECIDED: AuditEventInput = {
  type: 'gate.decided',
  subject: SUBJECT,
  // `documentConformance` / `upstreamConformance` omitted: they default.
  payload: { contractId: 'solution_design', decision: 'deny', denyKind: 'schema', reason: 'x' },
};
const INPUTS: AuditEventInput[] = [
  STARTED,
  {
    type: 'activity.finished',
    subject: SUBJECT,
    payload: { status: 'failed', errorType: 'ZodError', durationMs: 12, attempt: 1 },
  },
  {
    type: 'ticket.opened',
    subject: { ...SUBJECT, ticketId: 'tk_1' },
    payload: { ticketId: 'tk_1', kind: 'human', stepKey: null },
  },
  {
    type: 'ticket.resolved',
    subject: { ...SUBJECT, ticketId: 'tk_1' },
    payload: { ticketId: 'tk_1', outcome: 'approved', openForMs: 0 },
  },
  {
    type: 'documents.delivered',
    subject: SUBJECT,
    payload: {
      profileDigest: 'abcd',
      mode: 'fresh',
      fallbackReason: 'documents-profile.json not on disk',
      delivered: [
        { id: 'd1', digest: 'x', severity: 'blocking', evidence: 'cite_file', delivery: 'inline' },
      ],
      truncated: ['d2'],
    },
  },
  DECIDED,
];

// A STARTED line with its source changed.
function source(extra: Record<string, unknown>): string {
  return asLine(STARTED, { source: { service: 'rogo-api', process: 'worker', ...extra } });
}

// What an emitter stamps around an input — the test's stand-in for the
// pipeline's `PinoAuditEmitter`, including pino's own keys on the line.
function asLine(input: AuditEventInput, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    level: 'info',
    time: '2026-09-16T09:00:00.000Z',
    service: 'rogo-api',
    kind: 'audit',
    msg: `audit ${input.type}`,
    schemaVersion: SCHEMA_VERSION,
    eventId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
    occurredAt: '2026-09-16T09:00:00.000Z',
    correlationId: 'corr_1',
    source: { service: 'rogo-api', process: 'worker' },
    ...input,
    ...extra,
  });
}

describe('parseAuditEvent', () => {
  it('keeps legacy plan filings as history and accepts explicit native area filings', () => {
    const common = {
      repositoryId: 'repo',
      planPath: '_plans/work.md',
      digest: 'sha256:abc',
      checkId: 'check',
      filingId: 'filing',
      workItems: [{ ref: 'W1', workItemId: 'work' }],
      dependencies: [],
      overrides: [],
      by: 'ada',
    };
    const legacy: AuditEventInput = {
      type: 'plan.filed',
      subject: {},
      payload: { ...common, features: [{ ref: 'F1', featureId: 'feature', created: false }] },
    };
    const native: AuditEventInput = {
      type: 'plan.filed',
      subject: {},
      payload: {
        ...common,
        formatVersion: 2,
        areas: [{ ref: 'A1', areaId: 'area', created: true }],
      },
    };
    for (const input of [legacy, native]) {
      const read = parseAuditEvent(asLine(input));
      expect(read.ok).toBe(true);
      if (read.ok) expect(read.event.payload).toEqual(input.payload);
    }
    expect(
      parseAuditEvent(asLine(legacy, { payload: { ...legacy.payload, formatVersion: 2 } })).ok,
    ).toBe(false);
  });

  it.each(
    INPUTS.map((input) => [input.type, input] as const),
  )('round-trips a %s line and strips pino keys', (_type, input) => {
    const result = parseAuditEvent(asLine(input));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const event: AuditEvent = result.event;
    expect(event.type).toBe(input.type);
    expect(event.subject).toEqual(input.subject);
    expect(event.eventId).toBe('a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d');
    expect(event).not.toHaveProperty('level');
    expect(event).not.toHaveProperty('msg');
    // Re-stringifying the parsed event parses to the same event.
    const again = parseAuditEvent(JSON.stringify(event));
    expect(again).toEqual({ ok: true, event });
  });

  it('fills the defaulted gate rows', () => {
    const result = parseAuditEvent(asLine(DECIDED));
    expect(result.ok && result.event.type === 'gate.decided' && result.event.payload).toEqual(
      expect.objectContaining({
        documentConformance: [],
        upstreamConformance: [],
        claimsNotDelivered: [],
      }),
    );
  });

  // in-session-doer-validation 1.6 — an answer carries what the gate checked of it; a line
  // written before carries none and still parses.
  it("parses a gate row's answers with and without their own verified", () => {
    const line = asLine({
      ...DECIDED,
      payload: {
        contractId: 'solution_design',
        decision: 'allow',
        documentConformance: [
          {
            documentId: 'check.retry',
            status: 'holds',
            verified: 'checked',
            items: [
              { n: 1, status: 'holds', locator: 'src/a.ts:3', verified: 'checked' },
              { n: 2, status: 'holds', locator: 'src/a.ts:9 — x', verified: 'not_checked' },
              { n: 3, status: 'not_applicable', reason: 'no retries' },
            ],
          },
        ],
      },
    });
    const result = parseAuditEvent(line);
    const items =
      result.ok && result.event.type === 'gate.decided'
        ? result.event.payload.documentConformance[0]?.items
        : undefined;
    expect(items?.map((item) => item.verified)).toEqual(['checked', 'not_checked', undefined]);
    const bad = parseAuditEvent(line.replace('"verified":"not_checked"}', '"verified":"maybe"}'));
    expect(bad.ok).toBe(false);
  });

  it('carries trace context when present and omits it when absent', () => {
    const withTrace = parseAuditEvent(
      asLine(STARTED, {
        traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
        spanId: '00f067aa0ba902b7',
      }),
    );
    expect(withTrace.ok && withTrace.event.traceId).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
    const without = parseAuditEvent(asLine(STARTED));
    expect(without.ok && 'traceId' in without.event).toBe(false);
  });

  it('rejects a line that is not JSON', () => {
    expect(parseAuditEvent('not json')).toMatchObject({ ok: false, error: /^invalid_json/ });
  });

  it('rejects a JSON line that is not an object', () => {
    expect(parseAuditEvent('[1]')).toEqual({ ok: false, error: 'not_an_object' });
    expect(parseAuditEvent('null')).toEqual({ ok: false, error: 'not_an_object' });
  });

  it('rejects a missing eventId, naming the field', () => {
    const fields = JSON.parse(asLine(STARTED)) as Record<string, unknown>;
    const rest = Object.fromEntries(Object.entries(fields).filter(([key]) => key !== 'eventId'));
    expect(parseAuditEvent(JSON.stringify(rest))).toMatchObject({
      ok: false,
      error: /schema_v1:[\s\S]*eventId/,
    });
  });

  it('rejects an unknown event type', () => {
    expect(parseAuditEvent(asLine(STARTED, { type: 'nope' }))).toMatchObject({
      ok: false,
      error: /^schema_v1/,
    });
  });

  it('rejects an unsupported schema version without trying a schema', () => {
    expect(parseAuditEvent(asLine(STARTED, { schemaVersion: 2 }))).toEqual({
      ok: false,
      error: 'unsupported_schema_version: 2',
    });
    expect(parseAuditEvent('{"type":"activity.started"}')).toEqual({
      ok: false,
      error: 'unsupported_schema_version: undefined',
    });
  });

  it('rejects a malformed trace id and a bad process', () => {
    expect(parseAuditEvent(asLine(STARTED, { traceId: 'xyz' })).ok).toBe(false);
    expect(parseAuditEvent(asLine(STARTED, { source: { service: 'x', process: 'cron' } })).ok).toBe(
      false,
    );
  });

  it('accepts a stack (0.4.0), and refuses a malformed stack and a retired process (0.7.0)', () => {
    const parsed = parseAuditEvent(source({ stack: 'rogo-develop' }));
    expect(parsed.ok && parsed.event.source.stack).toBe('rogo-develop');
    expect(parseAuditEvent(source({ process: 'admin' })).ok).toBe(false);
    expect(parseAuditEvent(source({ process: 'analyst' })).ok).toBe(false);
    expect(parseAuditEvent(source({ stack: 'Rogo Develop' })).ok).toBe(false);
    expect(parseAuditEvent(source({ stack: '' })).ok).toBe(false);
  });

  it('the union is exhaustive over the documented types', () => {
    const types = auditEventSchema.options.map((option) => option.shape.type.value);
    expect(types.toSorted((a, b) => a.localeCompare(b))).toEqual([
      'access.refused',
      'activity.finished',
      'activity.started',
      'agent.action_taken',
      'agent.trace',
      'ask.judged',
      'cr.control_requested',
      'cr.merge_resolved',
      'cr.reconcile_requested',
      'cr.recovery_requested',
      'cr.redo_requested',
      'cr.release_requested',
      'cr.status_changed',
      'cr.stepped_in',
      'customer_release.marked',
      'documents.delivered',
      'gate.decided',
      'git.delivered',
      'grant.given',
      'grant.removed',
      'harness.error',
      'next_action.acted',
      'next_action.refused',
      'obligation.judged',
      'phase.committed',
      'plan.filed',
      'ready_check.completed',
      'review.decided',
      'run.failed_over',
      'session.interrupted',
      'session.resumed',
      'site.added',
      'site.removed',
      'step.attempt_started',
      'submit.rejected',
      'ticket.cancelled',
      'ticket.opened',
      'ticket.resolved',
    ]);
  });
});

// 0.15.0 — the doer's in-session checks on the record (in-session-doer-validation 10.1): the
// ready-for-review turn and each judge round, the obligations a refusal named, and a review's
// attestation counts. Lines written before them still parse.
// A gate refusal with `extra` on its payload.
function rejected(extra: Record<string, unknown>): AuditEventInput {
  return {
    type: 'submit.rejected',
    subject: SUBJECT,
    payload: {
      contractId: 'solution_design',
      submitTool: 'submit_design',
      layer: 'engine',
      kind: 'gate',
      attempt: 1,
      codes: ['quote_line_mismatch'],
      ...extra,
    },
  };
}

describe('0.15.0 — in-session validation on the record', () => {
  const READY: AuditEventInput = {
    type: 'ready_check.completed',
    subject: SUBJECT,
    payload: {
      contractId: 'solution_design',
      turns: 1,
      asked: 3,
      mustAsked: 2,
      confirmed: 1,
      changed: 1,
      unanswered: 1,
      changedRefs: ['check.retry#2'],
    },
  };
  const JUDGED: AuditEventInput = {
    type: 'obligation.judged',
    subject: SUBJECT,
    payload: {
      contractId: 'solution_design',
      round: 1,
      calls: 1,
      exchange: 'sent',
      counts: { supports: 1, contradicts: 1, unsupported: 0, notChecked: 1, dropped: 1 },
      supports: ['check.retry#1'],
      contradicts: [{ obligationId: 'check.retry#2', reply: 'fixed' }],
      unsupported: [],
      notChecked: [{ obligationId: 'rule.tested#1', reason: 'timeout' }],
      dropped: [{ obligationId: 'rule.a#1', call: 'unsupported', bound: 'runner', reply: 'none' }],
    },
  };

  it('parses ready_check.completed and obligation.judged, and round-trips them', () => {
    for (const input of [READY, JUDGED]) {
      const result = parseAuditEvent(asLine(input));
      expect(result.ok ? result.event.payload : result.error).toEqual(input.payload);
    }
  });

  it('refuses a reply outcome, a round and a turn count outside the vocabulary', () => {
    const line = asLine(JUDGED);
    expect(parseAuditEvent(line.replace('"reply":"fixed"', '"reply":"maybe"')).ok).toBe(false);
    expect(parseAuditEvent(asLine(JUDGED, { payload: { ...JUDGED.payload, round: 0 } })).ok).toBe(
      false,
    );
    expect(parseAuditEvent(asLine(READY, { payload: { ...READY.payload, turns: 0 } })).ok).toBe(
      false,
    );
  });

  it("carries a refusal's obligation ids, bounded, and a line without them still parses", () => {
    const named = parseAuditEvent(asLine(rejected({ obligationIds: ['check.retry#2'] })));
    expect(named.ok && named.event.type === 'submit.rejected' && named.event.payload).toMatchObject(
      { obligationIds: ['check.retry#2'] },
    );
    expect(parseAuditEvent(asLine(rejected({}))).ok).toBe(true);
    const over = Array.from({ length: 51 }, (_, i) => `doc#${String(i + 1)}`);
    expect(parseAuditEvent(asLine(rejected({ obligationIds: over }))).ok).toBe(false);
  });

  it("carries a review's attestation counts, a consolidator's overruled disputes among them", () => {
    const decided: AuditEventInput = {
      type: 'review.decided',
      subject: { ...SUBJECT, panel: { role: 'consolidator' } },
      payload: {
        verdict: 'approve',
        by: 'headless',
        commentCount: 0,
        evidenceCount: 0,
        attestations: {
          confirmed: 3,
          confirmedWithoutReason: 1,
          disputed: 0,
          memberDisputesConfirmed: 2,
        },
      },
    };
    const result = parseAuditEvent(asLine(decided));
    expect(result.ok && result.event.type === 'review.decided' && result.event.payload).toEqual(
      decided.payload,
    );
  });
});

// 0.16.0 — sessions that last across drives (rogo-mvp `_plans/mvp-rework/01-session-resume.md`):
// a resume, and an interruption with its cause.
function interruptedLine(cause: string, seat: unknown): string {
  return asLine({
    type: 'session.interrupted',
    subject: SUBJECT,
    payload: { key: 'step:abc', seat, cause, providerSessionId: null },
  } as AuditEventInput);
}

describe('session facts', () => {
  const SEAT = {
    stepId: 'default-cr-1--solution_architect',
    phaseId: null,
    cycle: null,
    activityType: 'solution_architect',
    member: null,
  };

  it('a resumed step session round-trips, with its seat and the record before it', () => {
    const resumed: AuditEventInput = {
      type: 'session.resumed',
      subject: SUBJECT,
      payload: {
        key: 'step:abc',
        seat: SEAT,
        providerSessionId: 'ses-1',
        previousActivityRecordId: 'rec-0',
        harness: 'dsh',
        model: 'qwen3.8',
        fork: false,
        endReason: 'interrupted',
      },
    };
    const result = parseAuditEvent(asLine(resumed));
    expect(result.ok && result.event.type === 'session.resumed' && result.event.payload).toEqual(
      resumed.payload,
    );
  });

  it('an interruption names one of the four causes; any other is refused', () => {
    for (const cause of ['worker_shutdown', 'heartbeat', 'lease_lost', 'shutdown']) {
      expect(parseAuditEvent(interruptedLine(cause, SEAT)).ok).toBe(true);
    }
    expect(parseAuditEvent(interruptedLine('crashed', SEAT)).ok).toBe(false);
  });
});

// 0.16.0 — a person stepping into a running step (rogo-mvp `_plans/mvp-rework/04-join-any-session.md`,
// "Audit and run audit"): each thing that happened to one step-in, and the carried-on attempt's
// trigger.
describe('step-in facts', () => {
  const STOPPED: AuditEventInput = {
    type: 'cr.stepped_in',
    subject: SUBJECT,
    payload: {
      event: 'stopped',
      stepInId: 'si-1',
      mode: 'steer',
      by: 'auth0|ann',
      activityRecordId: 'rec-1',
      stopWaitMs: 12_000,
    },
  };

  it('a stop round-trips with its wait; a carry-on with whether it resumed', () => {
    const stopped = parseAuditEvent(asLine(STOPPED));
    expect(stopped.ok && stopped.event.type === 'cr.stepped_in' && stopped.event.payload).toEqual(
      STOPPED.payload,
    );
    const carried = parseAuditEvent(
      asLine({
        ...STOPPED,
        payload: { ...STOPPED.payload, event: 'carried_on', stopWaitMs: undefined, resumed: false },
      }),
    );
    expect(
      carried.ok && carried.event.type === 'cr.stepped_in' && carried.event.payload,
    ).toMatchObject({ event: 'carried_on', resumed: false });
  });

  it('names one of its eight events and one of two modes; anything else is refused', () => {
    for (const event of [
      'requested',
      'stopped',
      'too_late',
      'withdrawn',
      'carried_on',
      'superseded',
      'copy_opened',
      'note_sent',
    ]) {
      const line = asLine({
        ...STOPPED,
        payload: { ...STOPPED.payload, event },
      } as AuditEventInput);
      expect(parseAuditEvent(line).ok, event).toBe(true);
    }
    const asked = asLine({
      ...STOPPED,
      payload: { ...STOPPED.payload, event: 'asked' },
    } as unknown as AuditEventInput);
    expect(parseAuditEvent(asked).ok).toBe(false);
    const shared = asLine({
      ...STOPPED,
      payload: { ...STOPPED.payload, mode: 'share' },
    } as unknown as AuditEventInput);
    expect(parseAuditEvent(shared).ok).toBe(false);
  });

  it('a carried-on attempt starts with the trigger carry_on', () => {
    expect(stepTriggerSchema.parse('carry_on')).toBe('carry_on');
  });
});

// 0.16.0 — a run's ask of the person through its judge (rogo-mvp
// `_plans/mvp-rework/05-asking-the-person.md`): an ask, an ask that asked nothing, the ticket and
// the attempt that carries the answers.
function judgedLine(payload: unknown): string {
  return asLine({ type: 'ask.judged', subject: SUBJECT, payload } as AuditEventInput);
}

describe('a run asking the person', () => {
  it('an ask round-trips with its items and its judge; one that asked nothing has no askId', () => {
    const asked = {
      askId: 'ask-1',
      stepKey: 'design--solution_architect/cycle-1',
      items: [
        { itemId: 'q1', kind: 'question', verdict: 'ask' },
        { itemId: 't1', kind: 'task', verdict: 'not_checked' },
      ],
      judge: { status: 'not_checked', tries: 3, reason: 'failed' },
      asked: 2,
      handedBack: 0,
    };
    const result = parseAuditEvent(judgedLine(asked));
    expect(result.ok && result.event.type === 'ask.judged' && result.event.payload).toEqual(asked);
    const none = { ...asked, askId: undefined, asked: 0, handedBack: 2 };
    expect(parseAuditEvent(judgedLine(none)).ok).toBe(true);
    expect(
      parseAuditEvent(judgedLine({ ...asked, items: [{ itemId: 'q1', kind: 'note' }] })).ok,
    ).toBe(false);
  });

  it('a ticket of kind ask, and an attempt triggered by an answer', () => {
    const opened = asLine({
      type: 'ticket.opened',
      subject: SUBJECT,
      payload: { ticketId: 't-1', kind: 'ask', stepKey: 'k/cycle-1' },
    });
    expect(parseAuditEvent(opened).ok).toBe(true);
    const started = asLine({
      type: 'step.attempt_started',
      subject: SUBJECT,
      payload: {
        stepId: 'k',
        stepKey: 'k/cycle-1',
        cycle: 1,
        attemptOfStep: 2,
        trigger: 'answer',
        temporalAttempt: 1,
        priorCommentCount: 0,
      },
    });
    expect(parseAuditEvent(started).ok).toBe(true);
  });
});

// 0.17.0 — one act through the next-actions feature (rogo-mvp `_plans/next-actions.md`, 1.2): the
// subject on its version, the kind, who; a refusal with its code and sentence.
describe('an act through next actions', () => {
  const head = {
    subject: { type: 'park', id: 'cr-21', version: 'v1' },
    kind: 'resume',
    by: 'person-1',
  };

  it('an act and a refusal round-trip; a refusal without its code does not parse', () => {
    const acted = asLine({ type: 'next_action.acted', subject: SUBJECT, payload: head });
    const parsed = parseAuditEvent(acted);
    expect(parsed.ok && parsed.event.payload).toEqual(head);
    const refused = { ...head, code: 'stale', reason: 'It moved since it was offered.' };
    const line = asLine({ type: 'next_action.refused', subject: SUBJECT, payload: refused });
    expect(parseAuditEvent(line).ok).toBe(true);
    const bad = asLine({
      type: 'next_action.refused',
      subject: SUBJECT,
      payload: head,
    } as unknown as AuditEventInput);
    expect(parseAuditEvent(bad).ok).toBe(false);
  });
});
