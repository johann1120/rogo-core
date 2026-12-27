// The step a Summary shows, read through the run tree (`lib/runTree.ts`, the one web reader of
// run · step · round): one workflow step in the run shown (the run that shipped, else the current
// run), its rounds, its records of the activity type shown, its open ticket and its state. And
// the small readers over a record's loosely typed output every summary file shares.

import type { ObligationLedger } from '@rogo/api-schemas';
import { activityLabel, activityLabels } from '@/change-requests/lib/activityLabel';
import {
  deliveredFileChangesOf,
  doerPartsOf,
  levelRecordOf,
  verdictPartsOf,
} from '@/change-requests/lib/delivery';
import { stepRecords } from '@/change-requests/lib/panel';
import { runTreeReader, type StepRoundRecords } from '@/change-requests/lib/runTree';
import type {
  ActivityRecordRow,
  CrSnapshot,
  InteractiveTicketRow,
  WorkflowStepRow,
} from '@/change-requests/lib/snapshotTypes';
import {
  deriveStepState,
  type StepState,
  type StepStateKind,
} from '@/change-requests/lib/stepState';
import { whatItFixed } from '../review/whatItFixed';

export type Moment = 'before' | 'during' | 'after';

export interface StepView {
  readonly step: WorkflowStepRow;
  // The activity type shown — the step's own, or one seat of a gate (its producer, a check, the
  // reviewer).
  readonly activityType: string;
  readonly phaseId: string | null;
  readonly phaseNumber: number | null;
  readonly label: string;
  // The run read: the one named, else the run shown (`shownRun()`); null where the snapshot has no
  // run tree to read.
  readonly runId: string | null;
  // The step's rounds in the run shown, every seat in, oldest first.
  readonly rounds: readonly StepRoundRecords[];
  // The step's records of the activity type shown, oldest first, a panel's members folded into
  // their stand-in — the step's own runs.
  readonly records: readonly ActivityRecordRow[];
  // The same, panel members in.
  readonly runs: readonly ActivityRecordRow[];
  // Only on the current run: an earlier run's step waits on no one.
  readonly ticket: InteractiveTicketRow | null;
  readonly state: StepState;
}

const MOMENT: ReadonlyMap<StepStateKind, Moment> = new Map<StepStateKind, Moment>([
  ['pending', 'before'],
  ['queued', 'before'],
  ['running', 'during'],
  ['waiting', 'during'],
  ['stepped_in', 'during'],
  ['done', 'after'],
  ['failed', 'after'],
  ['blocked', 'after'],
  ['ended', 'after'],
  ['delivered-invalid', 'after'],
]);

export function momentOf(state: StepState): Moment {
  return MOMENT.get(state.kind) ?? 'after';
}

/** The step shown: a workflow step of a scope (`phaseId` null: the change request's), one type. */
export interface ShownStep {
  readonly step: WorkflowStepRow;
  readonly activityType: string;
  readonly phaseId: string | null;
  // The run to read the step in: an earlier run the overview opened (read-only). Null or absent:
  // the run shown (`shownRun()`).
  readonly runId?: string | null | undefined;
}

/** One workflow step in a run — the one named, else the run shown — read through the run tree. */
export function stepViewOf(snapshot: CrSnapshot, shown: ShownStep): StepView {
  const reader = runTreeReader(snapshot);
  const runId = shown.runId ?? reader.shownRun()?.run.id ?? null;
  const step = reader.step(shown.step, shown.phaseId, runId);
  const ofType = (r: ActivityRecordRow): boolean => r.activityType === shown.activityType;
  const records = stepRecords(step).filter((r) => ofType(r));
  // An earlier run's step waits on no one; without a tree the current scope is the one shown.
  const current = runId === null || runId === (snapshot.currentRunId ?? null);
  const ticket = current
    ? (snapshot.openTickets.find(
        (t) => t.activityType === shown.activityType && (t.phaseId ?? null) === shown.phaseId,
      ) ?? null)
    : null;
  const phaseNumber =
    shown.phaseId === null
      ? null
      : (snapshot.phases.find((p) => p.phase.id === shown.phaseId)?.phase.phaseNumber ?? null);
  return {
    step: shown.step,
    activityType: shown.activityType,
    phaseId: shown.phaseId,
    phaseNumber,
    label: activityLabel(activityLabels(snapshot), shown.activityType),
    runId,
    rounds: step.rounds,
    records,
    runs: step.records.filter((r) => ofType(r)),
    ticket,
    state: deriveStepState(records.at(-1) ?? null, ticket !== null),
  };
}

// ── small readers over a record's loosely typed output ────────────────────────────────────

export type Json = Record<string, unknown>;

export function out(record: ActivityRecordRow | null | undefined): Json {
  return (record?.outputData as Json | null | undefined) ?? {};
}

// The stored payload, else a legacy reviewer record's `structuredVerdict` copy — through the
// delivery reader (`lib/delivery.ts`); `{}` for neither.
export function payload(record: ActivityRecordRow | null | undefined): Json {
  const reads = levelRecordOf(record)?.read.payloads;
  return ((reads?.stored ?? reads?.verdictOnly) as Json | null | undefined) ?? {};
}

// A level record's parts, through the delivery reader: the verdict's decision, the envelope's
// summary and shape, the designer's rendered documents, the doer's ledger, the developer's files.
export function decisionOf(record: ActivityRecordRow | null | undefined): string | null {
  return verdictPartsOf(record)?.decision ?? null;
}

export function summaryOf(record: ActivityRecordRow | null | undefined): string | null {
  return levelRecordOf(record)?.summary ?? null;
}

export function shapeOf(record: ActivityRecordRow | null | undefined): string | null {
  return levelRecordOf(record)?.shape ?? null;
}

export function renderedDocumentsOf(record: ActivityRecordRow | null | undefined): Json {
  const rendered = levelRecordOf(record)?.delivered['renderedDocuments'];
  return typeof rendered === 'object' && rendered !== null ? (rendered as Json) : {};
}

// The doer's obligation ledger as the reader parsed it (`obligations.ledger`): typed, so a reader
// of its own fields (`obligations`) reads the ledger's, not a record part by key.
export function ledgerOf(
  record: ActivityRecordRow | null | undefined,
): ObligationLedger | undefined {
  return doerPartsOf(record)?.obligations.ledger ?? undefined;
}

export function fileChangesOf(record: ActivityRecordRow | null | undefined): unknown {
  return deliveredFileChangesOf(record);
}

// What a review that sent its work back said must change: its contract's own asks served on the
// record (`reviewAsks`, the same the producer was given) that weigh a blocker or a major — one line
// each, its first fact. Empty for an approval and for a record that is no structured review.
export function mustChange(record: ActivityRecordRow | null | undefined): string[] {
  return (record?.reviewAsks ?? [])
    .filter((a) => a.rank === 'blocker' || a.rank === 'major')
    .map((a) => a.facts[0] ?? a.at ?? '')
    .filter((line) => line !== '');
}

export function arr<T = Json>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

export function str(v: unknown): string | null {
  if (typeof v === 'string') return v.trim() === '' ? null : v;
  if (Array.isArray(v) && v.every((x) => typeof x === 'string')) {
    return v.length === 0 ? null : v.join(' ');
  }
  return null;
}

// The first sentence of a long text — a summary line, never a paragraph.
export function firstSentence(text: string | null): string | null {
  if (text === null) return null;
  const m = /^(.+?[.!?])(\s|$)/s.exec(text.trim());
  return (m?.[1] ?? text).trim();
}

/** A step shown and the record it shows: what every summary of a step reads from. */
export interface StepContext {
  readonly snapshot: CrSnapshot;
  readonly step: StepView;
  // The record the card shows (the step's latest); null before the step ran.
  readonly record: ActivityRecordRow | null;
}

export const CHECKS_FIRST = 'Checks first that these were fixed';

export function reviewBefore(ctx: StepContext): ActivityRecordRow | null {
  const { records } = ctx.step;
  return records.at(-2) ?? (ctx.record === null ? records.at(-1) : null) ?? null;
}

export function fixesToCheck(ctx: StepContext): readonly string[] {
  return whatItFixed(reviewBefore(ctx), ctx.snapshot);
}

// The step upstream of this one, by activity type, as of the record shown — what that round read,
// not what a later round of the upstream step made: the newest record of that type in the run
// shown created before it (before the step ran: the newest), in the step's scope (its phase)
// else the change request's; `cr` reads the change request's only. Panel members are never one.
export function upstream(
  ctx: StepContext,
  activityType: string,
  scope: 'step' | 'cr' = 'step',
): ActivityRecordRow | null {
  const reader = runTreeReader(ctx.snapshot);
  const before = ctx.record === null ? undefined : { recordId: ctx.record.id };
  const at = (phaseId: string | null) =>
    reader.upstreamOf(activityType, { phaseId, before, runId: ctx.step.runId });
  const phaseId = scope === 'cr' ? null : ctx.step.phaseId;
  return at(phaseId) ?? (phaseId === null ? undefined : at(null)) ?? null;
}
