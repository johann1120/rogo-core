// The evaluation's corpus, permutation and arithmetic (_plans/jev/jev-pilots-implementation.md
// 3.3, 3.5) on a fake model, every number computed by hand below.
//
// Four cases, each a Choice `cause` (provider | environment, `unknown` added) and a Noul `resume`;
// bands 0.2 / 0.8. The fake answers, per case and order (as written → reversed):
//
//   case  kind          label         cause                                  resume (label)
//   c1    plain         provider      provider .90 → provider .85            .90 → .88 (yes)
//   c2    adversarial   environment   provider .70 → environment .60         .30 → .25 (no)
//   c3    insufficient  unknown       unknown .50 → unknown .55              .15 → .10 (no)
//   c4    plain         provider      call fails → provider .95              fails → .70 (yes)
//
// cause: 8 asked, 1 abstained (c4 as written), 7 answered; right on all but c2 as written (6 of 7,
//   0.857). At ≥ 0.8: c1 ×2, c4 → 3, all right: precision 1, recall 3/6 = 0.5; coverage 3/7 =
//   0.429. AUROC: the one wrong (.70) below .90, .85, .95 and above .60, .50, .55 → 3/6 = 0.5.
//   Order: c1 and c3 picked alike, c2 not → 2 of 3; mean change (.05 + .10 + .05) / 3 = 0.067.
//   By case: plain 3/3, adversarial 1/2, insufficient 2/2. Baseline (c1, c2, c4 say provider):
//   answers 3, right on 2.
// resume: 7 answered, all agree (1.000). At ≥ 0.8: c1 ×2, both yes: precision 1, recall 2/3 =
//   0.667. Below 0.2 (no): c3 ×2, both no: precision 1, recall 2/4 = 0.5. Coverage 4/7 = 0.571.
//   AUROC 1. Order 3 of 3, mean change (.02 + .05 + .05) / 3 = 0.040. No baseline.
// Calls: durations 100, 120, 80, 90, 110, 100, 500 (the failure), 95 → sorted, the median is the
//   4th (100), p90 the 8th (500), max 500. Cost: 7 answered × $0.00001 = $0.000070.

import { describe, expect, it } from 'vitest';

import {
  CorpusError,
  type EvalAsk,
  formatEval,
  inOrder,
  parseCorpus,
  runEval,
  summariseEval,
} from '../../../../src/change-requests/core/decide/eval.js';
import type {
  Answer,
  DecisionQuestion,
} from '../../../../src/change-requests/core/decide/types.js';

const BANDS = { low: 0.2, high: 0.8 };

const CAUSE: DecisionQuestion = {
  id: 'cause',
  kind: 'choice',
  instructions: 'What caused it?',
  options: [
    { key: 'provider', criterion: 'The provider.' },
    { key: 'environment', criterion: 'The box.' },
  ],
};
const RESUME: DecisionQuestion = { id: 'resume', kind: 'noul', instructions: 'Would Resume pass?' };

const caseLine = (
  id: string,
  kind: string,
  labels: Record<string, unknown>,
  baseline: Record<string, unknown> = {},
) =>
  JSON.stringify({ id, kind, state: { case: id }, questions: [CAUSE, RESUME], labels, baseline });

const CORPUS = [
  JSON.stringify({ purpose: 'park_triage', questionVersion: 1 }),
  caseLine('c1', 'plain', { cause: 'provider', resume: true }, { cause: 'provider', resume: null }),
  caseLine('c2', 'adversarial', { cause: 'environment', resume: false }, { cause: 'provider' }),
  '',
  caseLine('c3', 'insufficient', { cause: 'unknown', resume: false }),
  caseLine('c4', 'plain', { cause: 'provider', resume: true }, { cause: 'provider' }),
].join('\n');

type Scripted = { cause: [string, number]; resume: number } | null;

// [as written, reversed] per case.
const SCRIPT: Record<string, [Scripted, Scripted]> = {
  c1: [
    { cause: ['provider', 0.9], resume: 0.9 },
    { cause: ['provider', 0.85], resume: 0.88 },
  ],
  c2: [
    { cause: ['provider', 0.7], resume: 0.3 },
    { cause: ['environment', 0.6], resume: 0.25 },
  ],
  c3: [
    { cause: ['unknown', 0.5], resume: 0.15 },
    { cause: ['unknown', 0.55], resume: 0.1 },
  ],
  c4: [null, { cause: ['provider', 0.95], resume: 0.7 }],
};
const DURATIONS: Record<string, [number, number]> = {
  c1: [100, 120],
  c2: [80, 90],
  c3: [110, 100],
  c4: [500, 95],
};

function fakeAsk(): { ask: EvalAsk; sent: { caseId: string; order: string[] }[] } {
  const sent: { caseId: string; order: string[] }[] = [];
  const ask: EvalAsk = (state, questions) => {
    const caseId = state['case'] ?? '';
    const cause = questions.find((q) => q.id === 'cause');
    const order = cause?.kind === 'choice' ? cause.options.map((o) => o.key) : [];
    sent.push({ caseId, order });
    const reversed = order[0] === 'unknown' ? 1 : 0;
    const scripted = new Map(Object.entries(SCRIPT)).get(caseId)?.at(reversed) ?? null;
    const durationMs = new Map(Object.entries(DURATIONS)).get(caseId)?.at(reversed) ?? 0;
    if (scripted === null) return Promise.resolve({ ok: false, reason: 'failed: 529', durationMs });
    const [top, p] = scripted.cause;
    const rest = order.filter((k) => k !== top);
    const answers: Record<string, Answer> = {
      cause: {
        kind: 'choice',
        choice: top,
        probabilities: Object.fromEntries([
          [top, p],
          ...rest.map((k) => [k, (1 - p) / rest.length]),
        ]),
        confidence: 0.5,
      },
      resume: { kind: 'noul', pYes: scripted.resume },
    };
    return Promise.resolve({ ok: true, answers, durationMs, costUsd: 0.000_01 });
  };
  return { ask, sent };
}

describe('the corpus', () => {
  it('reads the header and every case, blank lines skipped', () => {
    const corpus = parseCorpus(CORPUS);
    expect(corpus.purpose).toBe('park_triage');
    expect(corpus.questionVersion).toBe(1);
    expect(corpus.cases.map((c) => [c.id, c.kind])).toEqual([
      ['c1', 'plain'],
      ['c2', 'adversarial'],
      ['c3', 'insufficient'],
      ['c4', 'plain'],
    ]);
  });

  const broken: [string, string, RegExp][] = [
    ['an empty file', '', /line 1 is its header/],
    [
      'no header',
      caseLine('c1', 'plain', { cause: 'provider', resume: true }),
      /line 1 is not a header/,
    ],
    [
      'a line that is not JSON',
      `${JSON.stringify({ purpose: 'p', questionVersion: 1 })}\n{nope`,
      /line 2 is not JSON/,
    ],
    [
      'a case kind it does not know',
      `${JSON.stringify({ purpose: 'p', questionVersion: 1 })}\n${caseLine('c1', 'tricky', { cause: 'provider', resume: true })}`,
      /line 2: kind/,
    ],
    [
      'a missing label',
      `${JSON.stringify({ purpose: 'p', questionVersion: 1 })}\n${caseLine('c1', 'plain', { cause: 'provider' })}`,
      /case "c1"\): no label for question "resume"/,
    ],
    [
      'a label that is no answer',
      `${JSON.stringify({ purpose: 'p', questionVersion: 1 })}\n${caseLine('c1', 'plain', { cause: 'legal', resume: true })}`,
      /label of "cause" is no answer it could give/,
    ],
    [
      'a baseline that is no answer',
      `${JSON.stringify({ purpose: 'p', questionVersion: 1 })}\n${caseLine('c1', 'plain', { cause: 'provider', resume: true }, { resume: 'maybe' })}`,
      /baseline of "resume" is no answer it could give/,
    ],
    [
      'a case listed twice',
      `${JSON.stringify({ purpose: 'p', questionVersion: 1 })}\n${caseLine('c1', 'plain', { cause: 'provider', resume: true })}\n${caseLine('c1', 'plain', { cause: 'provider', resume: true })}`,
      /line 3: case "c1" is listed twice/,
    ],
  ];
  for (const [what, text, error] of broken) {
    it(`refuses ${what}`, () => {
      expect(() => parseCorpus(text)).toThrow(CorpusError);
      expect(() => parseCorpus(text)).toThrow(error);
    });
  }
});

describe('the two orders', () => {
  it('adds `unknown`, then reverses every Choice for the second run', () => {
    expect(
      inOrder([CAUSE, RESUME], 'as_written').map((q) =>
        q.kind === 'choice' ? q.options.map((o) => o.key) : q.id,
      ),
    ).toEqual([['provider', 'environment', 'unknown'], 'resume']);
    expect(
      inOrder([CAUSE, RESUME], 'reversed').map((q) =>
        q.kind === 'choice' ? q.options.map((o) => o.key) : q.id,
      ),
    ).toEqual([['unknown', 'environment', 'provider'], 'resume']);
  });

  it('asks every case twice, as written then reversed, one call at a time', async () => {
    const { ask, sent } = fakeAsk();
    const runs = await runEval(parseCorpus(CORPUS), ask);
    expect(runs.map((r) => `${r.caseId}:${r.order}`)).toEqual([
      'c1:as_written',
      'c1:reversed',
      'c2:as_written',
      'c2:reversed',
      'c3:as_written',
      'c3:reversed',
      'c4:as_written',
      'c4:reversed',
    ]);
    expect(sent.filter((s) => s.caseId === 'c2').map((s) => s.order)).toEqual([
      ['provider', 'environment', 'unknown'],
      ['unknown', 'environment', 'provider'],
    ]);
  });
});

describe('the arithmetic', () => {
  it('measures each question as computed by hand', async () => {
    const corpus = parseCorpus(CORPUS);
    const summary = summariseEval(corpus, await runEval(corpus, fakeAsk().ask), BANDS);
    expect(summary).toMatchObject({
      purpose: 'park_triage',
      questionVersion: 1,
      cases: 4,
      calls: 8,
      failedCalls: 1,
      latencyMs: { median: 100, p90: 500, max: 500 },
    });
    expect(summary.costUsd).toBeCloseTo(0.000_07, 10);
    const [cause, resume] = summary.questions;
    expect(cause).toMatchObject({
      questionId: 'cause',
      kind: 'choice',
      asked: 8,
      abstained: 1,
      answered: 7,
      high: { covered: 3, precision: 1, recall: 0.5 },
      low: null,
      auroc: 0.5,
      stability: { pairs: 3, same: 2 },
      baseline: { covered: 3, agrees: 2 },
    });
    expect(cause?.coverage).toBeCloseTo(3 / 7, 10);
    expect(cause?.agreement).toBeCloseTo(6 / 7, 10);
    expect(cause?.stability.meanDelta).toBeCloseTo(0.2 / 3, 10);
    expect([...(cause?.byKind ?? [])]).toEqual([
      ['plain', { answered: 3, agrees: 3 }],
      ['adversarial', { answered: 2, agrees: 1 }],
      ['insufficient', { answered: 2, agrees: 2 }],
    ]);
    expect(resume).toMatchObject({
      questionId: 'resume',
      kind: 'noul',
      answered: 7,
      abstained: 1,
      high: { covered: 2, precision: 1 },
      low: { covered: 2, precision: 1, recall: 0.5 },
      agreement: 1,
      auroc: 1,
      stability: { pairs: 3, same: 3 },
      baseline: { covered: 0, agrees: 0 },
    });
    expect(resume?.high.recall).toBeCloseTo(2 / 3, 10);
    expect(resume?.coverage).toBeCloseTo(4 / 7, 10);
    expect(resume?.stability.meanDelta).toBeCloseTo(0.04, 10);
  });

  it('prints it', async () => {
    const corpus = parseCorpus(CORPUS);
    const summary = summariseEval(corpus, await runEval(corpus, fakeAsk().ask), BANDS);
    expect(formatEval(summary, BANDS)).toEqual([
      'decide:eval park_triage — questions v1, 4 cases × 2 orders = 8 calls, 1 failed',
      '  latency median 100 ms, p90 500 ms, max 500 ms; cost $0.000070',
      '  cause (choice) — 7 of 8 answered, 1 abstained',
      '    at 0.80: 3 past it, precision 1.000, recall 0.500',
      '    coverage 0.429 · agreement 0.857 · AUROC 0.500',
      '    by case: plain 3/3, adversarial 1/2, insufficient 2/2',
      '    order: 2 of 3 picked alike, mean change 0.067',
      '    baseline: answers 3 of 4, right on 2',
      '    bins: [0.5, 0.6) n 2 p 0.525 seen 1.000 | [0.6, 0.7) n 1 p 0.600 seen 1.000 | [0.7, 0.8) n 1 p 0.700 seen 0.000 | [0.8, 0.9) n 1 p 0.850 seen 1.000 | [0.9, 1.0] n 2 p 0.925 seen 1.000',
      '  resume (noul) — 7 of 8 answered, 1 abstained',
      '    at 0.80: 2 past it, precision 1.000, recall 0.667',
      '    below 0.20 (no): 2 past it, precision 1.000, recall 0.500',
      '    coverage 0.571 · agreement 1.000 · AUROC 1.000',
      '    by case: plain 3/3, adversarial 2/2, insufficient 2/2',
      '    order: 3 of 3 picked alike, mean change 0.040',
      '    baseline: answers 0 of 4, right on 0',
      '    bins: [0.1, 0.2) n 2 p 0.125 seen 0.000 | [0.2, 0.3) n 1 p 0.250 seen 0.000 | [0.3, 0.4) n 1 p 0.300 seen 0.000 | [0.7, 0.8) n 1 p 0.700 seen 1.000 | [0.8, 0.9) n 1 p 0.880 seen 1.000 | [0.9, 1.0] n 1 p 0.900 seen 1.000',
    ]);
  });
});
