'use client';

// New, beside the Work Items heading (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 3, "Heading"): a `Menu` of the five kinds, Request first, each with
// the line that says what it is for. C opens it from anywhere on the page
// (`useShortcuts`, so a C typed into a field stays there); picking a kind
// hands it to the page, which opens a new one in the pane.

import type { WorkItemKind } from '@rogo/api-schemas';
import { useRef, useState } from 'react';
import { Button } from '@/shared/components/ui/button';
import { PlusIcon } from '@/shared/components/ui/icons';
import { Kbd } from '@/shared/components/ui/kbd';
import { Menu, type MenuEntry } from '@/shared/components/ui/menu';
import { Popover } from '@/shared/components/ui/popover';
import { useShortcuts } from '@/shared/hooks/useShortcuts';
import { WORK_ITEM_KIND, WORK_ITEM_KIND_ORDER } from '@/shared/lib/status';
import { KindIcon } from '@/work-tracking/components/work-items/KindIcon';

const ITEMS: readonly MenuEntry[] = WORK_ITEM_KIND_ORDER.map((kind) => ({
  id: kind,
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  label: WORK_ITEM_KIND[kind].label,
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  description: WORK_ITEM_KIND[kind].blurb,
  icon: <KindIcon kind={kind} />,
}));

function kindOf(id: string): WorkItemKind | undefined {
  return WORK_ITEM_KIND_ORDER.find((kind) => kind === id);
}

export function NewWorkItemMenu({
  onNew,
}: {
  /** A kind was picked: open a new one of it. */
  readonly onNew: (kind: WorkItemKind) => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useShortcuts({
    c: () => {
      setOpen(true);
    },
  });

  return (
    <>
      <Button
        ref={triggerRef}
        type="button"
        size="sm"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-keyshortcuts="C"
        className="gap-1.5"
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        <PlusIcon className="size-3.5" />
        New
        <Kbd
          aria-hidden="true"
          className="ml-1 border-primary-foreground/35 bg-transparent text-primary-foreground/70"
        >
          C
        </Kbd>
      </Button>
      <Popover open={open} onOpenChange={setOpen} anchorRef={triggerRef} align="end" width={290}>
        <Menu
          aria-label="New work item"
          items={ITEMS}
          onSelect={(id) => {
            setOpen(false);
            const kind = kindOf(id);
            if (kind !== undefined) onNew(kind);
          }}
        />
      </Popover>
    </>
  );
}
