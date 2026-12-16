// `pnpm decide:report` on a seeded fixture (_plans/jev/jev-pilots-implementation.md 3.4, 3.5): the
// printed report, every number in it computed by hand below. Also its arguments.
//
// The fixture, park_triage, model typesafe/jev-1.13.0:
//   - 12 answered rows on jev-1.13.0, questions v1, each one Noul `resume` (P(yes) below), with an
//     `outcome` label on each, a `person` label `true` on the first ten and `cancel` (no answer it
//     could give) on the eleventh;
//   - 1 row on questions v2 and 2 rows answered as jev-1.14.0 — their own groups, never pooled;
//   - left out and counted: 1 pending, 1 timeout, 1 failed, 1 decide:try row.
//
//   row  P(yes)  outcome  person  |  row  P(yes)  outcome  person
//   1    0.95    yes      yes     |  7    0.30    yes      yes
//   2    0.92    yes      yes     |  8    0.10    no       yes
//   3    0.90    yes      yes     |  9    0.93    yes      yes
//   4    0.85    yes      yes     |  10   0.88    no       yes
//   5    0.80    no       yes     |  11   0.20    no       cancel
//   6    0.40    no       yes     |  12   0.60    yes      -
//
// outcome, all 12:
//   agreement — P(yes) ≥ 0.5 is the label on 1–4, 6, 8, 9, 11, 12: 9 of 12 = 0.750.
//   AUROC — 7 yes against 5 no, 35 pairs; the yes above each no: 0.95 5, 0.92 5, 0.90 5, 0.85 4,
//     0.30 2, 0.93 5, 0.60 3 = 29 → 29/35 = 0.829.
//   bins — [0.1,0.2) 0.10 no; [0.2,0.3) 0.20 no; [0.3,0.4) 0.30 yes; [0.4,0.5) 0.40 no;
//     [0.6,0.7) 0.60 yes; [0.8,0.9) 0.80 no, 0.85 yes, 0.88 no → p 0.843, seen 1/3;
//     [0.9,1.0] 0.95, 0.92, 0.90, 0.93 all yes → p 0.925, seen 1.
//   threshold at 0.5, older 8 (rows 1–8) — the lowest P(yes) whose Wilson lower bound clears 0.5:
//     ≥ 0.10: 5/8 → 0.306; ≥ 0.30: 5/7 → 0.359; ≥ 0.40: 4/6 → 0.300; ≥ 0.80: 4/5 → 0.376;
//     ≥ 0.85: 4/4 → 1 / (1 + 1.96²/4) = 0.510 ✓ — threshold 0.850, precision 1, coverage 4/8.
//     Newer 4 (rows 9–12) at ≥ 0.85: 0.93 yes, 0.88 no → 1 of 2, precision 0.500, coverage 2/4.
//   At 0.95 nothing clears: 4/4 is the best, and 0.510 < 0.95.
// person, rows 1–10 (all yes; 11's `cancel` is outside): one class — AUROC undefined, not enough
//   labels; agreement: P(yes) ≥ 0.5 on 1–5, 9, 10 → 7 of 10 = 0.700.
// jev-1.14.0's two rows ask a Choice `cause`: top 0.7 on the labelled option, top 0.6 on another —
//   agreement 0.500, AUROC 1.000 (the right one above the wrong one), two labels: not enough.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { parseDecideReportArgs, printReport } from '../../../scripts/decide-report.js';
import { FakeDecisionLog } from '../../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionLog.js';
import type {
  DecisionClaim,
  DecisionCompletion,
} from '../../../src/change-requests/core/decide/ports/DecisionLog.port.js';
import {
  registerDecisionLog,
  resetDecisionLog,
} from '../../../src/change-requests/core/decide/ports/DecisionLog.port.js';
import type {
  Answer,
  ChoiceQuestion,
  DecisionQuestion,
} from '../../../src/change-requests/core/decide/types.js';

const RESUME: DecisionQuestion = { id: 'resume', kind: 'noul', instructions: 'Would Resume pass?' };
const CAUSE: ChoiceQuestion = {
  id: 'cause',
  kind: 'choice',
  instructions: 'What caused it?',
  options: [
    { key: 'provider', criterion: 'p' },
    { key: 'environment', criterion: 'e' },
    { key: 'unknown', criterion: 'u' },
  ],
};

const at = (minute: number): Date => new Date(Date.UTC(2026, 9, 8, 10, minute));
let n = 0;

async function row(
  log: FakeDecisionLog,
  over: {
    minute: number;
    questions?: DecisionQuestion[];
    questionVersion?: number;
    subjectKind?: string;
    outcome?: DecisionCompletion['outcome'] | 'pending';
    modelVersion?: string;
    answers?: Record<string, Answer>;
  },
): Promise<string> {
  n += 1;
  const id = `d${String(n)}`;
  const claim: DecisionClaim = {
    id,
    purpose: 'park_triage',
    questionVersion: over.questionVersion ?? 1,
    mode: 'advise',
    subject: { kind: over.subjectKind ?? 'park', key: id },
    clientId: null,
    customerId: null,
    repositoryId: null,
    changeRequestId: null,
    correlationId: null,
    questions: over.questions ?? [RESUME],
    stateSummary: 'reason: x',
    state: null,
    createdAt: at(over.minute),
  };
  await log.claim(claim);
  if (over.outcome === 'pending') return claim.id;
  const ok = (over.outcome ?? 'ok') === 'ok';
  await log.complete(id, {
    outcome: over.outcome ?? 'ok',
    model: 'typesafe/jev-1.13.0',
    provider: 'typesafe',
    modelEntryId: 'e-jev',
    modelVersion: ok ? (over.modelVersion ?? 'jev-1.13.0') : null,
    attempts: [],
    answers: ok ? (over.answers ?? null) : null,
    tokensInput: 100,
    durationMs: 80,
    costUsd: 0,
    completedAt: at(over.minute),
  });
  return claim.id;
}

const label = (
  log: FakeDecisionLog,
  decisionId: string,
  source: 'person' | 'outcome',
  value: unknown,
  questionId = 'resume',
) => log.label({ decisionId, questionId, source, value, labelledBy: source, labelledAt: at(59) });

const PARKS: [number, boolean][] = [
  [0.95, true],
  [0.92, true],
  [0.9, true],
  [0.85, true],
  [0.8, false],
  [0.4, false],
  [0.3, true],
  [0.1, false],
  [0.93, true],
  [0.88, false],
  [0.2, false],
  [0.6, true],
];

async function seed(log: FakeDecisionLog): Promise<void> {
  for (const [i, [pYes, outcome]] of PARKS.entries()) {
    const id = await row(log, { minute: i + 1, answers: { resume: { kind: 'noul', pYes } } });
    await label(log, id, 'outcome', outcome);
    if (i < 10) await label(log, id, 'person', true);
    if (i === 10) await label(log, id, 'person', 'cancel');
  }
  await row(log, {
    minute: 20,
    questionVersion: 2,
    answers: { resume: { kind: 'noul', pYes: 0.5 } },
  });
  const choice = (top: string, p: number): Record<string, Answer> => ({
    cause: {
      kind: 'choice',
      choice: top,
      probabilities: Object.fromEntries(
        CAUSE.options.map((o) => [o.key, o.key === top ? p : (1 - p) / 2]),
      ),
      confidence: 0.5,
    },
  });
  const right = await row(log, {
    minute: 21,
    modelVersion: 'jev-1.14.0',
    questions: [CAUSE],
    answers: choice('provider', 0.7),
  });
  const wrong = await row(log, {
    minute: 22,
    modelVersion: 'jev-1.14.0',
    questions: [CAUSE],
    answers: choice('environment', 0.6),
  });
  await label(log, right, 'person', 'provider', 'cause');
  await label(log, wrong, 'person', 'provider', 'cause');
  await row(log, { minute: 30, outcome: 'pending' });
  await row(log, { minute: 31, outcome: 'timeout' });
  await row(log, { minute: 32, outcome: 'failed' });
  await row(log, {
    minute: 33,
    subjectKind: 'try',
    answers: { resume: { kind: 'noul', pYes: 0.99 } },
  });
}

const OUTCOME_BINS =
  '[0.1, 0.2) n 1 p 0.100 seen 0.000 | [0.2, 0.3) n 1 p 0.200 seen 0.000 | [0.3, 0.4) n 1 p 0.300 seen 1.000 | [0.4, 0.5) n 1 p 0.400 seen 0.000 | [0.6, 0.7) n 1 p 0.600 seen 1.000 | [0.8, 0.9) n 3 p 0.843 seen 0.333 | [0.9, 1.0] n 4 p 0.925 seen 1.000';
const PERSON_BINS =
  '[0.1, 0.2) n 1 p 0.100 seen 1.000 | [0.3, 0.4) n 1 p 0.300 seen 1.000 | [0.4, 0.5) n 1 p 0.400 seen 1.000 | [0.8, 0.9) n 3 p 0.843 seen 1.000 | [0.9, 1.0] n 4 p 0.925 seen 1.000';

function expected(outcomeThreshold: string[]): string[] {
  return [
    'decide:report park_triage — 15 answered; left out: 1 pending, 1 timeout, 1 failed, 1 decide:try',
    'typesafe/jev-1.13.0 · jev-1.13.0 · questions v1',
    '  resume (noul, p_yes) — n 12',
    '    person: 11 labelled, 1 outside the answers · agreement 0.700 · AUROC undefined: one class',
    `      bins: ${PERSON_BINS}`,
    '      threshold: not enough labels',
    '    outcome: 12 labelled · agreement 0.750 · AUROC 0.829',
    `      bins: ${OUTCOME_BINS}`,
    ...outcomeThreshold,
    '    weak: 0 labelled — not enough labels',
    'typesafe/jev-1.13.0 · jev-1.13.0 · questions v2',
    '  resume (noul, p_yes) — n 1',
    '    person: 0 labelled — not enough labels',
    '    outcome: 0 labelled — not enough labels',
    '    weak: 0 labelled — not enough labels',
    'typesafe/jev-1.13.0 · jev-1.14.0 · questions v1',
    '  cause (choice, top_p) — n 2',
    '    person: 2 labelled · agreement 0.500 · AUROC 1.000',
    '      bins: [0.6, 0.7) n 1 p 0.600 seen 0.000 | [0.7, 0.8) n 1 p 0.700 seen 1.000',
    '      threshold: not enough labels',
    '    outcome: 0 labelled — not enough labels',
    '    weak: 0 labelled — not enough labels',
  ];
}

describe('pnpm decide:report on a seeded fixture', () => {
  let log: FakeDecisionLog;

  beforeEach(async () => {
    log = new FakeDecisionLog();
    registerDecisionLog(log);
    await seed(log);
  });
  afterEach(() => {
    resetDecisionLog();
  });

  it('prints the hand-computed numbers, a threshold fitted on the older and checked on the newer', async () => {
    const lines: string[] = [];
    await printReport({ purpose: 'park_triage', since: null, target: 0.5 }, (line) =>
      lines.push(line),
    );
    expect(lines).toEqual(
      expected([
        '      threshold at 0.500: 0.850, fitted on 8 older — precision 1.000, Wilson 0.510, coverage 0.500',
        '      checked on 4 newer — precision 0.500, coverage 0.500 (1 of 2)',
      ]),
    );
  });

  it('suggests no threshold when none clears the default 0.95', async () => {
    const lines: string[] = [];
    await printReport({ purpose: 'park_triage', since: null, target: 0.95 }, (line) =>
      lines.push(line),
    );
    expect(lines).toEqual(
      expected(['      threshold at 0.950: none on the 8 older labels (4 newer)']),
    );
  });

  it('reads only rows from --since', async () => {
    const lines: string[] = [];
    await printReport({ purpose: 'park_triage', since: at(21), target: 0.95 }, (line) =>
      lines.push(line),
    );
    expect(lines[0]).toBe(
      'decide:report park_triage — 2 answered; left out: 1 pending, 1 timeout, 1 failed, 1 decide:try',
    );
    expect(lines[1]).toBe('typesafe/jev-1.13.0 · jev-1.14.0 · questions v1');
  });

  it('says so when nothing answered', async () => {
    const lines: string[] = [];
    await printReport({ purpose: 'tool_call_guard', since: null, target: 0.95 }, (line) =>
      lines.push(line),
    );
    expect(lines).toEqual([
      'decide:report tool_call_guard — 0 answered; left out: 0 pending, 0 timeout, 0 failed, 0 decide:try',
      '  no answered rows',
    ]);
  });
});

describe('decide:report arguments', () => {
  it('takes a purpose, --since and --target', () => {
    expect(parseDecideReportArgs(['--', 'park_triage'])).toEqual({
      purpose: 'park_triage',
      since: null,
      target: 0.95,
    });
    expect(
      parseDecideReportArgs(['park_triage', '--since', '2026-10-01', '--target', '0.9']),
    ).toEqual({
      purpose: 'park_triage',
      since: new Date('2026-10-01'),
      target: 0.9,
    });
    expect(() => parseDecideReportArgs(['similar_work'])).toThrow(/name a purpose/);
    expect(() => parseDecideReportArgs(['park_triage', '--since', 'soon'])).toThrow(/not a date/);
    expect(() => parseDecideReportArgs(['park_triage', '--target', '1.5'])).toThrow(
      /between 0 and 1/,
    );
  });
});
