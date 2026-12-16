// The decision report (_plans/jev/jev-pilots-implementation.md 3.4): how a purpose's answers
// matched their labels, per answering model and version, question version, question and label
// source — never pooled across any of them, since a threshold fitted on one says nothing about
// another. Pure: `pnpm decide:report` reads the rows (`IDecisionLog.forReport`) and prints this.
//
// Left out, and counted: rows that did not answer (pending, timeout, failed) and `decide:try`'s
// sample rows. A label whose value is not one of its question's answers (a cancel at a park) is
// counted apart and measured against nothing.
//
// A point is one labelled answer: a Noul's P(yes) and whether the label said yes; a Choice's or a
// Score's top probability and whether its top option (or level) was the label. Its numbers are
// Phase 1's (`calibration.ts`): ten reliability bins, AUROC, and a threshold fitted on the older
// labels and checked on the newer, at a target precision's Wilson bound.
//
// `side: 'no'` fits a Noul's threshold for acting on its NO instead (jev-pilots-implementation
// 7.3, the ledger's "still open"): each Noul point is P(no) = 1 − P(yes) and whether the label said
// no, so the threshold printed is on P(no). Choices and Scores have no side and read as without it.

import { auroc, type Bin, type HeldOutCheck, heldOut, reliabilityBins } from './calibration.js';
import { LABEL_SOURCES } from './labels.js';
import { type Measured, measure } from './measure.js';
import type { DecisionReportRow, DecisionRow, LabelSource } from './ports/DecisionLog.port.js';
import {
  type DecisionQuestion,
  type DecisionStatistic,
  isTrySubject,
  statisticOf,
} from './types.js';

export interface ReportOptions {
  // The precision an act threshold must clear at its Wilson lower bound (Notes: 0.95).
  readonly target?: number;
  // Fewer labelled points than this, or one class only: "not enough labels" (usage-ideas: fit on
  // 10–25 labels per question).
  readonly minLabels?: number;
  // The older share fitted on (`heldOut`).
  readonly fitShare?: number;
  // Which answer of a Noul a threshold acts on: `yes` (P(yes)), or `no` (P(no)).
  readonly side?: 'yes' | 'no';
}

const DEFAULTS = { target: 0.95, minLabels: 10, fitShare: 0.7, side: 'yes' } as const;

export type ThresholdReport =
  | { readonly kind: 'not_enough_labels' }
  | { readonly kind: 'fitted'; readonly check: HeldOutCheck };

export interface SourceReport {
  readonly source: LabelSource;
  // Labels of this source on this question, and those whose value is no answer it could give.
  readonly labelled: number;
  readonly outside: number;
  // The share of labelled answers whose own pick (top option, level, or P(yes) ≥ 0.5) was the
  // label; undefined with none.
  readonly agreement: number | undefined;
  readonly bins: readonly Bin[];
  readonly auroc: number | undefined;
  readonly threshold: ThresholdReport;
}

export interface QuestionReport {
  readonly model: string;
  readonly modelVersion: string | null;
  readonly questionVersion: number;
  readonly questionId: string;
  readonly kind: DecisionQuestion['kind'];
  // A Noul read on its no side (`side: 'no'`) is `p_no`.
  readonly statistic: DecisionStatistic | 'p_no';
  // Answered rows that asked this question.
  readonly n: number;
  readonly sources: readonly SourceReport[];
}

export interface Report {
  readonly purpose: string;
  readonly answered: number;
  readonly left: { readonly pending: number; readonly timeout: number; readonly failed: number };
  readonly tries: number;
  readonly questions: readonly QuestionReport[];
  readonly target: number;
}

interface Group {
  readonly model: string;
  readonly modelVersion: string | null;
  readonly questionVersion: number;
  readonly question: DecisionQuestion;
  readonly rows: DecisionReportRow[];
}

function headerOf(q: Pick<Group, 'model' | 'modelVersion' | 'questionVersion'>): string {
  return `${q.model} · ${q.modelVersion ?? 'no version'} · questions v${String(q.questionVersion)}`;
}

function groupKey(row: DecisionRow, questionId: string): string {
  return JSON.stringify([row.model, row.modelVersion, row.questionVersion, questionId]);
}

function sourceReport(
  group: Group,
  source: LabelSource,
  options: Required<ReportOptions>,
): SourceReport {
  const measured: Measured[] = [];
  let labelled = 0;
  let outside = 0;
  for (const { row, labels } of group.rows) {
    const label = labels.find((l) => l.source === source && l.questionId === group.question.id);
    const answer = new Map(Object.entries(row.answers ?? {})).get(group.question.id);
    if (label === undefined || answer === undefined) continue;
    labelled += 1;
    const m = measure(group.question, answer, label.value, row.createdAt);
    if (m === null) outside += 1;
    else measured.push(onSide(group.question, m, options.side));
  }
  const points = measured.map((m) => m.point);
  const area = auroc(points);
  const enough = points.length >= options.minLabels && area !== undefined;
  return {
    source,
    labelled,
    outside,
    agreement:
      measured.length === 0 ? undefined : measured.filter((m) => m.agrees).length / measured.length,
    bins: reliabilityBins(points),
    auroc: area,
    threshold: enough
      ? {
          kind: 'fitted',
          check: heldOut(points, options.target, { fitShare: options.fitShare }),
        }
      : { kind: 'not_enough_labels' },
  };
}

// A Noul's point read on its no side: P(no), and whether the label said no. Agreement is the same.
function onSide(question: DecisionQuestion, m: Measured, side: 'yes' | 'no'): Measured {
  if (side === 'yes' || question.kind !== 'noul') return m;
  return { point: { p: 1 - m.point.p, yes: !m.point.yes, at: m.point.at }, agrees: m.agrees };
}

export function buildReport(
  purpose: string,
  rows: readonly DecisionReportRow[],
  options: ReportOptions = {},
): Report {
  const opts = { ...DEFAULTS, ...options };
  const left = { pending: 0, timeout: 0, failed: 0 };
  let tries = 0;
  let answered = 0;
  const groups = new Map<string, Group>();
  for (const entry of rows) {
    const { row } = entry;
    if (isTrySubject(row.subject)) {
      tries += 1;
      continue;
    }
    if (row.outcome !== 'ok' || row.answers === null || row.model === null) {
      if (row.outcome === 'pending') left.pending += 1;
      else if (row.outcome === 'timeout') left.timeout += 1;
      else left.failed += 1;
      continue;
    }
    answered += 1;
    for (const question of row.questions) {
      const key = groupKey(row, question.id);
      const group = groups.get(key) ?? {
        model: row.model,
        modelVersion: row.modelVersion,
        questionVersion: row.questionVersion,
        question,
        rows: [],
      };
      group.rows.push(entry);
      groups.set(key, group);
    }
  }
  // By model, version and question version — stable, so questions keep the order they were asked.
  const questions = [...groups.values()]
    .toSorted((a, b) => headerOf(a).localeCompare(headerOf(b)))
    .map(
      (group): QuestionReport => ({
        model: group.model,
        modelVersion: group.modelVersion,
        questionVersion: group.questionVersion,
        questionId: group.question.id,
        kind: group.question.kind,
        statistic:
          opts.side === 'no' && group.question.kind === 'noul'
            ? 'p_no'
            : statisticOf(group.question),
        n: group.rows.length,
        sources: LABEL_SOURCES.map((source) => sourceReport(group, source, opts)),
      }),
    );
  return { purpose, answered, left, tries, questions, target: opts.target };
}

const f3 = (value: number): string => value.toFixed(3);

function binLine(bins: readonly Bin[]): string {
  const filled = bins.filter((b) => b.n > 0);
  if (filled.length === 0) return 'none';
  return filled
    .map(
      (b) =>
        `[${b.lo.toFixed(1)}, ${b.hi.toFixed(1)}${b.hi === 1 ? ']' : ')'} n ${String(b.n)} p ${f3(b.meanP ?? 0)} seen ${f3(b.observed ?? 0)}`,
    )
    .join(' | ');
}

function thresholdLines(threshold: ThresholdReport, target: number): string[] {
  if (threshold.kind === 'not_enough_labels') return ['      threshold: not enough labels'];
  const { check } = threshold;
  const { fitted, validated } = check;
  if (fitted === undefined || validated === undefined) {
    return [
      `      threshold at ${f3(target)}: none on the ${String(check.older)} older labels (${String(check.newer)} newer)`,
    ];
  }
  const precision = validated.precision === undefined ? 'none reached it' : f3(validated.precision);
  return [
    `      threshold at ${f3(target)}: ${f3(fitted.threshold)}, fitted on ${String(check.older)} older — precision ${f3(fitted.precision)}, Wilson ${f3(fitted.wilsonLower)}, coverage ${f3(fitted.coverage)}`,
    `      checked on ${String(check.newer)} newer — precision ${precision}, coverage ${f3(validated.coverage)} (${String(validated.correct)} of ${String(validated.covered)})`,
  ];
}

function sourceLines(source: SourceReport, target: number): string[] {
  const head = `    ${source.source}: ${String(source.labelled)} labelled`;
  if (source.labelled === 0) return [`${head} — not enough labels`];
  const outside = source.outside === 0 ? '' : `, ${String(source.outside)} outside the answers`;
  const agreement = source.agreement === undefined ? '-' : f3(source.agreement);
  const area = source.auroc === undefined ? 'undefined: one class' : f3(source.auroc);
  return [
    `${head}${outside} · agreement ${agreement} · AUROC ${area}`,
    `      bins: ${binLine(source.bins)}`,
    ...thresholdLines(source.threshold, target),
  ];
}

export function formatReport(report: Report): string[] {
  const { left } = report;
  const lines = [
    `decide:report ${report.purpose} — ${String(report.answered)} answered; left out: ${String(left.pending)} pending, ${String(left.timeout)} timeout, ${String(left.failed)} failed, ${String(report.tries)} decide:try`,
  ];
  if (report.questions.length === 0) return [...lines, '  no answered rows'];
  let header = '';
  for (const q of report.questions) {
    const next = headerOf(q);
    if (next !== header) {
      lines.push(next);
      header = next;
    }
    lines.push(`  ${q.questionId} (${q.kind}, ${q.statistic}) — n ${String(q.n)}`);
    for (const source of q.sources) lines.push(...sourceLines(source, report.target));
  }
  return lines;
}
