'use client';

// The conversation pane (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4f), on the
// base conversation (_plans/mvp-rework/03-move-chats-onto-base.md, 1.3): the `ActivityLine` (what
// the analyst is doing — from the live state, the same words every chat has — its time and cost;
// paused mid-draft, with Resume), the thread, each question batch as a `QuestionSet` read from the
// intake's record, and the composer. A message goes through the base (`/api/conversations/:id/
// messages`): it shows at once as the person's own row, held under the questions while a batch
// waits. Answers, a skip, a changed answer and comments stay intake's routes, which go through the
// base too. A rework of an Epic's plan (stage 4, 9b) opens with its reason, as the person's first
// message. A headless intake has no composer: nobody is asked.
//
// `placement` is the view's (`IntakeView`, _plans/conversation-windows-and-detail-level.md, 3.4),
// handed to the base, which owns the pop-out by it: ⧉ in the status line and the docked line with
// Bring back on the intake's page, the window's announcement in its own window.

import type { IntakeDetail } from '@rogo/api-schemas';

import {
  ActivityLine,
  type ActivityLineProps,
} from '@/agent-execution/components/agent-session/ActivityLine';
import type { ToolCallItem } from '@/agent-execution/components/agent-session/projection';
import { OwnerMessage } from '@/agent-execution/components/agent-session/rows';
import { Conversation } from '@/agent-execution/components/conversation/Conversation';
import type { ConversationPlacement } from '@/agent-execution/components/conversation/conversationViews';
import type { LiveState } from '@/agent-execution/components/conversation/live-state';
import type { ConversationApi } from '@/agent-execution/components/conversation/useConversation';
import {
  QuestionSet,
  type QuestionSetAnswer,
} from '@/agent-execution/components/interactive-session/QuestionSet';
import { useNowSeconds } from '@/shared/hooks/useNow';

import { batchesOf, runWords } from './intake-words';
import { RefusedSubmit } from './RefusedSubmit';
import { isRefusedSubmit, submitWords } from './submit-tries';

export interface IntakeConversationProps {
  readonly detail: IntakeDetail;
  readonly conversation: ConversationApi;
  readonly hosted: boolean;
  readonly busy: boolean;
  readonly onSendAnswers: (answers: QuestionSetAnswer[]) => Promise<void>;
  readonly onSkip: (message: string) => Promise<void>;
  readonly onChangeAnswer: (questionId: string, answer: QuestionSetAnswer) => Promise<void>;
  readonly onChangesClick: (path: string) => void;
  readonly onResume: () => Promise<void>;
  // What the person said first: a rework's reason.
  readonly opening?: { readonly text: string; readonly at: string } | null | undefined;
  // Where the view is shown: on the intake's page, or in its own window.
  readonly placement: ConversationPlacement;
}

const ENDED = new Set(['approved', 'closed', 'cancelled', 'failed']);

// What the analyst is doing: the record says when the intake is over, being approved, or waits on
// the person; otherwise the session's live state does — never the last tool ever called.
export function activityOf(
  detail: IntakeDetail,
  live: LiveState,
  hosted: boolean,
  submit: string | null = null,
): Pick<ActivityLineProps, 'state' | 'label'> {
  const { status } = detail.intake;
  if (ENDED.has(status)) return { state: 'done', label: 'Finished' };
  if (status === 'approving') return { state: 'working', label: 'Creating the change requests' };
  if (status === 'asking') {
    return {
      state: 'waiting_for_you',
      label: live.state === 'held' ? live.label : 'Waiting for your answers',
    };
  }
  if (status === 'submitted') {
    return { state: 'waiting_for_you', label: 'Submitted the proposal. Waiting for you' };
  }
  const idle = status === 'reading' ? 'Reading the code' : 'Updating the proposal';
  // A headless run says nothing live: its run state does (2.3) — working only while it is live,
  // else paused: a write runs it again (1.3), and the footer offers "Run the analyst again".
  if (!hosted) {
    const run = runWords(detail.intake);
    return {
      state: run.working ? 'working' : 'paused',
      label: run.working ? (submit ?? run.words) : run.words,
    };
  }
  switch (live.state) {
    case 'parked':
    case 'ended': {
      return { state: 'your_turn_paused', label: 'Paused mid-draft' };
    }
    case 'failed': {
      return { state: 'your_turn_paused', label: live.label };
    }
    case 'replied':
    case 'waiting':
    case 'held': {
      return { state: 'waiting_for_you', label: live.label };
    }
    case 'none': {
      return { state: 'working', label: submit ?? idle };
    }
    case 'reconnecting':
    case 'reopening':
    case 'stalled': {
      return { state: 'working', label: live.label };
    }
    default: {
      return { state: 'working', label: submit ?? live.label };
    }
  }
}

export function IntakeConversation(props: IntakeConversationProps) {
  const { detail, conversation, hosted } = props;
  const { intake } = detail;
  const { projection } = conversation;
  const activity = activityOf(
    detail,
    conversation.liveState,
    hosted,
    submitWords(projection.items, detail.refusedSubmits),
  );
  const readOnly = ENDED.has(intake.status);
  const batches = batchesOf(detail.questions);
  const questionSet = (batch: (typeof batches)[number]) => (
    <QuestionSet
      key={batch.batch}
      questions={batch.questions.map((q) => ({
        id: q.id,
        question: q.question,
        why: q.why,
        affects: q.affects,
        location: q.location,
        options: q.options,
        answer: q.answer,
      }))}
      sent={!batch.waiting}
      disabled={props.busy || readOnly}
      onSend={props.onSendAnswers}
      onSkip={props.onSkip}
      {...(!readOnly && { onChangeAnswer: props.onChangeAnswer })}
      onChangesClick={props.onChangesClick}
    />
  );
  // Seconds, from the shared clock: rendering never reads the time itself.
  const nowSeconds = useNowSeconds(intake.approvedAt === null);
  const endMs =
    intake.approvedAt === null ? (nowSeconds ?? 0) * 1000 : Date.parse(intake.approvedAt);
  const elapsedMs = Math.max(0, endMs - Date.parse(intake.createdAt));

  const statusLine = (
    <ActivityLine
      state={activity.state}
      label={activity.label}
      activity={projection.items
        .filter((item): item is ToolCallItem => item.kind === 'tool')
        .slice(-30)
        .map((item) => ({ id: item.id, label: item.label }))}
      elapsedMs={elapsedMs}
      usage={projection.usage}
      {...(activity.state === 'your_turn_paused' && {
        onResume: () => {
          void props.onResume();
        },
      })}
    />
  );

  const above = (
    <>
      {props.opening === undefined || props.opening === null ? null : (
        <div className="px-3 pt-3">
          <OwnerMessage
            item={{
              kind: 'owner.text',
              id: 'opening',
              seq: 0,
              turnId: 'opening',
              ts: props.opening.at,
              text: props.opening.text,
              unconfirmed: false,
            }}
          />
        </div>
      )}
      {hosted ? null : (
        <p className="px-3 pt-3 text-sm text-muted-foreground">
          This intake runs headless: nobody is asked, and it submits on its own. Its assumptions are
          in the decisions.
        </p>
      )}
    </>
  );

  // A batch the loaded window does not show (a long session, a headless run, or before its event
  // arrived) still shows, after the thread.
  const unshown = batches.filter(
    (batch) =>
      !projection.items.some(
        (item) => item.kind === 'questions' && item.refId === batch.questions[0]?.callId,
      ),
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b px-3 py-2 text-sm">
        <b>Conversation</b>
        <span className="text-muted-foreground">with the analyst</span>
      </div>
      <Conversation
        conversation={conversation}
        roleName="Analyst"
        draftKey={`cr-intake:${intake.id}`}
        placement={props.placement}
        statusLine={statusLine}
        // Refused submits also appear in the thread; answers show in their batch.
        tools="hidden"
        showTool={isRefusedSubmit}
        hide={(item) => item.kind === 'owner.answer'}
        emptyMessage={hosted ? 'The analyst is reading the code.' : 'Nothing written here yet.'}
        above={above}
        renderItem={(item) => {
          if (isRefusedSubmit(item)) return <RefusedSubmit item={item} />;
          if (item.kind !== 'questions') return;
          const batch = batches.find((b) => b.questions[0]?.callId === item.refId);
          return batch === undefined ? null : questionSet(batch);
        }}
        below={
          unshown.length === 0 ? null : (
            <div className="flex flex-col gap-3 px-3 pb-3">
              {unshown.map((batch) => questionSet(batch))}
            </div>
          )
        }
        {...(intake.status === 'submitted' && {
          composerNote:
            'The proposal is submitted. You can ask about it here and still approve it, until the analyst revises it.',
        })}
        {...((!hosted || readOnly) && { composer: null })}
      />
    </div>
  );
}
