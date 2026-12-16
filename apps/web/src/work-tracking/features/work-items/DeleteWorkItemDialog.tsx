'use client';

// Deleting a work item (_plans/initiatives-and-epics/detailed-design-stage1.md,
// decision 9 and chunk 2, "Delete"): a real delete, for a work item made by
// mistake, so the dialog says what will happen and offers the safe way out.
//
// - An Initiative's Epics stay, with no Initiative: the dialog lists them.
// - "Cancel it instead" keeps the record: the caller sets Canceled with Won't
//   do (the pane into its draft, for the operator to save; a row at once).
// - A work item others are marked a duplicate of cannot be deleted: the api
//   answers 409 HAS_DUPLICATES and the dialog names them and offers only to
//   keep it.
// - Nor can one with change requests (stage 2, chunk 4d): its record stays.
//   Known up front, the dialog says so at once; otherwise the api's 409
//   HAS_CHANGE_REQUESTS says it. The dialog names them and offers Keep it,
//   or Cancel it instead, which does not stop them. Change request intake
//   names the work item's open intakes beside them (`openIntakes`, 4f).
//
// "Cancel" only ever means the status here; the buttons say Keep or Delete.

import type {
  ChangeRequestSummary,
  WorkItemKind,
  WorkItemRef,
  WorkItemStatus,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { type ReactNode, useState } from 'react';

import {
  crNumber,
  crStateWords,
  spansRepositories,
} from '@/change-requests/components/ChangeRequestRef';
import { CrStateIcon } from '@/change-requests/components/CrStateIcon';
import { ConfirmDialog } from '@/shared/components/ui/confirm-dialog';
import { useBrowserApi } from '@/shared/lib/browserApi';
import { WORK_ITEM_KIND } from '@/shared/lib/status';
import {
  changeRequestsOf,
  deleteWorkItem,
  duplicatesOf,
} from '@/work-tracking/lib/workItemsClient';

export interface DeletableWorkItem {
  readonly id: string;
  readonly kind: WorkItemKind;
  readonly displayNumber: string;
  readonly title: string;
  readonly customerId: string;
  // Done or Canceled already: Cancel it instead is not offered.
  readonly status?: WorkItemStatus;
}

type Refused = { readonly id: string; readonly displayNumber: string; readonly title: string }[];

// Why it cannot be deleted: others duplicate it, or it has change requests.
type Refusal =
  | { readonly kind: 'duplicates'; readonly duplicates: Refused }
  | { readonly kind: 'change-requests'; readonly changeRequests: readonly ChangeRequestSummary[] };

function HasChangeRequests({
  item,
  open,
  changeRequests,
  openIntakes,
  onClose,
  onCancelInstead,
}: {
  readonly item: DeletableWorkItem;
  readonly open: boolean;
  readonly changeRequests: readonly ChangeRequestSummary[];
  readonly openIntakes: ReactNode;
  readonly onClose: () => void;
  readonly onCancelInstead: (() => void) | undefined;
}) {
  const multi = spansRepositories(changeRequests);
  const closed = item.status === 'done' || item.status === 'canceled';
  const count = changeRequests.length;
  const what = count === 1 ? 'a change request' : `${String(count)} change requests`;
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      title={`${item.displayNumber} cannot be deleted`}
      actions={[
        { label: `Keep ${item.displayNumber}`, onClick: onClose, variant: 'outline' },
        ...(onCancelInstead === undefined || closed
          ? []
          : [
              {
                label: 'Cancel it instead',
                onClick: () => {
                  onCancelInstead();
                  onClose();
                },
                autoFocus: true,
              },
            ]),
      ]}
    >
      <p>{`${item.displayNumber} has ${what}, so its record stays:`}</p>
      <ul className="flex flex-col divide-y overflow-hidden rounded-md border">
        {changeRequests.map((cr) => (
          <li key={cr.id} className="flex min-h-8.5 items-center gap-2 px-3 py-1.5 text-[13px]">
            <CrStateIcon status={cr.status} />
            <span className="shrink-0 font-mono text-xs text-muted-foreground">
              {crNumber(cr, multi)}
            </span>
            <span className="min-w-0 flex-1 truncate">{cr.title}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{crStateWords(cr)}</span>
          </li>
        ))}
      </ul>
      {openIntakes}
      <p className="text-muted-foreground">
        {`If the work will not be done, cancel it: the record, the reason and the change requests are kept. Canceling ${item.displayNumber} does not stop its change requests.`}
      </p>
    </ConfirmDialog>
  );
}

export function DeleteWorkItemDialog({
  open,
  item,
  epics = [],
  changeRequests = [],
  openIntakes,
  onClose,
  onDeleted,
  onCancelInstead,
}: {
  readonly open: boolean;
  readonly item: DeletableWorkItem;
  // An Initiative's Epics, which stay.
  readonly epics?: readonly WorkItemRef[];
  // Its change requests, when known: it cannot be deleted, and says so at once.
  readonly changeRequests?: readonly ChangeRequestSummary[];
  // Change request intake's line naming its open intakes (chunk 4f).
  readonly openIntakes?: ReactNode;
  readonly onClose: () => void;
  readonly onDeleted: () => void;
  // Set Canceled with Won't do instead; absent where that cannot be offered.
  readonly onCancelInstead?: () => void;
}) {
  const api = useBrowserApi();
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<Refusal | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const noun = WORK_ITEM_KIND[item.kind].label;

  const close = (): void => {
    setRefused(null);
    setFailed(null);
    onClose();
  };

  // No try/finally: the React Compiler leaves a component with one unoptimised.
  const remove = async (): Promise<void> => {
    setBusy(true);
    setFailed(null);
    const outcome = await deleteWorkItem(api, item.customerId, item.id).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    setBusy(false);
    if (outcome.ok) {
      onDeleted();
      return;
    }
    const duplicates = duplicatesOf(outcome.error);
    const linked = changeRequestsOf(outcome.error);
    if (duplicates !== null) setRefused({ kind: 'duplicates', duplicates });
    else if (linked === null) {
      setFailed(errorMessage(outcome.error, 'The delete failed.'));
    } else {
      setRefused({ kind: 'change-requests', changeRequests: linked });
    }
  };

  const withChangeRequests =
    refused?.kind === 'change-requests' ? refused.changeRequests : changeRequests;
  if (withChangeRequests.length > 0 || refused?.kind === 'change-requests') {
    return (
      <HasChangeRequests
        item={item}
        open={open}
        changeRequests={withChangeRequests}
        openIntakes={openIntakes}
        onClose={close}
        onCancelInstead={onCancelInstead}
      />
    );
  }

  if (refused?.kind === 'duplicates') {
    return (
      <ConfirmDialog
        open={open}
        onClose={close}
        title={`${item.displayNumber} cannot be deleted`}
        actions={[{ label: `Keep ${item.displayNumber}`, onClick: close, autoFocus: true }]}
      >
        <p>
          {refused.duplicates.length === 1 ? 'This work item is' : 'These work items are'} marked a
          duplicate of it, and would point at nothing:
        </p>
        <ul className="mt-2 flex flex-col gap-1">
          {refused.duplicates.map((ref) => (
            <li key={ref.id} className="flex gap-2">
              <span className="font-mono text-muted-foreground">{ref.displayNumber}</span>
              <span>{ref.title}</span>
            </li>
          ))}
        </ul>
      </ConfirmDialog>
    );
  }

  return (
    <ConfirmDialog
      open={open}
      onClose={close}
      title={`Delete ${item.displayNumber}?`}
      actions={[
        { label: `Keep ${item.displayNumber}`, onClick: close, variant: 'outline' },
        ...(onCancelInstead === undefined
          ? []
          : [
              {
                label: 'Cancel it instead',
                onClick: () => {
                  onCancelInstead();
                  close();
                },
                variant: 'outline' as const,
                autoFocus: true,
              },
            ]),
        {
          label: `Delete ${item.displayNumber}`,
          onClick: () => {
            void remove();
          },
          variant: 'destructive',
          disabled: busy,
        },
      ]}
    >
      <p>
        {`${noun} ${item.displayNumber}, “${item.title}”, is deleted for good. Delete is for a work item made by mistake; one that will not be done is Canceled instead, which keeps its record.`}
      </p>
      {item.kind === 'initiative' && epics.length > 0 ? (
        <div className="mt-3">
          <p>Its Epics stay, with no Initiative:</p>
          <ul className="mt-1 flex flex-col gap-1">
            {epics.map((epic) => (
              <li key={epic.id} className="flex gap-2">
                <span className="font-mono text-muted-foreground">{epic.displayNumber}</span>
                <span>{epic.title}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {failed === null ? null : <p className="mt-3 text-destructive">{failed}</p>}
    </ConfirmDialog>
  );
}
