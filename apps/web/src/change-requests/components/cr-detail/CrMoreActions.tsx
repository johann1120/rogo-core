'use client';

// The CR header's less-used actions behind one "More" button: the high-level design, the
// retrospectives, Redo, Restart and Delete. A long title and a row of ten buttons cannot share
// one line, and with all of them in the row the title was squeezed to a few words a line; the
// row keeps the actions a person reaches for while a run moves (Ask, Pause, Cancel, Resume, the
// page's main action).

import { errorMessage } from '@rogo/api-schemas/primitives';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { HighLevelDesign } from '@/change-requests/components/high-level-design/HighLevelDesign';
import type { HighLevelDesignModel } from '@/change-requests/components/high-level-design/view-model';
import { retrospectivesHref } from '@/run-insights/components/run-retrospectives/retrospectivesHref';
import { Button } from '@/shared/components/ui/button';
import { ConfirmDialog } from '@/shared/components/ui/confirm-dialog';
import { Dialog } from '@/shared/components/ui/dialog';
import { Menu, type MenuEntry } from '@/shared/components/ui/menu';
import { Popover } from '@/shared/components/ui/popover';
import { deleteCr, restartCr } from '../../lib/crControlClient';
import type { RestartOffer } from './RedoHost';

export interface CrMoreActionsProps {
  readonly crId: string;
  readonly crNumber: number;
  readonly api: { readonly apiUrl: string; readonly accessToken: string };
  /** The latest submitted high-level design; no item without one. */
  readonly highLevelDesign: HighLevelDesignModel | null;
  /** "Redo from <step>…", naming the step it rewinds to; no item when null. */
  readonly redoLabel: string | null;
  readonly onRedo: (() => void) | undefined;
  /** Restart = Redo from the first step; no item when null (or when the row shows it). */
  readonly restart: RestartOffer | null;
  readonly onDeleted: () => void;
}

export function CrMoreActions({
  crId,
  crNumber,
  api,
  highLevelDesign,
  redoLabel,
  onRedo,
  restart,
  onDeleted,
}: CrMoreActionsProps) {
  const router = useRouter();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [designOpen, setDesignOpen] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [pending, setPending] = useState<'restart' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const subject = `CR-${String(crNumber)}`;

  const sendRestart = async (offer: RestartOffer): Promise<void> => {
    setPending('restart');
    setError(null);
    try {
      await restartCr(api, crId, offer.runId);
    } catch (error_) {
      setError(errorMessage(error_, 'restart failed'));
    } finally {
      setPending(null);
    }
  };

  const remove = async (): Promise<void> => {
    setPending('delete');
    setError(null);
    try {
      await deleteCr(api.apiUrl, api.accessToken, crId);
      onDeleted();
    } catch (error_) {
      setPending(null);
      setConfirmingDelete(false);
      setError(errorMessage(error_, 'delete failed'));
    }
  };

  const items: MenuEntry[] = [];
  if (highLevelDesign !== null) items.push({ id: 'design', label: 'High-level design' });
  items.push({ id: 'retrospectives', label: 'Retrospectives' });
  if (redoLabel !== null && onRedo !== undefined) {
    items.push({ kind: 'separator', id: 'sep-run' }, { id: 'redo', label: redoLabel });
  }
  if (restart !== null) {
    if (redoLabel === null || onRedo === undefined) {
      items.push({ kind: 'separator', id: 'sep-run' });
    }
    items.push({
      id: 'restart',
      label: pending === 'restart' ? 'Restarting…' : 'Restart',
      description:
        restart.refusal === null
          ? `Start it over on the latest ${restart.targetBranch}: every step from its first runs again, its intake kept`
          : `Cannot restart: ${restart.refusal}`,
      disabled: restart.refusal !== null || pending !== null,
    });
  }
  items.push(
    { kind: 'separator', id: 'sep-delete' },
    { id: 'delete', label: 'Delete', danger: true, disabled: pending !== null },
  );

  const select = (id: string): void => {
    setOpen(false);
    switch (id) {
      case 'design': {
        setDesignOpen(true);
        break;
      }
      case 'retrospectives': {
        router.push(retrospectivesHref(crId));
        break;
      }
      case 'redo': {
        onRedo?.();
        break;
      }
      case 'restart': {
        if (restart !== null) void sendRestart(restart);
        break;
      }
      case 'delete': {
        setError(null);
        setConfirmingDelete(true);
        break;
      }
    }
  };

  return (
    <>
      <Button
        ref={triggerRef}
        type="button"
        variant="outline"
        size="sm"
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="cr-more-actions"
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        More ▾
      </Button>
      <Popover open={open} onOpenChange={setOpen} anchorRef={triggerRef} align="end" width={300}>
        <Menu aria-label={`More actions for ${subject}`} items={items} onSelect={select} />
      </Popover>
      {error !== null && <span className="text-sm text-destructive">{error}</span>}
      {highLevelDesign !== null && (
        <Dialog
          open={designOpen}
          onClose={() => {
            setDesignOpen(false);
          }}
          title={`${subject}’s high-level design`}
          size="wide"
        >
          {designOpen ? <HighLevelDesign model={highLevelDesign} /> : null}
        </Dialog>
      )}
      <ConfirmDialog
        open={confirmingDelete}
        onClose={() => {
          setConfirmingDelete(false);
        }}
        title={`Delete ${subject}?`}
        actions={[
          {
            label: 'Keep it',
            autoFocus: true,
            variant: 'outline',
            disabled: pending === 'delete',
            onClick: () => {
              setConfirmingDelete(false);
            },
          },
          {
            label: pending === 'delete' ? 'Deleting…' : 'Delete for good',
            variant: 'destructive',
            disabled: pending === 'delete',
            onClick: () => void remove(),
          },
        ]}
      >
        <p>Its worktree and its run go with it. This cannot be undone.</p>
      </ConfirmDialog>
    </>
  );
}
