'use client';

// The work item pane's header (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 2, "Header"): the kind's icon, the number and the kind; the pane's main
// action — Start intake, Continue intake, Mark done, Add epic — as the dark
// button at the right end, so it is never at the bottom of a scrolling pane
// (_plans/ui-consistency-pass.md); copy link; ⋯
// with Start intake (or Continue intake while one is open; stage 2, chunk 4f)
// and Delete; close (Esc). A new work item says "New" and offers the five
// kinds instead. Below 920px the pane is the whole view and gets a back
// button, shown through the `SplitView`'s size container.

import type { WorkItemKind } from '@rogo/api-schemas';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Button } from '@/shared/components/ui/button';
import { ArrowLeftIcon, CheckIcon, LinkIcon, MoreIcon, XIcon } from '@/shared/components/ui/icons';
import { Menu } from '@/shared/components/ui/menu';
import { Popover } from '@/shared/components/ui/popover';
import { SegmentedControl } from '@/shared/components/ui/segmented-control';
import { WORK_ITEM_KIND, WORK_ITEM_KIND_ORDER } from '@/shared/lib/status';
import { KindIcon } from '@/work-tracking/components/work-items/KindIcon';
import { workItemHref } from '@/work-tracking/components/work-items/WorkItemRef';

const ICON_BUTTON = 'size-8 text-muted-foreground hover:text-foreground';

// Start intake, or Continue intake: absent where neither is offered.
export interface HeaderIntake {
  readonly label: string;
  readonly onSelect: () => void;
  // Why it waits, when it does: the work items it comes after are not intaken yet.
  readonly held?: string | undefined;
}

// Rework plan, on an Epic with a plan (stage 4, 9b): absent elsewhere.
export interface HeaderRework {
  readonly label: string;
  readonly description: string;
  readonly onSelect: () => void;
}
const COPIED_MS = 1400;

const KIND_OPTIONS = WORK_ITEM_KIND_ORDER.map((kind) => ({
  value: kind,
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  label: WORK_ITEM_KIND[kind].label,
  icon: <KindIcon kind={kind} size={13} />,
}));

export function PaneHeader({
  kind,
  displayNumber,
  onKind,
  onClose,
  onDelete,
  intake = null,
  rework = null,
  primary = null,
  assist = null,
  closable = true,
}: {
  readonly kind: WorkItemKind;
  // Null for a new work item, which picks its kind here instead.
  readonly displayNumber: string | null;
  readonly onKind: (kind: WorkItemKind) => void;
  readonly onClose: () => void;
  readonly onDelete: () => void;
  readonly intake?: HeaderIntake | null | undefined;
  readonly rework?: HeaderRework | null | undefined;
  // The pane's main action, before Copy link.
  readonly primary?: ReactNode;
  // The Assist panel's toggle (_plans/target-chat-and-attachments.md, 6.3); ⌘J.
  readonly assist?: { readonly open: boolean; readonly onToggle: () => void } | null;
  // "Ask about this work item": the Ask framework's `work_item` start, in its own window. A stored
  // work item only.
  // False in a dialog, whose own × closes it.
  readonly closable?: boolean;
}) {
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  const noun = WORK_ITEM_KIND[kind].label;
  return (
    <div className="flex min-h-11.5 flex-none items-center gap-2 border-b py-1.5 pr-2 pl-5">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="Back to the list"
        className={`hidden @max-[920px]/split:inline-flex ${ICON_BUTTON}`}
        onClick={onClose}
      >
        <ArrowLeftIcon className="size-4" />
      </Button>
      {displayNumber === null ? (
        <>
          <span className="mr-1 font-semibold">New</span>
          <SegmentedControl
            size="sm"
            aria-label="Kind"
            options={KIND_OPTIONS}
            value={kind}
            onValueChange={onKind}
          />
        </>
      ) : (
        <>
          <KindIcon kind={kind} />
          <span className="min-w-0 font-mono text-[13px]">{displayNumber}</span>
          <span className="text-[13px] text-muted-foreground">{noun}</span>
        </>
      )}
      <span className="flex-1" />
      {assist === null ? null : (
        <Button
          type="button"
          variant={assist.open ? 'secondary' : 'ghost'}
          size="sm"
          aria-pressed={assist.open}
          aria-keyshortcuts="Meta+J Control+J"
          title="Ask (⌘J)"
          className="h-7 gap-1.5 px-2 text-xs"
          onClick={assist.onToggle}
        >
          <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />
          Ask
        </Button>
      )}
      {displayNumber === null ? null : primary}
      {displayNumber === null ? null : (
        <ItemActions
          displayNumber={displayNumber}
          noun={noun}
          onDelete={onDelete}
          intake={intake}
          rework={rework}
        />
      )}
      {closable ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Close"
          title="Close (Esc)"
          className={ICON_BUTTON}
          onClick={onClose}
        >
          <XIcon className="size-3.75" />
        </Button>
      ) : null}
    </div>
  );
}

// Copy link, and ⋯ with Start intake, Copy link and Delete.
function ItemActions({
  displayNumber,
  noun,
  onDelete,
  intake,
  rework,
}: {
  readonly displayNumber: string;
  readonly noun: string;
  readonly onDelete: () => void;
  readonly intake: HeaderIntake | null;
  readonly rework: HeaderRework | null;
}) {
  const [copied, setCopied] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);

  // "Link copied" shows for a moment, then the button reads Copy link again.
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => {
      setCopied(false);
    }, COPIED_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [copied]);

  const copy = async (): Promise<void> => {
    const url = new URL(workItemHref(displayNumber), globalThis.location.origin).toString();
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      // No clipboard here (an insecure origin, a denied permission): the
      // link is still the page's own URL.
    }
  };

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="Copy a link to this work item"
        title={copied ? 'Link copied' : 'Copy link'}
        className={ICON_BUTTON}
        onClick={() => {
          void copy();
        }}
      >
        {copied ? <CheckIcon className="size-3.75" /> : <LinkIcon className="size-3.75" />}
      </Button>
      <Button
        ref={moreRef}
        type="button"
        variant="ghost"
        size="icon"
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        className={ICON_BUTTON}
        onClick={() => {
          setMenuOpen((was) => !was);
        }}
      >
        <MoreIcon className="size-3.75" />
      </Button>
      <Popover
        open={menuOpen}
        onOpenChange={setMenuOpen}
        anchorRef={moreRef}
        align="end"
        width={intake === null && rework === null ? 200 : 290}
      >
        <Menu
          aria-label="More actions"
          items={[
            ...(rework === null
              ? []
              : [{ id: 'rework', label: rework.label, description: rework.description }]),
            ...(intake === null
              ? []
              : [
                  {
                    id: 'intake',
                    label: intake.label,
                    description:
                      intake.held ??
                      'The analyst reads it and the code, asks, and proposes the change requests',
                    disabled: intake.held !== undefined,
                  },
                ]),
            { id: 'copy', label: 'Copy link' },
            { kind: 'separator', id: 'sep' },
            { id: 'delete', label: `Delete ${noun.toLowerCase()}…`, danger: true },
          ]}
          onSelect={(id) => {
            setMenuOpen(false);
            if (id === 'rework') rework?.onSelect();
            if (id === 'intake') intake?.onSelect();
            if (id === 'copy') void copy();
            if (id === 'delete') onDelete();
          }}
        />
      </Popover>
    </>
  );
}
