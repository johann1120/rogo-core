// What one round tab shows (R3 · What changed): why this round happened where that is not the
// usual loop, its verdict, then against the round before — what ran since it, what got fixed,
// what is still open, what is new. A round is one stored round of a workflow step in the run shown
// (`lib/runTree.ts`: `WorkflowStepRecords.rounds`); a failed attempt and its resume are one round.
//
// Where the snapshot serves the round's checkpoint (verified-review-cycle 5.9, `CheckpointView.tsx`),
// the tab shows the delivery the round judged and its diff from the one before, and compares the
// rounds' concerns by their concern keys — the api's answer of what closed. Without one (a
// record outside a cycling gate, a review stamped before its failed list, an older snapshot) the
// issues are compared by their words (`sameIssue`), as before.

import { isRecord } from '@rogo/api-schemas/primitives';

import { isPanelMember } from '@/change-requests/lib/panel';
import { revisedPartsOf } from '@/change-requests/lib/reviseStamps';
import type { StepRoundRecords } from '@/change-requests/lib/runTree';
import type {
  ActivityRecordRow,
  GateCheckpoints,
  GateExhaustion,
  LegacyReviewThread,
  ReviewAsk,
  SnapshotCheckpoint,
} from '@/change-requests/lib/snapshotTypes';
import { Banner, type BannerTone } from '@/shared/components/ui/banner';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { Pill } from '@/shared/components/ui/pill';
import { reviewTurnChip } from '@/shared/lib/status';
import {
  agentLabelOf,
  capitalized,
  correctedByReviewer,
  deferredComments,
  flowLabel,
  flowVerdictWords,
  levelWords,
  outcomeWords,
  type PlannedReviewFlow,
  type RecordFinder,
  type ReviewFlowPath,
  type ReviewFlowTurn,
  reviewFlowPath,
  revisionTurnOf,
  turnHeadline,
} from '../review/reviewFlowModel';
import { fixesOf } from '../review/whatItFixed';
import { Outcome } from './blocks';
import { CheckpointDiffView, ConcernChanges, RaisedConcerns } from './CheckpointView';
import { checkpointOfRound, readsConcerns } from './checkpoints';
import { type Issue, IssueColumn } from './issues';
import { arr, decisionOf, firstSentence, out, payload, str, summaryOf } from './model';

export type { Issue } from './issues';

/** The redo requests by id, for who asked — in the redo history's words (`whoWords`). */
export type RedoRequests = ReadonlyMap<string, { readonly requestedBy: { readonly name: string } }>;

/** A step's rounds in the run shown, and what is needed to say why each opened. */
export interface StepRounds {
  readonly rounds: readonly StepRoundRecords[];
  // The activity type shown: a round's record of it is the round's verdict.
  readonly activityType: string;
  readonly phaseId: string | null;
  readonly gateExhaustions: readonly GateExhaustion[];
  // Without it a redo reads as "A person's redo" (the names come with the redo requests, 3.2).
  readonly redoRequests?: RedoRequests | undefined;
  // The snapshot's gate checkpoints (5.9); absent: the rounds compare their issues by their words.
  readonly gateCheckpoints?: readonly GateCheckpoints[] | undefined;
}

export interface WhyRound {
  readonly text: string;
  readonly tone: 'info' | 'warn';
  // The round's place was worked out afterwards (inferred, or the backfill), not recorded live.
  readonly workedOutAfterwards: boolean;
}

/** A round's own record of the type shown — its verdict: the last that is not a panel member. */
function recordOfRound(
  round: StepRoundRecords | undefined,
  activityType: string,
): ActivityRecordRow | undefined {
  const ofType = (round?.records ?? [])
    .map((s) => s.record)
    .filter((r) => r.activityType === activityType);
  return ofType.findLast((r) => !isPanelMember(r)) ?? ofType.at(-1);
}

// Why this round happened, from the round's stored cause (`openedBy`) — only where it tells the
// reader something the round loop does not: a person's redo, Rogo going back on its own, or a
// send-back with nothing changed in between. Null for the routine (the first round, a send-back
// something ran about) and where nothing says (`openedBy` null): no line rather than filler.
export function whyRound(of: StepRounds, index: number): WhyRound | null {
  const round = of.rounds.at(index);
  if (round?.openedBy == null) return null;
  const why = causeOf(of, index, round);
  if (why === null) return null;
  return {
    ...why,
    workedOutAfterwards: round.source === 'inferred' || round.source === 'backfill',
  };
}

function causeOf(
  of: StepRounds,
  index: number,
  round: StepRoundRecords,
): Omit<WhyRound, 'workedOutAfterwards'> | null {
  switch (round.openedBy) {
    case 'first': {
      return null;
    }
    case 'redo': {
      if (round.redoRequestId === null) {
        return {
          text: "Rogo went back to this step: a later step's recovery or a design correction ran it again.",
          tone: 'warn',
        };
      }
      // The redo history's words for who asked — a person's name as written, a system's "the …"
      // (capitalised at the head of the sentence).
      const name = of.redoRequests?.get(round.redoRequestId)?.requestedBy.name ?? 'A person';
      const who = name.replace(/^the /, 'The ');
      return {
        text: `${who}'s redo ran this step again.`,
        tone: 'info',
      };
    }
    default: {
      return sentBack(of, index, round);
    }
  }
}

// A send-back: null when something ran between the round before and this one (the usual loop),
// else that nothing changed — or that nothing could.
function sentBack(
  of: StepRounds,
  index: number,
  round: StepRoundRecords,
): Omit<WhyRound, 'workedOutAfterwards'> | null {
  const before = index > 0 ? of.rounds.at(index - 1) : undefined;
  const who = before === undefined ? 'The round before' : `Round ${String(before.number)}`;
  const prev = recordOfRound(before, of.activityType);
  const record = recordOfRound(round, of.activityType);
  const ran = prev === undefined || record === undefined ? [] : between(of.rounds, prev, record);
  if (ran.length > 0) return null;
  // Nothing ran: was there anyone to fix it? A gate that names the step as its own producer has not.
  const selfGated = of.gateExhaustions.some(
    (g) =>
      (g.phaseId ?? null) === of.phaseId &&
      g.producer === of.activityType &&
      g.validators.includes(of.activityType),
  );
  return {
    text: selfGated
      ? `${who} sent it back, but nothing could fix it: in the setup this change request started with, the ${label(of.activityType).toLowerCase()} reviewed its own work, with no step to fix what it found. So it reviewed the same code again.`
      : `${who} sent it back and it was reviewed again with nothing changed in between.`,
    tone: 'warn',
  };
}

// A review's issues are what it asked its producer to change — its contract's own asks, served on
// the record (`reviewAsks`), the same the producer was sent back with. A record with none served
// (an old CR's review) reads its legacy review threads; local verification, its failed checks.
export function issuesOf(record: ActivityRecordRow): Issue[] {
  if (record.activityType === 'local_verification') {
    return arr(out(record)['checks'])
      .filter((c) => c['ok'] !== true)
      .map((c) => ({
        key: `check:${str(c['name']) ?? ''}`,
        severity: 'blocker',
        what: `${str(c['name']) ?? 'A check'} failed`,
        more: [],
        toHold: null,
        at: null,
        files: [],
      }));
  }
  const asks = record.reviewAsks;
  if (asks == null) return legacyIssuesOf(record);
  // An issue with nothing to say is no issue: no card renders from an empty field.
  return asks.map((a) => issueOfAsk(a)).filter((i) => i.what !== '' || i.files.length > 0);
}

function issueOfAsk(ask: ReviewAsk): Issue {
  const [what = '', ...more] = ask.facts;
  const files = ask.file === null ? [] : [ask.file];
  return {
    key: keyOf(files, what),
    severity: ask.weight,
    what,
    more,
    toHold: null,
    at: ask.at,
    files,
  };
}

// An old CR's review raised its issues as threads, which the backfill moved onto the reviewer
// record that opened them (`reviewThreads`): each thread an issue, said in its opening finding.
function legacyIssuesOf(record: ActivityRecordRow): Issue[] {
  return threadIssues(record.reviewThreads ?? []);
}

function messagesOf(thread: LegacyReviewThread): Record<string, unknown>[] {
  return arr<unknown>(thread.messages).filter((m) => isRecord(m));
}

// The gate round a thread message was said in; null when it names none.
function roundOf(message: Record<string, unknown>): number | null {
  return typeof message['round'] === 'number' ? message['round'] : null;
}

// Whether a thread still stood at a gate round: opened by then and not yet resolved. Resolved is
// the reviewer's close (`kind: 'resolved'`, said in the round of the review that closed it, as the
// run record reads a thread's closes); a thread whose state is `resolved` with no close kept is
// taken as resolved after the last round it was spoken in.
function standsAt(thread: LegacyReviewThread, gateRound: number): boolean {
  if (thread.openedCycle > gateRound) return false;
  const messages = messagesOf(thread);
  const closes = messages.filter((m) => m['kind'] === 'resolved' && roundOf(m) !== null);
  if (closes.some((m) => (roundOf(m) ?? Infinity) <= gateRound)) return false;
  if (closes.length > 0 || thread.state !== 'resolved') return true;
  const last = Math.max(thread.openedCycle, ...messages.map((m) => roundOf(m) ?? 0));
  return gateRound <= last;
}

// The issues a round of a step stood on: its record's own; for an old CR, whose reviews raised
// threads, every thread the step's reviews of the type opened up to this round that still stood.
function issuesAt(
  rounds: readonly StepRoundRecords[],
  index: number,
  activityType: string,
): Issue[] {
  const record = recordOfRound(rounds.at(index), activityType);
  if (record === undefined) return [];
  const own = issuesOf(record);
  const threads = rounds
    .slice(0, index + 1)
    .flatMap((r) => r.records.map((s) => s.record))
    .filter((r) => r.activityType === activityType)
    .flatMap((r) => r.reviewThreads ?? []);
  if (threads.length === 0 || own.some((i) => !i.key.startsWith('thread:'))) return own;
  const gateRound = rounds.at(index)?.gateCycle ?? index + 1;
  const seen = new Set<string>();
  const standing = threads.filter((t) => {
    const key = `${t.stepId}:${t.threadId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return standsAt(t, gateRound);
  });
  return threadIssues(standing);
}

function threadIssues(threads: readonly LegacyReviewThread[]): Issue[] {
  return threads.flatMap((thread): Issue[] => {
    const messages = messagesOf(thread);
    const finding = messages.find((m) => m['kind'] === 'finding') ?? messages.at(0);
    const what = firstSentence(str(finding?.['text'])) ?? '';
    if (what === '') return [];
    return [
      {
        key: `thread:${thread.stepId}:${thread.threadId}`,
        severity: thread.blocking ? 'blocking' : null,
        what,
        more: [],
        toHold: firstSentence(str(finding?.['toHold'])),
        at: null,
        files: [],
      },
    ];
  });
}

// Two issues are the same when their words mostly agree: reviewers reword an open issue every
// round, so neither its file list nor its first words are stable.
const STOP = new Set([
  'the',
  'a',
  'an',
  'and',
  'or',
  'to',
  'of',
  'in',
  'on',
  'for',
  'so',
  'is',
  'are',
  'be',
  'it',
  'its',
  'that',
  'this',
  'with',
  'from',
  'by',
  'as',
  'at',
  'then',
  'than',
  'until',
  'before',
  'after',
  'must',
  'can',
  'not',
  'no',
]);
function words(i: Issue): Set<string> {
  return new Set(
    `${i.what} ${i.toHold ?? ''}`
      .toLowerCase()
      .split(/[^a-z0-9_.-]+/)
      // A sentence's full stop is not part of its last word (`review_follow_up.enrich.`).
      .map((w) => trimDots(w))
      .filter((w) => w.length > 2 && !STOP.has(w)),
  );
}
const edge = (c: string): boolean => c === '.' || c === '-';

function trimDots(word: string): string {
  let from = 0;
  let to = word.length;
  while (from < to && edge(word.charAt(from))) from += 1;
  while (to > from && edge(word.charAt(to - 1))) to -= 1;
  return word.slice(from, to);
}

export function sameIssue(a: Issue, b: Issue): boolean {
  // A legacy review thread is itself across rounds: its id names it.
  if (a.key.startsWith('thread:') && a.key === b.key) return true;
  const wa = words(a);
  const wb = words(b);
  let both = 0;
  for (const w of wa) {
    if (!wb.has(w)) continue;
    // A shared code identifier (functional_area_off_list, review_follow_up.enrich) names the issue.
    if (w.length > 8 && /[_.]/.test(w)) return true;
    both += 1;
  }
  return both / Math.max(Math.min(wa.size, wb.size), 1) >= 0.3;
}

function keyOf(files: readonly string[], what: string): string {
  const f = files[0]?.split(':')[0];
  if (f !== undefined) return `file:${f}`;
  return `text:${what.toLowerCase().split(/\s+/).slice(0, 6).join(' ')}`;
}

// What ran between two of a step's records — the other seats of its rounds (a gate's producer
// fixing, its checks), in the run tree's order (rounds in order, records in creation order within
// each): what was done about the last round's word.
export function between(
  rounds: readonly StepRoundRecords[],
  prev: ActivityRecordRow,
  next: ActivityRecordRow,
): ActivityRecordRow[] {
  const all = rounds.flatMap((r) => r.records.map((s) => s.record));
  const from = all.findIndex((r) => r.id === prev.id);
  const to = all.findIndex((r) => r.id === next.id);
  if (from === -1 || to === -1) return [];
  return all.slice(from + 1, to).filter((r) => r.activityType !== next.activityType);
}

// What one record in between did: a heading, and its points one per line.
function doneAbout(r: ActivityRecordRow): { readonly head: string; readonly items: string[] } {
  const fixes = arr(payload(r)['fixes']);
  if (fixes.length > 0)
    return {
      head: `${label(r.activityType)} fixed`,
      items: fixes
        .map((f) => firstSentence(str(f['reason'])) ?? str(f['part']))
        .filter((t) => t !== null),
    };
  if (r.activityType === 'local_verification') {
    const failed = arr(out(r)['checks']).filter((c) => c['ok'] !== true);
    return failed.length === 0
      ? { head: 'Checks passed', items: [] }
      : {
          head: 'Checks failed',
          items: failed.map((c) => str(c['name'])).filter((t) => t !== null),
        };
  }
  return {
    head: label(r.activityType),
    items: [firstSentence(str(summaryOf(r))) ?? r.status],
  };
}

function DoneAbout({ record }: { readonly record: ActivityRecordRow }) {
  const { head, items } = doneAbout(record);
  return (
    <div className="flex flex-col gap-1">
      <span className="font-medium">{head}</span>
      {items.length > 0 && (
        <ul className="flex list-disc flex-col gap-1 pl-5">
          {items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

const LABELS: ReadonlyMap<string, string> = new Map([
  ['developer', 'Developer'],
  ['local_verification', 'Local verification'],
  ['cr_reviewer', 'Final review'],
  ['detailed_design', 'Detailed design'],
  ['test_determination', 'Test determination'],
  ['solution_architect', 'Design'],
  ['release_planner', 'Planner'],
]);
function label(type: string): string {
  return LABELS.get(type) ?? type.replaceAll('_', ' ');
}

function verdictOf(
  record: ActivityRecordRow,
  isLast: boolean,
): {
  word: string;
  tone: 'good' | 'bad' | 'warn' | 'neutral';
} {
  if (record.status === 'failed') return { word: 'Did not finish', tone: 'bad' };
  if (record.reviewTurn?.role === 'review' && record.status === 'in_progress') {
    return isLast
      ? { word: 'In review', tone: 'neutral' }
      : { word: 'The review did not finish', tone: 'warn' };
  }
  const turned = turnHeadline(record);
  if (turned !== null) return { word: turned, tone: 'neutral' };
  if (record.activityType === 'local_verification') {
    return issuesOf(record).length === 0
      ? { word: 'Checks passed', tone: 'good' }
      : { word: 'Checks failed', tone: 'bad' };
  }
  const d = decisionOf(record);
  if (d === 'approved') return { word: 'Approved', tone: 'good' };
  if (typeof d === 'string') return { word: 'Sent back', tone: 'warn' };
  return { word: 'Done', tone: 'neutral' };
}

export interface RoundProps extends StepRounds {
  readonly index: number;
  readonly agentNameOf?: ((record: ActivityRecordRow) => string) | undefined;
  readonly findRecord?: RecordFinder | undefined;
}

function recordsOfRounds(rounds: readonly StepRoundRecords[]): ActivityRecordRow[] {
  return rounds.flatMap((r) => r.records.map((s) => s.record));
}

const FLOW_TONE = new Map<string, string>([
  ['approved', 'approved'],
  ['awaiting_review', 'revised'],
  ['sent_back', 'sent_back'],
]);

function reviewedWords(path: ReviewFlowPath, turn: ReviewFlowTurn): string {
  if (turn.turn === path.turns[0]?.turn) return 'the draft';
  const made = turn.reviewedId === null ? null : revisionTurnOf(path, turn.reviewedId);
  return made === null && turn.reviewedId !== null
    ? `the ${path.words.doer}'s next delivery`
    : 'the reviewer revision';
}

export function ReviewFlowSummary({
  records,
  agentNameOf = (record) => agentLabelOf(undefined, record),
  findRecord = () => null,
}: {
  readonly records: readonly ActivityRecordRow[];
  readonly agentNameOf?: ((record: ActivityRecordRow) => string) | undefined;
  readonly findRecord?: RecordFinder | undefined;
}) {
  const path: ReviewFlowPath | null = reviewFlowPath(records, findRecord);
  if (path === null) return null;
  return (
    <Disclosure
      className="min-w-0 rounded-lg border px-4 py-3 text-sm"
      data-testid="review-flow"
      data-verdict={path.verdict}
      summary={
        <span className="inline-flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {flowLabel(path.flow)}
          </span>
          <Pill
            className={reviewTurnChip(FLOW_TONE.get(path.verdict) ?? 'none')}
            data-testid="review-flow-verdict"
          >
            {flowVerdictWords(path.verdict, path.words)}
          </Pill>
        </span>
      }
    >
      <div className="mt-2 flex min-w-0 flex-col gap-2">
        <dl className="flex flex-wrap gap-x-6 gap-y-1 text-xs">
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">Draft by</dt>
            <dd data-testid="review-flow-draft">
              {path.draft === null ? 'not in this view' : agentNameOf(path.draft)}
            </dd>
          </div>
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">Reviewer revisions</dt>
            <dd data-testid="review-flow-revisions">{path.reviewerRevisions}</dd>
          </div>
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">{capitalized(path.words.doer)} send-backs</dt>
            <dd data-testid="review-flow-send-backs">{path.sendBacks}</dd>
          </div>
        </dl>
        <ol className="flex flex-col gap-1 text-xs">
          {path.turns.map((turn) => (
            <li key={turn.review.id} className="min-w-0 break-words" data-testid="review-flow-turn">
              <span className="text-muted-foreground">Turn {turn.turn}: </span>
              {agentNameOf(turn.review)} reviewed {reviewedWords(path, turn)} and{' '}
              {outcomeWords(turn.outcome, turn.review.status, path.words)}.
              {turn.outcome === 'revised' && (
                <span className="text-muted-foreground">
                  {' '}
                  {turn.publication === null
                    ? 'Its reviewer revision is not published yet.'
                    : `Published as a reviewer revision, with no separate ${path.words.doer} session.`}
                </span>
              )}
            </li>
          ))}
        </ol>
        {path.approval !== null && (
          <p className="text-xs" data-testid="review-flow-approval">
            Approved by {agentNameOf(path.approval.review)} in turn {path.approval.turn}.
          </p>
        )}
      </div>
    </Disclosure>
  );
}

export function PlannedReviewFlowSummary({ planned }: { readonly planned: PlannedReviewFlow }) {
  const { flow, words } = planned;
  return (
    <section
      className="flex min-w-0 flex-col gap-2 rounded-lg border px-4 py-3 text-sm"
      data-testid="review-flow-planned"
    >
      <h4 className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          {flowLabel(flow)}
        </span>
        <Pill className={reviewTurnChip('none')}>Review not started</Pill>
      </h4>
      <p className="text-xs">
        The reviewer approves the {words.work} or fixes it itself, with no separate {words.doer}{' '}
        session. Another agent then reviews the fix.
      </p>
    </section>
  );
}

const WHY_TONE: Readonly<Record<WhyRound['tone'], BannerTone>> = {
  warn: 'warning',
  info: 'info',
};

function WhyBox({ why }: { readonly why: WhyRound }) {
  return (
    <Banner tone={WHY_TONE[why.tone]} data-testid="why-round" className="flex flex-col gap-0.5">
      <span className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
        Why this round
      </span>
      <span className="text-sm">{why.text}</span>
      {why.workedOutAfterwards && (
        <span className="text-xs text-muted-foreground">
          Worked out afterwards from the records, not recorded as it happened.
        </span>
      )}
    </Banner>
  );
}

function SinceRound({
  number,
  ran,
}: {
  readonly number: number;
  readonly ran: readonly ActivityRecordRow[];
}) {
  if (ran.length === 0) return null;
  return (
    <div
      className="flex flex-col gap-2 rounded-lg border bg-muted/40 px-4 py-3 text-sm"
      data-testid="since-round"
    >
      <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        Since round {number}
      </span>
      {ran.map((r) => (
        <DoneAbout key={r.id} record={r} />
      ))}
    </div>
  );
}

function reviewShownBy(record: ActivityRecordRow, find: RecordFinder): ActivityRecordRow | null {
  const turn = record.reviewTurn;
  if (turn === undefined || turn.outcome === 'sent_back') return null;
  if (turn.role === 'review') return record;
  return turn.revisionOf === null ? null : find(turn.revisionOf);
}

function issueOfText(key: string, text: string, severity: string | null): Issue {
  const what = firstSentence(text) ?? text;
  const rest = text.startsWith(what) ? text.slice(what.length).trim() : '';
  return {
    key,
    severity,
    what,
    more: rest === '' ? [] : [rest],
    toHold: null,
    at: null,
    files: [],
  };
}

function failedChecksOf(round: StepRoundRecords | undefined): Issue[] {
  const check = recordOfRound(round, 'local_verification');
  return check === undefined ? [] : issuesOf(check);
}

function TurnIssues({
  review,
  round,
  isLast,
  find,
}: {
  readonly review: ActivityRecordRow;
  readonly round: StepRoundRecords | undefined;
  readonly isLast: boolean;
  readonly find: RecordFinder;
}) {
  const designs = levelWords(review.reviewTurn).compares === 'designs';
  const fixed = fixesOf(review, find).map((line, i) =>
    issueOfText(`fixed:${String(i)}`, line, null),
  );
  const decided = (review.reviewTurn?.outcome ?? null) !== null;
  const open = [
    ...issuesOf(review),
    ...(decided ? [] : failedChecksOf(round)),
    ...deferredComments(review).map((c) => issueOfText(`left:${c.id}`, c.commentText, null)),
  ];
  const undecided =
    isLast && review.status === 'in_progress' ? 'Not reviewed yet.' : 'The review did not finish.';
  const noneFixed = correctedByReviewer(review)
    ? 'The reviewer did not say what it fixed.'
    : 'Nothing needed fixing.';
  return (
    <div className="grid grid-cols-2 gap-4" data-testid="turn-issues">
      <IssueColumn
        title={designs ? 'Corrected' : 'Found and fixed'}
        items={fixed}
        tone="text-success"
        empty={decided ? noneFixed : undecided}
        testId="issues-fixed"
      />
      <IssueColumn
        title="Still open"
        items={open}
        tone="text-warning"
        empty={decided ? 'Nothing left open.' : undecided}
        testId="issues-open"
      />
    </div>
  );
}

function ranBesidesTheFix(ran: readonly ActivityRecordRow[]): ActivityRecordRow[] {
  return ran.filter(
    (r) =>
      r.reviewTurn?.role !== 'publish' &&
      (r.activityType !== 'local_verification' || issuesOf(r).length > 0),
  );
}

// Against the round before: fixed (or no longer raised, when nothing ran), still open, new.
function Changes({
  rounds,
  index,
  activityType,
  prev,
  record,
  checkpoint,
}: {
  readonly rounds: readonly StepRoundRecords[];
  readonly index: number;
  readonly activityType: string;
  readonly prev: ActivityRecordRow;
  readonly record: ActivityRecordRow;
  readonly checkpoint: SnapshotCheckpoint | null;
}) {
  const now = issuesAt(rounds, index, activityType);
  const was = issuesAt(rounds, index - 1, activityType);
  const fixed = was.filter((i) => !now.some((n) => sameIssue(i, n)));
  const open = now.filter((i) => was.some((w) => sameIssue(w, i)));
  const added = now.filter((i) => !was.some((w) => sameIssue(w, i)));
  const ran = between(rounds, prev, record);
  const nothingRan = ran.length === 0;
  return (
    <>
      <SinceRound number={index} ran={ran} />
      {readsConcerns(checkpoint) && checkpoint.diff !== null ? (
        <ConcernChanges checkpoint={checkpoint} />
      ) : (
        <div className="grid grid-cols-3 gap-4">
          <IssueColumn
            title={nothingRan ? 'No longer raised' : 'Fixed'}
            items={fixed}
            tone="text-success"
            empty={nothingRan ? 'Nothing dropped.' : 'Nothing fixed.'}
          />
          <IssueColumn
            title="Still open"
            items={open}
            tone="text-warning"
            empty="Nothing carried over."
          />
          <IssueColumn title="New" items={added} tone="text-info" empty="Nothing new." />
        </div>
      )}
    </>
  );
}

// One round's tab: why it happened, its verdict, then what changed since the round before.
export function RoundTab(props: RoundProps) {
  const { rounds, index, activityType } = props;
  const record = recordOfRound(rounds.at(index), activityType);
  if (record === undefined) return null;
  const prev = index > 0 ? recordOfRound(rounds.at(index - 1), activityType) : undefined;
  const isLast = index === rounds.length - 1;
  const v = verdictOf(record, isLast);
  const find = props.findRecord ?? (() => null);
  const review = reviewShownBy(record, find);
  const why = whyRound(props, index);
  const checkpoint = checkpointOfRound(props.gateCheckpoints, [
    record.id,
    ...(rounds.at(index)?.records ?? []).map((seat) => seat.record.id),
  ]);
  const checkpointView =
    checkpoint === null ? null : (
      <CheckpointDiffView
        checkpoint={checkpoint}
        revised={revisedPartsOf(recordIn(rounds, checkpoint.recordId))}
      />
    );
  const details = (
    <>
      <ReviewFlowSummary
        records={recordsOfRounds(rounds)}
        agentNameOf={props.agentNameOf}
        findRecord={props.findRecord}
      />
      {checkpointView !== null &&
        (review === null ? (
          checkpointView
        ) : (
          <Disclosure
            summary="Checkpoint"
            summaryClassName="w-fit text-xs text-muted-foreground"
            data-testid="round-checkpoint"
          >
            <div className="mt-2">{checkpointView}</div>
          </Disclosure>
        ))}
    </>
  );
  return (
    <>
      {why !== null && <WhyBox why={why} />}
      <Outcome
        tone={v.tone}
        sub={correctedByReviewer(record) ? null : firstSentence(str(summaryOf(record)))}
        subFromAgent
      >
        Round {index + 1} of {rounds.length}: {v.word}
      </Outcome>
      {record.reviewTurn?.role === 'publish' && (
        <p className="text-xs text-muted-foreground" data-testid="round-reviewer-revision">
          This round&apos;s {levelWords(record.reviewTurn).work} is a reviewer revision: the
          reviewer corrected it while reviewing, and no separate{' '}
          {levelWords(record.reviewTurn).doer} session ran.
        </p>
      )}
      {review === null && details}
      {prev === undefined &&
        v.word === 'Sent back' &&
        (readsConcerns(checkpoint) && checkpoint.raised.length > 0 ? (
          <RaisedConcerns checkpoint={checkpoint} />
        ) : (
          <IssueColumn
            title="Sent back for"
            items={issuesAt(rounds, index, activityType)}
            tone="text-warning"
            empty="It named nothing to change."
          />
        ))}
      {review !== null && (
        <>
          <TurnIssues review={review} round={rounds.at(index)} isLast={isLast} find={find} />
          {readsConcerns(checkpoint) && checkpoint.previous.length > 0 && (
            <ConcernChanges checkpoint={checkpoint} />
          )}
          {prev !== undefined && (
            <SinceRound number={index} ran={ranBesidesTheFix(between(rounds, prev, record))} />
          )}
          {details}
        </>
      )}
      {review === null && prev !== undefined && (
        <Changes
          rounds={rounds}
          index={index}
          activityType={activityType}
          prev={prev}
          record={record}
          checkpoint={checkpoint}
        />
      )}
    </>
  );
}

// A record the step's rounds hold, by id; null when none does (a delivery made at the step that
// opened the gate).
function recordIn(rounds: readonly StepRoundRecords[], id: string): ActivityRecordRow | null {
  for (const round of rounds) {
    const seat = round.records.find((s) => s.record.id === id);
    if (seat !== undefined) return seat.record;
  }
  return null;
}
