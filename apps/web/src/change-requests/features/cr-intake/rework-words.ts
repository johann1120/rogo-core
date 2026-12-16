// Reworking an Epic's plan, as the screens show it (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 9b), pure: the reason the Dispatcher's judgement fills in, the dialog's words, and the rework
// proposal read against the Epic's change requests and its plan as it stands — each draft kept,
// restated or dropped by name, the new ones, what each started one is told, the decisions and
// contracts that change, the two versions' waves, and approve's words before and after. The
// components render these; the rules live here, tested alone.

import type {
  ChangeRequestSummary,
  CreatedChangeRequestView,
  DispatchReport,
  ProposalDraft,
  WorkItemChangeRequestsView,
} from '@rogo/api-schemas';
import { listOf } from '@rogo/api-schemas/primitives';

import { crNumber, spansRepositories } from '@/change-requests/components/ChangeRequestRef';

export type DraftEntry = NonNullable<ProposalDraft['changeRequests']>[number];

// ── Words ───────────────────────────────────────────────────────────────────

const NUMBER_WORDS = [
  'no',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
];

// "five", up to ten; digits past it.
export function countWord(n: number): string {
  return NUMBER_WORDS.at(n) ?? String(n);
}

// "28 Sep", in the viewer's words for a date.
export function dayMonth(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

// ── The dialog ──────────────────────────────────────────────────────────────

export interface JudgedReason {
  // The reason, as the judgement said it: why, then what to take into account.
  readonly reason: string;
  // The change request the finding is on: "CR-7".
  readonly changeRequest: string;
}

// The Dispatcher's judgement a `from=` names, found among its findings: the reason a rework it
// suggests starts with. Null when the report no longer holds it.
export function reasonFromJudgement(
  report: DispatchReport,
  judgementId: string,
): JudgedReason | null {
  const judged = [
    ...report.outOfDate.flatMap((finding) =>
      finding.kind === 'landed' ? [{ ...finding.judgement, cr: finding.changeRequest }] : [],
    ),
    ...report.next.flatMap((item) =>
      item.kind === 'ready_out_of_date' ? [{ ...item.judgement, cr: item.changeRequest }] : [],
    ),
  ].find((judgement) => judgement.id === judgementId);
  if (judged === undefined) return null;
  const reason = [judged.reason, judged.note]
    .filter((line): line is string => line !== null && line.trim() !== '')
    .join('\n\n');
  return reason === '' ? null : { reason, changeRequest: judged.cr.displayNumber };
}

// What the rework does, under its reason: "An intake reads plan v1, the five change requests of
// E-3 and what landed since, and proposes plan v2. …"
export function reworkDialogHint(
  workItemRef: string,
  view: WorkItemChangeRequestsView | null,
): string {
  const version = view?.plan?.version ?? null;
  const n = view?.changeRequests.length ?? 0;
  const plan = version === null ? 'the plan' : `plan v${String(version)}`;
  const next = version === null ? 'its next version' : `plan v${String(version + 1)}`;
  let crs = `the change requests of ${workItemRef}`;
  if (n === 1) crs = `the change request of ${workItemRef}`;
  else if (n > 1) crs = `the ${countWord(n)} change requests of ${workItemRef}`;
  return `An intake reads ${plan}, ${crs} and what landed since, and proposes ${next}. It keeps, restates or drops each draft; a started change request is only told what changes for it.`;
}

// ── The proposal, read against the Epic ─────────────────────────────────────

// One of the Epic's change requests, named.
export interface ReworkRef {
  readonly id: string;
  // "CR-7", with its repository where the Epic's span several; "a change request" unread.
  readonly label: string;
  readonly title: string;
  readonly repositoryName: string;
  readonly summary: ChangeRequestSummary | null;
}

export type DraftAction = 'keep' | 'restate' | 'drop';

export interface ReworkDraft {
  readonly ref: ReworkRef;
  // Null: the proposal does not name it yet (a draft version; the gate refuses a submission).
  readonly action: DraftAction | null;
  // Why it is dropped.
  readonly why: string | null;
  // Its entry in the proposal: the new brief of a restated one.
  readonly entry: DraftEntry | null;
  // Its brief as it stands, from the intake that wrote it; null when none of this Epic's did.
  readonly before: DraftEntry | null;
}

export interface ReworkNew {
  readonly entry: DraftEntry;
  // "C4" until approved, then its number.
  readonly label: string;
  readonly changeRequestId: string | null;
  // What it comes after, named.
  readonly after: readonly string[];
}

export interface ReworkStarted {
  readonly ref: ReworkRef;
  // What changes for it; null: nothing, it is untouched.
  readonly affected: string | null;
}

export type PlanChange = 'added' | 'changed' | 'kept' | 'removed';

// A decision or a contract of the plan, and what the rework does to it.
export interface PlanRow {
  readonly key: string;
  readonly text: string;
  // Its text in the version it replaces, when that differs.
  readonly was: string | null;
  // Null when there is no version to compare with.
  readonly change: PlanChange | null;
}

export type WaveBadge = 'restated' | 'new' | 'affected' | 'dropped';

export interface WaveRow {
  readonly key: string;
  readonly label: string;
  readonly title: string;
  // "after CR-5", "failed", "told".
  readonly note: string | null;
  readonly badge: WaveBadge | null;
  // Failed, cancelled or dropped: struck through.
  readonly gone: boolean;
}

export interface ReworkCounts {
  readonly created: number;
  readonly restated: number;
  readonly kept: number;
  readonly dropped: number;
  readonly told: number;
}

export interface ReworkModel {
  readonly drafts: readonly ReworkDraft[];
  readonly created: readonly ReworkNew[];
  readonly started: readonly ReworkStarted[];
  readonly counts: ReworkCounts;
  // Decisions, then contracts.
  readonly plan: readonly PlanRow[];
  // The version it replaces, as the Epic holds it; null once approved (the Epic's latest is
  // this rework's own then) or unread.
  readonly base: {
    readonly version: number;
    readonly createdAt: string;
    // Who wrote it: an intake (its id), or a person by hand.
    readonly source: { readonly feature: string; readonly id: string | null };
    readonly waves: readonly (readonly WaveRow[])[];
  } | null;
  // The version it writes: its number once known, its waves, and the drafts it drops.
  readonly next: {
    readonly version: number | null;
    readonly recorded: boolean;
    readonly waves: readonly (readonly WaveRow[])[];
    readonly dropped: readonly WaveRow[];
  };
}

export interface ReworkInput {
  readonly proposal: ProposalDraft;
  // The Epic's change requests and its plan as it stands; null when unread.
  readonly epic: WorkItemChangeRequestsView | null;
  readonly intakeId: string;
  // What approving created or restated, by key (the intake's record).
  readonly recorded: readonly CreatedChangeRequestView[];
  // Each change request's brief as it stands, by id: the entry that wrote it.
  readonly before: ReadonlyMap<string, DraftEntry>;
}

const CLOSED = new Set(['completed', 'failed', 'cancelled']);
const GONE = new Set(['failed', 'cancelled']);

// A stored plan keeps what intake wrote, unchecked: read its decisions and contracts defensively.
function records(
  plan: Record<string, unknown> | undefined,
  field: string,
): Record<string, unknown>[] {
  const list = plan === undefined ? undefined : new Map(Object.entries(plan)).get(field);
  return Array.isArray(list)
    ? list.filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null)
    : [];
}

function text(row: Record<string, unknown>, field: string): string {
  const value = new Map(Object.entries(row)).get(field);
  return typeof value === 'string' ? value : '';
}

function decisionText(row: Record<string, unknown>): string {
  const decision = text(row, 'decision');
  const chosen = text(row, 'chosen');
  return decision === '' ? chosen : `${decision}: ${chosen}`;
}

function planRows(
  now: readonly Record<string, unknown>[],
  was: readonly Record<string, unknown>[] | null,
  words: (row: Record<string, unknown>) => string,
): PlanRow[] {
  const rows: PlanRow[] = now.map((row) => {
    const key = text(row, 'key');
    const nowText = words(row);
    if (was === null) return { key, text: nowText, was: null, change: null };
    const old = was.find((other) => text(other, 'key') === key);
    if (old === undefined) return { key, text: nowText, was: null, change: 'added' };
    const oldText = words(old);
    return oldText === nowText
      ? { key, text: nowText, was: null, change: 'kept' }
      : { key, text: nowText, was: oldText, change: 'changed' };
  });
  const keys = new Set(rows.map((row) => row.key));
  for (const old of was ?? []) {
    const key = text(old, 'key');
    if (!keys.has(key)) rows.push({ key, text: words(old), was: null, change: 'removed' });
  }
  return rows;
}

// The proposal and the Epic, read together once: each change request named, each key resolved.
interface Reader {
  readonly input: ReworkInput;
  readonly entries: readonly DraftEntry[];
  readonly byId: ReadonlyMap<string, WorkItemChangeRequestsView['changeRequests'][number]>;
  readonly carried: ReadonlyMap<string, DraftEntry>;
  readonly drops: ReadonlyMap<string, string>;
  readonly affected: ReadonlyMap<string, string>;
  readonly createdId: ReadonlyMap<string, string>;
  readonly ref: (id: string, title?: string) => ReworkRef;
}

function readerOf(input: ReworkInput): Reader {
  const { proposal, epic, recorded } = input;
  const links = epic?.changeRequests ?? [];
  const byId = new Map(links.map((link) => [link.summary.id, link]));
  const multi = spansRepositories(links.map((link) => link.summary));
  const entries = proposal.changeRequests ?? [];
  return {
    input,
    entries,
    byId,
    carried: new Map(
      entries.flatMap((entry) =>
        entry.existing === undefined ? [] : [[entry.existing.changeRequestId, entry] as const],
      ),
    ),
    drops: new Map((proposal.rework?.drop ?? []).map((d) => [d.changeRequestId, d.why])),
    affected: new Map((proposal.rework?.affected ?? []).map((a) => [a.changeRequestId, a.what])),
    createdId: new Map(
      recorded.flatMap((row) =>
        row.changeRequestId === null ? [] : [[row.key, row.changeRequestId] as const],
      ),
    ),
    ref: (id, title) => {
      const summary = byId.get(id)?.summary ?? null;
      return {
        id,
        label: summary === null ? 'A change request' : crNumber(summary, multi),
        title: title ?? summary?.title ?? '',
        repositoryName: summary?.repositoryName ?? '',
        summary,
      };
    },
  };
}

// A proposal key, named: an existing CR's number, a new one's number once created, else its key.
function keyLabel(reader: Reader, key: string): string {
  const entry = reader.entries.find((e) => e.key === key);
  if (entry?.existing !== undefined) return reader.ref(entry.existing.changeRequestId).label;
  const id = reader.createdId.get(key);
  return id === undefined || !reader.byId.has(id) ? key : reader.ref(id).label;
}

function afterWords(labels: readonly string[]): string | null {
  return labels.length === 0 ? null : `after ${labels.join(', ')}`;
}

// Every draft, in the Epic's order, then any the proposal names that the Epic's read lacks; and
// every started one still running.
function sortIds(reader: Reader): { drafts: string[]; started: string[] } {
  const { byId, drops, carried, affected } = reader;
  // What this rework created is its own: new, not a draft or a started one of the Epic's.
  const own = new Set(
    reader.entries.flatMap((entry) => {
      const id = entry.existing === undefined ? reader.createdId.get(entry.key) : undefined;
      return id === undefined ? [] : [id];
    }),
  );
  const drafts: string[] = [];
  const started: string[] = [];
  for (const { summary } of byId.values()) {
    if (own.has(summary.id)) continue;
    const named = drops.has(summary.id) || carried.get(summary.id)?.existing?.action === 'restate';
    if (named || summary.status === 'draft') drafts.push(summary.id);
    else if (!CLOSED.has(summary.status)) started.push(summary.id);
  }
  for (const id of [...drops.keys(), ...carried.keys()]) {
    if (!byId.has(id) && !drafts.includes(id)) drafts.push(id);
  }
  for (const id of affected.keys()) {
    if (!byId.has(id) && !started.includes(id)) started.push(id);
  }
  return { drafts, started };
}

function draftOf(reader: Reader, id: string): ReworkDraft {
  const entry = reader.carried.get(id) ?? null;
  const before = reader.input.before.get(id) ?? null;
  const why = reader.drops.get(id);
  if (why !== undefined) return { ref: reader.ref(id), action: 'drop', why, entry: null, before };
  const action = entry?.existing?.action ?? null;
  const title = action === 'restate' ? entry?.title : undefined;
  return { ref: reader.ref(id, title), action, why: null, entry, before };
}

function createdOf(reader: Reader): ReworkNew[] {
  return reader.entries
    .filter((entry) => entry.existing === undefined)
    .map((entry) => ({
      entry,
      label: keyLabel(reader, entry.key),
      changeRequestId: reader.createdId.get(entry.key) ?? null,
      after: (entry.after ?? []).map((key) => keyLabel(reader, key)),
    }));
}

type StoredPlanVersion = NonNullable<WorkItemChangeRequestsView['plan']>;

// Decisions, then contracts, against the version replaced when there is one.
function planOf(reader: Reader, base: StoredPlanVersion | null): PlanRow[] {
  const next = reader.input.proposal.epicPlan as Record<string, unknown> | undefined;
  const was = base === null ? undefined : (base.plan as Record<string, unknown>);
  const against = (field: string) => (base === null ? null : records(was, field));
  return [
    ...planRows(records(next, 'designDecisions'), against('designDecisions'), decisionText),
    ...planRows(records(next, 'contracts'), against('contracts'), (row) => text(row, 'what')),
  ];
}

function baseWavesOf(reader: Reader, base: StoredPlanVersion): WaveRow[][] {
  const own = (ids: readonly string[]): string[] =>
    ids.flatMap((id) => (reader.byId.has(id) ? [reader.ref(id).label] : []));
  return base.plan.waves.map((wave) =>
    wave.changeRequests.map((id): WaveRow => {
      const r = reader.ref(id);
      const status = r.summary?.status ?? null;
      const gone = status !== null && GONE.has(status);
      return {
        key: id,
        label: r.label,
        title: r.title,
        note: gone ? status : afterWords(own(reader.byId.get(id)?.after ?? [])),
        badge: null,
        gone,
      };
    }),
  );
}

function nextRow(reader: Reader, key: string): WaveRow {
  const entry = reader.entries.find((e) => e.key === key);
  const after = afterWords((entry?.after ?? []).map((k) => keyLabel(reader, k)));
  if (entry?.existing === undefined) {
    const title = entry?.title ?? key;
    return { key, label: keyLabel(reader, key), title, note: after, badge: 'new', gone: false };
  }
  const { changeRequestId: id, action } = entry.existing;
  const told = reader.affected.has(id);
  let badge: WaveBadge | null = null;
  if (action === 'restate') badge = 'restated';
  else if (told) badge = 'affected';
  const r = reader.ref(id);
  const title = entry.title ?? r.title;
  return { key, label: r.label, title, note: told ? 'told' : after, badge, gone: false };
}

export function reworkModel(input: ReworkInput): ReworkModel {
  const reader = readerOf(input);
  const ids = sortIds(reader);
  const drafts = ids.drafts.map((id) => draftOf(reader, id));
  const created = createdOf(reader);
  const started: ReworkStarted[] = ids.started.map((id) => ({
    ref: reader.ref(id),
    affected: reader.affected.get(id) ?? null,
  }));

  // The version it replaces: the Epic's latest, unless this rework wrote it.
  const latest = input.epic?.plan ?? null;
  const recordedHere = latest !== null && latest.source.id === input.intakeId;
  const base = recordedHere ? null : latest;
  let nextVersion: number | null = null;
  if (recordedHere) nextVersion = latest.version;
  else if (base !== null) nextVersion = base.version + 1;

  const dropped = drafts
    .filter((draft) => draft.action === 'drop')
    .map(
      (draft): WaveRow => ({
        key: draft.ref.id,
        label: draft.ref.label,
        title: draft.ref.title,
        note: null,
        badge: 'dropped',
        gone: true,
      }),
    );
  const count = (action: DraftAction) => drafts.filter((d) => d.action === action).length;

  return {
    drafts,
    created,
    started,
    counts: {
      created: created.length,
      restated: count('restate'),
      kept: count('keep'),
      dropped: count('drop'),
      told: started.filter((s) => s.affected !== null).length,
    },
    plan: planOf(reader, base),
    base:
      base === null
        ? null
        : {
            version: base.version,
            createdAt: base.createdAt,
            source: base.source,
            waves: baseWavesOf(reader, base),
          },
    next: {
      version: nextVersion,
      recorded: recordedHere,
      waves: (input.proposal.epicPlan?.waves ?? []).map((wave) =>
        wave.changeRequests.map((key) => nextRow(reader, key)),
      ),
      dropped,
    },
  };
}

// "2 new, 1 restated, 1 kept, 1 dropped, 1 started told": what the proposal does, the parts it does.
export function countsWords(counts: ReworkCounts): string {
  const parts = [
    counts.created > 0 ? `${String(counts.created)} new` : null,
    counts.restated > 0 ? `${String(counts.restated)} restated` : null,
    counts.kept > 0 ? `${String(counts.kept)} kept` : null,
    counts.dropped > 0 ? `${String(counts.dropped)} dropped` : null,
    counts.told > 0 ? `${String(counts.told)} started told` : null,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? 'no change request changes' : parts.join(', ');
}

function planName(version: number | null): string {
  return version === null ? 'the new plan' : `plan v${String(version)}`;
}

// ── Approve ─────────────────────────────────────────────────────────────────

export interface ReworkApproveWords {
  readonly label: string;
  // What approving does, in one sentence, and that it starts nothing (plan step 1.8).
  readonly accepts: string;
}

export function reworkApproveWords(model: ReworkModel): ReworkApproveWords {
  const name = planName(model.next.version);
  const labels = (action: DraftAction) =>
    model.drafts.filter((d) => d.action === action).map((d) => d.ref.label);
  const restated = labels('restate');
  const dropped = labels('drop');
  const told = model.started.filter((s) => s.affected !== null).map((s) => s.ref.label);
  const n = model.created.length;
  const parts = [
    `records ${name}`,
    ...(restated.length > 0 ? [`restates ${listOf(restated)}`] : []),
    ...(dropped.length > 0 ? [`cancels ${listOf(dropped)} with the reason`] : []),
    ...(n === 1 ? ['creates 1 new change request with what it comes after'] : []),
    ...(n > 1 ? [`creates ${String(n)} new change requests with what they come after`] : []),
    ...(told.length > 0 ? [`tells ${listOf(told)} what changes`] : []),
  ];
  return {
    label: `Approve ${name}`,
    accepts: `Approving ${listOf(parts, 'and', { serialComma: true })}. It starts nothing: the Dispatcher starts each change request when its turn comes, or you do.`,
  };
}

// After approval, in plain words: what was recorded, restated, cancelled, created and told, and
// who starts them. Approving an Epic's plan starts none (_plans/functional-areas/
// functional-area-hierarchy.md, 1.8); `startedIds` are the ones an approval from before that
// started, said as they were.
export function reworkOutcomeWords(model: ReworkModel, startedIds: ReadonlySet<string>): string {
  const version = model.next.version;
  const name = version === null ? 'The new plan' : `Plan v${String(version)}`;
  const labels = (action: DraftAction) =>
    model.drafts.filter((d) => d.action === action).map((d) => d.ref.label);
  const restated = labels('restate');
  const dropped = labels('drop');
  const created = model.created.map((c) => c.label);
  const done = [
    ...(restated.length > 0 ? [`${listOf(restated)} restated`] : []),
    ...(dropped.length > 0 ? [`${listOf(dropped)} cancelled with the reason`] : []),
    ...(created.length > 0 ? [`${listOf(created)} created`] : []),
  ];
  const sentences = [
    done.length === 0 ? `${name} recorded.` : `${name} recorded: ${done.join(', ')}.`,
  ];
  const told = model.started.filter((s) => s.affected !== null).map((s) => s.ref.label);
  if (told.length > 0) {
    const against = version === null ? 'the new plan' : `v${String(version)}`;
    sentences.push(`The Dispatcher shows ${listOf(told)} out of date against ${against}.`);
  }
  const startable = [
    ...model.drafts
      .filter((d) => d.action === 'restate')
      .map((d) => ({ id: d.ref.id, label: d.ref.label })),
    ...model.created.flatMap((c) =>
      c.changeRequestId === null ? [] : [{ id: c.changeRequestId, label: c.label }],
    ),
  ];
  const started = startable.filter((s) => startedIds.has(s.id)).map((s) => s.label);
  if (started.length > 0) {
    const rest = startable.length > started.length ? '; the others wait their turn' : '';
    sentences.push(`${listOf(started)} started${rest}.`);
  } else if (startable.length > 0) {
    sentences.push(
      'Nothing started: the Dispatcher starts each when its turn comes, or you can start one yourself.',
    );
  }
  return sentences.join(' ');
}
