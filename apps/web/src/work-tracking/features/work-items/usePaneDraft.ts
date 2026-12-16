'use client';

// The pane's draft and what it started from
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 2, "Behaviour").
// One object in state: the draft being edited, its base (what was loaded or
// last saved — or, for a new work item, its defaults), and the stored work
// item whose `updatedAt` the next save starts from. "Dirty" is computed from
// the draft and the base during render, never stored.
//
// A newer version of the open work item arrives as a new `item` prop (a row
// changed its status, or the page refreshed after a save). It is taken in
// during render, from the prop last seen — React's "adjusting some state when
// a prop changes", not an effect:
//   - the same version, or an older one: nothing to take
//   - nothing edited: the new version, whole
//   - edited, and only the status moved: the status goes into the draft and
//     the base, and its version is taken, so the next save does not undo it
//   - edited, and more than the status moved: nothing is taken; the next save
//     is refused as STALE and the person chooses (Reload, or Keep mine).

import type { WorkItem, WorkItemKind } from '@rogo/api-schemas';
import { useState } from 'react';

import { draftOf, isDirty, switchKind, type WorkItemDraft } from './draft';
import { onlyStatusDiffers, statusOf } from './paneModel';

interface State {
  readonly draft: WorkItemDraft;
  readonly base: WorkItemDraft;
  // The stored work item as last read or saved; null for a new one.
  readonly current: WorkItem | null;
  // The `item` prop last taken in, to tell a newer one by.
  readonly seen: WorkItem | null;
}

function isOlderOrSame(item: WorkItem, current: WorkItem): boolean {
  return Date.parse(item.updatedAt) <= Date.parse(current.updatedAt);
}

// The state once `item`, a new prop, is taken in.
function takeIn(state: State, item: WorkItem): State {
  const { current } = state;
  if (current === null || isOlderOrSame(item, current)) return { ...state, seen: item };
  if (!isDirty(state.draft, state.base)) {
    const fresh = draftOf(item);
    return { draft: fresh, base: fresh, current: item, seen: item };
  }
  if (!onlyStatusDiffers(current, item)) return { ...state, seen: item };
  const status = statusOf(item);
  return {
    draft: { ...state.draft, ...status },
    base: { ...state.base, ...status },
    current: item,
    seen: item,
  };
}

export interface PaneDraft {
  readonly draft: WorkItemDraft;
  readonly base: WorkItemDraft;
  readonly current: WorkItem | null;
  readonly dirty: boolean;
  readonly patch: (patch: Partial<WorkItemDraft>) => void;
  // A patch read off the draft as it is when it lands: two uploads settling at once both count.
  readonly update: (patchOf: (draft: WorkItemDraft) => Partial<WorkItemDraft>) => void;
  // A new work item's kind; the base follows, so an untouched draft stays clean.
  readonly switchKind: (
    kind: WorkItemKind,
    repositoriesOf: (projectIds: readonly string[]) => ReadonlySet<string>,
  ) => void;
  // Back to the base.
  readonly discard: () => void;
  // Saved as `item` from the draft `sent`: the base becomes it, and so does
  // the draft unless it was edited while the save was in flight.
  readonly saved: (item: WorkItem, sent: WorkItemDraft) => void;
  // Take the current version whole, dropping the draft (STALE: Reload).
  readonly reload: (item: WorkItem) => void;
  // Take the current version as the base, keeping the draft (STALE: Keep mine).
  readonly rebase: (item: WorkItem) => void;
}

export function usePaneDraft(item: WorkItem | null, fresh: () => WorkItemDraft): PaneDraft {
  const [state, setState] = useState<State>(() => {
    const draft = item === null ? fresh() : draftOf(item);
    return { draft, base: draft, current: item, seen: item };
  });

  if (item !== null && item !== state.seen) setState(takeIn(state, item));

  return {
    draft: state.draft,
    base: state.base,
    current: state.current,
    dirty: isDirty(state.draft, state.base),
    patch: (patch) => {
      setState((s) => ({ ...s, draft: { ...s.draft, ...patch } }));
    },
    update: (patchOf) => {
      setState((s) => ({ ...s, draft: { ...s.draft, ...patchOf(s.draft) } }));
    },
    switchKind: (kind, repositoriesOf) => {
      setState((s) => ({
        ...s,
        draft: switchKind(s.draft, kind, repositoriesOf),
        base: switchKind(s.base, kind, repositoriesOf),
      }));
    },
    discard: () => {
      setState((s) => ({ ...s, draft: s.base }));
    },
    saved: (saved, sent) => {
      const stored = draftOf(saved);
      setState((s) => ({
        ...s,
        draft: s.draft === sent ? stored : s.draft,
        base: stored,
        current: saved,
      }));
    },
    reload: (current) => {
      const stored = draftOf(current);
      setState((s) => ({ ...s, draft: stored, base: stored, current }));
    },
    rebase: (current) => {
      setState((s) => ({ ...s, base: draftOf(current), current }));
    },
  };
}
