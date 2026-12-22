import type { EndedPredecessor, WorkItemKind, WorkItemStatus } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ChangeRequestFacts, WorkItemFacts } from '../agent-interface/facts.js';
import type { Names } from '../agent-interface/reads.js';
import type { DoneWhenLine } from '../work-items/done-when.js';

export interface StatusWorkItemRef {
  id: string;
  kind: WorkItemKind;
  number: number;
  displayNumber: string;
  title: string;
  status: WorkItemStatus;
}

export interface EndedBy {
  predecessor: EndedPredecessor;
  title: string;
  workItem: StatusWorkItemRef | null;
}

export interface BlockedEnded {
  workItem: WorkItemFacts;
  changeRequest: ChangeRequestFacts;
  endedBy: EndedBy[];
}

export interface BlockedOnEmptyWorkItem {
  workItem: WorkItemFacts;
  changeRequest: ChangeRequestFacts;
  waitsOn: StatusWorkItemRef[];
}

export interface BlockedFacts {
  ended: BlockedEnded[];
  waitsOnEmptyWorkItem: BlockedOnEmptyWorkItem[];
  names: Names;
}

export interface StaleWorkItem {
  workItem: WorkItemFacts;
  lastMovedAt: string;
  last: ChangeRequestFacts;
  open: ChangeRequestFacts | null;
}

export interface StaleFacts {
  days: number;
  cutoff: string;
  stale: StaleWorkItem[];
  noChangeRequests: WorkItemFacts[];
  moved: { workItemId: string; lastMovedAt: string }[];
}

export interface ReadyWorkItem {
  workItem: WorkItemFacts;
  uncovered: DoneWhenLine[];
}

export interface ReadyFacts {
  ready: ReadyWorkItem[];
}

export interface WorkStatus {
  blocked(
    customerId: string,
    viewer: Viewer,
    workItemIds?: readonly string[],
  ): Promise<BlockedFacts>;
  stale(
    customerId: string,
    days: number,
    viewer: Viewer,
    workItemIds?: readonly string[],
  ): Promise<StaleFacts>;
  readyToClose(
    customerId: string,
    viewer: Viewer,
    workItemIds?: readonly string[],
  ): Promise<ReadyFacts>;
}

let implementation: WorkStatus | undefined;

export function registerWorkStatus(port: WorkStatus): void {
  implementation = port;
}

export function getWorkStatus(): WorkStatus {
  if (!implementation) throw new Error('WorkStatus not wired');
  return implementation;
}

export function resetWorkStatus(): void {
  implementation = undefined;
}
