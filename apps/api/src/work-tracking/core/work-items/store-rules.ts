// What every work item store keeps the same way, so the fake and Prisma agree
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 1).

import type { Actor } from '../../../shared/core/domain/actor.js';

import type { CreatedBy, WorkItem } from './types.js';

// The most rows a list returns; the page says "Showing 500 of N".
export const WORK_ITEM_LIST_LIMIT = 500;

// A write's new version: now, or a millisecond past the last one, so two
// writes in the same millisecond still get different versions and the second
// of two writers starting from the same one is refused.
export function nextVersion(previous: Date): Date {
  return new Date(Math.max(Date.now(), previous.getTime() + 1));
}

// A status write that reopens the work item: from Done or Canceled back to To Do or In Progress.
// Its version is when it reopened (`reopenedAt`); the Prisma store's trigger `items_reopened_at`
// sets the column by the same rule.
export function reopenedAtOf(
  previous: Pick<WorkItem, 'status' | 'reopenedAt'>,
  next: Pick<WorkItem, 'status' | 'updatedAt'>,
): Date | undefined {
  const closed = previous.status === 'done' || previous.status === 'canceled';
  const open = next.status === 'todo' || next.status === 'in_progress';
  return closed && open ? next.updatedAt : previous.reopenedAt;
}

export function completedAtOf(
  previous: { status: WorkItem['status']; completedAt: Date | null } | null,
  next: Pick<WorkItem, 'status' | 'updatedAt'>,
): Date | null {
  if (next.status !== 'done' && next.status !== 'canceled') return null;
  const closed = previous?.status === 'done' || previous?.status === 'canceled';
  return closed && previous.completedAt !== null ? previous.completedAt : next.updatedAt;
}

// Who created a work item, from the actor that asked (stage 4, 11). No actor is a person with
// no identity.
export function createdByOf(by: Actor | null): CreatedBy {
  if (by === null) return { kind: 'person', sub: null };
  return by.kind === 'person'
    ? { kind: 'person', sub: by.sub }
    : { kind: 'system', systemId: by.systemId };
}
