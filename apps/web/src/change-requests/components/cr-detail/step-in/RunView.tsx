'use client';

// The `headless_run` purpose's one view (_plans/conversation-windows-and-detail-level.md, 3.4;
// _plans/run-thread-as-conversation.md; 04-join-any-session; 05-asking-the-person): a headless
// step's run, from its conversation alone — docked on the step's card (`StepInPanel`, and
// `PersonAskStep`'s "Talk about it") and in its own window, the same pieces in both: the run's
// thread (folding to its header, the outbox's pending row; `RunThread`), the step-in bar under it
// (`StepInBar`), the person's copies of the run (each the `run_copy` view, docked) and, while the
// run asks the person on this conversation, the ask's panel as a row of the thread. Stepping in is
// `useStepInConversation`'s; the pop-out is the base's (`placement`). What it loads, and from where:
//
//   ref       the conversation (`fetchConversation`): `{ changeRequestId, activityRecordId }`, the
//             chain's FIRST record
//   the CR    `useCrRead`: the CR page's live snapshot when docked on it, else read every few
//             seconds — the CR's status, its records, whether its workflow is stuck
//   step-ins  the CR's (`listStepIns`), read again whenever the CR moves (its status, a record's, an
//             open ticket's) and after each act: the run's current record (`currentRecordId`), the
//             bar's state, the copies
//   record    the current record, in the snapshot: its status, who it is (its activity's label),
//             whether it waits in a review gate (`deriveGateSummary`)
//   offer     what may be done with the run (`fetchStepInOffer`, `useStepInConversation`'s)
//   the ask   the CR's asks (`listPersonAsks`), read again whenever the CR moves: the one open on
//             this conversation (its `chat.conversationId`), answered from its panel — and then the
//             CR is read again (`useCrRead`'s `refetch`: on the CR page, the page's own)

import type { PersonAskAnswerItem, PersonAskView, StepInWire } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useCallback, useEffect, useState } from 'react';

import type {
  ConversationPlacement,
  ConversationViewProps,
} from '@/agent-execution/components/conversation/conversationViews';
import { useCrRead } from '@/change-requests/hooks/useCrRead';
import { activityLabel, activityLabels } from '@/change-requests/lib/activityLabel';
import { runRefOf } from '@/change-requests/lib/runRef';
import type { ActivityRecordRow, CrSnapshot } from '@/change-requests/lib/snapshotTypes';
import { listStepIns } from '@/change-requests/lib/stepInClient';
import { isWorkflowStuck } from '@/change-requests/lib/workflowStuck';
import { Banner } from '@/shared/components/ui/banner';
import { useBrowserApi } from '@/shared/lib/browserApi';
import { cn } from '@/shared/lib/utils';

import { deriveGateSummary } from '../deriveGateSummary';
import { PersonAskPanel } from '../person-ask/PersonAskPanel';
import { listPersonAsks, sendPersonAskAnswers } from '../person-ask/personAskClient';
import { RunCopyView } from './RunCopyView';
import { type RunAsk, RunThread } from './RunThread';
import { RUN_WINDOW_BOX_CLASS } from './runBox';
import { runRecordOf } from './runRecord';
import { StepInBar } from './StepInBar';
import { useConversationRef } from './useConversationRef';
import { carryOnTextOf, useStepInConversation } from './useStepInConversation';

// The run's current record: the latest steer on this conversation names it — the record its
// carry-on started, or the one it stopped — else the chain's first.
export function currentRecordId(
  stepIns: readonly StepInWire[],
  conversationId: string,
  firstRecordId: string,
): string {
  const steer = stepIns.findLast((s) => s.mode === 'steer' && s.conversationId === conversationId);
  if (steer === undefined) return firstRecordId;
  return steer.carryOnRecordId ?? steer.activityRecordId;
}

// The run's ask of the person open on this conversation: its chat is this conversation, and it is
// not answered yet.
// Whether the ask still waits on the person.
function isOpenAsk(ask: PersonAskView): boolean {
  return ask.ticketStatus === 'pending' && ask.answers === null;
}

// The ask's one line while it waits: its first item.
function askLabel(ask: PersonAskView): string {
  const first = ask.items[0]?.item;
  if (first === undefined) return 'The agent asks you';
  return first.kind === 'task' ? first.task : first.question;
}

export function openAskOn(
  asks: readonly PersonAskView[],
  conversationId: string,
): PersonAskView | null {
  return (
    asks.findLast(
      (ask) => ask.chat.available && ask.chat.conversationId === conversationId && isOpenAsk(ask),
    ) ?? null
  );
}

// What, when it changes, reads the step-ins and the asks again: the change request's status, and
// each record's and open ticket's.
function movesOf(snapshot: CrSnapshot): string {
  const records = [
    ...snapshot.crActivityRecords,
    ...snapshot.phases.flatMap((p) => p.activityRecords),
  ];
  return [
    snapshot.changeRequest.status,
    ...records.map((r) => `${r.id}:${r.status}`),
    ...snapshot.openTickets.map((t) => `${t.id}:${t.status}`),
  ].join('|');
}

export function RunView({ conversationId, placement }: ConversationViewProps) {
  const read = useConversationRef(conversationId);
  if (read.state === 'reading') return <Notice placement={placement}>Reading the run…</Notice>;
  if (read.state === 'failed') return <Notice placement={placement}>{read.error}</Notice>;
  const run = runRefOf(read.ref);
  if (run === null) return <Notice placement={placement}>This conversation names no run.</Notice>;
  return (
    <RunOnCr
      conversationId={conversationId}
      placement={placement}
      crId={run.changeRequestId}
      firstRecordId={run.activityRecordId}
    />
  );
}

function RunOnCr({
  conversationId,
  placement,
  crId,
  firstRecordId,
}: ConversationViewProps & { readonly crId: string; readonly firstRecordId: string }) {
  const { snapshot, error, refetch } = useCrRead(crId);
  const moved = snapshot === null ? null : movesOf(snapshot);
  const stepIns = useStepIns(crId, moved);
  const ask = useRunAsk(crId, conversationId, moved, refetch);

  if (snapshot === null || stepIns.read === null) {
    return <Notice placement={placement}>{error ?? stepIns.error ?? 'Reading the run…'}</Notice>;
  }
  const record = runRecordOf(
    snapshot,
    currentRecordId(stepIns.read, conversationId, firstRecordId),
  );
  if (record === undefined) {
    return <Notice placement={placement}>This run is no longer part of its change request.</Notice>;
  }
  // A read again failed: what is shown may be behind.
  const behind = error ?? stepIns.error;
  return (
    <div
      className={cn('flex flex-col', placement === 'window' ? 'min-h-0 flex-1 gap-2' : 'gap-3')}
      data-testid="run-view"
      data-placement={placement}
    >
      {behind === null ? null : (
        <Banner tone="warning" variant="strip">
          {behind}
        </Banner>
      )}
      <RunOnRecord
        conversationId={conversationId}
        placement={placement}
        crId={crId}
        snapshot={snapshot}
        record={record}
        stepIns={stepIns.read}
        reread={stepIns.reread}
        ask={
          ask.shown === null
            ? undefined
            : {
                id: ask.shown.id,
                at: ask.shown.createdAt,
                ...(isOpenAsk(ask.shown) && { waiting: askLabel(ask.shown) }),
                panel: (
                  <PersonAskPanel
                    ask={ask.shown}
                    disabled={isWorkflowStuck(snapshot)}
                    onSend={ask.send}
                  />
                ),
              }
        }
      />
      {ask.error === null ? null : (
        <p className="text-xs text-muted-foreground" data-testid="run-view-ask-error">
          {ask.error}
        </p>
      )}
    </div>
  );
}

function RunOnRecord({
  conversationId,
  placement,
  crId,
  snapshot,
  record,
  stepIns,
  reread,
  ask,
}: ConversationViewProps & {
  readonly crId: string;
  readonly snapshot: CrSnapshot;
  readonly record: ActivityRecordRow;
  readonly stepIns: readonly StepInWire[];
  readonly reread: () => void;
  readonly ask: RunAsk | undefined;
}) {
  const roleName = activityLabel(activityLabels(snapshot), record.activityType);
  const run = useStepInConversation({
    crId,
    crStatus: snapshot.changeRequest.status,
    record: { id: record.id, status: record.status },
    roleName,
    conversationId,
    stepIns,
    reread,
  });
  return (
    <>
      <RunThread
        run={run}
        roleName={roleName}
        placement={placement}
        {...(placement === 'window' && { boxClassName: RUN_WINDOW_BOX_CLASS })}
        {...(ask !== undefined && { ask })}
      />
      <StepInBar
        state={run.state}
        offer={run.offer}
        inGate={deriveGateSummary(snapshot, record) !== null}
        busy={run.busy}
        error={run.error}
        carryOnText={carryOnTextOf(run)}
        onAskCopy={run.askCopy}
        onWithdraw={run.withdraw}
        onCarryOn={run.carryOn}
      />
      {/* The person's copies of the run, each its own conversation's view. */}
      {run.copies.map((copy) =>
        copy.conversationId === null ? null : (
          <RunCopyView key={copy.id} conversationId={copy.conversationId} placement="dock" />
        ),
      )}
    </>
  );
}

// The change request's step-ins: null until read, read again when the change request moves and on
// `reread` (after an act).
function useStepIns(
  crId: string,
  moved: string | null,
): {
  readonly read: readonly StepInWire[] | null;
  readonly error: string | null;
  readonly reread: () => void;
} {
  const api = useBrowserApi();
  const [read, setRead] = useState<readonly StepInWire[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `moved` and `tick` are the triggers — a move of the change request, or an act, reads them again
  useEffect(() => {
    if (moved === null) return;
    let live = true;
    listStepIns(api, crId).then(
      (rows) => {
        if (!live) return;
        setRead(rows);
        setError(null);
      },
      (error_: unknown) => {
        if (live) setError(errorMessage(error_, 'The run could not be read'));
      },
    );
    return () => {
      live = false;
    };
  }, [api, crId, moved, tick]);
  const reread = useCallback(() => {
    setTick((n) => n + 1);
  }, []);
  return { read, error, reread };
}

// The run's ask open on this conversation, read again when the change request moves. One answered
// here shows as answered until a read says it is no longer open (a read already on its way when
// the answers went cannot put it back).
function useRunAsk(
  crId: string,
  conversationId: string,
  moved: string | null,
  refetch: () => void,
): {
  readonly shown: PersonAskView | null;
  readonly error: string | null;
  readonly send: (answers: readonly PersonAskAnswerItem[]) => Promise<void>;
} {
  const api = useBrowserApi();
  const [open, setOpen] = useState<PersonAskView | null>(null);
  const [sent, setSent] = useState<PersonAskView | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (moved === null) return;
    let live = true;
    listPersonAsks(api, crId).then(
      (asks) => {
        if (!live) return;
        const found = openAskOn(asks, conversationId);
        setOpen(found);
        setSent((answered) => (answered !== null && found?.id === answered.id ? answered : null));
        setError(null);
      },
      (error_: unknown) => {
        if (live) setError(errorMessage(error_, 'The run’s question could not be read'));
      },
    );
    return () => {
      live = false;
    };
  }, [api, crId, conversationId, moved]);

  const send = useCallback(
    async (answers: readonly PersonAskAnswerItem[]): Promise<void> => {
      if (open === null) return;
      await sendPersonAskAnswers(api, crId, open.id, answers);
      const asks = await listPersonAsks(api, crId);
      setSent(asks.find((ask) => ask.id === open.id) ?? open);
      refetch();
    },
    [api, crId, open, refetch],
  );

  const shown = sent !== null && (open === null || open.id === sent.id) ? sent : open;
  return { shown, error, send };
}

function Notice({
  placement,
  children,
}: {
  readonly placement: ConversationPlacement;
  readonly children: string;
}) {
  return (
    <p
      className={cn('text-sm text-muted-foreground', placement === 'window' && 'm-auto')}
      data-testid="run-view-notice"
    >
      {children}
    </p>
  );
}
