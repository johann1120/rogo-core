import type { CrStatus } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { isDraft } from '../next-actions/work-next-action.js';
import type {
  BlockedEnded,
  BlockedFacts,
  BlockedOnEmptyWorkItem,
  EndedBy,
  ReadyFacts,
  StaleFacts,
  StaleWorkItem,
  StatusWorkItemRef,
  WorkStatus,
} from '../ports/WorkStatus.port.js';
import { displayNumber } from '../work-items/kinds.js';
import type { WorkItemListSource } from '../work-items/types.js';
import type { ChangeRequestFacts, WorkItemFacts } from './facts.js';
import type { Names } from './reads.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const CLOSED_CR: ReadonlySet<CrStatus> = new Set<CrStatus>(['completed', 'failed', 'cancelled']);

export function statusRefOf(item: StatusWorkItemRef): StatusWorkItemRef {
  return {
    id: item.id,
    kind: item.kind,
    number: item.number,
    displayNumber: item.displayNumber,
    title: item.title,
    status: item.status,
  };
}

export function sourceRefOf(
  item: Pick<WorkItemListSource, 'id' | 'kind' | 'number' | 'title' | 'status'>,
): StatusWorkItemRef {
  return {
    id: item.id,
    kind: item.kind,
    number: item.number,
    displayNumber: displayNumber(item.kind, item.number),
    title: item.title,
    status: item.status,
  };
}

function refsOfReadiness(c: ChangeRequestFacts): readonly { kind: string; id: string }[] {
  if (c.readiness.kind === 'ended') return c.readiness.by;
  if (c.readiness.kind === 'waits') return c.readiness.on;
  return [];
}

export function namesWanted(items: readonly WorkItemFacts[]): { crs: string[]; items: string[] } {
  const crs: string[] = [];
  const workItems: string[] = [];
  for (const item of items) {
    for (const c of item.changeRequests) {
      crs.push(c.id, ...c.after);
      for (const ref of refsOfReadiness(c))
        (ref.kind === 'work_item' ? workItems : crs).push(ref.id);
    }
  }
  return { crs, items: workItems };
}

export function endedByOf(c: ChangeRequestFacts, names: Names): EndedBy[] {
  if (c.readiness.kind !== 'ended') return [];
  return c.readiness.by.map((predecessor) => {
    if (predecessor.kind === 'change_request') {
      const owner = names.workItemOfChangeRequest.get(predecessor.id);
      return {
        predecessor,
        title: names.changeRequests.get(predecessor.id)?.title ?? '',
        workItem: owner === undefined ? null : statusRefOf(owner),
      };
    }
    const source = names.workItems.get(predecessor.id);
    return {
      predecessor,
      title: source?.title ?? '',
      workItem: source === undefined ? null : sourceRefOf(source),
    };
  });
}

export function blockedOf(items: readonly WorkItemFacts[], names: Names): BlockedFacts {
  const ended: BlockedEnded[] = [];
  const waitsOnEmptyWorkItem: BlockedOnEmptyWorkItem[] = [];
  for (const workItem of items) {
    for (const changeRequest of workItem.changeRequests) {
      if (!isDraft(changeRequest)) continue;
      const { readiness } = changeRequest;
      if (readiness.kind === 'ended') {
        ended.push({ workItem, changeRequest, endedBy: endedByOf(changeRequest, names) });
        continue;
      }
      if (readiness.kind !== 'waits') continue;
      const waitsOn = readiness.on.flatMap((p) => {
        const source = p.kind === 'work_item' ? names.workItems.get(p.id) : undefined;
        return source === undefined ? [] : [sourceRefOf(source)];
      });
      if (waitsOn.length > 0) waitsOnEmptyWorkItem.push({ workItem, changeRequest, waitsOn });
    }
  }
  return { ended, waitsOnEmptyWorkItem, names };
}

export function staleOf(items: readonly WorkItemFacts[], days: number, now: Date): StaleFacts {
  const cutoff = now.getTime() - days * DAY_MS;
  const stale: StaleWorkItem[] = [];
  const noChangeRequests: WorkItemFacts[] = [];
  const moved = items.flatMap(({ id, lastMovement }) =>
    lastMovement !== null && Date.parse(lastMovement) >= cutoff
      ? [{ workItemId: id, lastMovedAt: lastMovement }]
      : [],
  );
  for (const workItem of items) {
    if (workItem.status !== 'in_progress') continue;
    if (workItem.changeRequests.length === 0) {
      noChangeRequests.push(workItem);
      continue;
    }
    if (workItem.lastMovement === null || Date.parse(workItem.lastMovement) >= cutoff) continue;
    const [last] = workItem.changeRequests.toSorted(
      (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
    );
    if (last === undefined) continue;
    const open = workItem.changeRequests.find((c) => !CLOSED_CR.has(c.status) && !isDraft(c));
    stale.push({ workItem, lastMovedAt: workItem.lastMovement, last, open: open ?? null });
  }
  return { days, cutoff: new Date(cutoff).toISOString(), stale, noChangeRequests, moved };
}

export function readyOf(items: readonly WorkItemFacts[]): ReadyFacts {
  return {
    ready: items
      .filter((workItem) => workItem.readyToClose)
      .map((workItem) => ({
        workItem,
        uncovered: workItem.uncovered.map((line) => ({ ...line })),
      })),
  };
}

export interface FactsWorkStatusDeps {
  facts: (customerId: string, viewer: Viewer, ids?: readonly string[]) => Promise<WorkItemFacts[]>;
  names: (
    customerId: string,
    changeRequestIds: readonly string[],
    workItemIds: readonly string[],
    viewer: Viewer,
  ) => Promise<Names>;
  now?: () => Date;
}

export class FactsWorkStatus implements WorkStatus {
  constructor(private readonly deps: FactsWorkStatusDeps) {}

  async blocked(
    customerId: string,
    viewer: Viewer,
    workItemIds?: readonly string[],
  ): Promise<BlockedFacts> {
    const items = await this.deps.facts(customerId, viewer, workItemIds);
    const wanted = namesWanted(items);
    return blockedOf(items, await this.deps.names(customerId, wanted.crs, wanted.items, viewer));
  }

  async stale(
    customerId: string,
    days: number,
    viewer: Viewer,
    workItemIds?: readonly string[],
  ): Promise<StaleFacts> {
    const items = await this.deps.facts(customerId, viewer, workItemIds);
    return staleOf(items, days, this.deps.now?.() ?? new Date());
  }

  async readyToClose(
    customerId: string,
    viewer: Viewer,
    workItemIds?: readonly string[],
  ): Promise<ReadyFacts> {
    return readyOf(await this.deps.facts(customerId, viewer, workItemIds));
  }
}
