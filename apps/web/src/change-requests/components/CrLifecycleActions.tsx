'use client';

// Cancel + Delete for a change request, in one place so every surface that
// shows a CR offers the same way out of it. Before this, Cancel lived only in
// CrLiveView's control bar (invisible during intake, which renders
// IntakeSurface instead) and Delete had no UI at all.
//
// Cancel is a control signal — cooperative, and only meaningful once a
// workflow exists and hasn't closed. Delete drops the CR entirely; the API
// cancels the workflow and removes the worktree first.

import { CR_ACTIVE_STATUSES } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useCallback, useState } from 'react';
import { deleteCr, sendControl } from '@/change-requests/lib/crControlClient';
import type { CrStatus } from '@/change-requests/lib/snapshotTypes';
import { STUCK_CONTROL_TITLE } from '@/change-requests/lib/workflowStuck';
import { Button } from '@/shared/components/ui/button';
import { cn } from '@/shared/lib/utils';

// A closed workflow accepts no signal; a draft never started one. Both still
// allow Delete — a draft you no longer want is the commonest thing to remove.
export function canCancelCr(status: CrStatus): boolean {
  return CR_ACTIVE_STATUSES.has(status);
}

type Pending = 'cancel' | 'delete' | null;

export function CrLifecycleActions({
  crId,
  status,
  apiUrl,
  accessToken,
  onDeleted,
  showCancel = true,
  stuck = false,
  className,
}: {
  readonly crId: string;
  readonly status: CrStatus;
  readonly apiUrl: string;
  readonly accessToken: string;
  readonly onDeleted: () => void;
  // CrLiveView's control bar renders its own Cancel beside Pause/Resume, so it
  // asks for Delete only rather than showing two Cancels in one row.
  readonly showCancel?: boolean;
  // Phase 10 — a stuck workflow would accept the cancel and never act on it.
  // Delete stays: a stuck CR is exactly one you may want gone.
  readonly stuck?: boolean;
  readonly className?: string;
}) {
  const [pending, setPending] = useState<Pending>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cancel = useCallback(async (): Promise<void> => {
    setPending('cancel');
    setError(null);
    try {
      await sendControl(apiUrl, accessToken, crId, 'cancel');
    } catch (error_) {
      setError(errorMessage(error_, 'cancel failed'));
    } finally {
      // The status flip arrives over `cr.state.changed`; nothing to settle here.
      setPending(null);
    }
  }, [apiUrl, accessToken, crId]);

  const remove = useCallback(async (): Promise<void> => {
    setPending('delete');
    setError(null);
    try {
      await deleteCr(apiUrl, accessToken, crId);
      onDeleted();
    } catch (error_) {
      setPending(null);
      setConfirming(false);
      setError(errorMessage(error_, 'delete failed'));
    }
  }, [apiUrl, accessToken, crId, onDeleted]);

  const busy = pending !== null;

  return (
    <div className={cn('flex flex-wrap items-center gap-2 text-sm', className)}>
      {showCancel && canCancelCr(status) && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="cr-cancel"
          disabled={busy || stuck}
          title={stuck ? STUCK_CONTROL_TITLE : undefined}
          onClick={() => void cancel()}
        >
          {pending === 'cancel' ? 'Cancelling…' : 'Cancel'}
        </Button>
      )}

      {/* Two clicks rather than a browser confirm(): deleting a CR takes its
          worktree and its run with it, and a native dialog is neither styleable
          nor reachable from the e2e suite. */}
      {confirming ? (
        <>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            data-testid="cr-delete-confirm"
            disabled={busy}
            onClick={() => void remove()}
          >
            {pending === 'delete' ? 'Deleting…' : 'Delete for good'}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              setConfirming(false);
            }}
          >
            Keep
          </Button>
        </>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-muted-foreground hover:text-destructive"
          data-testid="cr-delete"
          disabled={busy}
          onClick={() => {
            setConfirming(true);
            setError(null);
          }}
        >
          Delete
        </Button>
      )}

      {error !== null && <span className="text-destructive">{error}</span>}
    </div>
  );
}
