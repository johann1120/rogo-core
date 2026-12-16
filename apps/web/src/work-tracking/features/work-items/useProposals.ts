'use client';

// The Work items page's proposals workspace (_plans/cr-retro/bots-work-items-messaging-routines.md,
// 1.8; CR-9): everything the header's count and the proposals dialog know, for one customer visit.
//
// - Reads: the customer's open proposals — pending, and accepted with no work item yet — read from
//   the browser, so the server page reads what it read before; the declined ones once asked for;
//   and the selected proposal by its id, only when no list read holds it. Only that id's own 404
//   says it is missing; any other failure keeps what was there and offers a retry.
// - The dialog: open or closed, the selected proposal, whether the declined ones are shown, and on
//   a narrow screen whether the list is shown instead of the detail. A proposal link
//   (`?proposal=<id>`, the `arrival`) opens it on that proposal; the link taken away by anyone but
//   this page closes it.
// - Writes, by id: Accept, File it, Decline and Reconsider. A proposal is busy from the click until
//   its reply, so a second click sends nothing. The proposal a write returns is laid over the list
//   copies until a later read returns a newer one, and every read begun before the write is
//   dropped. The outcome lands on that proposal's own entry — its form, its error, the work item
//   it filed — which selecting another one, the list and closing keep; Cancel, a write that went
//   through and the end of the visit reset it.
// - The visit: a switch to another customer, or leaving the page, ends it. Every reply carries the
//   visit it was asked in and is dropped when that visit is over. Nothing is retried on its own,
//   and no request has a deadline (`browserFetch`).

import type { WorkItemProposalFiled, WorkItemProposalWire } from '@rogo/api-schemas';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { BrowserApiError, useBrowserApi } from '@/shared/lib/browserApi';
import {
  acceptProposal,
  declineProposal,
  fetchProposal,
  fetchProposals,
  fileProposal,
  reconsiderProposal,
} from '@/work-tracking/lib/workItemsClient';

import { refusalOf } from './proposalFields';

type Wire = WorkItemProposalWire;

export type EntryMode = 'idle' | 'accepting' | 'declining';

// What a person is doing with one proposal.
export interface ProposalEntry {
  readonly mode: EntryMode;
  // The project picked to file it in; '' until one is.
  readonly projectId: string;
  // The decline's note.
  readonly note: string;
  readonly busy: boolean;
  readonly error: string | null;
  readonly projectProblem: string | null;
  // The work item a write here filed it as.
  readonly filed: string | null;
}

export type EntryEdit = Partial<
  Pick<ProposalEntry, 'mode' | 'projectId' | 'note' | 'projectProblem'>
>;

export const IDLE_ENTRY: ProposalEntry = {
  mode: 'idle',
  projectId: '',
  note: '',
  busy: false,
  error: null,
  projectProblem: null,
  filed: null,
};

export interface SelectedProposal {
  readonly id: string;
  readonly state: 'loading' | 'shown' | 'missing' | 'failed';
  readonly proposal: Wire | null;
}

export type ProposalsResource = 'open' | 'declined' | 'selected';

export interface Proposals {
  // Open proposals: pending, and accepted with no work item.
  readonly count: number;
  // The open ones newest first, the declined ones when shown, then the selected one when no list
  // holds it.
  readonly rows: readonly Wire[];
  // The open list is not read yet.
  readonly loading: boolean;
  // Declined ones are shown and there are none.
  readonly noneDeclined: boolean;
  readonly failed: {
    readonly open: boolean;
    readonly declined: boolean;
    readonly selected: boolean;
  };
  readonly retry: (resource: ProposalsResource) => void;
  readonly dialogOpen: boolean;
  readonly open: () => void;
  readonly close: () => void;
  readonly selectedId: string | null;
  readonly selected: SelectedProposal | null;
  // `keepList`: a narrow screen showing the list stays on it (the list's arrow keys).
  readonly select: (id: string, options?: { keepList?: boolean }) => void;
  readonly listShown: boolean;
  readonly showList: () => void;
  readonly declinedShown: boolean;
  readonly showDeclined: (show: boolean) => void;
  readonly entry: (id: string) => ProposalEntry;
  readonly editEntry: (id: string, edit: EntryEdit) => void;
  // Cancel: the form and its errors go, unless a write is in flight.
  readonly cancelEntry: (id: string) => void;
  // Null when it was refused, failed, or answered after the visit ended.
  readonly accept: (id: string, projectId?: string) => Promise<WorkItemProposalFiled | null>;
  readonly fileIt: (id: string) => Promise<WorkItemProposalFiled | null>;
  readonly decline: (id: string) => Promise<void>;
  readonly reconsider: (id: string) => Promise<void>;
  readonly visit: number;
  readonly isCurrent: (visit: number) => boolean;
  // The dialog is open on this proposal, now.
  readonly isShowing: (id: string) => boolean;
  // Called just before the page takes `?proposal` away itself, so that does not close the dialog.
  readonly releaseArrival: () => void;
}

interface ListRead {
  readonly data: readonly Wire[] | null;
  readonly failed: boolean;
}

interface PinnedRead {
  readonly id: string;
  readonly proposal: Wire | null;
  readonly missing: boolean;
  readonly failed: boolean;
}

interface State {
  readonly customerId: string;
  readonly visit: number;
  readonly dialogOpen: boolean;
  readonly selectedId: string | null;
  // The selection a close left, brought back by the next open while it is still listed.
  readonly lastSelected: string | null;
  readonly declinedShown: boolean;
  readonly listShown: boolean;
  readonly open: ListRead;
  readonly declined: ListRead;
  readonly pinned: PinnedRead | null;
  readonly overlay: ReadonlyMap<string, Wire>;
  readonly entries: ReadonlyMap<string, ProposalEntry>;
  // Bumped by every write: the reads in flight are dropped, and everything is read again.
  readonly writes: number;
  readonly reloads: Readonly<Record<ProposalsResource, number>>;
  // The proposal link last seen, and whether this page is taking it away itself.
  readonly arrival: string | null;
  readonly released: boolean;
}

const UNREAD: ListRead = { data: null, failed: false };

function fresh(customerId: string, visit: number, arrival: string | null): State {
  return {
    customerId,
    visit,
    // A proposal link opens the dialog on its proposal, whatever the count.
    dialogOpen: arrival !== null,
    selectedId: arrival,
    lastSelected: null,
    declinedShown: false,
    listShown: false,
    open: UNREAD,
    declined: UNREAD,
    pinned: null,
    overlay: new Map(),
    entries: new Map(),
    writes: 0,
    reloads: { open: 0, declined: 0, selected: 0 },
    arrival,
    released: false,
  };
}

// A change for one visit; a later visit's state is left alone.
function forVisit(visit: number, change: (state: State) => State): (state: State) => State {
  return (state) => (state.visit === visit ? change(state) : state);
}

// A read's reply, kept only when no write was made after it was asked.
function readReply(
  visit: number,
  writes: number,
  change: (state: State) => State,
): (state: State) => State {
  return forVisit(visit, (state) => (state.writes === writes ? change(state) : state));
}

function withEntry(
  state: State,
  id: string,
  change: (entry: ProposalEntry) => ProposalEntry,
): State {
  const entries = new Map(state.entries);
  entries.set(id, change(state.entries.get(id) ?? IDLE_ENTRY));
  return { ...state, entries };
}

function newer(a: Wire | null | undefined, b: Wire | null | undefined): Wire | null {
  if (a === null || a === undefined) return b ?? null;
  if (b === null || b === undefined) return a;
  return a.updatedAt >= b.updatedAt ? a : b;
}

// A list's copies, each replaced by what a write returned unless the read is newer.
function overlaid(list: readonly Wire[], overlay: ReadonlyMap<string, Wire>): Wire[] {
  return list.map((proposal) => newer(overlay.get(proposal.id), proposal) ?? proposal);
}

function isOpen(proposal: Wire): boolean {
  return (
    proposal.status === 'pending' ||
    (proposal.status === 'accepted' && proposal.workItemRef === null && proposal.idea === undefined)
  );
}

interface View {
  readonly openRows: readonly Wire[];
  readonly rows: readonly Wire[];
}

function viewOf(state: State): View {
  const openRows = overlaid(state.open.data ?? [], state.overlay);
  const declinedRows = state.declinedShown
    ? overlaid(state.declined.data ?? [], state.overlay)
    : [];
  const listed: Wire[] = [];
  for (const proposal of [...openRows, ...declinedRows]) {
    if (!listed.some((p) => p.id === proposal.id)) listed.push(proposal);
  }
  const id = state.selectedId;
  if (id !== null && !listed.some((p) => p.id === id)) {
    const read = state.pinned?.id === id ? state.pinned.proposal : null;
    const pinned = newer(state.overlay.get(id), read);
    if (pinned !== null) listed.push(pinned);
  }
  // A declined proposal shows while declined ones are shown, or while it is the selection (just
  // declined here, or a link's).
  const rows = state.declinedShown
    ? listed
    : listed.filter((p) => p.status !== 'declined' || p.id === id);
  return { openRows, rows };
}

function listedIn(state: State, id: string): boolean {
  return (
    (state.open.data ?? []).some((p) => p.id === id) ||
    (state.declinedShown && (state.declined.data ?? []).some((p) => p.id === id))
  );
}

function closed(state: State): State {
  return {
    ...state,
    dialogOpen: false,
    lastSelected: state.selectedId ?? state.lastSelected,
    selectedId: null,
    listShown: false,
  };
}

// The proposal link changed (a link followed, Back, Forward): the dialog opens on its proposal.
// The link taken away closes it, unless this page took it away itself.
function arrived(state: State, arrival: string | null): State {
  if (arrival !== null) {
    return {
      ...state,
      arrival,
      released: false,
      dialogOpen: true,
      selectedId: arrival,
      listShown: false,
    };
  }
  if (state.released) return { ...state, arrival, released: false };
  return closed({ ...state, arrival });
}

// An accept or File it: the work item it filed, or why it was not.
function filedOutcome(result: WorkItemProposalFiled): {
  proposal: Wire;
  filed: string | null;
  error: string | null;
} {
  const missing =
    result.proposal.captureAsIdea === true
      ? 'the idea was not captured'
      : 'the work item was not filed';
  return {
    proposal: result.proposal,
    filed: result.workItem?.displayNumber ?? null,
    error:
      result.workItem === null && result.idea === undefined
        ? `Accepted, but ${missing}: ${result.filingError ?? 'the filing failed'}. File it to try again.`
        : null,
  };
}

// A decline or Reconsider: the proposal it returned.
function decidedOutcome(proposal: Wire): { proposal: Wire; filed: null; error: null } {
  return { proposal, filed: null, error: null };
}

export function useProposals(customerId: string, arrival: string | null): Proposals {
  const api = useBrowserApi();
  const [stored, setState] = useState<State>(() => fresh(customerId, 1, arrival));
  // Another customer: a new visit, with nothing of the last one. Another proposal link: the
  // dialog follows it.
  let state = stored;
  if (stored.customerId !== customerId) {
    state = fresh(customerId, stored.visit + 1, arrival);
    setState(state);
  } else if (stored.arrival !== arrival) {
    state = arrived(stored, arrival);
    setState(state);
  }

  // What the latest commit holds, for replies and the page's guarded handoff.
  const latest = useRef(state);
  const alive = useRef(false);
  // The proposals with a write in flight, by `<visit>:<id>`: claimed before the request goes.
  const busy = useRef(new Set<string>());

  useLayoutEffect(() => {
    latest.current = state;
  });

  useEffect(() => {
    alive.current = true;
    const inFlight = busy.current;
    return () => {
      alive.current = false;
      inFlight.clear();
    };
  }, []);

  const { visit, writes, reloads, declinedShown, selectedId } = state;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `writes` and the reload count are the triggers — a write or a retry reads it again
  useEffect(() => {
    let live = true;
    fetchProposals(api, customerId).then(
      (data) => {
        if (!live) return;
        setState(
          readReply(visit, writes, (s) =>
            Array.isArray(data)
              ? { ...s, open: { data, failed: false } }
              : { ...s, open: { ...s.open, failed: true } },
          ),
        );
      },
      () => {
        if (live)
          setState(readReply(visit, writes, (s) => ({ ...s, open: { ...s.open, failed: true } })));
      },
    );
    return () => {
      live = false;
    };
  }, [api, customerId, visit, writes, reloads.open]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `writes` and the reload count are the triggers — a write or a retry reads it again
  useEffect(() => {
    if (!declinedShown) return;
    let live = true;
    fetchProposals(api, customerId, 'declined').then(
      (data) => {
        if (!live) return;
        setState(
          readReply(visit, writes, (s) =>
            Array.isArray(data)
              ? { ...s, declined: { data, failed: false } }
              : { ...s, declined: { ...s.declined, failed: true } },
          ),
        );
      },
      () => {
        if (live) {
          setState(
            readReply(visit, writes, (s) => ({ ...s, declined: { ...s.declined, failed: true } })),
          );
        }
      },
    );
    return () => {
      live = false;
    };
  }, [api, customerId, visit, writes, declinedShown, reloads.declined]);

  // The selection, read by its id once the open list is read (or failed) without it.
  const wanted =
    selectedId !== null &&
    (state.open.data !== null || state.open.failed) &&
    !listedIn(state, selectedId)
      ? selectedId
      : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `writes` and the reload count are the triggers — a write or a retry reads it again
  useEffect(() => {
    if (wanted === null) return;
    let live = true;
    fetchProposal(api, customerId, wanted).then(
      (proposal) => {
        if (!live) return;
        setState(
          readReply(visit, writes, (s) => ({
            ...s,
            pinned: { id: wanted, proposal, missing: false, failed: false },
          })),
        );
      },
      (error: unknown) => {
        if (!live) return;
        const missing = error instanceof BrowserApiError && error.status === 404;
        setState(
          readReply(visit, writes, (s) => ({
            ...s,
            pinned: {
              id: wanted,
              proposal: missing || s.pinned?.id !== wanted ? null : s.pinned.proposal,
              missing,
              failed: !missing,
            },
          })),
        );
      },
    );
    return () => {
      live = false;
    };
  }, [api, customerId, visit, writes, wanted, reloads.selected]);

  const { openRows, rows } = viewOf(state);

  const selected = ((): SelectedProposal | null => {
    if (selectedId === null) return null;
    const row = rows.find((p) => p.id === selectedId);
    if (row !== undefined) return { id: selectedId, state: 'shown', proposal: row };
    const pinned = state.pinned?.id === selectedId ? state.pinned : null;
    if (pinned?.missing === true) return { id: selectedId, state: 'missing', proposal: null };
    if (pinned?.failed === true) return { id: selectedId, state: 'failed', proposal: null };
    return { id: selectedId, state: 'loading', proposal: null };
  })();

  const isCurrent = (asked: number): boolean => alive.current && latest.current.visit === asked;

  // One write for one proposal: claimed at once, its outcome on its own entry.
  const run = async <T>(
    id: string,
    send: () => Promise<T>,
    settle: (result: T) => { proposal: Wire; filed: string | null; error: string | null },
  ): Promise<T | null> => {
    const asked = latest.current.visit;
    const key = `${String(asked)}:${id}`;
    if (busy.current.has(key)) return null;
    busy.current.add(key);
    setState(
      forVisit(asked, (s) =>
        withEntry(s, id, (e) => ({ ...e, busy: true, error: null, projectProblem: null })),
      ),
    );
    try {
      const result = await send();
      if (!isCurrent(asked)) return null;
      const outcome = settle(result);
      setState(
        forVisit(asked, (s) => ({
          ...withEntry(s, id, (e) => ({
            ...IDLE_ENTRY,
            filed: outcome.filed ?? e.filed,
            error: outcome.error,
          })),
          overlay: new Map(s.overlay).set(id, outcome.proposal),
          writes: s.writes + 1,
        })),
      );
      return result;
    } catch (error) {
      if (!isCurrent(asked)) return null;
      const refused = refusalOf(error);
      setState(
        forVisit(asked, (s) => ({
          ...withEntry(s, id, (e) => ({
            ...e,
            busy: false,
            error: refused.message,
            projectProblem: refused.project,
            mode: refused.project === null ? e.mode : 'accepting',
          })),
          writes: s.writes + 1,
        })),
      );
      return null;
    } finally {
      busy.current.delete(key);
    }
  };

  const entry = (id: string): ProposalEntry => state.entries.get(id) ?? IDLE_ENTRY;

  return {
    count: openRows.filter((p) => isOpen(p)).length,
    rows,
    loading: state.open.data === null && !state.open.failed,
    noneDeclined: declinedShown && state.declined.data?.length === 0,
    failed: {
      open: state.open.failed,
      declined: declinedShown && state.declined.failed,
      selected: selectedId !== null && state.pinned?.id === selectedId && state.pinned.failed,
    },
    retry: (resource) => {
      setState(
        forVisit(visit, (s) => ({
          ...s,
          // eslint-disable-next-line security/detect-object-injection -- a closed union
          reloads: { ...s.reloads, [resource]: s.reloads[resource] + 1 },
        })),
      );
    },
    dialogOpen: state.dialogOpen,
    open: () => {
      setState(
        forVisit(visit, (s) => {
          const kept =
            s.lastSelected !== null && listedIn(s, s.lastSelected) ? s.lastSelected : null;
          const first = viewOf({ ...s, selectedId: null }).rows[0]?.id ?? null;
          return { ...s, dialogOpen: true, listShown: false, selectedId: kept ?? first };
        }),
      );
    },
    close: () => {
      setState(forVisit(visit, closed));
    },
    selectedId,
    selected,
    select: (id, options) => {
      setState(
        forVisit(visit, (s) => ({
          ...s,
          selectedId: id,
          listShown: options?.keepList === true ? s.listShown : false,
        })),
      );
    },
    listShown: state.listShown,
    showList: () => {
      setState(forVisit(visit, (s) => ({ ...s, listShown: true })));
    },
    declinedShown,
    showDeclined: (show) => {
      setState(
        forVisit(visit, (s) => {
          if (show) return { ...s, declinedShown: true };
          const hidden = { ...s, declinedShown: false };
          const current = viewOf(s).rows.find((p) => p.id === s.selectedId);
          if (current?.status !== 'declined') return hidden;
          const remaining = viewOf({ ...hidden, selectedId: null }).rows;
          return { ...hidden, selectedId: remaining[0]?.id ?? null };
        }),
      );
    },
    entry,
    editEntry: (id, edit) => {
      setState(forVisit(visit, (s) => withEntry(s, id, (e) => ({ ...e, ...edit }))));
    },
    cancelEntry: (id) => {
      setState(
        forVisit(visit, (s) =>
          withEntry(s, id, (e) => (e.busy ? e : { ...IDLE_ENTRY, filed: e.filed })),
        ),
      );
    },
    accept: (id, projectId) =>
      run(id, () => acceptProposal(api, customerId, id, projectId), filedOutcome),
    fileIt: (id) => run(id, () => fileProposal(api, customerId, id), filedOutcome),
    decline: async (id) => {
      const note = entry(id).note;
      await run(id, () => declineProposal(api, customerId, id, note), decidedOutcome);
    },
    reconsider: async (id) => {
      await run(id, () => reconsiderProposal(api, customerId, id), decidedOutcome);
    },
    visit,
    isCurrent,
    isShowing: (id) =>
      alive.current && latest.current.dialogOpen && latest.current.selectedId === id,
    releaseArrival: () => {
      setState(forVisit(visit, (s) => ({ ...s, released: true })));
    },
  };
}
