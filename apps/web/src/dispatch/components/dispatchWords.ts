// The Dispatcher's facts in words (_plans/initiatives-and-epics/detailed-design-stage4.md, 7c:
// "the web turns facts into words"; the prototype's `outOfDate`, `nextItems`, `findingMarks` and
// `dispatcherSection`). Pure, no React. The api sends ids; a caller that knows names (the
// Dashboard reads them from the in-flight view and the code maps) passes them in `lookups`, and a
// caller that does not gets the ids.

import type {
  Acted,
  DispatchJudgement,
  DispatchPermission,
  DispatchProposal,
  DispatchReport,
  DispatchWorkRef,
  NextItem,
  OutOfDate,
  Overlap,
  OverlapStrength,
} from '@rogo/api-schemas';
import { parseViaActorId, viaActorWords } from '@rogo/api-schemas';
import { countOf, formatDuration, listOf } from '@rogo/api-schemas/primitives';

/** How a piece of work touches a functional area, when the caller knows it. */
export type DispatchTouch =
  | { readonly how: 'changed'; readonly files: number; readonly undeclared: boolean }
  | { readonly how: 'declared' }
  | { readonly how: 'designed' }
  | { readonly how: 'targets' };

/** What the words need beyond the report: names. Only the first two are required. */
export interface DispatchLookups {
  /** A functional area's name in its repository's code map; its id when unknown. */
  readonly functionalAreaName: (repositoryId: string, functionalAreaId: string) => string;
  /** A repository's name; null when unknown. */
  readonly repositoryName: (repositoryId: string) => string | null;
  /** A functional area with the ones above it ("Payments › Capture"); its name when absent. */
  readonly functionalAreaPath?: (repositoryId: string, functionalAreaId: string) => string;
  /** A work item's number ("E-3"); null when unknown. */
  readonly workItemNumber?: (workItemId: string) => string | null;
  /** What a queued change request still waits on, by number ("CR-5"). */
  readonly waitsOn?: (changeRequestId: string) => readonly string[];
  /** A change request's number ("CR-5"); null when unknown. */
  readonly changeRequestNumber?: (changeRequestId: string) => string | null;
  /** How a piece of work touches a functional area; null when unknown. */
  readonly touchOf?: (
    ref: DispatchWorkRef,
    repositoryId: string,
    functionalAreaId: string,
  ) => DispatchTouch | null;
}

/** The words with nothing but the report: ids for names. */
export const BARE_LOOKUPS: DispatchLookups = {
  functionalAreaName: (_repositoryId, functionalAreaId) => functionalAreaId,
  repositoryName: () => null,
};

// ── small words ─────────────────────────────────────────────────────────────

/** How long since `iso`, as the column says ages: "just now", "14 min", "2 h 5 min", "3 days". */
export function ageWords(iso: string, nowMs: number): string {
  const then = Date.parse(iso);
  const ms = Number.isNaN(then) ? 0 : Math.max(0, nowMs - then);
  return formatDuration(ms, { style: 'age' });
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function unique(items: readonly string[]): string[] {
  return [...new Set(items)];
}

/** A piece of work's number: "CR-5", "E-3". */
export function refNumber(ref: DispatchWorkRef): string {
  return ref.displayNumber;
}

function areaPath(lookups: DispatchLookups, repositoryId: string, id: string): string {
  return (
    lookups.functionalAreaPath?.(repositoryId, id) ?? lookups.functionalAreaName(repositoryId, id)
  );
}

// ── out of date ─────────────────────────────────────────────────────────────

type Landed = Extract<OutOfDate, { kind: 'landed' }>;
type LandedCommit = Landed['landed'][number];

// "Since its base" once started; "Since it was written" for a draft (its brief, or its creation).
function sincePrefix(finding: Landed): string {
  return finding.basis.kind === 'base' ? 'Since its base' : 'Since it was written';
}

// "in Payments", "in Payments and Ledger"; empty when the commit names none.
function inAreas(lookups: DispatchLookups, commits: readonly LandedCommit[]): string {
  const names = unique(
    commits.flatMap((commit) =>
      commit.functionalAreas.map((area) =>
        lookups.functionalAreaName(commit.repositoryId, area.functionalAreaId),
      ),
    ),
  );
  return names.length === 0 ? '' : ` in ${listOf(names)}`;
}

function filesOf(commits: readonly LandedCommit[]): number {
  return commits.reduce(
    (sum, commit) => sum + commit.functionalAreas.reduce((n, area) => n + area.files, 0),
    0,
  );
}

// The repository a commit landed in, said only when it is not the change request's own.
function elsewhere(lookups: DispatchLookups, finding: Landed, repositoryId: string): string | null {
  if (repositoryId === finding.changeRequest.repositoryId) return null;
  return lookups.repositoryName(repositoryId) ?? 'another repository';
}

/**
 * What landed, without the prefix: "CR-9 landed in Payments (3 files), and 2 commits outside
 * Rogo in Ledger". Each Rogo change request once; the rest counted per repository.
 */
export function landedWords(finding: Landed, lookups: DispatchLookups): string {
  const parts: string[] = [];
  const byChangeRequest = new Map<string, LandedCommit[]>();
  const outside = new Map<string, LandedCommit[]>();
  for (const commit of finding.landed) {
    if (commit.changeRequest === null) {
      outside.set(commit.repositoryId, [...(outside.get(commit.repositoryId) ?? []), commit]);
    } else {
      const number = commit.changeRequest.displayNumber;
      byChangeRequest.set(number, [...(byChangeRequest.get(number) ?? []), commit]);
    }
  }
  for (const [number, commits] of byChangeRequest) {
    const files = filesOf(commits);
    const where = elsewhere(lookups, finding, commits[0]?.repositoryId ?? '');
    const detail = [
      files > 0 ? countOf(files, 'file') : null,
      where === null ? null : `in ${where}`,
    ]
      .filter((part) => part !== null)
      .join(', ');
    const said = detail === '' ? '' : ` (${detail})`;
    parts.push(`${number} landed${inAreas(lookups, commits)}${said}`);
  }
  for (const [repositoryId, commits] of outside) {
    const where = elsewhere(lookups, finding, repositoryId);
    const said = where === null ? '' : ` (in ${where})`;
    parts.push(
      `${countOf(commits.length, 'commit')} outside Rogo${inAreas(lookups, commits)}${said}`,
    );
  }
  return listOf(parts, 'and', { serialComma: 'always' });
}

/** The finding's one line of why. */
export function outOfDateWhy(finding: OutOfDate, lookups: DispatchLookups): string {
  switch (finding.kind) {
    case 'landed': {
      return `${sincePrefix(finding)}: ${landedWords(finding, lookups)}.`;
    }
    case 'basis_unknown': {
      return finding.why === 'no_such_commit'
        ? 'Its base commit is no longer on main, so what landed since cannot be said.'
        : 'Its repository has no checkout here, so what landed since cannot be said.';
    }
    case 'plan_moved': {
      const epic =
        finding.changeRequest.workItemId === null
          ? null
          : (lookups.workItemNumber?.(finding.changeRequest.workItemId) ?? null);
      const whose = epic === null ? 'Its Epic’s plan' : `${epic}’s plan`;
      return `${whose} moved to v${String(finding.version)}, which names ${finding.changeRequest.displayNumber}.`;
    }
    case 'functional_area_gone': {
      return `It declared the functional area ${finding.functionalAreaId}, which is no longer in the code map.`;
    }
  }
}

/** The judgement's line: in `info` when judged, muted when not. */
export interface JudgementLine {
  readonly label: string;
  readonly text: string;
  /** A verdict (or what a plan's rework says changes); false: not judged, and why. */
  readonly judged: boolean;
}

const VERDICT_LABEL: ReadonlyMap<DispatchJudgement['status'], string> = new Map([
  ['affects', 'Affects'],
  ['unaffected', 'Unaffected'],
  ['unsure', 'Unsure'],
]);

/** A judgement in one line; `judged` is the day's count, for "today's limit". */
export function judgementLine(
  judgement: DispatchJudgement,
  judged: DispatchReport['judged'],
  waitsOn: readonly string[] = [],
): JudgementLine {
  const verdict = VERDICT_LABEL.get(judgement.status);
  if (verdict !== undefined) return { label: verdict, text: judgement.reason ?? '', judged: true };
  switch (judgement.status) {
    case 'pending': {
      return { label: 'Not judged yet:', text: 'a model is judging what landed.', judged: false };
    }
    case 'waits': {
      const on = waitsOn.length === 0 ? '' : `it waits on ${listOf(waitsOn)}; `;
      return {
        label: 'Not judged yet:',
        text: `${on}it is judged when its turn comes.`,
        judged: false,
      };
    }
    case 'over_budget': {
      return {
        label: 'Not judged:',
        text: `today’s limit (${String(judged.today)} of ${String(judged.max)}).`,
        judged: false,
      };
    }
    case 'failed': {
      return {
        label: 'Not judged:',
        text: 'the model did not answer; it is asked once more.',
        judged: false,
      };
    }
    default: {
      return { label: 'Not judged:', text: 'no model is set for Ask.', judged: false };
    }
  }
}

/** The line under an out-of-date finding: its judgement, or what a reworked plan changes. */
export function outOfDateJudgement(
  finding: OutOfDate,
  judged: DispatchReport['judged'],
  lookups: DispatchLookups,
): JudgementLine | null {
  if (finding.kind === 'plan_moved') {
    return finding.what === ''
      ? null
      : { label: 'What changes:', text: finding.what, judged: true };
  }
  if (finding.kind !== 'landed') return null;
  return judgementLine(
    finding.judgement,
    judged,
    lookups.waitsOn?.(finding.changeRequest.id) ?? [],
  );
}

/** Folded under "Judged unaffected": a model judged that what landed does not change it. */
export function isJudgedUnaffected(finding: OutOfDate): boolean {
  return finding.kind === 'landed' && finding.judgement.status === 'unaffected';
}

/** How long ago the oldest commit under it landed; null when the finding has no time. */
export function outOfDateSince(finding: OutOfDate): string | null {
  return finding.kind === 'landed' ? (finding.landed[0]?.at ?? null) : null;
}

// ── overlaps ────────────────────────────────────────────────────────────────

export const STRENGTH_WORDS: ReadonlyMap<OverlapStrength, string> = new Map([
  ['both_changed', 'both changed'],
  ['one_changed', 'one changed'],
  ['declared', 'declared or targeted only'],
]);

export function overlapTitle(overlap: Overlap): string {
  return `${refNumber(overlap.a)} and ${refNumber(overlap.b)} overlap`;
}

/** Where they meet: "Payments in ledgerly-api", or a capability across two repositories. */
export function overlapWhere(overlap: Overlap, lookups: DispatchLookups): string {
  if (overlap.capability !== null) {
    return `${overlap.capability.name}, across ${overlap.repositoryName} and ${overlap.capability.otherRepositoryName}`;
  }
  const names = unique(
    overlap.functionalAreas.flatMap((pair) => [
      areaPath(lookups, overlap.repositoryId, pair.a),
      areaPath(lookups, overlap.repositoryId, pair.b),
    ]),
  );
  return `${listOf(names)} in ${overlap.repositoryName}`;
}

// The repository `b`'s side is in: across a capability, the other one.
function sideRepository(overlap: Overlap, side: 'a' | 'b'): string | null {
  return side === 'b' && overlap.capability !== null ? null : overlap.repositoryId;
}

function touchWords(
  overlap: Overlap,
  side: 'a' | 'b',
  lookups: DispatchLookups,
  sameAsOther: boolean,
): string | null {
  const ref = side === 'a' ? overlap.a : overlap.b;
  const pair = overlap.functionalAreas[0];
  const repositoryId = sideRepository(overlap, side);
  if (pair === undefined || repositoryId === null || lookups.touchOf === undefined) return null;
  const areaId = side === 'a' ? pair.a : pair.b;
  const touch = lookups.touchOf(ref, repositoryId, areaId);
  if (touch === null) return null;
  const name = sameAsOther ? 'it' : lookups.functionalAreaName(repositoryId, areaId);
  if (touch.how === 'changed') {
    const detail = `${countOf(touch.files, 'file')}${touch.undeclared ? ', not declared' : ''}`;
    return `${ref.displayNumber} changed ${name} (${detail})`;
  }
  if (touch.how === 'designed') return `${ref.displayNumber}'s detailed design lands in ${name}`;
  return `${ref.displayNumber} ${touch.how === 'declared' ? 'declared' : 'targets'} ${name}`;
}

function bothStarted(overlap: Overlap): boolean {
  return (
    overlap.a.kind === 'change_request' &&
    overlap.a.started &&
    overlap.b.kind === 'change_request' &&
    overlap.b.started
  );
}

/** "CR-5 changed Payments (3 files); CR-13 declared it." and, when both run, why no order. */
export function overlapWhy(overlap: Overlap, lookups: DispatchLookups): string {
  const pair = overlap.functionalAreas[0];
  const same = pair !== undefined && pair.a === pair.b && overlap.capability === null;
  const a = touchWords(overlap, 'a', lookups, false);
  const b = touchWords(overlap, 'b', lookups, same);
  let how: string;
  if (a !== null && b !== null) {
    how = `${a}; ${b}.`;
  } else {
    const where = overlapWhere(overlap, lookups);
    const strength = STRENGTH_WORDS.get(overlap.strength) ?? '';
    how = `Both touch ${where}: ${strength}.`;
  }
  // Sharing the functional area and no file holds neither (_plans/dispatcher-keeps-work-moving.md,
  // 6.2).
  const files =
    overlap.files === 'none'
      ? `${how} They share the area, no file: neither holds the other.`
      : how;
  return bothStarted(overlap)
    ? `${files} Both have started, so neither can be ordered after the other.`
    : files;
}

// ── next ────────────────────────────────────────────────────────────────────

/** What to do: "Start CR-15", "Start intake on B-15". */
export function nextWhat(item: NextItem): string {
  if (item.kind === 'start_intake') return `Start intake on ${item.workItem.displayNumber}`;
  if (item.kind === 'ready_to_build') {
    return `Release ${item.changeRequest.displayNumber} into implementation`;
  }
  return `Start ${item.changeRequest.displayNumber}`;
}

// Why a change request waiting at its stop point has not been released
// (_plans/mvp-rework/10-cr-orchestration.md); what it waits for is listed under the line.

const HELD_WORDS: ReadonlyMap<string, string> = new Map([
  [
    'no_new_work',
    'Its turn has come. The Dispatcher does not start it: the system status lets no new work start.',
  ],
  [
    'hourly_cap',
    'Its turn has come. The Dispatcher does not start it: it has made its most starts for this hour.',
  ],
  // Phase 5 (_plans/functional-areas/functional-area-hierarchy.md, 1.7): what it waits for is
  // listed under the line, each with where they meet.
  ['overlap', 'Its turn has come. It overlaps started work, so it waits until that work lands.'],
  [
    'code_map_invalid',
    'Its turn has come. The Dispatcher does not start it: the code map is invalid.',
  ],
  ['owner_hold', 'Its turn has come. It is on hold by the product owner.'],
]);

// An out-of-date draft whose turn has come starts all the same, on the code as it is then
// (_plans/functional-areas/functional-area-hierarchy.md, 1.7 and 5.5: a released draft starts
// fresh); what the Dispatcher advises beside its Start is optional.
const FRESH_WORDS = 'It starts fresh on the new code.';

function staleWords(judgement: DispatchJudgement): string {
  if (judgement.status === 'affects') return 'Out of date, and judged affected.';
  if (judgement.status === 'unsure') return 'Out of date, and the judgement is unsure.';
  return 'Out of date and not judged.';
}

function adviceWords(advice: DispatchProposal | null): string {
  if (advice === null) return '';
  if (advice.kind === 'edit_brief') return ' Editing its brief first is optional.';
  if (advice.kind === 'rework_plan') return ' Reworking its Epic’s plan first is optional.';
  return ' The advice beside it is optional.';
}

/** Its one line of why; `report` for what landed under a ready one that was judged unaffected. */
export function nextWhy(item: NextItem, report: DispatchReport, lookups: DispatchLookups): string {
  switch (item.kind) {
    case 'ready': {
      const held = item.held === null ? undefined : HELD_WORDS.get(item.held);
      if (held !== undefined) return held;
      const unaffected = report.outOfDate.find(
        (finding): finding is Landed =>
          finding.kind === 'landed' &&
          finding.changeRequest.id === item.changeRequest.id &&
          finding.judgement.status === 'unaffected',
      );
      if (unaffected !== undefined) {
        return `Out of date, judged unaffected: ${lowerFirst(landedWords(unaffected, lookups))}.`;
      }
      return 'Its turn has come, and nothing landed since its brief.';
    }
    case 'ready_overlaps': {
      const repositoryId = item.changeRequest.repositoryId;
      const areas = listOf(
        unique(item.functionalAreas.map((id) => lookups.functionalAreaName(repositoryId, id))),
      );
      return `${item.changeRequest.displayNumber} is ready; ${item.with.displayNumber}, running, also changes ${areas}.`;
    }
    case 'ready_out_of_date': {
      const held = item.held === null ? undefined : HELD_WORDS.get(item.held);
      if (held !== undefined) return held;
      return `${staleWords(item.judgement)} ${FRESH_WORDS}${adviceWords(item.advice)}`;
    }
    case 'start_intake': {
      return 'To Do, with nothing before it and no intake.';
    }
    case 'ready_to_build': {
      return (
        item.stopExplanation?.explanation ??
        'Read the current stop explanation and offered actions; release checks admission again.'
      );
    }
  }
}

// ── held: what a change request waits for ───────────────────────────────────

/** One piece of started work it waits for, its functional areas already named. */
export interface WaitsForNamed {
  readonly changeRequestId: string;
  readonly displayNumber: string;
  readonly functionalAreas: readonly string[];
}

/** "CR-5 (Payments) and CR-7 (Ledger, Refunds)". */
export function waitsForList(waits: readonly WaitsForNamed[]): string {
  return listOf(
    waits.map((wait) =>
      wait.functionalAreas.length === 0
        ? wait.displayNumber
        : `${wait.displayNumber} (${wait.functionalAreas.join(', ')})`,
    ),
  );
}

/**
 * How a note on a held change request speaks: `held`, as the Dispatcher's report has it; `refused`,
 * a Start answered `OVERLAP_HELD`; `warned`, a Start answered `OVERLAP_WARNING` (Start anyway).
 */
export type WaitsTone = 'held' | 'refused' | 'warned';

/** A note in parts, so a surface can link the numbers between `before` and `after`. */
export interface WaitsNoteWords {
  /** In bold, first. */
  readonly lead: string;
  /** After the lead; empty for nothing. */
  readonly text: string;
  /** Just before the numbers; null when they are not named. */
  readonly before: string | null;
  /** After the numbers (or after `text` when they are not named). */
  readonly after: string;
}

const LEAD: ReadonlyMap<WaitsTone, string> = new Map([
  ['held', 'Held:'],
  ['refused', 'Not started:'],
  ['warned', 'Overlaps started work:'],
]);

/** The note for a change request held (`reason`) by `count` pieces of started work. */
export function waitsNoteWords(
  tone: WaitsTone,
  reason: 'overlap' | 'code_map_invalid',
  count: number,
): WaitsNoteWords {
  if (reason === 'code_map_invalid') {
    const named = count === 0 ? null : 'It also meets';
    if (tone === 'warned') {
      return {
        lead: 'The code map is invalid:',
        text: 'whether it overlaps started work cannot be told. Start it anyway, or fix the code map first.',
        before: named,
        after: named === null ? '' : '.',
      };
    }
    return {
      lead: LEAD.get(tone) ?? 'Held:',
      text: 'its repository’s code map is invalid, so whether it overlaps started work cannot be told.',
      before: named,
      after: named === null ? '' : '.',
    };
  }
  const lead = LEAD.get(tone) ?? 'Held:';
  if (count === 0) {
    return { lead, text: 'it overlaps started work.', before: null, after: '' };
  }
  switch (tone) {
    case 'held': {
      return { lead, text: '', before: 'waits for', after: ', started work it overlaps.' };
    }
    case 'refused': {
      return {
        lead,
        text: '',
        before: 'it waits for',
        after:
          ', started work it overlaps. The Dispatcher starts it once that work lands, or allow them to run together.',
      };
    }
    case 'warned': {
      return {
        lead,
        text: '',
        before: '',
        after: '. Start it anyway, or let it wait until that work lands.',
      };
    }
  }
}

/** The note as one line of text: for a mark's name, and for a screen reader. */
export function waitsNoteText(
  words: WaitsNoteWords,
  waits: readonly WaitsForNamed[],
  { lead = true }: { readonly lead?: boolean } = {},
): string {
  const parts = [lead ? words.lead : '', words.text];
  if (words.before !== null) parts.push(`${words.before} ${waitsForList(waits)}`.trim());
  const said = parts.filter((part) => part !== '').join(' ');
  return `${said}${words.after}`;
}

// ── running together ────────────────────────────────────────────────────────

/** A change request's number from the report's refs, else from the caller's lookups. */
export function changeRequestNumberIn(
  report: DispatchReport | null,
  lookups: DispatchLookups,
  changeRequestId: string,
): string {
  const refs = [
    ...(report?.next ?? []).flatMap((item) =>
      item.kind === 'start_intake'
        ? []
        : [item.changeRequest, ...(item.kind === 'ready' ? item.waitsFor.map((w) => w.ref) : [])],
    ),
    ...(report?.overlaps ?? []).flatMap((overlap) => [overlap.a, overlap.b]),
    ...(report?.outOfDate ?? []).map((finding) => finding.changeRequest),
  ];
  const ref = refs.find((r) => r.kind === 'change_request' && r.id === changeRequestId);
  return ref?.displayNumber ?? lookups.changeRequestNumber?.(changeRequestId) ?? 'a change request';
}

/** A live permission in words: "CR-52 runs beside CR-48", and who allowed it when. */
export function permissionWords(
  permission: DispatchPermission,
  numberOf: (changeRequestId: string) => string,
  nowMs: number,
): { readonly what: string; readonly by: string } {
  const who = actorWords(permission.grantedBy);
  const age = ageWords(permission.grantedAt, nowMs);
  const when = age === 'just now' ? 'just now' : `${age} ago`;
  return {
    what: `${numberOf(permission.laterChangeRequestId)} runs beside ${numberOf(permission.earlierChangeRequestId)}`,
    by: who === null ? `Allowed ${when}` : `Allowed by ${who} ${when}`,
  };
}

// ── what it did ─────────────────────────────────────────────────────────────

/**
 * Who did it: the Dispatcher, a system, a person through a model ("jana@ledgerly via chat"), or
 * the person's id as the api keeps it.
 */
export function actorWords(by: string | null): string | null {
  if (by === null || by === '') return null;
  if (by === 'system:dispatcher') return 'the Dispatcher';
  if (by.startsWith('system:')) return 'a system';
  const via = parseViaActorId(by);
  return via === null ? by : viaActorWords(via);
}

export interface ActedWords {
  /** In bold: "Started CR-9", "Switched off". */
  readonly what: string;
  /** "by jana@ledgerly", for a switch. */
  readonly by: string | null;
  /** "refused" or "failed"; null when it was done. */
  readonly outcome: 'refused' | 'failed' | null;
  /** The line under it. */
  readonly why: string | null;
}

// A pause or resume of a running change request that came to overlap earlier work (Phase 5, 1.10).
function pauseWords(acted: Acted, kind: 'pause' | 'resume'): ActedWords {
  const number = acted.changeRequest?.displayNumber ?? 'a change request';
  if (acted.outcome === 'done') {
    const why =
      kind === 'pause'
        ? 'It came to overlap earlier work; it resumes once that work lands.'
        : 'The work it overlapped landed.';
    return {
      what: `${kind === 'pause' ? 'Paused' : 'Resumed'} ${number}`,
      by: null,
      outcome: null,
      why: acted.reason ?? why,
    };
  }
  return {
    what: `${kind === 'pause' ? 'Pause' : 'Resume'} of ${number} ${acted.outcome}`,
    by: null,
    outcome: settledOutcome(acted.outcome),
    why: acted.reason,
  };
}

// `pending` is only ever a resume of an interrupted park, recorded before it is sent: no other
// action reads as anything but done, refused or failed.
function settledOutcome(outcome: Acted['outcome']): 'refused' | 'failed' | null {
  return outcome === 'refused' || outcome === 'failed' ? outcome : null;
}

// A resume of a change request parked because its step was interrupted — the worker under it
// restarted — through the park's own Resume (_plans/mvp-rework/01-session-resume.md, Decision 8).
function interruptedResumeWords(acted: Acted): ActedWords {
  const number = acted.changeRequest?.displayNumber ?? 'a change request';
  if (acted.outcome === 'done') {
    return {
      what: `Resumed ${number}`,
      by: null,
      outcome: null,
      why: 'Its step was interrupted by a worker restart; the step resumes its session.',
    };
  }
  if (acted.outcome === 'pending') {
    return {
      what: `Resuming ${number}`,
      by: null,
      outcome: null,
      why: 'Its step was interrupted by a worker restart.',
    };
  }
  return {
    what: `Resume of ${number} ${acted.outcome}`,
    by: null,
    outcome: settledOutcome(acted.outcome),
    why: acted.reason,
  };
}

// A release of a change request waiting at its stop point, or a redo of its design
// (_plans/mvp-rework/10-cr-orchestration.md).
function stopWords(acted: Acted, kind: 'release' | 'redo'): ActedWords {
  const number = acted.changeRequest?.displayNumber ?? 'a change request';
  if (acted.outcome === 'done') {
    return {
      what: kind === 'release' ? `Released ${number}` : `Redid ${number}’s design`,
      by: null,
      outcome: null,
      why:
        acted.reason ??
        (kind === 'release'
          ? 'Its design was current and nothing held it: it went into implementation.'
          : 'What landed since its design made it out of date.'),
    };
  }
  return {
    what: `${kind === 'release' ? 'Release' : 'Design redo'} of ${number} ${acted.outcome}`,
    by: null,
    outcome: settledOutcome(acted.outcome),
    why: acted.reason,
  };
}

export function actedWords(acted: Acted): ActedWords {
  if (acted.kind === 'shadow_release') {
    const number = acted.changeRequest?.displayNumber ?? 'a change request';
    return {
      what: `Would release ${number}`,
      by: null,
      outcome: null,
      why: 'The degree policy proposed this release in shadow; no release was sent.',
    };
  }
  if (acted.kind === 'shadow_comparison') {
    return {
      what: 'Compared release policies',
      by: null,
      outcome: null,
      why: 'Recorded actual releases beside the degree policy’s proposed releases.',
    };
  }
  if (acted.kind === 'pause' || acted.kind === 'resume') return pauseWords(acted, acted.kind);
  if (acted.kind === 'resume_interrupted') return interruptedResumeWords(acted);
  if (acted.kind === 'release' || acted.kind === 'redo') return stopWords(acted, acted.kind);
  if (acted.kind !== 'start') {
    const who = actorWords(acted.by);
    return {
      what: acted.kind === 'switched_on' ? 'Switched on' : 'Switched off',
      by: who === null ? null : `by ${who}`,
      outcome: null,
      why: null,
    };
  }
  const number = acted.changeRequest?.displayNumber ?? 'a change request';
  if (acted.outcome === 'done') {
    return { what: `Started ${number}`, by: null, outcome: null, why: 'Its turn had come.' };
  }
  return {
    what: `Start of ${number} ${acted.outcome}`,
    by: null,
    outcome: settledOutcome(acted.outcome),
    why: acted.reason,
  };
}

/** The section's first line: how much was judged today, or that nothing can be. */
export function judgedTodayWords(report: DispatchReport): string {
  const noModel = [
    ...report.outOfDate.flatMap((f) => (f.kind === 'landed' ? [f.judgement] : [])),
    ...report.next.flatMap((n) => (n.kind === 'ready_out_of_date' ? [n.judgement] : [])),
  ].some((judgement) => judgement.status === 'no_model');
  if (noModel) return 'No model is set for Ask: nothing is judged';
  return `${String(report.judged.today)} of ${String(report.judged.max)} judged today`;
}
