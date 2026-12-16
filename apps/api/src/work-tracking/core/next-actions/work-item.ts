// A work item as a next-actions subject (_plans/next-actions.md 7.2): its state (`WorkItemFacts`)
// and the pure parts. What it offers follows the reading `itemNext` made — Done once it is ready to
// close, Start for a draft whose turn has come, an intake for one with no change request, the
// order dialog for a draft that waits — the commands sent through the work tracking services,
// the dialogs opened on the work items page. The reader and executors are
// `features/next-actions/work-item-subject.ts`.

import type { ActionConsequence } from '@rogo/api-schemas';

import type { ActionCatalog } from '../../../shared/core/next-actions/ports.js';
import type { WorkItemFacts } from '../agent-interface/facts.js';

export const WORK_ITEM_SUBJECT = 'work_item';
export const WORK_ITEM_KINDS = [
  'mark_done',
  'start_ready_draft',
  'start_intake',
  'order_after',
] as const;

export interface WorkItemState {
  facts: WorkItemFacts;
}

// A work item's id: `<customerId>:<workItemId>`.
export const workItemIdOf = (customerId: string, workItemId: string): string =>
  `${customerId}:${workItemId}`;

export function workItemRefOf(id: string): { customerId: string; workItemId: string } | null {
  const at = id.indexOf(':');
  return at <= 0 ? null : { customerId: id.slice(0, at), workItemId: id.slice(at + 1) };
}

const isDraft = (c: WorkItemFacts['changeRequests'][number]): boolean =>
  c.status === 'draft' && !c.started;

// The draft whose turn has come: the first that is ready.
export function readyDraftOf(facts: WorkItemFacts): string | null {
  return facts.changeRequests.find((c) => isDraft(c) && c.readiness.kind === 'ready')?.id ?? null;
}

export function workItemPolicy({ facts }: WorkItemState): string[] {
  if (facts.status === 'done' || facts.status === 'canceled') return [];
  const kinds: string[] = [];
  if (facts.readyToClose) kinds.push('mark_done');
  if (readyDraftOf(facts) !== null) kinds.push('start_ready_draft');
  if (facts.changeRequests.length === 0 && facts.kind !== 'initiative') kinds.push('start_intake');
  if (facts.changeRequests.some((c) => isDraft(c))) kinds.push('order_after');
  return kinds;
}

const q = encodeURIComponent;

export const WORK_ITEM_CATALOG: ActionCatalog<WorkItemState> = {
  mark_done: {
    mode: 'command',
    label: () => 'Mark done',
    meaning: (s) =>
      s.facts.uncovered.length === 0
        ? 'Marks it Done: every change request completed, every “Done when” line covered.'
        : 'Marks it Done, though a “Done when” line no change request covers.',
    confirm: (s) =>
      s.facts.uncovered.length === 0
        ? null
        : 'A “Done when” line is not covered. Mark it Done anyway?',
  },
  start_ready_draft: {
    mode: 'command',
    label: () => 'Start the draft',
    meaning: (s) => {
      const id = readyDraftOf(s.facts);
      const cr = s.facts.changeRequests.find((c) => c.id === id);
      return `Starts ${cr?.displayNumber ?? 'its draft'}: its turn has come.`;
    },
  },
  start_intake: {
    mode: 'navigate',
    label: () => 'Start intake',
    meaning: () => 'Opens the work item to start an intake that shapes its change request.',
    href: (s) => `/work-items?item=${q(s.facts.displayNumber)}&act=intake`,
  },
  order_after: {
    mode: 'navigate',
    label: () => 'Order after…',
    meaning: () => 'Opens the order dialog: what its draft comes after.',
    href: (s) => `/work-items?item=${q(s.facts.displayNumber)}&act=order`,
  },
};

export const workItemConsequence = (): ActionConsequence => ({
  keeps: 'Keeps the work item and its change requests.',
  drops: null,
});

export function workItemVersionOf({ facts }: WorkItemState): string {
  return [
    facts.id,
    facts.status,
    facts.updatedAt,
    String(facts.readyToClose),
    facts.changeRequests.map((c) => `${c.id}=${c.status}/${c.readiness.kind}`).join(','),
  ].join(':');
}
