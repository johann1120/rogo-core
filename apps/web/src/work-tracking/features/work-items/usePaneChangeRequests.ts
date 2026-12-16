'use client';

// The pane's change requests (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunks 4d and 4f): what the page read with the work item, and what the pane
// does with them — link one by hand, unlink a hand link, mark the work item
// done once every change request is closed, and start a draft (Start, or Start
// anyway once one it comes after ended) or cancel it.
//
// Starting or cancelling a draft leaves the work item as it is: the pane reads
// its change requests again, and hands the page the work item unchanged, so
// the page reads both again too.
//
// A Start the api refuses because the draft overlaps started work
// (_plans/functional-areas/functional-area-hierarchy.md, Phase 5, 5.3 and
// 5.6) is kept as `refused`, not a failure: held (`OVERLAP_HELD`) its row
// offers Allow together, warned (`OVERLAP_WARNING`) Start anyway, which
// starts it again with `anyway`. Allow together grants the permission for
// each pair (`allow`, also offered from the Dispatcher's held mark).
//
// Each of those answers with the work item as it now is (a first link moves
// it to In Progress) and its change requests; the pane shows them at once and
// hands the work item to the page, which reads both again. A newer read from
// the page wins over what the pane last showed.

import {
  CR_TERMINAL_STATUSES,
  type WorkItem,
  type WorkItemChangeRequestsView,
  type WorkItemLinkResponse,
} from '@rogo/api-schemas';
import { errorMessage, listOf } from '@rogo/api-schemas/primitives';
import { useState } from 'react';
import type { LinkOrder } from '@/change-requests/components/ChangeRequestPicker';
import { crNumber, spansRepositories } from '@/change-requests/components/ChangeRequestRef';
import { sendControl } from '@/change-requests/lib/crControlClient';
import { type StartRefusal, startRefusalOf } from '@/dispatch/components/startRefusal';
import { allowTogether } from '@/dispatch/lib/dispatchClient';
import type { BrowserApi } from '@/shared/lib/browserApi';
import {
  fetchWorkItemChangeRequests,
  setWorkItemStatus,
  startLinkedChangeRequest,
  unlinkChangeRequest,
} from '@/work-tracking/lib/workItemsClient';

const NONE: WorkItemChangeRequestsView = {
  changeRequests: [],
  doneWhen: [],
  uncovered: [],
  plan: null,
  readyToClose: false,
};

// What a new link on an Epic comes after to start with: every CR of the
// plan's last wave, or, with no plan, the CRs nothing comes after — as the
// api does when it is not told.
export function linkOrderOf(view: WorkItemChangeRequestsView): LinkOrder {
  const entries = view.changeRequests;
  const multi = spansRepositories(entries.map((entry) => entry.summary));
  const linked = new Set(entries.map((entry) => entry.changeRequestId));
  const lastWave = view.plan?.plan.waves.at(-1)?.changeRequests.filter((id) => linked.has(id));
  const before = new Set(entries.flatMap((entry) => entry.after));
  return {
    choices: entries.map((entry) => ({
      id: entry.changeRequestId,
      label: `${crNumber(entry.summary, multi)} ${entry.summary.title}`,
    })),
    defaultAfter:
      lastWave !== undefined && lastWave.length > 0
        ? lastWave
        : entries.map((entry) => entry.changeRequestId).filter((id) => !before.has(id)),
  };
}

// Its change requests not closed, by number: canceling leaves them running.
export function stillRunningOf(view: WorkItemChangeRequestsView): string[] {
  const multi = spansRepositories(view.changeRequests.map((entry) => entry.summary));
  return view.changeRequests
    .filter((entry) => !CR_TERMINAL_STATUSES.has(entry.summary.status))
    .map((entry) => crNumber(entry.summary, multi));
}

export type PaneChangeRequests = ReturnType<typeof usePaneChangeRequests>;

/** A draft's Start the api refused for overlapping started work. */
export interface RefusedStartOf {
  readonly changeRequestId: string;
  readonly refusal: StartRefusal;
}

/** A piece of started work a draft waits for, by number: what Allow together names. */
export interface WaitsForOf {
  readonly changeRequestId: string;
  readonly displayNumber: string;
}

export function usePaneChangeRequests({
  api,
  current,
  fromPage,
  onChanged,
}: {
  readonly api: BrowserApi;
  // The stored work item; null for a new one.
  readonly current: WorkItem | null;
  // What the page read; null when it could not, absent when it did not.
  readonly fromPage: WorkItemChangeRequestsView | null | undefined;
  // The work item as a link, an unlink or Mark done left it; as it was after
  // a draft started or cancelled.
  readonly onChanged: (item: WorkItem, said: string) => void;
}) {
  const [latest, setLatest] = useState<{
    readonly from: WorkItemChangeRequestsView | null | undefined;
    readonly view: WorkItemChangeRequestsView;
  } | null>(null);
  const [linking, setLinking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [refused, setRefused] = useState<RefusedStartOf | null>(null);

  let view: WorkItemChangeRequestsView | null = fromPage === undefined ? NONE : fromPage;
  if (latest !== null && latest.from === fromPage) view = latest.view;

  const took = (response: WorkItemLinkResponse, said: string): void => {
    setLatest({ from: fromPage, view: response.changeRequests });
    onChanged(response.workItem, said);
  };

  // No try/finally: the React Compiler leaves a component with one unoptimised.
  const unlink = async (changeRequestId: string): Promise<void> => {
    if (current === null) return;
    setBusy(true);
    setFailure(null);
    const outcome = await unlinkChangeRequest(api, current.id, {
      customerId: current.customerId,
      changeRequestId,
    }).then(
      (response) => ({ ok: true as const, response }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    setBusy(false);
    if (outcome.ok) took(outcome.response, 'Unlinked');
    else setFailure(errorMessage(outcome.error, 'The change request was not unlinked.'));
  };

  const markDone = async (): Promise<void> => {
    if (current === null) return;
    setBusy(true);
    setFailure(null);
    const outcome = await setWorkItemStatus(api, current.id, {
      customerId: current.customerId,
      status: 'done',
      cancelReason: null,
      duplicateOfId: null,
      updatedAt: current.updatedAt,
    }).then(
      (item) => ({ ok: true as const, item }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    setBusy(false);
    if (outcome.ok) {
      if (view !== null) setLatest({ from: fromPage, view: { ...view, readyToClose: false } });
      onChanged(outcome.item, 'Marked done');
    } else {
      setFailure(errorMessage(outcome.error, `${current.displayNumber} was not marked done.`));
    }
  };

  // A change request's number as its row says it.
  const nameOf = (changeRequestId: string): string => {
    const entries = view?.changeRequests ?? [];
    const multi = spansRepositories(entries.map((entry) => entry.summary));
    const summary = entries.find((e) => e.changeRequestId === changeRequestId)?.summary;
    return summary === undefined ? 'The change request' : crNumber(summary, multi);
  };

  // Start a draft, or cancel one whose earlier CR ended. Start goes through
  // the chain (stage 4, 7a), Start anyway when the api says one it comes after
  // ended, or when it warned that the draft overlaps started work
  // (`start_anyway`); cancel is the CR workflow's route, which on a draft
  // writes `cancelled` (there is no workflow to ask).
  const act = async (
    changeRequestId: string,
    action: 'start' | 'start_anyway' | 'cancel',
  ): Promise<void> => {
    if (current === null) return;
    const entry = view?.changeRequests.find((e) => e.changeRequestId === changeRequestId);
    const name = nameOf(changeRequestId);
    const starts = action !== 'cancel';
    setBusy(true);
    setFailure(null);
    setRefused(null);
    const done = await (starts
      ? startLinkedChangeRequest(
          api,
          current.customerId,
          changeRequestId,
          action === 'start_anyway' || entry?.readiness.kind === 'ended',
        )
      : sendControl(api.apiUrl, api.accessToken, changeRequestId, 'cancel')
    ).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    if (!done.ok) {
      setBusy(false);
      const refusal = starts ? startRefusalOf(done.error) : null;
      if (refusal !== null) {
        setRefused({ changeRequestId, refusal });
        return;
      }
      setFailure(errorMessage(done.error, `${name} was not ${starts ? 'started' : 'cancelled'}.`));
      return;
    }
    // What it is now. A read that fails leaves the old rows; the page's own
    // read replaces them.
    const next = await fetchWorkItemChangeRequests(api, current.customerId, current.id).then(
      (read) => read,
      () => null,
    );
    setBusy(false);
    if (next !== null) setLatest({ from: fromPage, view: next });
    onChanged(current, `${starts ? 'Started' : 'Cancelled'} ${name}`);
  };

  // Allow together: the draft may run beside each piece of started work it
  // waits for. Its rows are read again (the report with them, for the marks);
  // a Start the Dispatcher refused can be pressed again.
  const allow = async (changeRequestId: string, waitsFor: readonly WaitsForOf[]): Promise<void> => {
    if (current === null || waitsFor.length === 0) return;
    const name = nameOf(changeRequestId);
    setBusy(true);
    setFailure(null);
    const done = await allowTogether(
      api,
      current.customerId,
      waitsFor.map((wait) => ({
        earlierChangeRequestId: wait.changeRequestId,
        laterChangeRequestId: changeRequestId,
      })),
    ).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    if (!done.ok) {
      setBusy(false);
      setFailure(errorMessage(done.error, `${name} was not allowed to run together.`));
      return;
    }
    setRefused(null);
    const next = await fetchWorkItemChangeRequests(api, current.customerId, current.id).then(
      (read) => read,
      () => null,
    );
    setBusy(false);
    if (next !== null) setLatest({ from: fromPage, view: next });
    const beside = listOf(waitsFor.map((wait) => wait.displayNumber));
    onChanged(current, `${name} may run beside ${beside}`);
  };

  // Read its change requests again: what an order change moved (a draft's
  // readiness, stage 4, 7a). A read that fails leaves the rows as they are.
  const reread = async (): Promise<void> => {
    if (current === null) return;
    const next = await fetchWorkItemChangeRequests(api, current.customerId, current.id).then(
      (read) => read,
      () => null,
    );
    if (next !== null) setLatest({ from: fromPage, view: next });
  };

  return {
    view,
    // Its CRs' summaries, in its order: what the delete dialog names.
    summaries: view?.changeRequests.map((entry) => entry.summary) ?? [],
    stillRunning: view === null ? [] : stillRunningOf(view),
    busy,
    failure,
    refused,
    linking,
    openLink: () => {
      setFailure(null);
      setLinking(true);
    },
    closeLink: () => {
      setLinking(false);
    },
    linked: (response: WorkItemLinkResponse) => {
      setLinking(false);
      took(response, 'Linked');
    },
    unlink: (changeRequestId: string) => {
      void unlink(changeRequestId);
    },
    markDone: () => {
      void markDone();
    },
    start: (changeRequestId: string) => {
      void act(changeRequestId, 'start');
    },
    startAnyway: (changeRequestId: string) => {
      void act(changeRequestId, 'start_anyway');
    },
    allow: (changeRequestId: string, waitsFor: readonly WaitsForOf[]) => {
      void allow(changeRequestId, waitsFor);
    },
    cancel: (changeRequestId: string) => {
      void act(changeRequestId, 'cancel');
    },
    reread: () => {
      void reread();
    },
  };
}
