// The follow-up list (design-review-convergence 8.5): an out-of-scope finding becomes a pending
// Tech debt work item proposal linked to its change request, in its customer, under one key per
// change request, step and ref — through the work tracking domain's `propose`. Fed by the
// out-of-scope findings themselves at every gate, a cycling one's too (decision 5): the review
// threads that fed a cycling gate's went (obligation-list-review-and-scoped-revision 5.4).
//
// CR-12: before filing, a model writes each finding a title and a summary, four at a time under
// one 15 s deadline; each finding is proposed once, in order, after the batch settles, with its
// checked enrichment or today's exact draft — whatever failed, refused, threw or came late.

import { context, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { ORIGINAL_FINDING_MARKER, splitOriginalFinding } from '@rogo/api-schemas';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ReviewFollowUp } from '../../../../src/change-requests/core/ports/ReviewFollowUps.port.js';
import {
  type FollowUpSummaryAnswer,
  followUpKey,
  followUpsFromOverride,
  followUpsOfFindings,
  legacyDraft,
  REVIEW_FOLLOW_UPS_SYSTEM_ID,
  type Summarise,
  type TraceEnrichment,
  WorkItemReviewFollowUps,
  type WorkItemReviewFollowUpsDeps,
} from '../../../../src/change-requests/core/review-protocol/follow-ups.js';
import { getTracer } from '../../../../src/platform/infrastructure/otel/tracer.js';
import type { SystemActor } from '../../../../src/shared/core/domain/actor.js';
import type { ProposeInput } from '../../../../src/work-tracking/core/ports/WorkItemProposals.port.js';

import { doer, finding, reviewer } from './_entries.js';

const FOLLOW_UP: ReviewFollowUp = {
  changeRequestId: '7d0c1f7e-0000-4000-8000-000000000001',
  stepId: 'default-cr-3',
  ref: 'T2',
  raisedBy: 'design_review_ops',
  obligationId: null,
  anchor: 'design#retention',
  text: 'The audit log has no retention.',
  toHold: 'Set a 30-day retention.',
};

function proposals() {
  const calls: { system: SystemActor; input: ProposeInput }[] = [];
  return {
    calls,
    port: {
      propose: (system: SystemActor, input: ProposeInput) => {
        calls.push({ system, input });
        return Promise.resolve({} as never);
      },
    },
  };
}

// A warning nobody reads, in the test where none is expected.
function noWarn(): void {
  // Nothing to log.
}

// A summariser whose every answer is not one: today's draft is filed.
const failing: WorkItemReviewFollowUpsDeps['summariser'] = () =>
  Promise.resolve(() => Promise.resolve({ ok: false, reason: 'no_model' }));
const answering =
  (answer: (input: { prompt: string }) => Promise<FollowUpSummaryAnswer>) =>
  (): Promise<Summarise> =>
    Promise.resolve(answer);

// R1-AC1's title and R3-AC1's summary.
const TITLE = 'Phase 4 not built: its turn service and Conversation view are missing';
const SUMMARY =
  "Phase 4 can't be built: phase 1 parts are missing. Build the turn service and Conversation view first.";
const GOOD: FollowUpSummaryAnswer = { ok: true, value: { title: TITLE, summary: SUMMARY } };

function filer(
  port: WorkItemReviewFollowUpsDeps['proposals'],
  over: Partial<WorkItemReviewFollowUpsDeps> = {},
): WorkItemReviewFollowUps {
  return new WorkItemReviewFollowUps({
    proposals: port,
    customerOf: () => Promise.resolve('customer-1'),
    summariser: failing,
    info: noWarn,
    warn: noWarn,
    ...over,
  });
}

// Five findings of one reviewer step, each its own ref.
const FIVE: ReviewFollowUp[] = [1, 2, 3, 4, 5].map((n) => ({
  ...FOLLOW_UP,
  ref: `c${String(n)}`,
  text: `Finding ${String(n)} has no retention.`,
}));

describe('WorkItemReviewFollowUps', () => {
  it('proposes a pending Tech debt item linked to the CR, in its customer', async () => {
    const { calls, port } = proposals();
    // With no enrichment: today's draft.
    await filer(port).file([FOLLOW_UP]);
    expect(calls).toEqual([
      {
        system: {
          kind: 'system',
          systemId: REVIEW_FOLLOW_UPS_SYSTEM_ID,
          name: 'Review follow-ups',
          customerId: 'customer-1',
        },
        input: {
          kind: 'tech_debt',
          key: `review/${FOLLOW_UP.changeRequestId}/default-cr-3/T2`,
          changeRequestId: FOLLOW_UP.changeRequestId,
          proposedBy: 'design_review_ops',
          rationale: expect.stringContaining('did not block'),
          draft: {
            title: 'Review follow-up: The audit log has no retention.',
            description: expect.stringContaining('Raised in review step default-cr-3 (T2).'),
            // Required of a Tech debt item; a review does not measure it.
            cost: expect.stringContaining('Not assessed in review: design_review_ops'),
            proposedFix: 'Set a 30-day retention.',
            foundIn: 'design#retention',
          },
        },
      },
    ]);
  });

  it('logs and goes on when one cannot be filed', async () => {
    const { calls, port } = proposals();
    const warnings: string[] = [];
    await filer(port, {
      customerOf: (id) => Promise.resolve(id === 'gone' ? null : 'customer-1'),
      warn: (_fields, message) => warnings.push(message),
    }).file([{ ...FOLLOW_UP, changeRequestId: 'gone' }, FOLLOW_UP]);
    expect(warnings).toEqual(['review_follow_up.not_filed']);
    expect(calls).toHaveLength(1);
  });

  it('keys a proposal by CR, step and ref, within the key alphabet', () => {
    expect(
      followUpKey({ changeRequestId: 'cr', stepId: 'phase-1--default-phase-2', ref: 'T3' }),
    ).toBe('review/cr/phase-1--default-phase-2/T3');
    expect(followUpKey({ changeRequestId: 'cr', stepId: 'a b', ref: 'T~1' })).toBe(
      'review/cr/a-b/T-1',
    );
  });
});

describe('what is followed up', () => {
  const ONCE = { changeRequestId: 'cr', stepId: 's', raisedBy: 'cr_reviewer', round: 1 };
  it('required override filing propagates a failed proposal so the gate stays parked', async () => {
    const failed = filer({
      propose: () => Promise.reject(new Error('proposal store unavailable')),
    });
    await expect(
      failed.fileRequired([{ ...FOLLOW_UP, origin: 'person_override' }]),
    ).rejects.toThrow('override follow-up');
  });

  it("an override files open findings once, marked from a person's override, deduping the reviewer's own", async () => {
    const old = finding('old', { anchor: 'src/a.ts:12', outOfScope: true });
    const same = finding('c1', { anchor: 'src/a.ts:99', text: 'the retry writes the row twice' });
    const next = finding('c2', { anchor: 'src/b.ts', text: 'The worker misses the heartbeat.' });
    const filed = followUpsFromOverride(
      { ...ONCE, round: 2 },
      [same, next, next, finding('own', { outOfScope: true })],
      [reviewer('cr_reviewer', { findings: [old] })],
    );
    expect(filed).toEqual([
      expect.objectContaining({ ref: 'c2.r2', origin: 'person_override', text: next.text }),
    ]);
    const proposed = proposals();
    await filer(proposed.port).file(filed);
    expect(proposed.calls).toHaveLength(1);
    expect(proposed.calls[0]?.input.rationale).toContain("From a person's override");
    expect(proposed.calls[0]?.input.draft.description).toContain("From a person's override.");
  });

  it('at a gate that runs once, the out-of-scope findings themselves', () => {
    expect(
      followUpsOfFindings(ONCE, [
        finding('i1', { outOfScope: true, toHold: undefined, anchor: null }),
        finding('i2'),
      ]),
    ).toEqual([
      {
        changeRequestId: 'cr',
        stepId: 's',
        ref: 'i1',
        raisedBy: 'cr_reviewer',
        obligationId: 'check.side-effects#2',
        anchor: null,
        text: 'The retry writes the row twice.',
        toHold: null,
      },
    ]);
  });

  it('at a cycling gate, from round 2 on, under the gate step with the round in the ref', () => {
    const scope = {
      changeRequestId: 'cr-1',
      stepId: 'default-cr-3',
      raisedBy: 'design_review_l2',
      round: 2,
    };
    const deferred = finding('c2', { anchor: 'x', outOfScope: true, blocking: false });
    expect(followUpsOfFindings(scope, [finding('c1'), deferred])).toEqual([
      {
        changeRequestId: 'cr-1',
        stepId: 'default-cr-3',
        ref: 'c2.r2',
        raisedBy: 'design_review_l2',
        obligationId: 'check.side-effects#2',
        anchor: 'x',
        text: 'The retry writes the row twice.',
        toHold: 'Name the idempotency key the retry writes under.',
      },
    ]);
  });

  it('a concern an earlier round raised out of scope is not filed again — its line, case and spacing aside', () => {
    const scope = {
      changeRequestId: 'cr-1',
      stepId: 'default-cr-3',
      raisedBy: 'design_review_l2',
      round: 2,
    };
    const earlier = [
      doer(),
      reviewer('design_review_l3', {
        findings: [
          finding('c4', { anchor: 'src/a.ts:12', outOfScope: true, blocking: false }),
          finding('c5', { anchor: 'src/b.ts:3', text: 'In scope.', outOfScope: false }),
        ],
      }),
      doer(),
    ];
    const again = finding('c1', {
      anchor: 'src/a.ts:40',
      text: 'the retry  writes the row twice',
      outOfScope: true,
      blocking: false,
    });
    const inScopeBefore = finding('c2', {
      anchor: 'src/b.ts:3',
      text: 'In scope.',
      outOfScope: true,
      blocking: false,
    });
    expect(followUpsOfFindings(scope, [again, inScopeBefore], earlier).map((f) => f.ref)).toEqual([
      'c2.r2',
    ]);
  });
});

describe('WorkItemReviewFollowUps — the model-written title and summary', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("files the model's title, its summary first, then the step line and the finding verbatim, every other field as today", async () => {
    const { calls, port } = proposals();
    const prompts: string[] = [];
    await filer(port, {
      summariser: answering(({ prompt }) => {
        prompts.push(prompt);
        return Promise.resolve(GOOD);
      }),
    }).file([FOLLOW_UP]);
    expect(calls).toHaveLength(1);
    const { system, input } = calls[0] ?? { system: null, input: null };
    expect(input?.draft.title).toBe(TITLE);
    const description = input?.draft.description ?? '';
    expect(description.split('\n\n')[0]).toBe(SUMMARY);
    expect(description).toBe(
      `${SUMMARY}\n\nRaised in review step default-cr-3 (T2).\n\n${ORIGINAL_FINDING_MARKER}\n${FOLLOW_UP.text}`,
    );
    expect(splitOriginalFinding(description)?.original).toBe(FOLLOW_UP.text);
    // R5: everything but the text is today's.
    const legacy = [...calls];
    const today = proposals();
    await filer(today.port).file([FOLLOW_UP]);
    const { draft: todayDraft, ...todayInput } = today.calls[0]?.input ?? { draft: {} };
    const { draft: enrichedDraft, ...enrichedInput } = legacy[0]?.input ?? { draft: {} };
    expect(enrichedInput).toEqual(todayInput);
    expect(system).toEqual(today.calls[0]?.system);
    expect({ ...enrichedDraft, title: '', description: '' }).toEqual({
      ...todayDraft,
      title: '',
      description: '',
    });
    expect(prompts[0]).toContain(`Finding (data):\n${FOLLOW_UP.text}`);
  });

  it('keeps the obligation line, unchanged, between the summary and the step line', async () => {
    const { calls, port } = proposals();
    await filer(port, { summariser: answering(() => Promise.resolve(GOOD)) }).file([
      { ...FOLLOW_UP, obligationId: 'check.side-effects#2' },
    ]);
    expect(calls[0]?.input.draft.description).toBe(
      `${SUMMARY}\n\nObligation: check.side-effects#2.\n\nRaised in review step default-cr-3 (T2).\n\n${ORIGINAL_FINDING_MARKER}\n${FOLLOW_UP.text}`,
    );
  });

  const fallbacks: [string, Partial<WorkItemReviewFollowUpsDeps>, ReviewFollowUp][] = [
    ...(['timeout', 'failed', 'invalid', 'no_model'] as const).map(
      (reason): [string, Partial<WorkItemReviewFollowUpsDeps>, ReviewFollowUp] => [
        `an answer that is ${reason}`,
        { summariser: answering(() => Promise.resolve({ ok: false, reason })) },
        FOLLOW_UP,
      ],
    ),
    [
      'an ok answer the check refuses (one sentence)',
      {
        summariser: answering(() =>
          Promise.resolve({ ok: true, value: { title: TITLE, summary: 'One sentence only.' } }),
        ),
      },
      FOLLOW_UP,
    ],
    [
      'an ok answer with markup',
      {
        summariser: answering(() =>
          Promise.resolve({ ok: true, value: { title: '<b>Phase 4</b>', summary: SUMMARY } }),
        ),
      },
      FOLLOW_UP,
    ],
    [
      'a description over 20,000 characters',
      { summariser: answering(() => Promise.resolve(GOOD)) },
      { ...FOLLOW_UP, text: 'x'.repeat(19_950) },
    ],
    [
      'an unsafe obligation id',
      { summariser: answering(() => Promise.resolve(GOOD)) },
      { ...FOLLOW_UP, obligationId: `a#1\n${ORIGINAL_FINDING_MARKER}` },
    ],
    [
      'a summarise call that throws',
      { summariser: answering(() => Promise.reject(new Error('it broke'))) },
      FOLLOW_UP,
    ],
    [
      'a summariser that cannot be made',
      { summariser: () => Promise.reject(new Error('no use')) },
      FOLLOW_UP,
    ],
  ];
  for (const [what, over, followUp] of fallbacks) {
    it(`files today's exact draft for ${what}`, async () => {
      const { calls, port } = proposals();
      const warnings: string[] = [];
      await filer(port, { ...over, warn: (_f, message) => warnings.push(message) }).file([
        followUp,
      ]);
      expect(calls).toHaveLength(1);
      expect({
        title: calls[0]?.input.draft.title,
        description: calls[0]?.input.draft.description,
      }).toEqual(legacyDraft(followUp));
      expect(warnings).not.toContain('review_follow_up.not_filed');
    });
  }

  it('warns review_follow_up.enrichment_failed with a fixed classification, never the error', async () => {
    const { port } = proposals();
    const warned: [Record<string, unknown>, string][] = [];
    await filer(port, {
      summariser: answering(() => Promise.reject(new Error('quoting ada@example.com'))),
      warn: (fields, message) => warned.push([fields, message]),
    }).file([FOLLOW_UP]);
    expect(warned).toEqual([
      [
        {
          changeRequestId: FOLLOW_UP.changeRequestId,
          stepId: 'default-cr-3',
          ref: 'T2',
          error: 'summarise_threw',
        },
        'review_follow_up.enrichment_failed',
      ],
    ]);
    const unmade: [Record<string, unknown>, string][] = [];
    await filer(port, {
      summariser: () => Promise.reject(new Error('no use')),
      warn: (fields, message) => unmade.push([fields, message]),
    }).file([FOLLOW_UP]);
    expect(unmade[0]?.[0]).toMatchObject({ error: 'summariser_unavailable' });
  });

  it('logs the batch start and its outcome at info, with ids, counts and duration only', async () => {
    const { port } = proposals();
    const infos: [Record<string, unknown>, string][] = [];
    let n = 0;
    await filer(port, {
      summariser: answering(() => {
        n += 1;
        return Promise.resolve(n === 2 ? { ok: false, reason: 'failed' } : GOOD);
      }),
      info: (fields, message) => infos.push([fields, message]),
    }).file(FIVE.slice(0, 3));
    expect(infos).toEqual([
      [
        { changeRequestId: FOLLOW_UP.changeRequestId, stepId: 'default-cr-3', findings: 3 },
        'review_follow_up.enrichment_started',
      ],
      [
        {
          changeRequestId: FOLLOW_UP.changeRequestId,
          stepId: 'default-cr-3',
          findings: 3,
          enriched: 2,
          legacy: 1,
          timedOut: 0,
          durationMs: expect.any(Number),
        },
        'review_follow_up.enriched',
      ],
    ]);
  });

  it('does nothing for no findings: no summariser, no timer, no line', async () => {
    vi.useFakeTimers();
    const summariser = vi.fn(failing);
    const info = vi.fn();
    const { calls, port } = proposals();
    await filer(port, { summariser, info }).file([]);
    expect(summariser).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('files five hung findings with today’s drafts at 15 s, four asked at most, none after', async () => {
    vi.useFakeTimers();
    const { calls, port } = proposals();
    let started = 0;
    let inFlight = 0;
    let most = 0;
    const signals: AbortSignal[] = [];
    const infos: Record<string, unknown>[] = [];
    const filing = filer(port, {
      summariser: (s) => {
        signals.push(s);
        return Promise.resolve(() => {
          started += 1;
          inFlight += 1;
          most = Math.max(most, inFlight);
          return new Promise<FollowUpSummaryAnswer>(() => {
            // Never settles.
          });
        });
      },
      info: (fields) => infos.push(fields),
    }).file(FIVE);
    await vi.advanceTimersByTimeAsync(14_999);
    // Nothing is proposed before the batch settles.
    expect(calls).toEqual([]);
    expect(started).toBe(4);
    await vi.advanceTimersByTimeAsync(1);
    await filing;
    expect(calls.map((c) => c.input.draft.title)).toEqual(FIVE.map((f) => legacyDraft(f).title));
    expect(calls.map((c) => c.input.key)).toEqual(FIVE.map((f) => followUpKey(f)));
    expect(most).toBe(4);
    expect(signals.map((s) => s.aborted)).toEqual([true]);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(started).toBe(4);
    expect(calls).toHaveLength(5);
    expect(infos.at(-1)).toMatchObject({ findings: 5, enriched: 0, legacy: 5, timedOut: 5 });
  });

  it('bounds the use read itself: a summariser that never resolves files today’s drafts at 15 s', async () => {
    vi.useFakeTimers();
    const { calls, port } = proposals();
    const filing = filer(port, {
      summariser: () =>
        new Promise<Summarise>(() => {
          // Never settles.
        }),
    }).file(FIVE.slice(0, 2));
    await vi.advanceTimersByTimeAsync(15_000);
    await filing;
    expect(calls.map((c) => c.input.draft.title)).toEqual(
      FIVE.slice(0, 2).map((f) => legacyDraft(f).title),
    );
  });

  it('ignores a late answer and a late rejection: the frozen drafts are filed, once each', async () => {
    vi.useFakeTimers();
    const { calls, port } = proposals();
    const warnings: string[] = [];
    const settle: ((answer: FollowUpSummaryAnswer | Error) => void)[] = [];
    const filing = filer(port, {
      summariser: answering(
        () =>
          new Promise<FollowUpSummaryAnswer>((resolve, reject) => {
            settle.push((answer) => {
              if (answer instanceof Error) reject(answer);
              else resolve(answer);
            });
          }),
      ),
      warn: (_fields, message) => warnings.push(message),
    }).file(FIVE.slice(0, 2));
    await vi.advanceTimersByTimeAsync(15_000);
    await filing;
    settle[0]?.(GOOD);
    settle[1]?.(new Error('late'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(2);
    expect(calls.map((c) => c.input.draft.title)).toEqual(
      FIVE.slice(0, 2).map((f) => legacyDraft(f).title),
    );
    expect(warnings).toEqual([]);
  });

  it('proposes nothing until the batch settles, then each finding once, in input order', async () => {
    const { calls, port } = proposals();
    const settle: (() => void)[] = [];
    const filing = filer(port, {
      summariser: answering(
        () =>
          new Promise<FollowUpSummaryAnswer>((resolve) => {
            settle.push(() => {
              resolve(GOOD);
            });
          }),
      ),
    }).file(FIVE.slice(0, 3));
    await vi.waitFor(() => {
      expect(settle).toHaveLength(3);
    });
    // Answered out of order; still nothing proposed until the last one.
    settle[2]?.();
    settle[0]?.();
    await Promise.resolve();
    expect(calls).toEqual([]);
    settle[1]?.();
    await filing;
    expect(calls.map((c) => c.input.key)).toEqual(FIVE.slice(0, 3).map((f) => followUpKey(f)));
    expect(calls.every((c) => c.input.draft.title === TITLE)).toBe(true);
  });

  it('clears its timer and aborts on success and on error, as on the deadline', async () => {
    vi.useFakeTimers();
    const { port } = proposals();
    const signals: AbortSignal[] = [];
    await filer(port, {
      summariser: (s) => {
        signals.push(s);
        return Promise.resolve(() => Promise.resolve(GOOD));
      },
    }).file([FOLLOW_UP]);
    expect(vi.getTimerCount()).toBe(0);
    await filer(port, {
      summariser: (s) => {
        signals.push(s);
        return Promise.reject(new Error('no use'));
      },
    }).file([FOLLOW_UP]);
    expect(vi.getTimerCount()).toBe(0);
    expect(signals.map((s) => s.aborted)).toEqual([true, true]);
  });
});

// The adapter `wiring.ts` injects, over the shared tracer.
const traceEnrichment: TraceEnrichment = (run) =>
  getTracer().startActiveSpan('review_follow_up.enrich', async (span) => {
    try {
      return await run({
        outcome: (outcome) => {
          span.setAttributes({
            'review_follow_up.findings': outcome.findings,
            'review_follow_up.enriched': outcome.enriched,
            'review_follow_up.legacy': outcome.legacy,
            'review_follow_up.timed_out': outcome.timedOut,
            'review_follow_up.duration_ms': outcome.durationMs,
          });
        },
      });
    } finally {
      span.end();
    }
  });

const numbersOnly = (attributes: Record<string, unknown>) => {
  expect(Object.keys(attributes).toSorted((a, b) => a.localeCompare(b))).toEqual([
    'review_follow_up.duration_ms',
    'review_follow_up.enriched',
    'review_follow_up.findings',
    'review_follow_up.legacy',
    'review_follow_up.timed_out',
  ]);
  for (const value of Object.values(attributes)) expect(typeof value).toBe('number');
};

// dd-cond-2: one child span of the reviewer activity's per batch, ended, with numbers only — as the
// composition root opens it, over a test tracer.
describe('WorkItemReviewFollowUps — the enrichment span', () => {
  const exporter = new InMemorySpanExporter();
  let provider: NodeTracerProvider;

  beforeAll(() => {
    provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
    provider.register();
  });

  afterAll(async () => {
    await provider.shutdown();
    trace.disable();
    context.disable();
  });

  // Files under an activity span; the spans it ended, the activity's last.
  async function underActivity(
    over: Partial<WorkItemReviewFollowUpsDeps>,
    findings: ReviewFollowUp[],
  ) {
    exporter.reset();
    const { port } = proposals();
    await getTracer().startActiveSpan('activity', async (activity) => {
      await filer(port, { traceEnrichment, ...over }).file(findings);
      activity.end();
    });
    const spans = exporter.getFinishedSpans();
    const activity = spans.find((s) => s.name === 'activity');
    const enrich = spans.filter((s) => s.name === 'review_follow_up.enrich');
    return { activity, enrich };
  }

  it('on success: one ended child of the activity span, with the counts', async () => {
    const { activity, enrich } = await underActivity(
      { summariser: answering(() => Promise.resolve(GOOD)) },
      FIVE.slice(0, 2),
    );
    expect(enrich).toHaveLength(1);
    expect(enrich[0]?.parentSpanId).toBe(activity?.spanContext().spanId);
    expect(enrich[0]?.ended).toBe(true);
    expect(enrich[0]?.attributes).toMatchObject({
      'review_follow_up.findings': 2,
      'review_follow_up.enriched': 2,
      'review_follow_up.legacy': 0,
      'review_follow_up.timed_out': 0,
    });
    numbersOnly(enrich[0]?.attributes ?? {});
  });

  it('on the deadline: the unfinished findings counted timed out', async () => {
    const { activity, enrich } = await underActivity(
      {
        summariser: answering(
          () =>
            new Promise<FollowUpSummaryAnswer>(() => {
              // Never settles.
            }),
        ),
        enrichDeadlineMs: 20,
      },
      FIVE.slice(0, 3),
    );
    expect(enrich).toHaveLength(1);
    expect(enrich[0]?.parentSpanId).toBe(activity?.spanContext().spanId);
    expect(enrich[0]?.attributes).toMatchObject({
      'review_follow_up.findings': 3,
      'review_follow_up.enriched': 0,
      'review_follow_up.legacy': 3,
      'review_follow_up.timed_out': 3,
    });
    numbersOnly(enrich[0]?.attributes ?? {});
  });

  it('on failure: every finding legacy, the span still ended, no error text on it', async () => {
    const { enrich } = await underActivity(
      { summariser: () => Promise.reject(new Error('quoting ada@example.com')) },
      FIVE.slice(0, 2),
    );
    expect(enrich).toHaveLength(1);
    expect(enrich[0]?.ended).toBe(true);
    expect(enrich[0]?.attributes).toMatchObject({
      'review_follow_up.enriched': 0,
      'review_follow_up.legacy': 2,
      'review_follow_up.timed_out': 0,
    });
    expect(enrich[0]?.events).toEqual([]);
    numbersOnly(enrich[0]?.attributes ?? {});
  });

  it('files today’s drafts when the span itself fails', async () => {
    const { calls, port } = proposals();
    await filer(port, {
      summariser: answering(() => Promise.resolve(GOOD)),
      traceEnrichment: () => Promise.reject(new Error('no tracer')),
    }).file([FOLLOW_UP]);
    expect(calls[0]?.input.draft.title).toBe(legacyDraft(FOLLOW_UP).title);
  });
});
