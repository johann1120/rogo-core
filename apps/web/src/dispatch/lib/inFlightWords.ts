// The Dashboard's words, pure (_plans/initiatives-and-epics/detailed-design-stage3.md,
// 6a "The api sends facts; the web turns them into words", and 6d). The api
// says what waits and why as facts (an attention's kind and its fields; what can be
// done about it is the item's `offers`, rendered by `ItemOffers`); this module says it
// as a person reads it, as
// `intake-words.ts` does for the intake screen. The components render these;
// the rules live here, tested alone.
//
// Principle 2: a wait is named by the verb the person owes ("Review the
// design", "Answer 3 questions", "Approve 1 change request", "Start CR-42").
// Principle 4: stuck says why, and what clears it.

import {
  type Attention,
  type InFlightChangeRequestItem,
  type InFlightIntakeItem,
  type InFlightLiveItem as InFlightItem,
  type InFlightOutage,
  type InFlightLiveView as InFlightView,
  STATIONS,
  type StationId,
} from '@rogo/api-schemas';
import { countOf, formatDuration, listOf } from '@rogo/api-schemas/primitives';
import { grafanaLogsHref } from '@/run-insights/lib/grafanaLinks';
import type { WaitLateness } from '@/shared/lib/status';

// ── Time ────────────────────────────────────────────────────────────────────

/** "just now", "14 min", "1 h 5 min", "3 days". */
export function formatAge(ms: number): string {
  return formatDuration(ms, { style: 'age' });
}

/** "just now", "14 min ago". */
export function formatAgo(ms: number): string {
  return formatDuration(ms, { style: 'ago' });
}

/** How long since an ISO time, never negative (a clock a little ahead reads as now). */
export function msSince(iso: string, nowMs: number): number {
  const then = Date.parse(iso);
  return Number.isNaN(then) ? 0 : Math.max(0, nowMs - then);
}

/** A wait on a person: late after `waitLateMs`, overdue after `waitOverdueMs`. */
export function lateness(ms: number, thresholds: InFlightView['thresholds']): WaitLateness {
  if (ms >= thresholds.waitOverdueMs) return 'overdue';
  if (ms >= thresholds.waitLateMs) return 'late';
  return 'ok';
}

// ── Small words ─────────────────────────────────────────────────────────────

function lowerFirst(text: string): string {
  return text === '' ? text : text.charAt(0).toLowerCase() + text.slice(1);
}

/**
 * What a row is called: a change request by its number and title; an intake by its work item's
 * number (else "Intake N") and "Intake N". The list, the monitor and the peek all name it so.
 */
export function itemName(
  item:
    | { readonly type: 'intake'; readonly number: number }
    | { readonly type: 'change_request'; readonly displayNumber: string; readonly title: string },
  work: { readonly displayNumber: string } | null | undefined,
): { number: string; title: string } {
  if (item.type === 'change_request') return { number: item.displayNumber, title: item.title };
  const intake = `Intake ${String(item.number)}`;
  return { number: work?.displayNumber ?? intake, title: intake };
}

export function stationLabel(station: StationId): string {
  return STATIONS.find((s) => s.id === station)?.label ?? station;
}

// What a review activity reviews, by its type (`design_review_l3` → design).
function reviewed(activityType: string): string | null {
  if (activityType.startsWith('detailed_design_review')) return 'detailed design';
  if (activityType.startsWith('design_review')) return 'design';
  if (activityType.startsWith('plan_review')) return 'plan';
  if (activityType.startsWith('code_review')) return 'code';
  if (activityType === 'cr_reviewer') return 'change request';
  return null;
}

// Who asks in a hosted session, by the step's activity type.
const SESSION_ROLE = new Map<string, string>([
  ['solution_architect', 'architect'],
  ['detailed_design', 'designer'],
  ['release_planner', 'planner'],
  ['request_intake', 'analyst'],
  ['phase_planner', 'phase planner'],
]);

function levelOf(activityType: string): number | null {
  const match = /_l(\d)$/.exec(activityType);
  return match === null ? null : Number(match[1]);
}

// "Code review, phase 2 of 3".
function whereWords(cr: InFlightChangeRequestItem): string {
  const { phase } = cr.step;
  return phase === undefined
    ? cr.step.label
    : `${cr.step.label}, phase ${String(phase.number)} of ${String(phase.of)}`;
}

// ── Actions ─────────────────────────────────────────────────────────────────

// The links the web adds beside an attention's offers: a quiet step's Logs, and an intake's own.
export type WordedActionKind = 'logs' | 'answer' | 'review_proposal';

export interface WordedAction {
  readonly kind: WordedActionKind;
  readonly label: string;
  readonly href: string;
  /** It opens outside this app: VS Code, Grafana. */
  readonly external: boolean;
}

// ── What waits, and why ─────────────────────────────────────────────────────

export interface AttentionWords {
  /** The verb the person owes, in bold: "Review the design". */
  readonly verb: string;
  /** One line of why. */
  readonly why: string;
  /** Stuck only: what clears it. */
  readonly clears: string | null;
  /** Its buttons, the first the primary one. */
  readonly actions: readonly WordedAction[];
}

export interface WordsContext {
  /** Grafana's base URL, for a quiet step's Logs. */
  readonly grafanaUrl: string;
  /** A change request's display number by id, for what a draft comes after. */
  readonly displayNumberOf: (id: string) => string | null;
}

function ticketWords(
  cr: InFlightChangeRequestItem,
  attention: Extract<Attention, { ticketId: string }>,
): Pick<AttentionWords, 'verb' | 'why'> {
  const label = cr.step.label;
  const noun = reviewed(attention.activityType);
  const level = levelOf(attention.activityType);
  const levelWords = level === null ? 'A review' : `A level ${String(level)} review`;
  switch (attention.kind) {
    case 'ticket_review': {
      return {
        verb: noun === null ? `Review ${lowerFirst(label)}` : `Review the ${noun}`,
        why: `${levelWords}, waiting for your verdict.`,
      };
    }
    case 'ticket_task': {
      return {
        verb: `Finish ${lowerFirst(label)}`,
        why: 'A step for a person: mark it done when it is.',
      };
    }
    case 'ticket_session': {
      const role = SESSION_ROLE.get(attention.activityType);
      return {
        verb: role === undefined ? `Answer ${lowerFirst(label)}` : `Answer the ${role}`,
        why: `${label} asks you in a hosted session.`,
      };
    }
    // A run asked the person (_plans/mvp-rework/05-asking-the-person.md).
    case 'ticket_ask': {
      return {
        verb: "Answer the agent's question",
        why: `${label} stopped to ask you; it goes on once you answer.`,
      };
    }
    case 'ticket_editor': {
      return {
        verb: noun === null ? `Work on ${lowerFirst(label)}` : `Review the ${noun}`,
        why:
          noun === null
            ? 'Done in your editor and delivered with /rogo-verdict.'
            : `${levelWords}, done in your editor and delivered with /rogo-verdict.`,
      };
    }
  }
}

function changeRequestWords(
  cr: InFlightChangeRequestItem,
  attention: Attention,
  context: WordsContext,
): Omit<AttentionWords, 'actions'> {
  const label = cr.step.label;
  switch (attention.kind) {
    case 'ticket_review':
    case 'ticket_task':
    case 'ticket_session':
    case 'ticket_editor':
    case 'ticket_ask': {
      return { ...ticketWords(cr, attention), clears: null };
    }
    case 'draft_ready': {
      const after = cr.after
        .map((id) => context.displayNumberOf(id))
        .filter((name): name is string => name !== null);
      let why = 'Nothing is ordered before it, so it can start.';
      if (after.length > 0) why = `${listOf(after)} finished, so it can start.`;
      else if (cr.after.length > 0)
        why = 'Everything ordered before it has finished, so it can start.';
      return { verb: `Start ${cr.displayNumber}`, why, clears: null };
    }
    case 'gate_parked': {
      const budget = cr.step.cycle === undefined ? '' : ` ${String(cr.step.cycle.of)}`;
      const reason = attention.reason === null ? '.' : `: ${attention.reason}`;
      if (attention.parkedBecause === 'person') {
        return {
          verb: `${attention.gateLabel} is not converging`,
          why: `Its reviews keep sending the same work back${reason}`,
          clears: 'Revising again, overriding the review or redoing the work clears it.',
        };
      }
      return {
        verb: `${attention.gateLabel} did not pass`,
        why: `It ran out of its${budget} review cycles${reason}`,
        clears: 'Overriding the review or redoing the work clears it.',
      };
    }
    case 'step_failed': {
      return {
        verb: `${label} failed`,
        why: attention.reason ?? 'It stopped without a reason recorded.',
        clears: 'Resume clears it once the cause is fixed.',
      };
    }
    case 'session_capped': {
      return {
        verb: `${label} hit its session cap`,
        why: attention.reason,
        clears: 'Resume clears it.',
      };
    }
    // _plans/merge-conflict-with-main.md 3.4: the reason names the target and the files.
    case 'base_conflict': {
      return {
        verb: 'Merge conflict',
        why: attention.reason,
        clears: 'Deciding every conflict and merging clears it — or Redo, or Cancel.',
      };
    }
    case 'quiet': {
      const { phase } = cr.step;
      const running =
        phase === undefined
          ? 'It is still running, but the'
          : `Phase ${String(phase.number)} of ${String(phase.of)} is still running, but the`;
      return {
        verb: `${label} has gone quiet`,
        why: `${running} model has not taken a turn or called a tool for ${formatAge(attention.quietForMs)}.`,
        clears: 'The next model turn clears it.',
      };
    }
    case 'not_picked_up': {
      return {
        verb: `Nothing picks up ${lowerFirst(label)}`,
        why: `It was scheduled ${formatAgo(attention.waitingForMs)} and no worker has started it.`,
        clears: 'A worker taking it clears it.',
      };
    }
    case 'cannot_replay': {
      return {
        verb: 'The workflow cannot go on',
        why: attention.reason ?? 'Its workflow task keeps failing.',
        clears:
          'Redo from this step clears it: it stops the run and starts the next one on the current code.',
      };
    }
    case 'owner_hold': {
      return {
        verb: `${cr.displayNumber} is on hold by the product owner`,
        why: 'Its turn has come; the product owner put the request on hold.',
        clears: 'The product owner resuming it on the site clears it.',
      };
    }
    case 'after_ended': {
      const ended = attention.ended.map(
        (e) => `${e.displayNumber} ${e.status === 'failed' ? 'failed' : 'was cancelled'}`,
      );
      return {
        verb: `${cr.displayNumber} waits on work that ended`,
        why: `${listOf(ended)}.`,
        clears: 'Starting it anyway, or cancelling it, clears it.',
      };
    }
    case 'paused_long': {
      return {
        verb: `Paused for ${formatAge(attention.pausedForMs)}`,
        why: `Paused at ${lowerFirst(label)}; nobody has resumed it.`,
        clears: 'Resume clears it.',
      };
    }
    // A person stepped into a running step (04-join-any-session).
    case 'stepped_in': {
      return {
        verb: `${attention.by} stepped in`,
        why: `${attention.by} stopped ${lowerFirst(label)} to talk with it.`,
        clears: 'Carry on clears it.',
      };
    }
    case 'stepped_in_long': {
      return {
        verb: `Stepped in for ${formatAge(attention.steppedInForMs)}`,
        why: `${attention.by} stepped into ${lowerFirst(label)} and has not carried on.`,
        clears: 'Carry on, Redo or Cancel clears it.',
      };
    }
  }
}

function intakeWords(intake: InFlightIntakeItem): AttentionWords | null {
  if (intake.state !== 'yours') return null;
  if (intake.status === 'asking') {
    return {
      verb: `Answer ${countOf(intake.questionsWaiting, 'question')}`,
      why: 'The analyst read the code and has a first draft; your answers change it.',
      clears: null,
      actions: [{ kind: 'answer', label: 'Answer', href: intake.href, external: false }],
    };
  }
  return {
    verb:
      intake.proposes === null
        ? 'Approve the proposal'
        : `Approve ${countOf(intake.proposes, 'change request')}`,
    why: 'The proposal is submitted; nothing is created until you approve it.',
    clears: null,
    actions: [
      {
        kind: 'review_proposal',
        label: 'Review the proposal',
        href: intake.href,
        external: false,
      },
    ],
  };
}

/**
 * A ready draft the Dispatcher's report holds: its order lets it start, but it waits all the same,
 * so the callout says it is held rather than "Start". The held note beneath names what for.
 */
export function heldDraftWords(
  words: AttentionWords,
  cr: InFlightChangeRequestItem,
  reason: 'overlap' | 'code_map_invalid',
): AttentionWords {
  const why =
    reason === 'overlap'
      ? 'Its order lets it start, but it overlaps started work, so it waits until that work lands.'
      : 'Its order lets it start, but its repository’s code map is invalid, so whether it overlaps started work cannot be told.';
  return { ...words, verb: `${cr.displayNumber} is held`, why };
}

/** What waits on this item, or why it is stuck, in words; null when nothing does. */
export function attentionWords(item: InFlightItem, context: WordsContext): AttentionWords | null {
  if (item.type === 'intake') return intakeWords(item);
  const attention = item.attention;
  if (attention === null) return null;
  // What can be done is the item's offers; the web adds only a quiet step's Logs.
  const actions: WordedAction[] = [];
  if (attention.kind === 'quiet' && attention.correlationId !== null) {
    actions.push({
      kind: 'logs',
      label: 'Logs',
      href: grafanaLogsHref(context.grafanaUrl, attention.correlationId),
      external: true,
    });
  }
  return { ...changeRequestWords(item, attention, context), actions };
}

// ── A row: where it is, and for how long ────────────────────────────────────

export interface RowWords {
  readonly l1: string;
  readonly l2: string;
  /** Over its step's typical time: "usually 20 min". */
  readonly slow: string | null;
}

const INTAKE_DOING = new Map<InFlightIntakeItem['status'], string>([
  ['reading', 'Reading the code'],
  ['drafting', 'Drafting a proposal'],
  ['approving', 'Creating the change requests'],
]);

function intakeRowWords(intake: InFlightIntakeItem, age: string): RowWords {
  if (intake.state === 'yours') {
    return {
      l1: 'Waiting for you',
      l2: `${intake.status === 'asking' ? 'Questions' : 'Proposal'}, ${age}`,
      slow: null,
    };
  }
  return { l1: INTAKE_DOING.get(intake.status) ?? 'Shaping the work', l2: age, slow: null };
}

function movingWords(cr: InFlightChangeRequestItem, age: string): RowWords {
  const { cycle } = cr.step;
  const cycleWords =
    cycle !== undefined && cycle.number > 1
      ? `, cycle ${String(cycle.number)} of ${String(cycle.of)}`
      : '';
  return {
    l1: whereWords(cr),
    l2: `${age}${cycleWords}`,
    slow: cr.slow === null ? null : `usually ${formatAge(cr.slow.typicalMs)}`,
  };
}

function changeRequestRowWords(
  cr: InFlightChangeRequestItem,
  age: string,
  nowMs: number,
  outage: InFlightOutage | null,
): RowWords {
  const where = whereWords(cr);
  const { phase } = cr.step;
  switch (cr.state) {
    case 'yours': {
      return { l1: 'Waiting for you', l2: `${where}, ${age}`, slow: null };
    }
    case 'stuck': {
      const phaseWords =
        phase === undefined ? '' : `Phase ${String(phase.number)} of ${String(phase.of)}, `;
      return {
        l1: `Stuck: ${lowerFirst(cr.step.label)}`,
        l2: `${phaseWords}for ${age}`,
        slow: null,
      };
    }
    case 'queued': {
      const on = cr.waitsOn.map((after) => after.displayNumber);
      return {
        l1: 'Queued',
        l2: on.length === 0 ? 'waiting its turn' : `after ${listOf(on)}`,
        slow: null,
      };
    }
    case 'held': {
      return { l1: `Held: ${outage?.label ?? 'an outage'}`, l2: `${where}, ${age}`, slow: null };
    }
    case 'paused': {
      return { l1: 'Paused', l2: `${where}, for ${age}`, slow: null };
    }
    case 'done': {
      return {
        l1: cr.done?.merged === true ? 'Merged' : 'Done, PR open',
        l2: cr.done === null ? '' : formatAgo(msSince(cr.done.at, nowMs)),
        slow: null,
      };
    }
    case 'moving': {
      return movingWords(cr, age);
    }
  }
}

/** Where a row is and for how long: "Code review, phase 2 of 3" / "14 min". */
export function rowWords(
  item: InFlightItem,
  nowMs: number,
  outage: InFlightOutage | null,
): RowWords {
  const age = formatAge(msSince(item.since, nowMs));
  return item.type === 'intake'
    ? intakeRowWords(item, age)
    : changeRequestRowWords(item, age, nowMs, outage);
}

/** What a rail says beside its mark: a queued row's wait, an intake's doing. */
export function railNote(item: InFlightItem): string | null {
  if (item.type === 'intake') {
    switch (item.status) {
      case 'reading':
      case 'drafting': {
        return 'reading the code, drafting a proposal';
      }
      case 'asking': {
        return `${countOf(item.questionsWaiting, 'question')} before it can propose`;
      }
      case 'submitted': {
        return item.proposes === null
          ? 'a proposal, nothing created yet'
          : `proposes ${countOf(item.proposes, 'change request')}, nothing created yet`;
      }
      case 'approving': {
        return 'creating the change requests';
      }
    }
  }
  if (item.state !== 'queued') return null;
  // Readiness waits for completed, merged or not (6b): "finishes", not "merges". A work item it
  // waits on with no change request yet says so (stage 4, 7a).
  const on = item.waitsOn
    .filter((ref) => ref.kind === 'change_request')
    .map((cr) => cr.displayNumber);
  const items = item.waitsOn
    .filter((ref) => ref.kind === 'work_item')
    .map((wi) => wi.displayNumber);
  const parts = [
    ...(on.length === 0 ? [] : [`${listOf(on)} ${on.length === 1 ? 'finishes' : 'finish'}`]),
    ...(items.length === 0
      ? []
      : [`${listOf(items)} ${items.length === 1 ? 'has' : 'have'} a change request that finishes`]),
  ];
  if (parts.length === 0) return null;
  return `starts when ${parts.join(' and ')}`;
}
