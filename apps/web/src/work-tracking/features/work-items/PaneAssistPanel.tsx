'use client';

// Assist beside the work item pane (_plans/target-chat-and-attachments.md, 6.3): a target chat about
// the draft, whose proposals land in the fields they change. The chat sends the draft as the
// assistant reads it with each message (`paneState`) and the form of its kind (`paneDescriptor`);
// an accepted value goes into the draft through `patch` (`paneApply`), so the pane's dirty state,
// its save, its 422s and its STALE stay the pane's own. In the thread a proposal is one line that
// takes the person to its first field. With no assistant assigned the panel says so; pasting into
// the pane's fields still works. Beside the pane from `md`, in a dialog below it. A new work item's
// pane fills the screen, and there Assist sits beside the form behind a divider the person drags
// (`PaneAssistSplit`), from 920px on — the width `SplitView` shows both panes at.

import Link from 'next/link';
import { type ReactNode, useSyncExternalStore } from 'react';

import type { ConversationPlacement } from '@/agent-execution/components/conversation/conversationViews';
import { type FormAssist, useFormAssist } from '@/shared/components/form-assist/useFormAssist';
import { Button } from '@/shared/components/ui/button';
import { Dialog } from '@/shared/components/ui/dialog';
import { XIcon } from '@/shared/components/ui/icons';
import { SplitView } from '@/shared/components/ui/split-view';
import { ProposalCard } from '@/work-tracking/components/target-chat/ProposalCard';
import { TargetChat } from '@/work-tracking/components/target-chat/TargetChat';
import {
  type TargetChatApi,
  useTargetChat,
} from '@/work-tracking/components/target-chat/useTargetChat';

import type { WorkItemDraft } from './draft';
import { PANE_TARGET, paneDescriptor, paneState } from './paneAssist';
import { usePaneMockup } from './usePaneMockup';

const WIDE = '(min-width: 768px)';
// `SplitView` shows one pane at a time below 920px.
const SPLIT_WIDE = '(min-width: 920px)';

// A browser without media queries (a spec's jsdom) is wide.
const hasMedia = (): boolean => typeof globalThis.matchMedia === 'function';

function subscribeTo(media: string): (onChange: () => void) => () => void {
  return (onChange) => {
    if (!hasMedia()) {
      return () => {
        // Nothing subscribed.
      };
    }
    const query = globalThis.matchMedia(media);
    query.addEventListener('change', onChange);
    return () => {
      query.removeEventListener('change', onChange);
    };
  };
}

const subscribeWide = subscribeTo(WIDE);
const subscribeSplitWide = subscribeTo(SPLIT_WIDE);

function useWide(): boolean {
  return useSyncExternalStore(
    subscribeWide,
    () => !hasMedia() || globalThis.matchMedia(WIDE).matches,
    () => true,
  );
}

// True while Assist, `open`, shows as the modal dialog over the pane (narrower than `md`), as
// `PaneAssist` decides: a jump into the form closes it first (CR-13).
export function useAssistModal(open: boolean): boolean {
  const wide = useWide();
  return open && !wide;
}

function useSplitWide(): boolean {
  return useSyncExternalStore(
    subscribeSplitWide,
    () => !hasMedia() || globalThis.matchMedia(SPLIT_WIDE).matches,
    () => true,
  );
}

export interface PaneAssistState {
  readonly chat: TargetChatApi;
  readonly assist: FormAssist;
}

// The conversation about this draft and the binding of its proposals to the pane's fields. Held by
// the pane whether the panel shows or not, so a proposal waits in its field while the panel is shut.
export function usePaneAssist({
  draft,
  workItemId,
  patch,
}: {
  readonly draft: WorkItemDraft;
  readonly workItemId: string | null;
  readonly patch: (patch: Partial<WorkItemDraft>) => void;
}): PaneAssistState {
  const values = paneState(draft, workItemId);
  const apply = usePaneMockup({ draft, patch });
  const chat = useTargetChat({
    type: PANE_TARGET,
    ref: { customerId: draft.customerId, formId: workItemId ?? `new:${draft.kind}` },
    state: values,
    descriptor: paneDescriptor(draft.kind),
    customerId: draft.customerId,
    // A proposal accepted in the pop-out goes into the draft as Accept here does.
    apply,
  });
  const assist = useFormAssist({
    chat,
    values,
    apply,
  });
  return { chat, assist };
}

function labelOf(draft: WorkItemDraft): (field: string) => string {
  const labels = new Map(paneDescriptor(draft.kind).fields.map((f) => [f.key, f.label]));
  return (field) => labels.get(field) ?? field;
}

// The field's element: its control, or the assisted value shown in its place.
function focusField(field: string): void {
  const target = document.querySelector<HTMLElement>(`[data-field="${CSS.escape(field)}"]`);
  target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  target?.querySelector<HTMLElement>('button, textarea, input')?.focus();
}

// Why no chat, as the api said it: nothing assigned, or the assigned agent and how it runs.
function NoAssistant({ reason }: { readonly reason: string | null }) {
  return (
    <div className="flex flex-col gap-2 p-4 text-sm">
      <p className="font-medium">Ask can't start</p>
      <p>{reason ?? 'No agent is assigned to Target Chat.'}</p>
      <p className="text-muted-foreground">
        Assign Target Chat an agent that runs as a session. Pasting a screenshot into a field still
        works.
      </p>
      <Link href="/activities?scope=global" className="text-info underline underline-offset-4">
        Open Activities
      </Link>
    </div>
  );
}

// The chat, docked beside the pane or in its dialog (`placement`): the base offers ⧉ in either.
function AssistBody({
  state,
  draft,
  placement,
}: {
  readonly state: PaneAssistState;
  readonly draft: WorkItemDraft;
  readonly placement: ConversationPlacement;
}) {
  if (state.chat.unavailable) return <NoAssistant reason={state.chat.unavailableReason} />;
  const label = labelOf(draft);
  return (
    <TargetChat
      chat={state.chat}
      placement={placement}
      labelOf={label}
      emptyMessage="Ask about this work, draft fields, or ask the assistant to act."
      renderProposal={(proposal) => (
        <ProposalCard proposal={proposal} labelOf={label} onFocusField={focusField} />
      )}
    />
  );
}

function AssistAside({
  state,
  draft,
  onClose,
  className,
}: {
  readonly state: PaneAssistState;
  readonly draft: WorkItemDraft;
  readonly onClose: () => void;
  readonly className: string;
}) {
  return (
    <aside
      aria-label="Ask"
      className={`flex flex-col bg-card ${className}`}
      data-testid="pane-assist"
    >
      <div className="flex min-h-11.5 items-center gap-2 border-b px-3">
        <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />
        <span className="flex-1 text-sm font-medium">Ask</span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Close Ask"
          className="size-7"
          onClick={onClose}
        >
          <XIcon className="size-3.5" />
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        <AssistBody state={state} draft={draft} placement="dock" />
      </div>
    </aside>
  );
}

export function PaneAssist({
  state,
  draft,
  open,
  onClose,
}: {
  readonly state: PaneAssistState;
  readonly draft: WorkItemDraft;
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  const wide = useWide();
  if (!open) return null;
  if (!wide) {
    return (
      <Dialog open onClose={onClose} title="Ask" size="content">
        <div className="flex h-[70vh] min-h-0 flex-col">
          <AssistBody state={state} draft={draft} placement="dialog" />
        </div>
      </Dialog>
    );
  }
  return (
    <AssistAside
      state={state}
      draft={draft}
      onClose={onClose}
      className="w-80 flex-none border-l"
    />
  );
}

// The form and Assist on a full-screen pane: side by side behind a divider the person drags, the
// share remembered. Narrower than `SplitView` shows two panes at, Assist as `PaneAssist` has it.
export function PaneAssistSplit({
  form,
  state,
  draft,
  open,
  onClose,
}: {
  readonly form: ReactNode;
  readonly state: PaneAssistState;
  readonly draft: WorkItemDraft;
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  const splitWide = useSplitWide();
  if (!open || !splitWide) {
    return (
      <>
        {form}
        <PaneAssist state={state} draft={draft} open={open} onClose={onClose} />
      </>
    );
  }
  return (
    <SplitView
      storageKey="work-item-assist"
      separatorLabel="Resize Ask"
      defaultSecondaryPercent={50}
      minPrimaryWidth={420}
      minSecondaryWidth={420}
      className="min-h-0 flex-1"
      primary={form}
      secondary={
        <AssistAside state={state} draft={draft} onClose={onClose} className="min-h-0 flex-1" />
      }
    />
  );
}
