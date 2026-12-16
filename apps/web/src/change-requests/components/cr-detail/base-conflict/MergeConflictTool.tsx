'use client';

// The merge conflict tool (_plans/merge-conflict-with-main.md 4.4, 4.5) —
// `/change-requests/[id]/merge-conflict`: the list of conflicts by file, the open conflict's pane,
// and Assist beside it. The header says decided k of n and carries Merge and resume (enabled once
// every conflict is decided and the change request is parked on it — Open decision G), Redo… (the
// page's own redo dialog, the target's changes ticked) and Cancel.
//
// Live as the CR page is (`useLiveCrSnapshot`): every `cr.changed` moves the CR's revision, and
// the merge conflict is read again — so Claude's proposals appear as they land. Below 920 px one
// pane shows at a time (`SplitView`), with a way back to the list.
//
// Assist is a target chat on the `merge_conflict` target (`conflictAssist.ts`): the form is one
// text field per conflict, the state each conflict's draft and the conflict open. An accepted
// proposal only fills that conflict's draft and opens its edit box; the pane's Approve saves it.

import type { BaseConflictItemView, BaseConflictMerged, BaseConflictView } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ConversationPlacement } from '@/agent-execution/components/conversation/conversationViews';
import { changeRequestHref } from '@/change-requests/components/ChangeRequestRef';
import { useLiveCrSnapshot } from '@/change-requests/hooks/useLiveCrSnapshot';
import { sendControl } from '@/change-requests/lib/crControlClient';
import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';
import { isWorkflowStuck, STUCK_CONTROL_TITLE } from '@/change-requests/lib/workflowStuck';
import {
  type FormAssist,
  FormAssistProvider,
  useFormAssist,
} from '@/shared/components/form-assist/useFormAssist';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Dialog } from '@/shared/components/ui/dialog';
import { FILL_REMAINING, FittedPage, REGION_MARK } from '@/shared/components/ui/fitted-page';
import { ArrowLeftIcon, XIcon } from '@/shared/components/ui/icons';
import { PageHeader } from '@/shared/components/ui/page-header';
import { SplitView } from '@/shared/components/ui/split-view';
import { useMinWidth } from '@/shared/hooks/useMinWidth';
import { type BrowserApi, BrowserApiError } from '@/shared/lib/browserApi';
import { ProposalCard } from '@/work-tracking/components/target-chat/ProposalCard';
import { TargetChat } from '@/work-tracking/components/target-chat/TargetChat';
import {
  type TargetChatApi,
  useTargetChat,
} from '@/work-tracking/components/target-chat/useTargetChat';
import { RedoProvider, useRedo, useRedoRequests, useRedoSteps } from '../RedoHost';
import {
  decideConflict,
  fetchBaseConflict,
  mergeBaseConflict,
  proposeAgain,
} from './baseConflictClient';
import {
  ASSIST_LABEL,
  CANCEL_LABEL,
  decidedOf,
  MERGE_LABEL,
  MERGING_LABEL,
  mergeBlockedWords,
  mergedWords,
  NO_CONFLICT,
  REDO_LABEL,
  toolTitle,
} from './baseConflictWords';
import { ConflictList } from './ConflictList';
import { ConflictPane } from './ConflictPane';
import {
  CONFLICT_TARGET,
  conflictApply,
  conflictDescriptor,
  conflictState,
  draftOf,
} from './conflictAssist';

type Outcome = 'approved' | 'edited' | 'left' | 'right';

function changed(error: unknown): boolean {
  return error instanceof BrowserApiError && error.code === 'BASE_CONFLICT_CHANGED';
}

// The first conflict nobody decided yet, else the first.
function firstOpen(view: BaseConflictView | null): string | null {
  if (view === null) return null;
  return (view.items.find((i) => i.decision === null) ?? view.items[0])?.id ?? null;
}

/**
 * The open merge conflict, read again whenever the change request moved (`revision`); the
 * server's first read is used as it is.
 */
function useMergeConflict(
  api: BrowserApi,
  crId: string,
  initial: BaseConflictView | null,
  revision: number,
) {
  const [view, setView] = useState(initial);
  const [reads, setReads] = useState(0);
  const first = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `revision` and `reads` are the triggers — a change is what reads it again
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const gone = new AbortController();
    fetchBaseConflict(api, crId).then(
      (next) => {
        if (!gone.signal.aborted) setView(next);
      },
      () => {
        // Best-effort: the page keeps what it has; the next move reads again.
      },
    );
    return () => {
      gone.abort();
    };
  }, [api, crId, revision, reads]);
  const reload = useCallback(() => {
    setReads((n) => n + 1);
  }, []);
  return { view, setView, reload };
}

interface ConflictAssistState {
  readonly chat: TargetChatApi;
  readonly assist: FormAssist;
}

// The conversation about this merge conflict and the binding of its proposals to the drafts.
function useConflictAssist(
  view: BaseConflictView,
  drafts: ReadonlyMap<string, string>,
  selectedKey: string | null,
  onAccepted: (drafts: Map<string, string>) => void,
): ConflictAssistState {
  const values = conflictState(view, drafts, selectedKey);
  const chat = useTargetChat({
    type: CONFLICT_TARGET,
    ref: { customerId: view.customerId, formId: view.id },
    state: values,
    descriptor: conflictDescriptor(view),
    customerId: view.customerId,
    // A proposal accepted in the pop-out fills its conflict's draft as Accept here does.
    apply: (changes) => {
      onAccepted(conflictApply(changes));
    },
  });
  const assist = useFormAssist({
    chat,
    values,
    apply: (changes) => {
      onAccepted(conflictApply(changes));
    },
  });
  return { chat, assist };
}

function NoAssistant() {
  return (
    <div className="flex flex-col gap-2 p-4 text-sm">
      <p className="font-medium">No assistant is assigned</p>
      <p className="text-muted-foreground">
        Assign an agent to Target Chat to talk about these conflicts. Every conflict can still be
        decided by hand.
      </p>
      <Link href="/activities?scope=global" className="text-info underline underline-offset-4">
        Open Activities
      </Link>
    </div>
  );
}

// The chat, docked beside the conflicts or in its dialog (`placement`): the base offers ⧉ in either.
function AssistBody({
  state,
  view,
  onFocus,
  placement,
}: {
  readonly state: ConflictAssistState;
  readonly view: BaseConflictView;
  readonly onFocus: (key: string) => void;
  readonly placement: ConversationPlacement;
}) {
  if (state.chat.unavailable || view.customerId === null) return <NoAssistant />;
  const labels = new Map(conflictDescriptor(view).fields.map((f) => [f.key, f.label]));
  const labelOf = (field: string): string => labels.get(field) ?? field;
  return (
    <TargetChat
      chat={state.chat}
      placement={placement}
      labelOf={labelOf}
      emptyMessage="Ask about a conflict — why a side changed, what to keep — and the assistant drafts its resolution."
      renderProposal={(proposal) => (
        <ProposalCard proposal={proposal} labelOf={labelOf} onFocusField={onFocus} />
      )}
    />
  );
}

function ConflictAssist({
  state,
  view,
  open,
  onClose,
  onFocus,
}: {
  readonly state: ConflictAssistState;
  readonly view: BaseConflictView;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onFocus: (key: string) => void;
}) {
  const wide = useMinWidth(768);
  if (!open) return null;
  if (!wide) {
    return (
      <Dialog open onClose={onClose} title={ASSIST_LABEL} size="content">
        <div className="flex h-[70vh] min-h-0 flex-col">
          <AssistBody state={state} view={view} onFocus={onFocus} placement="dialog" />
        </div>
      </Dialog>
    );
  }
  return (
    <aside
      aria-label={ASSIST_LABEL}
      className="flex w-80 flex-none flex-col border-l bg-card"
      data-testid="conflict-assist"
    >
      <div className="flex min-h-11.5 items-center gap-2 border-b px-3">
        <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />
        <span className="flex-1 text-sm font-medium">{ASSIST_LABEL}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Close Assist"
          className="size-7"
          onClick={onClose}
        >
          <XIcon className="size-3.5" />
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        <AssistBody state={state} view={view} onFocus={onFocus} placement="dock" />
      </div>
    </aside>
  );
}

interface ToolActions {
  readonly busy: boolean;
  readonly stuck: boolean;
  readonly assistOpen: boolean;
  readonly onAssist: () => void;
  readonly onCancel: () => void;
  readonly onMerge: () => void;
}

function HeaderActions({
  view,
  actions,
}: {
  readonly view: BaseConflictView | null;
  readonly actions: ToolActions;
}) {
  const redo = useRedo();
  const title = actions.stuck ? STUCK_CONTROL_TITLE : undefined;
  const blocked = view === null ? null : mergeBlockedWords(view);
  return (
    <>
      {view !== null && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-pressed={actions.assistOpen}
          onClick={actions.onAssist}
        >
          {ASSIST_LABEL}
        </Button>
      )}
      {redo?.offered === true && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={actions.stuck || actions.busy}
          title={title}
          onClick={() => {
            // The target's changes are what the redo is for, as on the CR page's panel.
            redo.open({ updateBase: true });
          }}
        >
          {REDO_LABEL}
        </Button>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={actions.stuck || actions.busy}
        title={title}
        onClick={actions.onCancel}
      >
        {CANCEL_LABEL}
      </Button>
      {view !== null && (
        <Button
          type="button"
          size="sm"
          disabled={actions.stuck || actions.busy || blocked !== null}
          title={actions.stuck ? STUCK_CONTROL_TITLE : (blocked ?? undefined)}
          data-testid="merge-and-resume"
          onClick={actions.onMerge}
        >
          {actions.busy ? MERGING_LABEL : MERGE_LABEL}
        </Button>
      )}
    </>
  );
}

interface ToolProps {
  readonly snapshot: CrSnapshot;
  readonly api: BrowserApi;
  readonly view: BaseConflictView | null;
  readonly setView: (view: BaseConflictView | null) => void;
  readonly reload: () => void;
  readonly connected: boolean;
}

function Tool({ snapshot, api, view, setView, reload, connected }: ToolProps) {
  const router = useRouter();
  const cr = snapshot.changeRequest;
  const crHref = changeRequestHref(cr.id);
  const [selectedId, setSelectedId] = useState<string | null>(() => firstOpen(view));
  const [drafts, setDrafts] = useState<ReadonlyMap<string, string>>(new Map());
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [merged, setMerged] = useState<BaseConflictMerged | null>(null);
  const [assistOpen, setAssistOpen] = useState(false);
  const stuck = isWorkflowStuck(snapshot);

  const selected = view?.items.find((i) => i.id === selectedId) ?? null;

  const refused = useCallback(
    (error_: unknown) => {
      setError(errorMessage(error_, '') || 'The request failed.');
      if (changed(error_)) reload();
    },
    [reload],
  );

  const decide = useCallback(
    async (item: BaseConflictItemView, outcome: Outcome, text?: string) => {
      if (view === null) return;
      setBusy(true);
      setError(null);
      try {
        const next = await decideConflict(api, cr.id, {
          baseConflictId: view.id,
          itemId: item.id,
          outcome,
          ...(text !== undefined && { text }),
        });
        setView(next);
        setEditing(null);
        setSelectedId(next.items.find((i) => i.decision === null)?.id ?? item.id);
      } catch (error_) {
        refused(error_);
      } finally {
        setBusy(false);
      }
    },
    [api, cr.id, view, setView, refused],
  );

  const merge = useCallback(async () => {
    if (view === null) return;
    setBusy(true);
    setError(null);
    try {
      setMerged(await mergeBaseConflict(api, cr.id, view.id));
      reload();
    } catch (error_) {
      refused(error_);
    } finally {
      setBusy(false);
    }
  }, [api, cr.id, view, reload, refused]);

  const cancel = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      await sendControl(api.apiUrl, api.accessToken, cr.id, 'cancel');
      router.push(crHref);
    } catch (error_) {
      refused(error_);
      setBusy(false);
    }
  }, [api, cr.id, crHref, router, refused]);

  const again = useCallback(async () => {
    if (view === null) return;
    setError(null);
    try {
      setView(await proposeAgain(api, cr.id, view.id));
    } catch (error_) {
      refused(error_);
    }
  }, [api, cr.id, view, setView, refused]);

  // An accepted proposal fills its conflict's draft and opens it to edit — nothing is decided.
  const accepted = useCallback(
    (next: Map<string, string>) => {
      setDrafts((was) => new Map([...was, ...next]));
      const [key] = next.keys();
      const item = view?.items.find((i) => i.key === key);
      if (item !== undefined) {
        setSelectedId(item.id);
        setEditing(item.key);
      }
    },
    [view],
  );

  const focus = useCallback(
    (key: string) => {
      const item = view?.items.find((i) => i.key === key);
      if (item !== undefined) setSelectedId(item.id);
    },
    [view],
  );

  const actions: ToolActions = {
    busy,
    stuck,
    assistOpen,
    onAssist: () => {
      setAssistOpen((was) => !was);
    },
    onCancel: () => void cancel(),
    onMerge: () => void merge(),
  };

  return (
    // Bounded to the window, as the work items page is: the list and the pane scroll, not the page.
    <FittedPage className="min-h-[28rem] gap-4">
      <PageHeader
        sticky={false}
        back={
          <Link
            href={crHref}
            className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeftIcon className="size-3.5" />
            CR-{cr.crNumber}
          </Link>
        }
        title={view === null ? 'Merge conflict' : toolTitle(view)}
        meta={
          <span className="flex items-center gap-2 text-xs">
            {view !== null && (
              <span className="text-muted-foreground" data-testid="decided-of">
                {decidedOf(view)}
              </span>
            )}
            <span className={connected ? 'text-success' : 'text-warning'}>
              {connected ? '● live' : '○ reconnecting…'}
            </span>
          </span>
        }
        description={cr.title}
        actions={<HeaderActions view={view} actions={actions} />}
      />
      {view !== null && mergeBlockedWords(view) !== null && (
        <p className="text-sm text-muted-foreground" data-testid="merge-blocked">
          {mergeBlockedWords(view)}
        </p>
      )}
      {error !== null && (
        <Banner tone="destructive" role="alert" data-testid="conflict-error">
          {error}
        </Banner>
      )}
      {merged !== null && (
        <Banner tone={merged.resumed ? 'success' : 'warning'} role="status" data-testid="merged">
          {mergedWords(merged)}{' '}
          <Link href={crHref} className="underline underline-offset-4">
            Back to CR-{cr.crNumber}
          </Link>
        </Banner>
      )}
      {view === null ? (
        merged === null && (
          <p className="text-sm text-muted-foreground" data-testid="no-conflict">
            {NO_CONFLICT}{' '}
            <Link href={crHref} className="text-info underline underline-offset-4">
              Back to CR-{cr.crNumber}
            </Link>
          </p>
        )
      ) : (
        <ConflictBody
          view={view}
          selected={selected}
          drafts={drafts}
          editing={editing}
          busy={busy}
          assistOpen={assistOpen}
          onSelect={setSelectedId}
          onBack={() => {
            setSelectedId(null);
          }}
          onDecide={(item, outcome, text) => void decide(item, outcome, text)}
          onEdit={(item) => {
            setDrafts(
              (was) => new Map([...was, [item.key, draftOf(item, was) ?? item.right ?? '']]),
            );
            setEditing(item.key);
          }}
          onDraft={(item, text) => {
            setDrafts((was) => new Map([...was, [item.key, text]]));
          }}
          onCancelEdit={() => {
            setEditing(null);
          }}
          onAsk={() => {
            setAssistOpen(true);
          }}
          onAssistClose={() => {
            setAssistOpen(false);
          }}
          onProposeAgain={() => void again()}
          onAccepted={accepted}
          onFocus={focus}
        />
      )}
    </FittedPage>
  );
}

interface BodyProps {
  readonly view: BaseConflictView;
  readonly selected: BaseConflictItemView | null;
  readonly drafts: ReadonlyMap<string, string>;
  readonly editing: string | null;
  readonly busy: boolean;
  readonly assistOpen: boolean;
  readonly onSelect: (itemId: string) => void;
  readonly onBack: () => void;
  readonly onDecide: (item: BaseConflictItemView, outcome: Outcome, text?: string) => void;
  readonly onEdit: (item: BaseConflictItemView) => void;
  readonly onDraft: (item: BaseConflictItemView, text: string) => void;
  readonly onCancelEdit: () => void;
  readonly onAsk: () => void;
  readonly onAssistClose: () => void;
  readonly onProposeAgain: () => void;
  readonly onAccepted: (drafts: Map<string, string>) => void;
  readonly onFocus: (key: string) => void;
}

function ConflictBody(props: BodyProps) {
  const { view, selected, drafts } = props;
  const assistState = useConflictAssist(view, drafts, selected?.key ?? null, props.onAccepted);
  const pane =
    selected === null ? null : (
      <div className="flex min-h-0 flex-1">
        <FormAssistProvider value={assistState.assist}>
          <div className="flex min-w-0 flex-1 flex-col overflow-auto">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="hidden w-fit @max-[920px]/split:inline-flex"
              onClick={props.onBack}
            >
              <ArrowLeftIcon className="size-3.5" />
              All conflicts
            </Button>
            <ConflictPane
              item={selected}
              view={view}
              draft={draftOf(selected, drafts)}
              editing={props.editing === selected.key}
              busy={props.busy}
              onDecide={(outcome, text) => {
                props.onDecide(selected, outcome, text);
              }}
              onEdit={() => {
                props.onEdit(selected);
              }}
              onDraft={(text) => {
                props.onDraft(selected, text);
              }}
              onCancelEdit={props.onCancelEdit}
              onAsk={props.onAsk}
              onProposeAgain={props.onProposeAgain}
            />
          </div>
        </FormAssistProvider>
        <ConflictAssist
          state={assistState}
          view={view}
          open={props.assistOpen}
          onClose={props.onAssistClose}
          onFocus={props.onFocus}
        />
      </div>
    );
  return (
    <div className={`${FILL_REMAINING} flex flex-col`} {...REGION_MARK}>
      <SplitView
        storageKey="merge-conflict"
        separatorLabel="Resize the conflict pane"
        className="min-h-0 flex-1 overflow-hidden rounded-lg border bg-card"
        defaultSecondaryPercent={64}
        minPrimaryWidth={260}
        minSecondaryWidth={480}
        primary={
          <ConflictList view={view} selectedId={selected?.id ?? null} onSelect={props.onSelect} />
        }
        secondary={pane}
      />
    </div>
  );
}

export function MergeConflictTool({
  snapshot,
  initial,
  apiUrl,
  accessToken,
}: {
  readonly snapshot: CrSnapshot;
  // The server's read: null when the change request has no open merge conflict.
  readonly initial: BaseConflictView | null;
  readonly apiUrl: string;
  readonly accessToken: string;
}) {
  const router = useRouter();
  const { state, connected } = useLiveCrSnapshot(snapshot, apiUrl, accessToken);
  const api = useMemo(() => ({ apiUrl, accessToken }), [apiUrl, accessToken]);
  const cr = state.changeRequest;
  const { view, setView, reload } = useMergeConflict(api, cr.id, initial, cr.revision);
  const moved = `${cr.status}:${String(state.crActivityRecords.length)}:${String(state.openTickets.length)}`;
  const { requests } = useRedoRequests(api, cr.id, moved);
  const redoSteps = useRedoSteps(
    api,
    cr.id,
    `${cr.status}:${String(state.projection.generation)}:${String(state.projection.seq)}`,
  );
  return (
    <RedoProvider
      api={api}
      snapshot={state}
      redoSteps={redoSteps.view}
      requests={requests}
      initialAsk={null}
      workItemNumber={null}
      onRedone={() => {
        router.push(changeRequestHref(cr.id));
      }}
    >
      <Tool
        snapshot={state}
        api={api}
        view={view}
        setView={setView}
        reload={reload}
        connected={connected}
      />
    </RedoProvider>
  );
}
