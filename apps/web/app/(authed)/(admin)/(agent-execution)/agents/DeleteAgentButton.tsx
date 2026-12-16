'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { Button } from '@/shared/components/ui/button';

import { deleteAgentAction } from './actions';

// An agent an activity still points at cannot be deleted — the API refuses
// it. `usedBy` is the count this page already knows (global assignments), so
// the button says "In use" up front instead of offering a click that will
// fail. It is not the whole truth: an assignment at repository or CR scope,
// a run record or a session blocks the delete too and is not counted here,
// so a delete that gets through anyway renders the API's own reason.
export function DeleteAgentButton({
  id,
  usedBy,
}: {
  readonly id: string;
  readonly usedBy: number;
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleDelete(): Promise<void> {
    setDeleting(true);
    setError(null);
    try {
      const result = await deleteAgentAction(id);
      if (result.error !== null) {
        setError(result.error);
        setConfirming(false);
        return;
      }
      router.refresh();
    } finally {
      setDeleting(false);
    }
  }

  if (usedBy > 0) {
    const activityWord = usedBy === 1 ? 'activity' : 'activities';
    return (
      <span className="text-muted-foreground">
        In use by {usedBy} {activityWord}
      </span>
    );
  }

  if (!confirming) {
    return (
      <span className="flex flex-col gap-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            setConfirming(true);
          }}
        >
          Delete
        </Button>
        {error !== null && <span className="text-destructive">{error}</span>}
      </span>
    );
  }

  return (
    <span className="flex items-center gap-2">
      <Button
        type="button"
        variant="destructive"
        size="sm"
        disabled={deleting}
        onClick={() => void handleDelete()}
      >
        Yes, delete
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => {
          setConfirming(false);
        }}
      >
        Cancel
      </Button>
    </span>
  );
}
