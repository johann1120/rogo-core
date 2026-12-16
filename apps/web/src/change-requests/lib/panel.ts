// Panel records on the CR page (_plans/review-panels.md 5.1, 5.2).
//
// A panel: several agents (members) do one step, and a consolidator merges their outputs into
// the step's one output. Every run writes its own activity record, under the step's activity
// type: each member's (`inputData.panel = {role: 'member', key}`, its own `~m<k>` step folder)
// and the consolidator's (`inputData.panel = {role: 'consolidator', …}`, the step's own
// folder). A record with no `panel` key is a single agent's run.
//
// Every reader that picks "the record for this step" — per type, per cycle — reads the STEP
// records, never a member's: a member is not a redo of the step, and its verdict is not the
// step's. `stepRecords` is that list. While a panel's members run, and after one fails, the
// step has no consolidator record yet, so the step's state would read as the previous run's (or
// as nothing): `stepRecords` puts a stand-in there, a record built from the members' latest
// runs that carries the panel's running / waiting / failed state, until the consolidator's
// record exists.

import {
  type PanelDispositionAttestationEntry,
  type PanelDispositionFindingEntry,
  type PanelInput,
  panelDispositionEntrySchema,
  panelInputSchema,
} from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

import { contractPayloadOf, levelRecordOf, verdictPartsOf } from './delivery';
import { cycleOf } from './recordCycle';
import { deriveRecordOutcomeDetail, type RecordOutcome } from './recordOutcome';
import { recordsAtCycle, recordsOf, type StepRecordsInput } from './runTree';
import type { ActivityRecordRow } from './snapshotTypes';

type WithInput = Pick<ActivityRecordRow, 'inputData'>;

function asObject(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

/** A record's `inputData.panel`, parsed; null for a single agent's run or a shape it cannot read. */
export function panelOf(record: WithInput | null): PanelInput | null {
  const raw = record?.inputData?.['panel'];
  if (raw === undefined) return null;
  const parsed = panelInputSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * Whether a record is a panel member's run. NULL-safe: no `inputData`, no `panel` key or a
 * `panel` that names no member role is not a member — a filter on this never drops a single
 * agent's record. Reads the role alone (as the api's `isPanelMember` does), so a member row the
 * live reducer created from `cr.activity.started` is recognised before the refetch.
 */
export function isPanelMember(record: WithInput | null): boolean {
  return asObject(record?.inputData?.['panel'])?.['role'] === 'member';
}

/** The records with every panel member's run left out. */
export function withoutPanelMembers<T extends WithInput>(records: readonly T[]): T[] {
  return records.filter((r) => !isPanelMember(r));
}

// A member's key (`m1`, …); a member row whose key is missing counts as its own member.
function memberKeyOf(record: ActivityRecordRow): string {
  const key = asObject(record.inputData?.['panel'])?.['key'];
  return typeof key === 'string' && key !== '' ? key : `record:${record.id}`;
}

// ── The stand-in ────────────────────────────────────────────────────────────

// A stand-in's own mark, on its `inputData` (`panelStandIn`), and its id: the last member's
// with this suffix.
const STAND_IN_ID_SUFFIX = '~panel';

/** Whether a record is the stand-in `stepRecords` built for a panel run with no consolidator yet. */
export function isPanelStandIn(record: WithInput | null): boolean {
  return asObject(record?.inputData?.['panelStandIn']) !== null;
}

// The member records a stand-in speaks for.
function standInMemberIds(record: WithInput): string[] {
  const ids = asObject(record.inputData?.['panelStandIn'])?.['memberRecordIds'];
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
}

// One step's records within one scope and round: a phase, an activity type, a cycle.
function groupKey(record: ActivityRecordRow): string {
  return `${record.phaseId ?? ''}|${record.activityType}|${String(cycleOf(record) ?? '')}`;
}

// The group of a record in a workflow step's records (`runTree.ts`): its stored round and seat
// type when the tree placed it, else phase × type × told cycle.
function groupKeyIn(input: StepRecordsInput): (record: ActivityRecordRow) => string {
  if (!('rounds' in input) || input.source !== 'run_tree') return groupKey;
  return (record) => {
    const round = input.roundOf(record.id);
    return round === undefined
      ? groupKey(record)
      : `round:${String(round.number)}|${record.activityType}`;
  };
}

const FAILED: ReadonlySet<RecordOutcome> = new Set(['failed', 'ended', 'delivered-invalid']);

interface StandInState {
  status: string;
  // The member whose outcome the state is, for its error message.
  culprit: ActivityRecordRow | null;
}

// The stand-in's state, from each member's latest run. A failed member stops the panel (the
// consolidator never runs, review-panels Decisions), so failure outranks a member still
// running; members all delivered is the step still working — its consolidator comes next.
function standInState(members: readonly ActivityRecordRow[]): StandInState {
  const outcomes = members.map((m) => ({ m, outcome: deriveRecordOutcomeDetail(m).outcome }));
  const first = (match: (o: RecordOutcome) => boolean) =>
    outcomes.find(({ outcome }) => match(outcome))?.m ?? null;
  const failed = first((o) => FAILED.has(o));
  if (failed !== null) return { status: 'failed', culprit: failed };
  const blocked = first((o) => o === 'blocked');
  if (blocked !== null) return { status: 'blocked', culprit: blocked };
  if (first((o) => o === 'running') !== null) return { status: 'in_progress', culprit: null };
  if (first((o) => o === 'waiting') !== null) return { status: 'waiting', culprit: null };
  if (outcomes.every(({ outcome }) => outcome === 'delivered-valid')) {
    return { status: 'in_progress', culprit: null };
  }
  // A member that ended on a status nothing reads (cancelled by a redo): the run never finished.
  return { status: 'cancelled', culprit: null };
}

function standInError(culprit: ActivityRecordRow | null, status: string): string | null {
  if (culprit === null) return null;
  const key = asObject(culprit.inputData?.['panel'])?.['key'];
  const who = typeof key === 'string' ? `Panel member ${key}` : 'A panel member';
  const what = status === 'blocked' ? 'is blocked' : 'failed';
  const why = culprit.deliveryError ?? culprit.errorMessage;
  return why === null || why === '' ? `${who} ${what}.` : `${who} ${what}: ${why}`;
}

// The earliest and the latest of some ISO stamps, absent ones skipped.
function earliest(stamps: readonly (string | null)[]): string | null {
  let first: string | null = null;
  for (const stamp of stamps) {
    if (stamp !== null && (first === null || stamp < first)) first = stamp;
  }
  return first;
}

function latestStamp(stamps: readonly (string | null)[]): string | null {
  let last: string | null = null;
  for (const stamp of stamps) {
    if (stamp !== null && (last === null || stamp > last)) last = stamp;
  }
  return last;
}

// The stand-in for one panel run: members, latest per key, in the order they appear.
function buildStandIn(members: readonly ActivityRecordRow[]): ActivityRecordRow | null {
  const last = members.at(-1);
  if (last === undefined) return null;
  const { status, culprit } = standInState(members);
  const parameters = members.findLast((m) => asObject(m.inputData?.['parameters']) !== null)
    ?.inputData?.['parameters'];
  const ended = status !== 'in_progress' && status !== 'waiting';
  return {
    id: `${last.id}${STAND_IN_ID_SUFFIX}`,
    changeRequestId: last.changeRequestId,
    phaseId: last.phaseId,
    activityType: last.activityType,
    agentId: null,
    status,
    attemptNumber: 1,
    inputData: {
      ...(parameters !== undefined && { parameters }),
      panelStandIn: { memberRecordIds: members.map((m) => m.id) },
    },
    outputData: null,
    errorMessage: standInError(culprit, status),
    deliveryError: null,
    deliveredSha: null,
    startedAt: earliest(members.map((m) => m.startedAt)),
    completedAt: ended ? latestStamp(members.map((m) => m.completedAt)) : null,
  };
}

/**
 * The records every per-step pick reads: each panel member's run left out, and in place of a
 * panel run that has no consolidator record yet, one stand-in (`isPanelStandIn`).
 *
 * The rule, per phase × activity type × cycle (`cycleOf`): the members recorded AFTER the
 * group's last non-member record (array order, which is creation order) belong to a run whose
 * consolidator does not exist yet; the members recorded before it were that record's own.
 * Of those, each member key's latest run counts (a resumed panel's new runs replace the failed
 * ones), and the stand-in sits where the last of them sits. Its status:
 *   - a member failed (or its delivery ended / failed its check) → `failed`, naming it;
 *   - else a member blocked → `blocked`; else one running → `in_progress`;
 *     else one waiting → `waiting`;
 *   - every member delivered → `in_progress`: the consolidator is next;
 *   - anything else (a member cancelled) → `cancelled`, which reads as not run.
 * It carries no output, so it is never read as a verdict, and it copies the members' told
 * `parameters` (cycle, level, lenses), so per-cycle readers place it in its round.
 *
 * Given one workflow step's records in the current run (`runTree.ts`), the group is the stored
 * round (and the seat's type) instead of phase × type × cycle, so two rounds sharing a gate cycle
 * after a redo are two panel runs.
 *
 * A list with no member returns as it is (copied). Idempotent: a stand-in is no member.
 */
export function stepRecords(input: StepRecordsInput): ActivityRecordRow[] {
  const records = recordsOf(input);
  const keyOf = groupKeyIn(input);
  if (!records.some((r) => isPanelMember(r))) return [...records];
  const lastStep = new Map<string, number>();
  records.forEach((r, i) => {
    if (!isPanelMember(r)) lastStep.set(keyOf(r), i);
  });
  // Per group, the open run's members: latest per key, keyed in first-seen order.
  const open = new Map<string, Map<string, ActivityRecordRow>>();
  const seatOf = new Map<string, number>();
  records.forEach((r, i) => {
    if (!isPanelMember(r)) return;
    const group = keyOf(r);
    if (i < (lastStep.get(group) ?? -1)) return;
    const members = open.get(group) ?? new Map<string, ActivityRecordRow>();
    members.set(memberKeyOf(r), r);
    open.set(group, members);
    seatOf.set(group, i);
  });
  const out: ActivityRecordRow[] = [];
  records.forEach((r, i) => {
    if (!isPanelMember(r)) {
      out.push(r);
      return;
    }
    const group = keyOf(r);
    if (seatOf.get(group) !== i) return;
    const standIn = buildStandIn([...(open.get(group)?.values() ?? [])]);
    if (standIn !== null) out.push(standIn);
  });
  return out;
}

/**
 * The stand-in for one step's panel run at one cycle, or null when there is none — no member
 * ran, or the consolidator's record already speaks for the step. `input` is one workflow step's
 * records in the current run (`runTree.ts`: the round at that gate cycle), or one scope's.
 */
export function panelStandIn(
  input: StepRecordsInput,
  activityType: string,
  cycle: number | null,
): ActivityRecordRow | null {
  const atCycle =
    cycle === null
      ? recordsOf(input).filter((r) => cycleOf(r) === null)
      : recordsAtCycle(input, cycle);
  return (
    stepRecords(atCycle.filter((r) => r.activityType === activityType)).findLast((r) =>
      isPanelStandIn(r),
    ) ?? null
  );
}

/**
 * The latest step record of a type — `findLast` over `stepRecords`. Pass ONE workflow step's
 * records of the current run (`runTree.ts`), so the type picks a seat of that step: over a whole
 * scope it is the latest of the type in any step (the developer of every phase, the final review's
 * fixer), which is the fallback's answer only.
 */
export function latestStepRecord(
  records: StepRecordsInput,
  activityType: string,
): ActivityRecordRow | undefined {
  return stepRecords(records).findLast((r) => r.activityType === activityType);
}

// ── One panel run, for the step card (5.2) ──────────────────────────────────

export interface PanelRun {
  // The consolidator's record; null while the members run or after one failed.
  readonly consolidator: ActivityRecordRow | null;
  // Each member's run, by key (`m1`, `m2`, …).
  readonly members: readonly ActivityRecordRow[];
  // What became of the members' items (the `run` part's `panel.disposition`, its finding entries);
  // entries that do not read are left out.
  readonly disposition: readonly PanelDispositionFindingEntry[];
  // The members' disputes of a producer's obligation the consolidator confirmed, each with the
  // reason it gave (the disposition's `attestation` entries, in-session-doer-validation 7.1).
  readonly overruledDisputes: readonly PanelDispositionAttestationEntry[];
}

/** A member record's key (`m1`, …), or null for a record that is no member. */
export function panelMemberKey(record: ActivityRecordRow): string | null {
  const panel = panelOf(record);
  return panel?.role === 'member' ? panel.key : null;
}

function byKey(a: ActivityRecordRow, b: ActivityRecordRow): number {
  return (panelMemberKey(a) ?? '').localeCompare(panelMemberKey(b) ?? '', undefined, {
    numeric: true,
  });
}

function dispositionOf(record: ActivityRecordRow): {
  disposition: PanelDispositionFindingEntry[];
  overruledDisputes: PanelDispositionAttestationEntry[];
} {
  const raw = asObject(levelRecordOf(record)?.run.panel)?.['disposition'];
  const disposition: PanelDispositionFindingEntry[] = [];
  const overruledDisputes: PanelDispositionAttestationEntry[] = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    const parsed = panelDispositionEntrySchema.safeParse(entry);
    if (!parsed.success) continue;
    if (parsed.data.kind === 'attestation') overruledDisputes.push(parsed.data);
    else disposition.push(parsed.data);
  }
  return { disposition, overruledDisputes };
}

/**
 * The panel run a shown step record belongs to, or null when it is a single agent's.
 *
 * A consolidator's record: the members it names (`memberRecordIds`) — or, should none of them
 * be in the snapshot, the members of its phase and cycle recorded before it, latest per key —
 * and its disposition, the overruled disputes apart. A stand-in: the members it was built from,
 * and no consolidator. `input` is the step's records with the members in — one workflow step's
 * in the current run (`runTree.ts`), whose members are found in the shown record's round — or a
 * scope's.
 */
export function panelRunFor(
  shown: ActivityRecordRow | null,
  input: StepRecordsInput,
): PanelRun | null {
  if (shown === null) return null;
  const records = recordsOf(input);
  const keyOf = groupKeyIn(input);
  if (isPanelStandIn(shown)) {
    const ids = new Set(standInMemberIds(shown));
    return {
      consolidator: null,
      members: records.filter((r) => ids.has(r.id)).toSorted(byKey),
      disposition: [],
      overruledDisputes: [],
    };
  }
  const panel = panelOf(shown);
  if (panel?.role !== 'consolidator') return null;
  const ids = new Set(panel.memberRecordIds);
  let members = records.filter((r) => ids.has(r.id) && isPanelMember(r));
  if (members.length === 0) {
    const at = records.indexOf(shown);
    const group = keyOf(shown);
    const latest = new Map<string, ActivityRecordRow>();
    records.forEach((r, i) => {
      if ((at === -1 || i < at) && isPanelMember(r) && keyOf(r) === group) {
        latest.set(memberKeyOf(r), r);
      }
    });
    members = [...latest.values()];
  }
  return {
    consolidator: shown,
    members: members.toSorted(byKey),
    ...dispositionOf(shown),
  };
}

/** The model family a run actually ran on (`inputData.execution.family`), or null. */
export function ranOnFamily(record: ActivityRecordRow): string | null {
  const family = asObject(record.inputData?.['execution'])?.['family'];
  return typeof family === 'string' && family !== '' ? family : null;
}

/** The agent row a run ran as: the record's, else the one its execution names. */
export function ranAsAgentId(record: ActivityRecordRow): string | null {
  if (record.agentId !== null) return record.agentId;
  const id = asObject(record.inputData?.['execution'])?.['agentId'];
  return typeof id === 'string' ? id : null;
}

/** What `cr.activity.started` says of a panel run (`data.panel`), as the row stores it. */
export function panelOfStartedEvent(data: Record<string, unknown>): Record<string, unknown> | null {
  const panel = asObject(data['panel']);
  const role = panel?.['role'];
  if (panel === null || (role !== 'member' && role !== 'consolidator')) return null;
  const key = panel['key'];
  return { role, ...(typeof key === 'string' && { key }) };
}

// ── A panel step's members, findable (in-session-doer-validation 11.2) ──────

/**
 * What selecting one panel member names: the step it ran for (its activity type and phase —
 * `null` for a change-request step) and the member's own record. The page shows that record
 * read-only; the step's state, its card and the gate's counts stay the consolidator's.
 */
export interface PanelMemberSelection {
  readonly activityType: string;
  readonly phaseId: string | null;
  readonly memberRecordId: string;
}

/** The selection a member record names. */
export function panelMemberSelection(member: ActivityRecordRow): PanelMemberSelection {
  return {
    activityType: member.activityType,
    phaseId: member.phaseId,
    memberRecordId: member.id,
  };
}

/**
 * The member record a selection names, or null when it is not (or no longer) in `records` as a
 * member of that step and phase — a stale selection then reads as the step itself.
 */
export function panelMemberRecord(
  records: readonly ActivityRecordRow[],
  selection: PanelMemberSelection,
): ActivityRecordRow | null {
  return (
    records.find(
      (r) =>
        r.id === selection.memberRecordId &&
        r.activityType === selection.activityType &&
        r.phaseId === selection.phaseId &&
        isPanelMember(r),
    ) ?? null
  );
}

/**
 * The panel run behind a step's latest step record, or null when that record is a single
 * agent's (or there is none). `input` is one workflow step's records in the current run
 * (`runTree.ts`), or one scope's (the CR's, or one phase's), members in.
 * The record is the one the rail and the graph read the step's state from (`latestStepRecord`),
 * so the members listed are always that state's own: the consolidator's, or the stand-in's.
 */
export function latestPanelRun(
  activityType: string | null,
  input: StepRecordsInput,
): PanelRun | null {
  if (activityType === null) return null;
  const run = panelRunFor(latestStepRecord(input, activityType) ?? null, input);
  return run === null || run.members.length === 0 ? null : run;
}

/** The verdict a run delivered: its contract's own word, else the hoisted decision; or null. */
export function runVerdictOf(record: ActivityRecordRow): string | null {
  const payload = contractPayloadOf(record);
  const decision = verdictPartsOf(record)?.decision;
  for (const value of [payload?.['verdict'], payload?.['decision'], decision]) {
    if (typeof value === 'string' && value !== '') return value;
  }
  return null;
}

/** "2 + 1": a panel's members and its consolidator, the one consolidator counted run or not. */
export function panelShapeLabel(run: PanelRun): string {
  return `${String(run.members.length)} + 1`;
}

/**
 * Why a panel shows no consolidator: a member did not deliver (the consolidator never runs), or
 * the members are still at it. Null once the consolidator's record exists.
 */
export function consolidatorPendingNote(run: PanelRun): string | null {
  if (run.consolidator !== null) return null;
  const stopped = run.members.some((m) => {
    const outcome = deriveRecordOutcomeDetail(m).outcome;
    return FAILED.has(outcome) || outcome === 'blocked';
  });
  return stopped ? 'did not run: a member did not deliver' : 'runs once every member has delivered';
}

// ── A doer's panel (_plans/mvp-rework/09-design-panel.md, "Web") ────────────

/**
 * Whether a panel run is a doer's — the design panel's members each did the step, the
 * consolidator merged their work — rather than a review's: the side the delivery reader reads
 * off each run (`identity.side` — the record's own, its contract's declaration, else inferred
 * from a legacy record). A panel with no structured output yet reads as a review's, the view it
 * always had.
 */
export function panelIsDoer(run: PanelRun): boolean {
  const runs = run.consolidator === null ? run.members : [...run.members, run.consolidator];
  const reads = runs.flatMap((r) => {
    const read = levelRecordOf(r);
    return read === null ? [] : [read];
  });
  if (reads.some((read) => read.identity.side === 'reviewer')) return false;
  return reads.some((read) => read.shape === 'structured');
}

/** The documents a run wrote (its `delivered` part, repository paths), in the order it wrote them. */
export function runDocuments(record: ActivityRecordRow): string[] {
  const docs = levelRecordOf(record)?.delivered.documents ?? [];
  return docs.filter((d): d is string => typeof d === 'string');
}

/**
 * The consolidator record whose panel a consolidator revising alone works on, or null.
 *
 * A gate's send-back revises a design with the consolidator alone (design-panel row 11): its
 * record names no members. Its panel is the one before it — the latest earlier consolidator
 * record of the same step (phase × activity type) that names members, walking back over
 * consolidators that revised alone too. A single agent's record on the way is a run of the step
 * without a panel (a redo onto one agent): the walk stops there, and there is no panel to show.
 */
export function revisedPanelOrigin(
  shown: ActivityRecordRow,
  records: readonly ActivityRecordRow[],
): ActivityRecordRow | null {
  const panel = panelOf(shown);
  if (panel?.role !== 'consolidator' || panel.memberRecordIds.length > 0) return null;
  const at = records.indexOf(shown);
  const before = at === -1 ? records : records.slice(0, at);
  for (const r of before.toReversed()) {
    if (r.activityType !== shown.activityType || r.phaseId !== shown.phaseId) continue;
    if (isPanelMember(r) || isPanelStandIn(r)) continue;
    const earlier = panelOf(r);
    if (earlier?.role !== 'consolidator') return null;
    if (earlier.memberRecordIds.length > 0) return r;
  }
  return null;
}

/** A step card's panel: the panel run, and the record that revised its output alone, if one did. */
export interface PanelView {
  readonly run: PanelRun;
  // The shown consolidator record when it revised alone; the run is then the panel before it.
  readonly revisedBy: ActivityRecordRow | null;
}

/**
 * The panel a shown step record belongs to (`panelRunFor`) — or, for a consolidator that revised
 * alone, the panel that made the output it revised (`revisedPanelOrigin`), with the shown record
 * as `revisedBy`. Null for a single agent's record.
 */
export function panelViewFor(
  shown: ActivityRecordRow | null,
  records: readonly ActivityRecordRow[],
): PanelView | null {
  if (shown === null) return null;
  const origin = revisedPanelOrigin(shown, records);
  const originRun = origin === null ? null : panelRunFor(origin, records);
  if (originRun !== null && originRun.members.length > 0) {
    return { run: originRun, revisedBy: shown };
  }
  const run = panelRunFor(shown, records);
  return run === null ? null : { run, revisedBy: null };
}
