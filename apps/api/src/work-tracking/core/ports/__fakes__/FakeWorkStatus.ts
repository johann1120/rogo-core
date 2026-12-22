import { randomUUID } from 'node:crypto';
import type { CrStatus, EndedPredecessor, PredecessorRef, WorkItemStatus } from '@rogo/api-schemas';
import type { ChangeRequestSummary } from '../../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import type { Viewer } from '../../../../shared/core/domain/access-scope.js';
import type { ChangeRequestFacts, WorkItemFacts } from '../../agent-interface/facts.js';
import type { Names } from '../../agent-interface/reads.js';
import { blockedOf, namesWanted, readyOf, staleOf } from '../../agent-interface/work-status.js';
import type { DoneWhenLine } from '../../work-items/done-when.js';
import type { WorkItemListSource } from '../../work-items/types.js';
import type { LinkedWorkItem } from '../WorkItemChangeRequests.port.js';
import type { BlockedFacts, ReadyFacts, StaleFacts, WorkStatus } from '../WorkStatus.port.js';

interface FakeItem {
  id: string;
  customerId: string;
  number: number;
  title: string;
  status: WorkItemStatus;
  doneWhen: DoneWhenLine[];
  after: string[];
  updatedAt: string;
}

interface FakeChangeRequest {
  id: string;
  number: number;
  workItemId: string;
  title: string;
  status: CrStatus;
  updatedAt: string;
  covers: string[];
  after: string[];
}

const TERMINAL: ReadonlySet<CrStatus> = new Set<CrStatus>(['completed', 'failed', 'cancelled']);
const ENDED: ReadonlySet<CrStatus> = new Set<CrStatus>(['failed', 'cancelled']);

export class FakeWorkStatus implements WorkStatus {
  private readonly items = new Map<string, FakeItem>();
  private readonly changeRequests = new Map<string, FakeChangeRequest>();
  private numbers = 0;

  constructor(private readonly now: () => Date = () => new Date()) {}

  addItem(
    customerId: string,
    input: { title: string; status?: WorkItemStatus; doneWhen?: string[] },
  ): string {
    this.numbers += 1;
    const id = randomUUID();
    this.items.set(id, {
      id,
      customerId,
      number: this.numbers,
      title: input.title,
      status: input.status ?? 'todo',
      doneWhen: (input.doneWhen ?? []).map((text, index) => ({
        id: `DW${String(index + 1)}`,
        text,
      })),
      after: [],
      updatedAt: this.now().toISOString(),
    });
    return id;
  }

  addChangeRequest(
    workItemId: string,
    input: { title: string; status?: CrStatus; movedAt?: Date; covers?: string[] },
  ): string {
    this.numbers += 1;
    const id = randomUUID();
    this.changeRequests.set(id, {
      id,
      number: this.numbers,
      workItemId,
      title: input.title,
      status: input.status ?? 'draft',
      updatedAt: (input.movedAt ?? this.now()).toISOString(),
      covers: input.covers ?? [],
      after: [],
    });
    return id;
  }

  changeRequestAfter(changeRequestId: string, afterId: string): void {
    this.changeRequests.get(changeRequestId)?.after.push(afterId);
  }

  itemAfter(workItemId: string, afterId: string): void {
    this.items.get(workItemId)?.after.push(afterId);
  }

  blocked(
    customerId: string,
    _viewer: Viewer,
    workItemIds?: readonly string[],
  ): Promise<BlockedFacts> {
    const items = this.factsOf(customerId, workItemIds);
    return Promise.resolve(blockedOf(items, this.namesOf(customerId, items)));
  }

  stale(
    customerId: string,
    days: number,
    _viewer: Viewer,
    workItemIds?: readonly string[],
  ): Promise<StaleFacts> {
    return Promise.resolve(staleOf(this.factsOf(customerId, workItemIds), days, this.now()));
  }

  readyToClose(
    customerId: string,
    _viewer: Viewer,
    workItemIds?: readonly string[],
  ): Promise<ReadyFacts> {
    return Promise.resolve(readyOf(this.factsOf(customerId, workItemIds)));
  }

  private factsOf(customerId: string, ids?: readonly string[]): WorkItemFacts[] {
    return [...this.items.values()]
      .filter(
        (item) => item.customerId === customerId && (ids === undefined || ids.includes(item.id)),
      )
      .map((item) => this.workItemFacts(item));
  }

  private crsOf(workItemId: string): FakeChangeRequest[] {
    return [...this.changeRequests.values()].filter((c) => c.workItemId === workItemId);
  }

  private workItemFacts(item: FakeItem): WorkItemFacts {
    const crs = this.crsOf(item.id);
    const changeRequests = crs.map((c, index) => this.changeRequestFacts(c, item, index + 1));
    const covered = new Set(crs.filter((c) => !ENDED.has(c.status)).flatMap((c) => c.covers));
    const open = item.status === 'todo' || item.status === 'in_progress';
    const moved = crs.map((c) => c.updatedAt).toSorted((a, b) => b.localeCompare(a));
    return {
      id: item.id,
      customerId: item.customerId,
      kind: 'request',
      number: item.number,
      displayNumber: `R-${String(item.number)}`,
      title: item.title,
      status: item.status,
      cancelReason: null,
      updatedAt: item.updatedAt,
      reopenedAt: null,
      changeRequests,
      danglingChangeRequestIds: [],
      doneWhen: item.doneWhen,
      uncovered: crs.length === 0 ? [] : item.doneWhen.filter((line) => !covered.has(line.text)),
      readyToClose:
        open &&
        crs.length > 0 &&
        crs.every((c) => TERMINAL.has(c.status)) &&
        crs.some((c) => c.status === 'completed'),
      planVersion: null,
      lastMovement: moved[0] ?? null,
    };
  }

  private changeRequestFacts(
    c: FakeChangeRequest,
    item: FakeItem,
    position: number,
  ): ChangeRequestFacts {
    return {
      id: c.id,
      displayNumber: `CR-${String(c.number)}`,
      title: c.title,
      repositoryId: 'repository-1',
      repositoryName: 'repository',
      status: c.status,
      state: null,
      dispatcherPause: null,
      started: c.status !== 'draft',
      updatedAt: c.updatedAt,
      completedAt: c.status === 'completed' ? c.updatedAt : null,
      prUrl: null,
      position,
      wave: null,
      covers: c.covers.map((text, index) => ({ id: `DW${String(index + 1)}`, text })),
      after: [...c.after],
      readiness: this.readinessOf(c, item),
      predecessors: [...c.after],
      planVersion: null,
      planMoved: [],
    };
  }

  private readinessOf(c: FakeChangeRequest, item: FakeItem): ChangeRequestFacts['readiness'] {
    const before = [
      ...c.after.flatMap((id) => this.changeRequests.get(id) ?? []),
      ...item.after.flatMap((id) => this.crsOf(id)),
    ];
    const ended: EndedPredecessor[] = before
      .filter((p) => p.status === 'failed' || p.status === 'cancelled')
      .map((p) => ({
        kind: 'change_request',
        id: p.id,
        displayNumber: `CR-${String(p.number)}`,
        status: p.status as 'failed' | 'cancelled',
        endedAt: p.updatedAt,
      }));
    if (ended.length > 0) return { kind: 'ended', by: ended };
    const on: PredecessorRef[] = [
      ...before
        .filter((p) => p.status !== 'completed')
        .map(
          (p): PredecessorRef => ({
            kind: 'change_request',
            id: p.id,
            displayNumber: `CR-${String(p.number)}`,
            status: p.status,
          }),
        ),
      ...item.after.flatMap((id): PredecessorRef[] => {
        const source = this.items.get(id);
        if (source === undefined || this.crsOf(id).length > 0 || source.status === 'done')
          return [];
        return [
          {
            kind: 'work_item',
            id,
            displayNumber: `R-${String(source.number)}`,
            status: source.status,
          },
        ];
      }),
    ];
    if (on.length > 0) return { kind: 'waits', on };
    return { kind: 'ready', since: c.updatedAt };
  }

  private namesOf(customerId: string, items: readonly WorkItemFacts[]): Names {
    const wanted = namesWanted(items);
    const changeRequests = new Map<string, ChangeRequestSummary>();
    const workItemOfChangeRequest = new Map<string, LinkedWorkItem>();
    for (const id of wanted.crs) {
      const c = this.changeRequests.get(id);
      const owner = c === undefined ? undefined : this.items.get(c.workItemId);
      if (c === undefined || owner === undefined) continue;
      changeRequests.set(id, {
        id,
        number: c.number,
        displayNumber: `CR-${String(c.number)}`,
        title: c.title,
        status: c.status,
      } as ChangeRequestSummary);
      workItemOfChangeRequest.set(id, {
        id: owner.id,
        customerId: owner.customerId,
        kind: 'request',
        number: owner.number,
        displayNumber: `R-${String(owner.number)}`,
        title: owner.title,
        status: owner.status,
      });
    }
    const workItems = new Map<string, WorkItemListSource>();
    for (const id of wanted.items) {
      const source = this.items.get(id);
      if (source?.customerId !== customerId) continue;
      workItems.set(id, {
        id,
        kind: 'request',
        number: source.number,
        title: source.title,
        status: source.status,
      } as WorkItemListSource);
    }
    return { changeRequests, workItemOfChangeRequest, workItems };
  }
}
