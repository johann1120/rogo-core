'use client';

// The step session's one view (_plans/conversation-windows-and-detail-level.md, 3.4): the hosted
// session of a step that waits for a person (`auto_session`, the `cr_step` purpose), on the base
// conversation, rendered from its conversation id alone — wherever it shows. The step's card and
// the CR page's session bar dock it; its window (`/conversations/<ticketId>`) shows it in the
// `window` placement. The same pieces either way:
//
// - the `ActivityLine` (what the agent is doing, from the one live state every chat has) in the
//   base's status line, with Resume when the session stopped on its own turn;
// - the thread, each question batch as a `QuestionSet` (an answer already given changes by a
//   message) and each permission ask where it was asked; tool calls are the activity line's feed,
//   never the thread's (`tools: 'hidden'`, so no level control);
// - the composer, and under it the verdict controls, this activity's own.
//
// What it loads, from the id (a step's conversation id is its ticket's):
// - the ticket's context (`getTicketContext`): its CR and number, the activity, the record it waits
//   on;
// - the step's conversation (`useConversation`), which reads its key and whether it is open — a
//   pending `auto_session`;
// - the CR (`useCrRead`: the page's live snapshot when docked on it, read every few seconds
//   elsewhere): the open ticket's role, deliverable kind and fallback link, the record's payload,
//   and whether the workflow is stuck;
// - its own ticket actions (`useTicketActions`): start, submit, cancel.
//
// Being on a step that waits for the person starts its session, once per ticket — never while the
// workflow is stuck: a conversation whose verdict can never land is a trap, not a wait. What the
// person writes — a message, the batch's answers, a skip, a changed answer — goes through the base
// conversation, live or parked: a parked session is re-opened by the server with it, never by this
// view. Cancel parks the conversation (the ticket stays pending, the next message starts it
// again); a verdict ends it. A step that no longer waits is its transcript, read-only, with no
// verdict.
//
// The pop-out is the base's, by `placement` (3.2): ⧉ docked, the window's own announcement in one;
// this view wires none. The api is the provider's (`useBrowserApi`): the authed layout's, the
// window's, or the one a docked host gives.

import type { InteractiveTicketContext } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityLine,
  type ActivityLineProps,
} from '@/agent-execution/components/agent-session/ActivityLine';
import { closedReason } from '@/agent-execution/components/agent-session/chrome';
import {
  batchIsOpen,
  type Question,
  type QuestionsItem,
  type SessionProjection,
  type TimelineItem,
} from '@/agent-execution/components/agent-session/projection';
import { Conversation } from '@/agent-execution/components/conversation/Conversation';
import type {
  ConversationPlacement,
  ConversationViewProps,
} from '@/agent-execution/components/conversation/conversationViews';
import { DOCKED_HEIGHT } from '@/agent-execution/components/conversation/dockedBox';
import type { LiveState } from '@/agent-execution/components/conversation/live-state';
import {
  batchAnswers,
  questionOf,
  wireAnswers,
} from '@/agent-execution/components/conversation/questions';
import { useConversation } from '@/agent-execution/components/conversation/useConversation';
import { changeRequestHref } from '@/change-requests/components/ChangeRequestRef';
import { contractPayload } from '@/change-requests/components/cr-detail/stepPanelKit';
import { useCrRead } from '@/change-requests/hooks/useCrRead';
import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';
import { isWorkflowStuck, STUCK_CONTROL_TITLE } from '@/change-requests/lib/workflowStuck';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { Textarea } from '@/shared/components/ui/textarea';
import { useNowSeconds } from '@/shared/hooks/useNow';
import { useBrowserApi } from '@/shared/lib/browserApi';
import { cn } from '@/shared/lib/utils';
import { getTicketContext, type SubmitOutcome } from '../../lib/agentSessionClient';
import { QuestionSet, type QuestionSetAnswer } from './QuestionSet';
import { useTicketActions } from './useTicketActions';

// The verdict is one decision with one obvious answer, not a row of five
// equal buttons. The activity's role picks the primary: a reviewer approves
// or rejects, a producer marks its work done. The rest — including the
// outcomes belonging to the other role — sit behind one disclosure, so the
// common path is a single click and the rare exits stay reachable.
const OUTCOME_LABEL: Record<SubmitOutcome, string> = {
  approved: 'Approve',
  rejected: 'Reject',
  completed: 'Mark done',
  abandoned: 'Abandon',
};

function outcomeLabel(outcome: SubmitOutcome): string {
  // eslint-disable-next-line security/detect-object-injection -- SubmitOutcome union key into a literal map
  return OUTCOME_LABEL[outcome];
}

// The statuses in which the agent is still at it: a verdict waits for them.
// `waiting_owner` counts — a question open is a turn not yet finished — and so do the base's
// `received` (a message landed, its turn is starting) and `reopening` (02 S1).
const RUNNING = new Set<string>([
  'started',
  'thinking',
  'streaming',
  'waiting_owner',
  'resumed',
  'received',
  'reopening',
]);

// Docked (or in a dialog) the view is a card of its own size on the page; in a window it fills the
// window's body (`ConversationView` frames it under the registration's title).
function frameClass(placement: ConversationPlacement): string {
  return placement === 'window'
    ? 'flex min-h-0 flex-1 flex-col gap-3 rounded border bg-card p-3'
    : 'flex flex-col gap-3 rounded border bg-card p-3';
}

function threadClass(placement: ConversationPlacement): string {
  return cn(
    'overflow-hidden rounded-lg border',
    placement === 'window' ? 'min-h-0 flex-1' : DOCKED_HEIGHT,
  );
}

export function StepSessionView({ conversationId, placement }: ConversationViewProps) {
  const context = useTicketContext(conversationId);
  if (context.read === null) {
    return (
      <div
        className={frameClass(placement)}
        data-testid="interactive-session-panel"
        data-placement={placement}
      >
        {context.error === null ? (
          <p className="text-xs text-muted-foreground">Loading the session…</p>
        ) : (
          <Banner tone="destructive" className="text-xs" role="alert">
            The session could not be read: {context.error}
          </Banner>
        )}
      </div>
    );
  }
  return <StepSession ticketId={conversationId} context={context.read} placement={placement} />;
}

// The ticket's context, read once per id.
function useTicketContext(ticketId: string): {
  readonly read: InteractiveTicketContext | null;
  readonly error: string | null;
} {
  const api = useBrowserApi();
  const [held, setHeld] = useState<{
    readonly id: string;
    readonly read: InteractiveTicketContext | null;
    readonly error: string | null;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    getTicketContext(api.apiUrl, api.accessToken, ticketId, controller.signal).then(
      (read) => {
        setHeld({ id: ticketId, read, error: null });
      },
      (error_: unknown) => {
        if (controller.signal.aborted) return;
        setHeld({
          id: ticketId,
          read: null,
          error: errorMessage(error_, '') || 'the server did not answer',
        });
      },
    );
    return () => {
      controller.abort();
    };
  }, [api, ticketId]);
  return held !== null && held.id === ticketId
    ? { read: held.read, error: held.error }
    : { read: null, error: null };
}

// The CR's word on this step: the ticket as the CR lists it while it is open (its role, what a
// deliverable is, the fallback link), whether the record it waits on carries a payload, and whether
// the workflow can act at all. No ticket, no payload and not stuck until the CR is read.
function stepOf(
  snapshot: CrSnapshot | null,
  context: InteractiveTicketContext,
): {
  readonly row: CrSnapshot['openTickets'][number] | null;
  readonly payloadIn: boolean;
  readonly stuck: boolean;
} {
  if (snapshot === null) return { row: null, payloadIn: false, stuck: false };
  const record = snapshot.crActivityRecords.find((r) => r.id === context.activityRecordId) ?? null;
  return {
    row: snapshot.openTickets.find((t) => t.id === context.id) ?? null,
    payloadIn: contractPayload(record) !== null,
    stuck: isWorkflowStuck(snapshot),
  };
}

function StepSession({
  ticketId,
  context,
  placement,
}: {
  readonly ticketId: string;
  readonly context: InteractiveTicketContext;
  readonly placement: ConversationPlacement;
}) {
  const api = useBrowserApi();
  const roleName = context.activityType.replaceAll('_', ' ');
  const crId = context.changeRequestId;
  // The step's conversation is keyed by the ticket id (`cr_step`); it is read once for its key
  // and whether it is open.
  const conversation = useConversation({ id: ticketId, roleName });
  const cr = useCrRead(crId);
  const ticket = useTicketActions({
    apiUrl: api.apiUrl,
    accessToken: api.accessToken,
    crId,
    ticketId,
  });
  const { projection, session } = conversation;
  const [comments, setComments] = useState('');
  // The comment box starts out of the way — the owner opens it when they
  // have a reason to.
  const [showComments, setShowComments] = useState(false);

  const step = stepOf(cr.snapshot, context);
  const { row } = step;
  // The step waits for this person here: its conversation is open (a pending `auto_session`), the
  // CR still lists its ticket open — a verdict given anywhere closes it, with no re-read of the
  // conversation — and the workflow can act on a verdict.
  const waiting = conversation.state === 'open' && row !== null && !step.stuck;
  // Both read: until then, nothing is said about whether it waits.
  const settled = cr.snapshot !== null && conversation.state !== null;
  // The server's own declared role, not a guess off `activityType`'s name.
  const reviewer = row?.activityRole === 'reviewer';

  const busy = ticket.busy;
  const paused = projection.paused && !session.stopped;
  const live = !session.stopped && !paused;
  const running = live && RUNNING.has(projection.status);
  // Ticks once a second while the session runs, for the activity line's clock.
  const now = useNowSeconds(live);

  // ── Start: being on the step is the intent to run it ─────────────────────
  // Fire once per ticket; `autoStartedFor` (not `started`) is the guard, so a
  // cancel does NOT immediately relaunch — cancelling has to mean something.
  const { start } = ticket;
  const autoStartedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!waiting || ticket.started || autoStartedFor.current === ticketId) return;
    autoStartedFor.current = ticketId;
    void start();
  }, [waiting, ticket.started, ticketId, start]);

  // A contract step's payload lives on the ACTIVITY RECORD, not in this
  // session's state — the step panel reads it out of the CR's snapshot. That
  // snapshot was read when the ticket opened, before the agent had produced
  // anything. Read the CR again when a deliverable lands, and the step's own
  // panel renders it.
  const deliverablesSubmitted = projection.deliverables.length;
  const { refetch } = cr;
  useEffect(() => {
    if (deliverablesSubmitted === 0) return;
    refetch();
  }, [deliverablesSubmitted, refetch]);

  // ── Verdict ───────────────────────────────────────────────────────────────
  const { submit: submitTicket, cancel } = ticket;
  const submit = useCallback(
    async (outcome: SubmitOutcome): Promise<void> => {
      const note = comments.trim();
      try {
        await submitTicket(outcome, note === '' ? undefined : note);
        // The CR moves on: the page reads it again now (elsewhere, one more read).
        refetch();
      } catch {
        // The hook holds the reason (`ticket.error`), shown below.
      }
    },
    [comments, submitTicket, refetch],
  );

  // ── The thread ──────────────────────────────────────────────────────────
  const batches = useMemo(() => batchAnswers(projection.items), [projection.items]);
  const openBatch = projection.items.find(
    (item): item is QuestionsItem => item.kind === 'questions' && batchIsOpen(item),
  );
  // Answers and a skip go through the base with the batch's ref, live or parked: the server
  // delivers them to the waiting call, or re-opens the session with them.
  const { answer, send } = conversation;
  const sendAnswers = useCallback(
    async (batch: QuestionsItem, answers: readonly QuestionSetAnswer[]): Promise<void> => {
      await answer(batch.refId, wireAnswers(batch, answers));
    },
    [answer],
  );
  const skipBatch = useCallback(
    async (batch: QuestionsItem, message: string): Promise<void> => {
      await answer(batch.refId, [], message);
    },
    [answer],
  );
  // Changing an answer already given is a message.
  const changeAnswer = useCallback(
    async (batch: QuestionsItem, answer_: QuestionSetAnswer): Promise<void> => {
      const question = batch.questions.find((q) => q.id === answer_.questionId);
      if (question === undefined) return;
      await send(
        `I am changing my answer to "${question.question}": ${answerLabel(question, answer_)}`,
      );
    },
    [send],
  );
  // Nothing here is this person's to write while the step does not wait for them, or when they
  // may only read the conversation.
  const writable = waiting && conversation.access?.write !== false;

  const renderItem = (item: TimelineItem): ReactNode | undefined => {
    if (item.kind === 'questions') {
      const answered = batches.get(item.refId);
      return (
        <QuestionSet
          questions={item.questions.map((q) => questionOf(q, answered?.get(q.id)))}
          sent={!batchIsOpen(item)}
          disabled={session.reconnecting || !writable}
          onSend={(answers) => sendAnswers(item, answers)}
          onSkip={(message) => skipBatch(item, message)}
          // Changing an answer is a message; while another batch is open, a
          // message would wait for that one instead.
          {...(openBatch === undefined &&
            writable && {
              onChangeAnswer: (_questionId: string, given: QuestionSetAnswer) =>
                changeAnswer(item, given),
            })}
        />
      );
    }
    // A permission ask is the base's row: asked where it happened, live only.
    return undefined;
  };

  // ── Pre-start surface ────────────────────────────────────────────────────
  // Only ever seen for a blink, or after a failed auto-start.
  if (waiting && !ticket.started) {
    return (
      <SessionLaunching
        placement={placement}
        deepLink={row.deepLink}
        error={ticket.error}
        busy={ticket.busy}
        onRetry={() => void start()}
      />
    );
  }

  const activity = activityOf(
    projection,
    conversation.liveState,
    { paused, stopped: session.stopped },
    now === null ? null : now * 1000,
  );
  // The CR's read failing matters only while there is nothing read: the verdict waits on it.
  const error = ticket.error ?? conversation.error ?? (cr.snapshot === null ? cr.error : null);

  return (
    <div
      className={frameClass(placement)}
      data-testid="interactive-session-panel"
      data-placement={placement}
    >
      {/* In a window, the way back to the step's CR. */}
      {placement === 'window' && (
        <div className="flex items-baseline gap-2 text-xs" data-testid="step-session-cr">
          <a
            href={changeRequestHref(crId)}
            className="font-medium text-info underline-offset-4 hover:underline"
          >
            CR-{context.crNumber}
          </a>
          <span className="text-muted-foreground">{roleName}</span>
        </div>
      )}

      <Conversation
        conversation={conversation}
        roleName={roleName}
        draftKey={ticketId}
        placement={placement}
        className={threadClass(placement)}
        statusLine={
          <ActivityLine
            {...activity}
            // Resume a session stopped on its own turn: the step's start opens it again.
            {...(activity.state === 'your_turn_paused' &&
              waiting && { onResume: () => void start() })}
          />
        }
        // Tool calls go to the activity line's feed, not the thread.
        tools="hidden"
        emptyMessage={`Waiting for the ${roleName}…`}
        renderItem={renderItem}
        readOnly={!waiting}
        {...(session.stopped && { composerNote: closedReason(projection) })}
        // The view shows its own error below, beside the verdict.
        error={null}
      />

      {step.stuck && (
        <p className="text-xs text-muted-foreground" data-testid="step-session-stuck">
          {STUCK_CONTROL_TITLE}
        </p>
      )}
      {settled && !step.stuck && !waiting && (
        <p className="text-xs text-muted-foreground" data-testid="step-session-closed">
          This step no longer waits for you.
        </p>
      )}

      {/* Terminal banner */}
      {session.stopped && projection.errorReason !== null && (
        <Banner tone="destructive" className="text-xs">
          Session error: {projection.errorReason}
        </Banner>
      )}
      {waiting && session.stopped && projection.errorReason === null && (
        <Banner tone="success" className="text-xs">
          Session ended. Submit your verdict below.
        </Banner>
      )}

      {waiting && (
        <VerdictBar
          reviewer={reviewer}
          // Only a structured step's verdict is a verdict ON a payload; a prose producer has
          // nothing to submit and is done when the owner says so. A payload that landed DURING
          // this session counts at once, before the CR is read again.
          hasDeliverable={
            row.deliverableKind !== 'structured' || step.payloadIn || deliverablesSubmitted > 0
          }
          running={running}
          busy={busy}
          comments={comments}
          showComments={showComments}
          onComments={setComments}
          onShowComments={setShowComments}
          onSubmit={(outcome) => void submit(outcome)}
          onCancel={() => void cancel()}
        />
      )}

      {error !== null && <div className="text-xs text-destructive">{error}</div>}
    </div>
  );
}

// ── Pure helpers ──────────────────────────────────────────────────────────

function answerLabel(question: Question, answer: QuestionSetAnswer): string {
  const optionId = answer.useRecommendation === true ? question.suggested : answer.optionId;
  if (optionId !== undefined) {
    return question.options?.find((o) => o.id === optionId)?.label ?? optionId;
  }
  return answer.text ?? '';
}

// What the agent is doing, in words: the one live state, with the step's clock, cost and feed.
function activityOf(
  projection: SessionProjection,
  live: LiveState,
  session: { readonly paused: boolean; readonly stopped: boolean },
  nowMs: number | null,
): ActivityLineProps {
  const feed = projection.items.flatMap((item) =>
    item.kind === 'tool' ? [{ id: item.id, label: item.label || item.toolName }] : [],
  );
  return {
    ...stateOf(projection, live, session),
    activity: feed.slice(-50),
    // The session's latest tick: its tokens and estimate with its cost (tokens-and-cost-everywhere 5.2).
    usage: projection.usage,
    ...elapsedOf(projection.items, nowMs),
  };
}

type StateAndLabel = Pick<ActivityLineProps, 'state' | 'label'>;

function stateOf(
  projection: SessionProjection,
  live: LiveState,
  session: { readonly paused: boolean; readonly stopped: boolean },
): StateAndLabel {
  if (session.stopped) {
    return {
      state: 'done',
      label: projection.errorReason === null ? 'Finished' : `Stopped: ${projection.errorReason}`,
    };
  }
  if (session.paused) return parkedState(projection);
  switch (live.state) {
    case 'waiting':
    case 'held': {
      return { state: 'waiting_for_you', label: live.label };
    }
    case 'replied':
    case 'none': {
      return { state: 'waiting_for_you', label: 'Waiting for you' };
    }
    default: {
      return { state: 'working', label: live.label };
    }
  }
}

// Whose turn it was when it parked: an open batch, or the agent speaking last,
// leaves it with the person; anything else was the agent's own.
function parkedState(projection: SessionProjection): StateAndLabel {
  const last = projection.items.findLast((item) => item.kind !== 'system');
  const theirs =
    projection.items.some((item) => item.kind === 'questions' && batchIsOpen(item)) ||
    last?.kind === 'agent.text' ||
    last?.kind === 'deliverable';
  return theirs
    ? { state: 'paused', label: 'Waiting for you' }
    : { state: 'your_turn_paused', label: 'Stopped before it finished' };
}

// From the first event to now while it runs, or to the last event once it
// has stopped. Nothing before the first event.
function elapsedOf(items: readonly TimelineItem[], nowMs: number | null): { elapsedMs?: number } {
  const first = Date.parse(items.at(0)?.ts ?? '');
  const end = nowMs ?? Date.parse(items.at(-1)?.ts ?? '');
  if (Number.isNaN(first) || Number.isNaN(end)) return {};
  return { elapsedMs: Math.max(0, end - first) };
}

// Verdict submission. One primary button for this activity's role, the rest
// behind a disclosure. The comment box is only in the way until you need it,
// so Reject opens it (and demands it) rather than sitting disabled behind an
// empty field.
//
// Every verdict is disabled while the agent is still running. A verdict
// resolves the ticket and releases the workflow, so clicking one mid-turn
// records "done" on work that is still being produced — and the run keeps
// going against a step the pipeline has already moved past. Interrupt first;
// then say what happened.
function VerdictBar({
  reviewer,
  hasDeliverable,
  busy,
  running,
  comments,
  showComments,
  onComments,
  onShowComments,
  onSubmit,
  onCancel,
}: {
  readonly reviewer: boolean;
  readonly hasDeliverable: boolean;
  readonly busy: boolean;
  readonly comments: string;
  readonly showComments: boolean;
  readonly running: boolean;
  readonly onComments: (next: string) => void;
  readonly onShowComments: (open: boolean) => void;
  readonly onSubmit: (outcome: SubmitOutcome) => void;
  readonly onCancel: () => void;
}) {
  // The four outcomes are not a menu — two of them are reviewer verbs and two
  // are producer verbs, and a step is one or the other. This used to render
  // "every outcome except the primary", which is why a producer step like
  // design_triage offered Approve and Reject: verdicts on work nobody
  // reviewed. Worse, they are not synonyms — `approved` writes
  // `{decision:'approved'}` (the shape a review GATE reads) and drops your
  // comment, while `completed` writes `{interactive:true, summary:<comment>}`.
  // Pressing the wrong one records something that did not happen.
  //
  // So: a reviewer approves or rejects; a producer marks the work done. Both
  // can abandon the change request, and both can cancel the session without
  // recording anything.
  const primary: SubmitOutcome = reviewer ? 'approved' : 'completed';
  const secondary: SubmitOutcome[] = ['abandoned'];
  // Cancel session stays live while running — killing the run is exactly what
  // you want mid-turn. Only the verdicts wait.
  //
  // `!hasDeliverable` is the third lock, and the one that was missing. A
  // structured step's verdict is a verdict ON a payload; with none submitted
  // the server refuses the submit outright (`NoDeliverablePayloadError`), so
  // the button was pure invitation to a dead end — offered, every time, above
  // the words "this step hasn't produced one".
  const locked = busy || running || !hasDeliverable;

  return (
    <div className="space-y-2 border-t pt-3">
      {showComments && (
        <Textarea
          className="w-full p-1.5 text-xs"
          rows={2}
          placeholder="Comments (required for reject)…"
          value={comments}
          onChange={(e) => {
            onComments(e.target.value);
          }}
          data-testid="submit-comments"
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          disabled={locked}
          onClick={() => {
            onSubmit(primary);
          }}
          data-testid={`submit-${primary}`}
        >
          {outcomeLabel(primary)}
        </Button>
        {running && (
          <span className="text-xs text-muted-foreground">
            still working — wait for it to finish, or stop it from the session below
          </span>
        )}
        {!running && !hasDeliverable && (
          <span className="text-xs text-muted-foreground">
            nothing submitted yet — ask it to finish, or stop here without a verdict
          </span>
        )}
        {reviewer && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={locked}
            className="text-destructive"
            onClick={() => {
              if (comments.trim() === '') {
                onShowComments(true);
                return;
              }
              onSubmit('rejected');
            }}
            data-testid="submit-rejected"
          >
            Reject
          </Button>
        )}
        {!showComments && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-auto p-0 text-xs text-muted-foreground"
            onClick={() => {
              onShowComments(true);
            }}
            data-testid="add-comment"
          >
            Add a comment
          </Button>
        )}
        <Disclosure
          className="ml-auto text-xs"
          summaryClassName="text-muted-foreground"
          summary="Other actions"
          data-testid="other-actions"
        >
          <div className="mt-2 flex flex-wrap gap-2">
            {secondary.map((outcome) => (
              <Button
                key={outcome}
                type="button"
                variant="outline"
                size="sm"
                disabled={locked || (outcome === 'rejected' && comments.trim() === '')}
                className="text-muted-foreground"
                onClick={() => {
                  onSubmit(outcome);
                }}
                data-testid={`submit-${outcome}`}
              >
                {outcomeLabel(outcome)}
              </Button>
            ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              className="text-muted-foreground"
              onClick={onCancel}
              data-testid="cancel-session"
            >
              Cancel session
            </Button>
          </div>
        </Disclosure>
      </div>
    </div>
  );
}

// The launch surface. There is no Start button: being on this step is the
// intent to run it, and a pending ticket parked behind one more click is the
// thing that made a live pipeline look dead. It only becomes actionable when
// the auto-start actually failed.
// Deliberately does NOT host the "Open in VS Code" button. Auto-start makes
// this surface visible for about a blink, so anything parked here is
// effectively invisible — it lives on `SessionPeek`'s bar instead, which is on
// screen for as long as the ticket is open.
function SessionLaunching({
  placement,
  deepLink,
  error,
  busy,
  onRetry,
}: {
  readonly placement: ConversationPlacement;
  readonly deepLink: string | null | undefined;
  readonly error: string | null;
  readonly busy: boolean;
  readonly onRetry: () => void;
}) {
  return (
    <Banner
      tone="warning"
      className="space-y-3 p-3"
      data-testid="interactive-session-panel"
      data-placement={placement}
    >
      <div className="text-xs">
        {error === null ? '● Starting the session…' : '● Session failed to start'}
      </div>
      {error !== null && (
        <Button
          type="button"
          size="sm"
          disabled={busy}
          onClick={onRetry}
          data-testid="start-session"
        >
          {busy ? 'Starting…' : 'Try again'}
        </Button>
      )}
      {deepLink != null && deepLink !== '' && (
        <div className="text-xs">
          <a
            href={deepLink}
            target="_blank"
            rel="noopener noreferrer"
            className="text-info underline hover:text-info/80"
          >
            Or open in Claude Code (fallback)
          </a>
        </div>
      )}
      {error !== null && <div className="text-xs text-destructive">{error}</div>}
    </Banner>
  );
}
