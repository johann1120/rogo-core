'use client';

import { useId, useRef, useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Popover } from '@/shared/components/ui/popover';

export function PageHelp({ text }: { readonly text: string }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    // Return focus after plain outside clicks, but keep search focus when the
    // dismissing click opened another native popover before its queued toggle.
    const activePopover = document.activeElement?.closest('[popover]');
    if (!next && !activePopover?.matches(':popover-open')) triggerRef.current?.focus();
  };

  return (
    <>
      <Button
        ref={triggerRef}
        type="button"
        variant="ghost"
        size="icon"
        className="shrink-0"
        aria-label="About this page"
        aria-controls={panelId}
        aria-expanded={open}
        onClick={() => {
          onOpenChange(!open);
        }}
      >
        <span aria-hidden="true">?</span>
      </Button>
      <Popover
        id={panelId}
        role="region"
        aria-label="About this page"
        open={open}
        onOpenChange={onOpenChange}
        anchorRef={triggerRef}
      >
        <div className="p-4">
          <p>{text}</p>
        </div>
      </Popover>
    </>
  );
}
