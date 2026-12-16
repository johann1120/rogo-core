'use client';

// The ONLY way a requirement id is rendered as clickable UI anywhere in
// apps/web — every call site that shows an `R<n>` id should render this
// instead of hand-rolling its own button/link. Known requirements open the
// detail dialog; an id the intake doesn't recognise (a stale reference) is
// inert text, not a dead button. No snapshot at all — the confirm screen
// inside a live session, before the record the id would resolve against
// exists — is the same inert text: there is nothing to open yet.

import { useState } from 'react';
import { requirementAssignment, requirementById } from '@/change-requests/lib/requirements';
import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';
import { Button } from '@/shared/components/ui/button';

import { RequirementDialog } from './RequirementDialog';

export function RequirementChip({
  id,
  snapshot,
}: {
  readonly id: string;
  readonly snapshot?: CrSnapshot | undefined;
}) {
  const [open, setOpen] = useState(false);
  const detail = snapshot === undefined ? null : requirementById(snapshot, id);

  if (detail === null || snapshot === undefined) {
    return <span className="font-mono text-xs text-muted-foreground">{id}</span>;
  }

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="h-auto p-0 font-mono text-xs text-info"
        onClick={() => {
          setOpen(true);
        }}
      >
        {id}
      </Button>
      {open && (
        <RequirementDialog
          open={open}
          onClose={() => {
            setOpen(false);
          }}
          detail={detail}
          assignment={requirementAssignment(snapshot, id)}
        />
      )}
    </>
  );
}
