// The in-flight adapter (_plans/change-request-agent-interface.md, 1.3): one change request's
// in-flight outcome — its state and `attention` as PipelineView and the in-flight composition
// decided them (`core/pipeline/in-flight/rules/`, `dispatch/core/in-flight/view.ts`) — turned
// into the agent interface's facts: the cause with the identity of what it waits on, one plain
// sentence, and the tool an agent would call next. Pure: the read tools, the policy (3.1) and the
// signal watch (5.2) all read the same facts, so none of them can disagree.
//
// Intake items are not change requests: this handles change request items only.

import type {
  ActionOffer,
  Attention,
  CrCause,
  CrFacts,
  InFlightChangeRequest,
} from '@rogo/api-schemas';
import { formatDuration } from '@rogo/api-schemas/primitives';

import { dispatcherPauseWords } from '../../../shared/core/ports/DispatcherPauses.port.js';
import { reasonForPeople } from '../domain/completion-reason-text.js';
import { type CauseWords, causeWords, crNextActionOf } from '../next-actions/next-action-view.js';
import { saysCause } from './attempt.js';

// What the caller may add that the in-flight item does not carry. Each one sharpens a cause's
// identity; without it the identity falls back to the step. Every caller that computes a cause key
// supplies it through `factsExtraOf` (`facts-extra.ts`), so the read tools and the signal watch
// key one cause alike.
export interface FactsExtra {
  // `step_failed`: the failed activity record and its attempt, for an item whose attention does not
  // name it (`attention.failedRecord` wins when it does).
  failedRecord?: { id: string; attemptNumber: number } | null;
  // `cannot_replay`, `not_picked_up`: the workflow run the step waits in.
  workflowRunId?: string | null;
  // `gate_parked`: the phase's id, when the gate is a phase's.
  phaseId?: string | null;
  // `step_failed`: the innermost message of the failed record's cause chain
  // (`activity_records.error_detail`; _plans/cr-diagnosis-finds-the-cause.md 2.3) — what actually
  // failed. The sentence names it when the reason does not already. Never part of the key.
  innermostCause?: string | null;
  // A paused one: the Dispatcher's own pause and what it waits for (display numbers); null or
  // absent — a person's pause (_plans/dispatcher-keeps-work-moving.md 5.3).
  dispatcherPause?: { waitsFor: string[] } | null;
  // What the subject its cause waits on offers, keep-first (_plans/next-actions.md 4.3, 4.5, 5.2):
  // a park's, a ticket's, an ask's. Its next action is then the primary one; absent or empty, the
  // cause's tool.
  causeOffers?: readonly ActionOffer[];
}

// The causes a next-actions subject answers: a park's, a ticket's and an ask's. Their next action is
// the subject's primary offer once it is known.
const SUBJECT_CAUSES: ReadonlySet<CrCause['kind']> = new Set<CrCause['kind']>([
  'gate_parked',
  'step_failed',
  'session_capped',
  'ticket_review',
  'ticket_task',
  'ticket_session',
  'ticket_editor',
  'ticket_ask',
]);

// What a cause becomes on the signal side (plan 5.2). Terminal outcomes (`ended`, `finished`)
// come from the workflow's events, not from a cause, and are the watch's.
export type CrSignalKind = 'needs_you' | 'stuck' | 'failed' | 'stranded' | 'ready';

export interface CrSignalCause {
  key: string;
  kind: CrCause['kind'];
  signal: CrSignalKind;
}

// `null`: no signal — a person's step-in is theirs, and they are there (04-join-any-session).
const SIGNAL_OF: Record<CrCause['kind'], CrSignalKind | null> = {
  ticket_review: 'needs_you',
  ticket_task: 'needs_you',
  ticket_session: 'needs_you',
  ticket_editor: 'needs_you',
  // A run asked the person (05-asking-the-person): like every other wait for a person.
  ticket_ask: 'needs_you',
  gate_parked: 'needs_you',
  session_capped: 'needs_you',
  base_conflict: 'needs_you',
  quiet: 'stuck',
  paused_long: 'stuck',
  step_failed: 'failed',
  not_picked_up: 'stranded',
  cannot_replay: 'stranded',
  draft_ready: 'ready',
  after_ended: 'ready',
  owner_hold: null,
  stepped_in: null,
  stepped_in_long: 'stuck',
};

export function factsOf(item: InFlightChangeRequest, extra: FactsExtra = {}): CrFacts {
  const cause = causeOf(item, extra);
  const words = cause === null ? wordsOfState(item, extra) : wordsOfCause(item, cause, extra);
  const { says } = words;
  const decided = cause !== null && SUBJECT_CAUSES.has(cause.kind);
  return {
    ...(item.mergeOrders === undefined ? {} : { mergeOrders: item.mergeOrders }),
    changeRequestId: item.id,
    displayNumber: item.displayNumber,
    status: item.status,
    state: item.state,
    step: {
      activityType: item.step.activityType,
      label: item.step.label,
      phase: item.step.phase ?? null,
      cycle: item.step.cycle ?? null,
    },
    cause,
    says,
    nextAction: crNextActionOf(words.next, extra.causeOffers ?? [], decided),
    since: item.since,
  };
}

// The cause's stable key; null when nothing holds the change request.
export function causeKeyOf(facts: CrFacts): string | null {
  return facts.cause?.key ?? null;
}

// The signal a cause raises (plan 5.2). `held` raises none: the system status covers outages.
export function signalCauseOf(facts: CrFacts): CrSignalCause | null {
  if (facts.state === 'held' || facts.cause === null) return null;
  const signal = SIGNAL_OF[facts.cause.kind];
  return signal === null ? null : { key: facts.cause.key, kind: facts.cause.kind, signal };
}

// ── the cause and its identity ──────────────────────────────────────────────

type Identity<K extends CrCause['kind']> = Extract<CrCause, { kind: K }>['identity'];

function causeOf(item: InFlightChangeRequest, extra: FactsExtra): CrCause | null {
  const attention = item.attention;
  if (attention === null) return null;
  const step = {
    activityType: item.step.activityType,
    phase: item.step.phase?.number ?? null,
  };
  const make = <K extends CrCause['kind']>(kind: K, identity: Identity<K>): CrCause =>
    ({ kind, identity, key: keyOf(item.id, kind, identity) }) as CrCause;
  switch (attention.kind) {
    case 'ticket_review':
    case 'ticket_task':
    case 'ticket_session':
    case 'ticket_editor':
    case 'ticket_ask': {
      return make(attention.kind, {
        ticketId: attention.ticketId,
        activityType: attention.activityType,
      });
    }
    case 'draft_ready': {
      return make('draft_ready', { changeRequestId: item.id });
    }
    case 'owner_hold': {
      return make('owner_hold', { changeRequestId: item.id, heldAt: attention.heldAt });
    }
    case 'after_ended': {
      return make('after_ended', {
        changeRequestId: item.id,
        ended: attention.ended.map((e) => e.id).toSorted((a, b) => a.localeCompare(b)),
      });
    }
    case 'gate_parked': {
      return make('gate_parked', {
        ...step,
        producer: attention.producer,
        phaseId: extra.phaseId ?? null,
        gateLabel: attention.gateLabel,
        cycle: item.step.cycle?.number ?? null,
      });
    }
    case 'step_failed': {
      // The attention names its failed record (3.2); the caller's `extra` only for an item from
      // before it did.
      const failed = attention.failedRecord ?? extra.failedRecord ?? null;
      return make('step_failed', {
        ...step,
        failedRecordId: failed?.id ?? null,
        attempt: failed?.attemptNumber ?? null,
      });
    }
    case 'session_capped':
    case 'base_conflict': {
      return make(attention.kind, { ...step, parkedAt: item.since });
    }
    case 'quiet': {
      // `since` is the quiet step's last sign of progress: a new spell after progress is a new
      // cause.
      return make('quiet', {
        correlationId: attention.correlationId,
        activityType: item.step.activityType,
        quietSince: item.since,
      });
    }
    case 'not_picked_up':
    case 'cannot_replay': {
      return make(attention.kind, { ...step, workflowRunId: extra.workflowRunId ?? null });
    }
    case 'paused_long': {
      return make('paused_long', { ...step, pausedAt: item.since });
    }
    case 'stepped_in':
    case 'stepped_in_long': {
      return make(attention.kind, { ...step, stepInId: attention.stepInId, by: attention.by });
    }
  }
}

// `<changeRequestId>:<kind>:<field>=<value>|…`, fields in name order. Equal identities give equal
// keys; any field that moves — another ticket, the next cycle, the next attempt — gives another.
type IdentityValue = string | number | readonly string[] | null;

function keyOf(
  changeRequestId: string,
  kind: string,
  identity: Record<string, IdentityValue>,
): string {
  const fields = Object.entries(identity)
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => `${name}=${keyPart(value)}`);
  return `${changeRequestId}:${kind}:${fields.join('|')}`;
}

function keyPart(value: IdentityValue): string {
  if (value === null) return '-';
  if (typeof value === 'object') return value.join(',');
  return String(value);
}

// ── the words ───────────────────────────────────────────────────────────────

interface Words {
  says: string;
  // The cause's own words for what to do; the next action is their view with the offers
  // (`crNextActionOf`).
  next: CauseWords;
}

// The parts that are there, joined, as one sentence — a reason that already ends one (an error
// message often does) gets no second stop.
function sentence(...parts: (string | null)[]): string {
  const text = parts.filter((p) => p !== null).join('');
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

// `prefix` and the value, or nothing when there is no value.
function opt(prefix: string, value: string | null | undefined): string | null {
  return value === null || value === undefined ? null : `${prefix}${value}`;
}

type Of<K extends CrCause['kind']> = Extract<CrCause, { kind: K }>;
// An intersection, not `Extract`: the ticket attentions share one member whose kind is a union.
type AttentionOf<K extends Attention['kind']> = Attention & { kind: K };

// The attention of this kind, when the item's attention is it.
function attentionOf<K extends Attention['kind']>(
  item: InFlightChangeRequest,
  kind: K,
): AttentionOf<K> | null {
  const attention = item.attention;
  return attention?.kind === kind ? (attention as AttentionOf<K>) : null;
}

const TICKET_ASKS = {
  ticket_review: "waits for a person's review",
  ticket_task: 'waits for a person to do their part',
  ticket_session: 'waits for a person in a hosted session',
  ticket_editor: 'waits for a person working in their own editor',
  ticket_ask: "waits for a person to answer the agent's question",
} as const;

function ticketWords(
  item: InFlightChangeRequest,
  cause: Of<'ticket_review' | 'ticket_task' | 'ticket_session' | 'ticket_editor' | 'ticket_ask'>,
): Words {
  const says = sentence(
    item.displayNumber,
    ` ${TICKET_ASKS[cause.kind]} `,
    stepWords(item),
    ` (ticket ${cause.identity.ticketId})`,
  );
  switch (cause.kind) {
    case 'ticket_review': {
      return {
        says,
        next: causeWords(
          'approve',
          'Approve or reject the review; either asks a person first (your editor asks you before it runs).',
          ['reject'],
        ),
      };
    }
    case 'ticket_task': {
      return {
        says,
        next: causeWords(
          'answer_ticket',
          'Answer the ticket, or approve or reject it; each asks a person first (your editor asks you before it runs).',
          ['approve', 'reject'],
        ),
      };
    }
    case 'ticket_session': {
      return {
        says,
        next: causeWords(
          null,
          'Hand the operator the session link; cancel_session ends the session instead.',
          ['cancel_session'],
          attentionOf(item, 'ticket_session')?.href ?? null,
        ),
      };
    }
    // A person's answer: `answer_ask` on their card, or the CR page's form.
    case 'ticket_ask': {
      return {
        says,
        next: causeWords(
          'answer_ask',
          "Answer the agent's question with answer_ask (it asks the person first; a call with wrong items lists the ask's items), or hand the operator the change request's page.",
          [],
          attentionOf(item, 'ticket_ask')?.href ?? null,
        ),
      };
    }
    case 'ticket_editor': {
      const attention = attentionOf(item, 'ticket_editor');
      return {
        says,
        next: causeWords(
          null,
          'Hand the operator the editor link; cancel_session ends the session instead.',
          ['cancel_session'],
          attention === null ? null : (attention.editorHref ?? attention.href),
        ),
      };
    }
  }
}

const RECOVER = causeWords(
  'recover_cr',
  'Recover the change request; this asks a person first (your editor asks you before it runs).',
  ['explain_cr'],
);

// Each cause's sentence and next action, by kind.
const WORDS: {
  [K in CrCause['kind']]: (item: InFlightChangeRequest, cause: Of<K>, extra: FactsExtra) => Words;
} = {
  ticket_review: ticketWords,
  ticket_task: ticketWords,
  ticket_session: ticketWords,
  ticket_editor: ticketWords,
  ticket_ask: ticketWords,
  draft_ready: (item) => ({
    says: sentence(item.displayNumber, ' is a draft whose turn has come; it can start'),
    next: causeWords('start_ready_draft', 'Start the draft.', ['dispatch_check']),
  }),
  owner_hold: (item) => ({
    says: sentence(
      item.displayNumber,
      ' is a draft whose turn has come; it is on hold by the product owner and starts when they resume it',
    ),
    next: causeWords(null, 'Leave it: the product owner resumes it from the site.', ['explain_cr']),
  }),
  after_ended: (item, cause) => ({
    says: sentence(
      item.displayNumber,
      ' is a draft that comes after work that failed or was cancelled (',
      cause.identity.ended.join(', '),
      '); a person decides whether it still starts',
    ),
    next: causeWords(
      'start_cr',
      'Start it anyway, or delete the draft; each asks a person first (your editor asks you before it runs).',
      ['delete_draft'],
    ),
  }),
  gate_parked: (item, cause) => {
    const { gateLabel, cycle, producer } = cause.identity;
    const redoFrom = producer ?? 'the producer';
    const round = cycle === null ? null : String(cycle);
    return {
      says:
        attentionOf(item, 'gate_parked')?.parkedBecause === 'person'
          ? sentence(
              item.displayNumber,
              ` waits on a person: the ${gateLabel} gate is not converging`,
              opt(' at round ', round),
            )
          : sentence(
              item.displayNumber,
              ` is parked: the ${gateLabel} gate ran out of rounds`,
              opt(' after round ', round),
            ),
      next: causeWords(
        'approve',
        `Approve overrides the review; reject redoes the work from the ${redoFrom} step. Both ask a person first (your editor asks you before it runs).`,
        ['reject', 'redo_preview'],
      ),
    };
  },
  step_failed: (item, cause, extra) => {
    const { attempt } = cause.identity;
    // A completion park's recorded reason, as people read it, on one line.
    const reason = reasonForPeople(attentionOf(item, 'step_failed')?.reason ?? null)?.replaceAll(
      '\n',
      ' ',
    );
    const says = sentence(
      item.displayNumber,
      ' is parked: a step failed ',
      stepWords(item),
      opt(' on attempt ', attempt === null ? null : String(attempt)),
      opt(': ', reason),
    );
    // The innermost cause (cr-diagnosis-finds-the-cause 2.3), unless the reason already says it.
    const inner = extra.innermostCause ?? null;
    const named = inner === null || inner === '' || saysCause(reason, inner);
    return {
      says: named ? says : `${says} ${sentence('The cause: ', inner)}`,
      next: causeWords('retry_step', 'Retry the failed step.', ['explain_cr', 'cr_logs']),
    };
  },
  session_capped: (item) => ({
    says: sentence(
      item.displayNumber,
      ' is parked: the session ',
      stepWords(item),
      ' ran out of its budget or turns',
    ),
    next: causeWords('retry_step', 'Run the step again.', ['explain_cr', 'cr_timing']),
  }),
  base_conflict: (item) => ({
    says: sentence(
      item.displayNumber,
      ' is parked on a merge conflict with its target branch ',
      stepWords(item),
      opt(': ', attentionOf(item, 'base_conflict')?.reason),
    ),
    next: causeWords(
      'resolve_conflict',
      'Decide each conflict and merge; this asks a person first (your editor asks you before it runs).',
      ['conflict_status'],
    ),
  }),
  quiet: (item) => {
    const quietFor = attentionOf(item, 'quiet')?.quietForMs;
    return {
      says: sentence(
        item.displayNumber,
        ' has made no progress ',
        stepWords(item),
        opt(' for ', quietFor === undefined ? null : duration(quietFor)),
      ),
      next: causeWords('explain_cr', 'Look at what the step is doing.', [
        'cr_transcript',
        'cr_logs',
        'cr_events',
      ]),
    };
  },
  not_picked_up: (item) => {
    const waiting = attentionOf(item, 'not_picked_up')?.waitingForMs;
    return {
      says: sentence(
        item.displayNumber,
        ' has a step ',
        stepWords(item),
        ' that no worker has picked up',
        opt(' for ', waiting === undefined ? null : duration(waiting)),
      ),
      next: RECOVER,
    };
  },
  cannot_replay: (item) => ({
    says: sentence(
      item.displayNumber,
      "'s workflow cannot replay its history against the current code",
      opt(': ', attentionOf(item, 'cannot_replay')?.reason),
    ),
    next: RECOVER,
  }),
  // A person stepped in (04-join-any-session): only they can carry it on, from its thread.
  stepped_in: (item, cause) => ({
    says: sentence(
      item.displayNumber,
      ' waits on ',
      cause.identity.by,
      ', who stepped in ',
      stepWords(item),
      ' and has not carried on',
    ),
    next: causeWords(
      null,
      'Leave it: the person who stepped in carries it on from the run’s thread.',
      ['explain_cr'],
    ),
  }),
  stepped_in_long: (item, cause) => {
    const forMs = attentionOf(item, 'stepped_in_long')?.steppedInForMs;
    return {
      says: sentence(
        item.displayNumber,
        ' has waited on ',
        cause.identity.by,
        ', who stepped in ',
        stepWords(item),
        opt(', for ', forMs === undefined ? null : duration(forMs)),
      ),
      next: causeWords(
        null,
        'Ask the person who stepped in to carry it on, or redo or cancel it.',
        ['explain_cr'],
      ),
    };
  },
  paused_long: (item, _cause, extra) => {
    const pausedFor = attentionOf(item, 'paused_long')?.pausedForMs;
    const byDispatcher = extra.dispatcherPause;
    if (byDispatcher != null) {
      const { reason, clears } = dispatcherPauseWords(byDispatcher.waitsFor);
      return {
        says: sentence(
          item.displayNumber,
          ' has been paused by the Dispatcher ',
          stepWords(item),
          opt(' for ', pausedFor === undefined ? null : duration(pausedFor)),
          ': ',
          reason,
        ),
        next: causeWords(null, `${clears}.`, ['explain_cr']),
      };
    }
    return {
      says: sentence(
        item.displayNumber,
        ' has been paused ',
        stepWords(item),
        opt(' for ', pausedFor === undefined ? null : duration(pausedFor)),
      ),
      next: causeWords('resume_cr', 'Resume it, if the reason it was paused is gone.', [
        'explain_cr',
      ]),
    };
  },
};

function wordsOfCause(item: InFlightChangeRequest, cause: CrCause, extra: FactsExtra): Words {
  // The table is keyed by kind; TypeScript cannot pair a union's member with its entry.
  const words = WORDS[cause.kind] as (
    item: InFlightChangeRequest,
    cause: CrCause,
    extra: FactsExtra,
  ) => Words;
  return words(item, cause, extra);
}

function wordsOfState(item: InFlightChangeRequest, extra: FactsExtra = {}): Words {
  const cr = item.displayNumber;
  const at = stepWords(item);
  switch (item.state) {
    case 'moving': {
      return {
        says: sentence(cr, ' is moving ', at),
        next: causeWords(null, 'Nothing to do; it runs.'),
      };
    }
    case 'queued': {
      return {
        says: sentence(cr, ' is a draft waiting for what it comes after'),
        next: causeWords(null, 'Nothing to do until what it comes after is done.'),
      };
    }
    case 'held': {
      return {
        says: sentence(cr, ' is held ', at, ' by an outage; it goes on by itself when it ends'),
        next: causeWords(null, 'Nothing to do here; the system status says what is down.'),
      };
    }
    case 'paused': {
      // Waiting at its stop point is no person's pause (_plans/mvp-rework/10-cr-orchestration.md):
      // it goes on once released into implementation, never by a Resume.
      if (item.stop?.stoppedAt != null) {
        return {
          says: sentence(
            cr,
            ' is waiting for implementation since ',
            item.stop.stoppedAt,
            ', its detailed design reviewed',
          ),
          next: causeWords(
            null,
            item.stop.explanation === undefined
              ? 'Read the current stop explanation and offered actions on its page; release rechecks admission.'
              : `${item.stop.explanation.explanation} ${item.stop.explanation.next}`,
          ),
        };
      }
      const byDispatcher = extra.dispatcherPause;
      if (byDispatcher != null) {
        const { reason, clears } = dispatcherPauseWords(byDispatcher.waitsFor);
        return {
          says: sentence(cr, ' was paused by the Dispatcher ', at, ': ', reason),
          next: causeWords(null, `${clears}.`, ['explain_cr']),
        };
      }
      return {
        says: sentence(cr, ' was paused by a person ', at),
        next: causeWords(null, 'Nothing to do yet; a person paused it.', ['resume_cr']),
      };
    }
    case 'done': {
      return {
        says: sentence(cr, ' is done: ', doneWords(item.done)),
        next: causeWords(null, 'Nothing to do; it is finished.'),
      };
    }
    // A state that asks something always carries its attention; without one, say where it is.
    case 'yours':
    case 'stuck': {
      return {
        says: sentence(cr, ` is ${item.state} `, at),
        next: causeWords('explain_cr', 'Look at what it waits on.'),
      };
    }
  }
}

// What a done change request landed, as the closer recorded it: merged; its PR left open; or
// nothing — a close that only pushed its branch (declined, never approved, or a repository that
// never merges directly) says so, never "PR open" for a PR that does not exist.
function doneWords(done: InFlightChangeRequest['done']): string {
  const prUrl = done?.prUrl ?? null;
  if (done?.merged === true) return prUrl === null ? 'merged' : `merged, PR ${prUrl}`;
  if (prUrl !== null) return `completed, PR ${prUrl} open`;
  return 'completed, nothing landed (branch pushed)';
}

// "at <step>", with its phase and round when it has them.
function stepWords(item: InFlightChangeRequest): string {
  const { label, phase, cycle } = item.step;
  const parts = [`at ${label}`];
  if (phase !== undefined) parts.push(`phase ${String(phase.number)} of ${String(phase.of)}`);
  if (cycle !== undefined) parts.push(`round ${String(cycle.number)} of ${String(cycle.of)}`);
  return parts.join(', ');
}

// `under a minute`, `61 minutes`, `2 hours`, `3 days`.
function duration(ms: number): string {
  return formatDuration(ms, { style: 'prose' });
}
