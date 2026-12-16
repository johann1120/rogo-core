'use client';

// Change requests a page cannot place: no state record (stranded on an older
// workflow version). Shown as errors above the page's rows, never hidden and
// never failing the page around them. Each can be restarted: back to a draft
// with its intake kept, started again from the beginning. Or deleted, after a
// confirm, as a row's Delete is: the table never lists them, so this is the
// only place their Delete can be.

import type { UnreadableChangeRequest } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useState } from 'react';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';

export function UnreadableChangeRequests({
  crs,
  onRestart,
  onDelete,
}: {
  readonly crs: readonly UnreadableChangeRequest[];
  readonly onRestart?: (id: string) => Promise<void>;
  readonly onDelete?: (id: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState<{ id: string; action: 'restart' | 'delete' } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ id: string; message: string } | null>(null);
  if (crs.length === 0) return null;
  const count =
    crs.length === 1
      ? '1 change request cannot be read'
      : `${String(crs.length)} change requests cannot be read`;
  const run = async (
    id: string,
    action: 'restart' | 'delete',
    act: ((id: string) => Promise<void>) | undefined,
  ): Promise<void> => {
    if (act === undefined) return;
    setBusy({ id, action });
    setFailed(null);
    await act(id).catch((error: unknown) => {
      setFailed({ id, message: errorMessage(error) });
    });
    setBusy(null);
    setConfirming(null);
  };
  return (
    <Banner
      tone="destructive"
      role="status"
      data-slot="unreadable-change-requests"
      className="flex flex-col gap-1.5 py-2 text-[13px]"
    >
      <b className="font-semibold">{count}</b>
      <ul className="flex flex-col gap-1">
        {crs.map((cr) => (
          <li key={cr.id} className="flex flex-wrap items-center gap-x-2">
            <span className="font-mono">{cr.displayNumber}</span>
            <span className="font-medium">{cr.title}</span>
            <span className="text-muted-foreground">{cr.repositoryName}</span>
            <span className="text-muted-foreground">— {cr.reason}</span>
            {confirming === cr.id ? (
              <>
                <Button
                  variant="destructive"
                  size="sm"
                  className="h-6"
                  disabled={busy !== null}
                  onClick={() => void run(cr.id, 'delete', onDelete)}
                >
                  {busy?.id === cr.id ? 'Deleting…' : 'Delete for good'}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6"
                  disabled={busy !== null}
                  onClick={() => {
                    setConfirming(null);
                  }}
                >
                  Keep
                </Button>
              </>
            ) : (
              <>
                {onRestart === undefined ? null : (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-6"
                    disabled={busy !== null}
                    onClick={() => void run(cr.id, 'restart', onRestart)}
                  >
                    {busy?.id === cr.id && busy.action === 'restart' ? 'Restarting…' : 'Restart'}
                  </Button>
                )}
                {onDelete === undefined ? null : (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6"
                    disabled={busy !== null}
                    onClick={() => {
                      setConfirming(cr.id);
                    }}
                  >
                    Delete
                  </Button>
                )}
              </>
            )}
            {failed?.id === cr.id ? <span className="w-full">{failed.message}</span> : null}
          </li>
        ))}
      </ul>
    </Banner>
  );
}
