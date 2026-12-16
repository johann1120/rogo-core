'use client';

// One click to the high-level design: a button that opens it in the wide
// dialog. The content mounts only while the dialog is open (`Dialog` renders
// its children while closed), so Mermaid and ELK load on the first open, not
// with the page. Nothing renders without a model: a parent from before the
// high-level design existed has no button.

import { useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Dialog } from '@/shared/components/ui/dialog';

import { HighLevelDesign } from './HighLevelDesign';
import type { HighLevelDesignModel } from './view-model';

export function HighLevelDesignDialog({
  model,
  title = 'High-level design',
  label = 'High-level design',
  className,
}: {
  readonly model: HighLevelDesignModel | null;
  /** The dialog's title: what it is the design of. */
  readonly title?: string;
  /** The button's text. */
  readonly label?: string;
  readonly className?: string;
}) {
  const [open, setOpen] = useState(false);
  if (model === null) return null;
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className={className}
        aria-haspopup="dialog"
        onClick={() => {
          setOpen(true);
        }}
      >
        {label}
      </Button>
      <Dialog
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        title={title}
        size="wide"
      >
        {open ? <HighLevelDesign model={model} /> : null}
      </Dialog>
    </>
  );
}
