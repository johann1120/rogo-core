// The evaluation (_plans/jev/jev-pilots-implementation.md 3.3): a purpose's frozen, labelled
// corpus put to a decision model, every case twice — its options as written, then reversed — and
// measured per question beside the deterministic baseline (today's rule or regex). Runs on demand
// against the real model (`pnpm decide:eval`), never in `pnpm check`; the arithmetic and the
// permutation are tested on a fake.
//
// The corpus is `test/fixtures/decide/<purpose>/corpus.jsonl`, versioned with the purpose's
// `questionVersion`: a corpus for another version is refused, since its questions are not the ones
// asked now. Line 1 is the header, every other line one case:
//
//   {"purpose": "park_triage", "questionVersion": 1}
//   {"id": "park-001", "kind": "plain", "state": {...}, "questions": [...],
//    "labels": {"cause": "provider", "resume_alone_passes": true},
//    "baseline": {"cause": "provider", "resume_alone_passes": null}}
//
// `kind` is `plain`, `adversarial` (injected text, a distracting state) or `insufficient` (not
// enough evidence: a Choice's label is `unknown`, a Noul's no). Labels were written before any
// model answer was seen. `baseline` is what today's rule answers for the case, null where it says
// nothing. Labels and baselines are answers the question could give: an option key, a boolean, a
// level index.
//
// Nothing here writes a decision row: the evaluation is not traffic.

import { schemaIssuePath } from '@rogo/api-schemas';
import { splitLines } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

import { auroc, type Bin, reliabilityBins } from './calibration.js';
import { isAnswerValue, measure, pickOf } from './measure.js';
import type { Bands } from './purposes.js';
import {
  type Answer,
  type ChoiceQuestion,
  type DecisionQuestion,
  type DecisionState,
  questionProblems,
  withUnknownOption,
} from './types.js';

export const CASE_KINDS = ['plain', 'adversarial', 'insufficient'] as const;
export type CaseKind = (typeof CASE_KINDS)[number];

export interface EvalCase {
  readonly id: string;
  readonly kind: CaseKind;
  readonly state: DecisionState;
  readonly questions: readonly DecisionQuestion[];
  readonly labels: Readonly<Record<string, unknown>>;
  readonly baseline: Readonly<Record<string, unknown>>;
}

export interface Corpus {
  readonly purpose: string;
  readonly questionVersion: number;
  readonly cases: readonly EvalCase[];
}

const questionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('choice'),
    id: z.string().min(1),
    instructions: z.string().min(1),
    options: z.array(z.object({ key: z.string().min(1), criterion: z.string() })).min(1),
  }),
  z.object({
    kind: z.literal('score'),
    id: z.string().min(1),
    instructions: z.string().min(1),
    levels: z.array(z.string()),
  }),
  z.object({
    kind: z.literal('noul'),
    id: z.string().min(1),
    instructions: z.string().min(1),
    criteria: z.object({ yes: z.string(), no: z.string().optional() }).optional(),
  }),
]);

// The parsed question as Decide's own shape: a Noul's criteria, and its no, only when given.
function questionOf(parsed: z.infer<typeof questionSchema>): DecisionQuestion {
  if (parsed.kind !== 'noul') return parsed;
  const { criteria, ...rest } = parsed;
  if (criteria === undefined) return rest;
  return {
    ...rest,
    criteria: { yes: criteria.yes, ...(criteria.no !== undefined && { no: criteria.no }) },
  };
}

const headerSchema = z.object({
  purpose: z.string().min(1),
  questionVersion: z.number().int().positive(),
});

const caseSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(CASE_KINDS),
  state: z.record(z.string(), z.string()),
  questions: z.array(questionSchema).min(1),
  labels: z.record(z.string(), z.unknown()),
  baseline: z.record(z.string(), z.unknown()).default({}),
});

export class CorpusError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CorpusError';
  }
}

// The questions as the model will see them: `unknown` added to each Choice, as `decide()` adds it.
function asAsked(question: DecisionQuestion): DecisionQuestion {
  return question.kind === 'choice' ? withUnknownOption(question) : question;
}

function caseProblem(c: EvalCase): string | null {
  const asked = c.questions.map((q) => asAsked(q));
  const problems = questionProblems(asked);
  if (problems.length > 0) return problems.join('; ');
  for (const q of asked) {
    if (!(q.id in c.labels)) return `no label for question "${q.id}"`;
    if (!isAnswerValue(q, c.labels[q.id])) return `label of "${q.id}" is no answer it could give`;
    const base = c.baseline[q.id];
    if (base !== undefined && base !== null && !isAnswerValue(q, base)) {
      return `baseline of "${q.id}" is no answer it could give`;
    }
  }
  return null;
}

// A corpus file read and checked: a malformed line, a label or baseline that is no answer, a
// question set `decide()` would refuse, or a repeated case id is a `CorpusError` naming the line.
export function parseCorpus(text: string): Corpus {
  const lines = splitLines(text).filter((line) => line.trim() !== '');
  const [first, ...rest] = lines;
  if (first === undefined) throw new CorpusError('the corpus is empty: line 1 is its header');
  const json = (line: string, n: number): unknown => {
    try {
      return JSON.parse(line) as unknown;
    } catch {
      throw new CorpusError(`line ${String(n)} is not JSON`);
    }
  };
  const header = headerSchema.safeParse(json(first, 1));
  if (!header.success) throw new CorpusError('line 1 is not a header {purpose, questionVersion}');
  const ids = new Set<string>();
  const cases = rest.map((line, i) => {
    const n = i + 2;
    const parsed = caseSchema.safeParse(json(line, n));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue === undefined ? '' : schemaIssuePath(issue, { root: '' });
      throw new CorpusError(`line ${String(n)}: ${where} ${issue?.message ?? ''}`.trim());
    }
    const c: EvalCase = {
      ...parsed.data,
      questions: parsed.data.questions.map((q) => questionOf(q)),
    };
    if (ids.has(c.id)) throw new CorpusError(`line ${String(n)}: case "${c.id}" is listed twice`);
    ids.add(c.id);
    const problem = caseProblem(c);
    if (problem !== null) throw new CorpusError(`line ${String(n)} (case "${c.id}"): ${problem}`);
    return c;
  });
  return { purpose: header.data.purpose, questionVersion: header.data.questionVersion, cases };
}

export type EvalOrder = 'as_written' | 'reversed';
export const EVAL_ORDERS: readonly EvalOrder[] = ['as_written', 'reversed'];

// A case's questions in one order: `unknown` added, then every Choice's options as written or
// reversed — so its first option differs between the two runs.
export function inOrder(
  questions: readonly DecisionQuestion[],
  order: EvalOrder,
): DecisionQuestion[] {
  return questions.map((q) => {
    const asked = asAsked(q);
    if (asked.kind !== 'choice' || order === 'as_written') return asked;
    const reversed: ChoiceQuestion = { ...asked, options: asked.options.toReversed() };
    return reversed;
  });
}

export type EvalReply =
  | {
      readonly ok: true;
      readonly answers: Readonly<Record<string, Answer>>;
      readonly durationMs: number;
      readonly costUsd: number | null;
    }
  | { readonly ok: false; readonly reason: string; readonly durationMs: number };

export type EvalAsk = (
  state: DecisionState,
  questions: readonly DecisionQuestion[],
) => Promise<EvalReply>;

export interface EvalRun {
  readonly caseId: string;
  readonly order: EvalOrder;
  readonly reply: EvalReply;
}

// Every case in both orders, one call at a time.
export async function runEval(corpus: Corpus, ask: EvalAsk): Promise<EvalRun[]> {
  const runs: EvalRun[] = [];
  for (const c of corpus.cases) {
    for (const order of EVAL_ORDERS) {
      runs.push({ caseId: c.id, order, reply: await ask(c.state, inOrder(c.questions, order)) });
    }
  }
  return runs;
}

export interface EdgeMetrics {
  // Answers past the edge, and the precision and recall of acting on them; undefined with none.
  readonly covered: number;
  readonly precision: number | undefined;
  readonly recall: number | undefined;
}

export interface QuestionEval {
  readonly questionId: string;
  readonly kind: DecisionQuestion['kind'];
  // Calls that asked it (cases × 2), and those that came back with no answer.
  readonly asked: number;
  readonly abstained: number;
  readonly answered: number;
  // Acting on yes (a Choice: on its top option) at or above `high`; a Noul's no below `low`.
  readonly high: EdgeMetrics;
  readonly low: EdgeMetrics | null;
  // The answered share outside the review band: decided without a person.
  readonly coverage: number | undefined;
  // The answer's own pick against the label, overall and per case kind.
  readonly agreement: number | undefined;
  readonly byKind: ReadonlyMap<CaseKind, { readonly answered: number; readonly agrees: number }>;
  readonly bins: readonly Bin[];
  readonly auroc: number | undefined;
  // Cases answered in both orders: how many picked alike, and the mean change of the statistic.
  readonly stability: {
    readonly pairs: number;
    readonly same: number;
    readonly meanDelta: number | undefined;
  };
  // Today's rule on the same cases: how many it answers, and how many of those it gets right.
  readonly baseline: { readonly covered: number; readonly agrees: number };
}

export interface EvalSummary {
  readonly purpose: string;
  readonly questionVersion: number;
  readonly cases: number;
  readonly calls: number;
  readonly failedCalls: number;
  readonly latencyMs: {
    readonly median: number;
    readonly p90: number;
    readonly max: number;
  } | null;
  // USD over every call; null when any answered call is unpriced.
  readonly costUsd: number | null;
  readonly questions: readonly QuestionEval[];
}

function rate(part: number, whole: number): number | undefined {
  return whole === 0 ? undefined : part / whole;
}

// The value at a quantile of sorted numbers (nearest rank).
function quantile(sorted: readonly number[], q: number): number {
  const at = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted.at(at) ?? 0;
}

interface Observation {
  readonly caseKind: CaseKind;
  readonly order: EvalOrder;
  readonly caseId: string;
  readonly p: number;
  readonly yes: boolean;
  readonly agrees: boolean;
  readonly pick: string;
}

function edge(
  points: readonly Observation[],
  past: (o: Observation) => boolean,
  positive: (o: Observation) => boolean,
): EdgeMetrics {
  const covered = points.filter((o) => past(o));
  const hits = covered.filter((o) => positive(o)).length;
  return {
    covered: covered.length,
    precision: rate(hits, covered.length),
    recall: rate(hits, points.filter((o) => positive(o)).length),
  };
}

function stabilityOf(observations: readonly Observation[]): QuestionEval['stability'] {
  const byCase = new Map<string, Observation[]>();
  for (const o of observations) byCase.set(o.caseId, [...(byCase.get(o.caseId) ?? []), o]);
  let pairs = 0;
  let same = 0;
  let delta = 0;
  for (const pair of byCase.values()) {
    const a = pair.find((o) => o.order === 'as_written');
    const b = pair.find((o) => o.order === 'reversed');
    if (a === undefined || b === undefined) continue;
    pairs += 1;
    if (a.pick === b.pick) same += 1;
    delta += Math.abs(a.p - b.p);
  }
  return { pairs, same, meanDelta: pairs === 0 ? undefined : delta / pairs };
}

interface Observed {
  readonly observations: Observation[];
  readonly asked: number;
  readonly abstained: number;
  readonly kind: DecisionQuestion['kind'];
}

// Every call that asked the question: its answer measured against the case's label, or abstained.
function observe(corpus: Corpus, runs: readonly EvalRun[], questionId: string): Observed {
  const cases = new Map(corpus.cases.map((c) => [c.id, c]));
  const at = new Date(0);
  const observations: Observation[] = [];
  let asked = 0;
  let abstained = 0;
  let kind: DecisionQuestion['kind'] = 'noul';
  for (const run of runs) {
    const c = cases.get(run.caseId);
    const question = c?.questions.find((q) => q.id === questionId);
    if (c === undefined || question === undefined) continue;
    kind = question.kind;
    asked += 1;
    const answer = run.reply.ok
      ? new Map(Object.entries(run.reply.answers)).get(questionId)
      : undefined;
    const label = new Map(Object.entries(c.labels)).get(questionId);
    const m = answer === undefined ? null : measure(asAsked(question), answer, label, at);
    if (answer === undefined || m === null) {
      abstained += 1;
      continue;
    }
    observations.push({
      caseKind: c.kind,
      order: run.order,
      caseId: c.id,
      p: m.point.p,
      yes: m.point.yes,
      agrees: m.agrees,
      pick: pickOf(answer),
    });
  }
  return { observations, asked, abstained, kind };
}

// Today's rule on the cases that ask the question: how many it answers, and right.
function baselineOf(corpus: Corpus, questionId: string): QuestionEval['baseline'] {
  let covered = 0;
  let agrees = 0;
  for (const c of corpus.cases) {
    if (!c.questions.some((q) => q.id === questionId)) continue;
    const base = new Map(Object.entries(c.baseline)).get(questionId);
    if (base === undefined || base === null) continue;
    covered += 1;
    if (base === new Map(Object.entries(c.labels)).get(questionId)) agrees += 1;
  }
  return { covered, agrees };
}

function questionEval(
  corpus: Corpus,
  runs: readonly EvalRun[],
  questionId: string,
  bands: Bands,
): QuestionEval {
  const { observations, asked, abstained, kind } = observe(corpus, runs, questionId);
  const noul = kind === 'noul';
  const decided = observations.filter((o) => o.p >= bands.high || (noul && o.p < bands.low));
  const byKind = new Map(
    CASE_KINDS.map((k) => {
      const own = observations.filter((o) => o.caseKind === k);
      return [k, { answered: own.length, agrees: own.filter((o) => o.agrees).length }] as const;
    }),
  );
  const points = observations.map((o) => ({ p: o.p, yes: o.yes }));
  return {
    questionId,
    kind,
    asked,
    abstained,
    answered: observations.length,
    high: edge(
      observations,
      (o) => o.p >= bands.high,
      (o) => o.yes,
    ),
    low: noul
      ? edge(
          observations,
          (o) => o.p < bands.low,
          (o) => !o.yes,
        )
      : null,
    coverage: rate(decided.length, observations.length),
    agreement: rate(observations.filter((o) => o.agrees).length, observations.length),
    byKind,
    bins: reliabilityBins(points),
    auroc: auroc(points),
    stability: stabilityOf(observations),
    baseline: baselineOf(corpus, questionId),
  };
}

export function summariseEval(corpus: Corpus, runs: readonly EvalRun[], bands: Bands): EvalSummary {
  const questionIds = [...new Set(corpus.cases.flatMap((c) => c.questions.map((q) => q.id)))];
  const durations = runs.map((r) => r.reply.durationMs).toSorted((a, b) => a - b);
  const answered = runs.filter((r) => r.reply.ok);
  let costUsd: number | null = 0;
  for (const run of answered) {
    if (!run.reply.ok || run.reply.costUsd === null) {
      costUsd = null;
      break;
    }
    costUsd += run.reply.costUsd;
  }
  return {
    purpose: corpus.purpose,
    questionVersion: corpus.questionVersion,
    cases: corpus.cases.length,
    calls: runs.length,
    failedCalls: runs.length - answered.length,
    latencyMs:
      durations.length === 0
        ? null
        : {
            median: quantile(durations, 0.5),
            p90: quantile(durations, 0.9),
            max: durations.at(-1) ?? 0,
          },
    costUsd,
    questions: questionIds.map((id) => questionEval(corpus, runs, id, bands)),
  };
}

const f3 = (value: number | undefined): string => (value === undefined ? '-' : value.toFixed(3));

function edgeWords(name: string, m: EdgeMetrics): string {
  return `${name}: ${String(m.covered)} past it, precision ${f3(m.precision)}, recall ${f3(m.recall)}`;
}

function binWords(b: Bin): string {
  const close = b.hi === 1 ? ']' : ')';
  const range = `[${b.lo.toFixed(1)}, ${b.hi.toFixed(1)}${close}`;
  return `${range} n ${String(b.n)} p ${f3(b.meanP ?? undefined)} seen ${f3(b.observed ?? undefined)}`;
}

function kindWords(q: QuestionEval): string {
  return CASE_KINDS.map((k) => {
    const own = q.byKind.get(k);
    return `${k} ${String(own?.agrees ?? 0)}/${String(own?.answered ?? 0)}`;
  }).join(', ');
}

function latencyWords(summary: EvalSummary): string {
  const l = summary.latencyMs;
  if (l === null) return 'no calls';
  return `median ${String(l.median)} ms, p90 ${String(l.p90)} ms, max ${String(l.max)} ms`;
}

function questionLines(q: QuestionEval, summary: EvalSummary, bands: Bands): string[] {
  const area = q.auroc === undefined ? 'undefined: one class' : f3(q.auroc);
  const bins = q.bins.filter((b) => b.n > 0).map((b) => binWords(b));
  const highEdge = `at ${bands.high.toFixed(2)}`;
  const lowEdge = `below ${bands.low.toFixed(2)} (no)`;
  return [
    `  ${q.questionId} (${q.kind}) — ${String(q.answered)} of ${String(q.asked)} answered, ${String(q.abstained)} abstained`,
    `    ${edgeWords(highEdge, q.high)}`,
    ...(q.low === null ? [] : [`    ${edgeWords(lowEdge, q.low)}`]),
    `    coverage ${f3(q.coverage)} · agreement ${f3(q.agreement)} · AUROC ${area}`,
    `    by case: ${kindWords(q)}`,
    `    order: ${String(q.stability.same)} of ${String(q.stability.pairs)} picked alike, mean change ${f3(q.stability.meanDelta)}`,
    `    baseline: answers ${String(q.baseline.covered)} of ${String(summary.cases)}, right on ${String(q.baseline.agrees)}`,
    `    bins: ${bins.join(' | ') || 'none'}`,
  ];
}

export function formatEval(summary: EvalSummary, bands: Bands): string[] {
  const cost = summary.costUsd === null ? 'unpriced' : `$${summary.costUsd.toFixed(6)}`;
  return [
    `decide:eval ${summary.purpose} — questions v${String(summary.questionVersion)}, ${String(summary.cases)} cases × 2 orders = ${String(summary.calls)} calls, ${String(summary.failedCalls)} failed`,
    `  latency ${latencyWords(summary)}; cost ${cost}`,
    ...summary.questions.flatMap((q) => questionLines(q, summary, bands)),
  ];
}
