// The Dashboard's one read for one customer, composed
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6c). Pure: the
// service reads the published ports and hands their answers here.
//
// Every state is PipelineView's, unchanged, with one exception that is not
// PipelineView's to make: a draft's turn, which is work items' (decision 2).
// A draft whose readiness is `ready` is yours, `ended` is stuck, `waits` stays
// queued; a draft with no work item comes after nothing and is ready.

import {
  type Attention,
  deliveryGroupOf,
  type InFlightChangeRequest,
  type InFlightChangeRequestItem,
  type InFlightCount,
  type InFlightDone,
  type InFlightIntakeItem,
  type InFlightLiveView,
  type InFlightView,
  type InFlightWorkItemHeader,
  type SystemStatusReport,
  type UnreadableChangeRequest,
} from '@rogo/api-schemas';

import type { IntakeInFlight } from '../../../change-requests/core/ports/IntakesInFlight.port.js';
import { outageOf } from '../../../platform/core/health/outage.js';
import type {
  ChangeRequestLinkInFlight,
  Readiness,
} from '../../../work-tracking/core/ports/WorkItemsInFlight.port.js';

export interface ViewRepository {
  id: string;
  name: string;
  projectId: string;
  hasCodeMap: boolean;
}

export interface ViewInput {
  customerId: string;
  // The product the view is narrowed to; null: the whole customer.
  productId: string | null;
  now: Date;
  done: InFlightDone | null;
  repositories: ViewRepository[];
  projects: { id: string; name: string }[];
  changeRequests: InFlightChangeRequest[];
  // In scope but without a state projection: shown as errors.
  unreadable: UnreadableChangeRequest[];
  intakes: IntakeInFlight[];
  links: Map<string, ChangeRequestLinkInFlight>;
  ownerHolds?: ReadonlyMap<string, { heldAt: string }>;
  headers: InFlightWorkItemHeader[];
  status: SystemStatusReport;
  // When this api first saw each failing check.
  failingSince: ReadonlyMap<string, Date>;
  typical: Record<string, number>;
  thresholds: InFlightView['thresholds'];
}

// A draft raised by its readiness. Every other change request is as
// PipelineView placed it.
export function raiseDraft(
  cr: InFlightChangeRequest,
  link?: ChangeRequestLinkInFlight,
  heldAt?: string,
): InFlightChangeRequest & Pick<InFlightChangeRequestItem, 'waitsOn'> {
  if (cr.state !== 'queued') return { ...cr, waitsOn: [] };
  const readiness: Readiness = link?.readiness ?? { kind: 'ready', since: cr.enteredAt };
  switch (readiness.kind) {
    case 'ready': {
      if (heldAt !== undefined) {
        const held: Attention = { kind: 'owner_hold', heldAt };
        return { ...cr, attention: held, since: heldAt, waitsOn: [] };
      }
      const attention: Attention = { kind: 'draft_ready' };
      return { ...cr, state: 'yours', attention, since: readiness.since, waitsOn: [] };
    }
    case 'ended': {
      const ended = readiness.by.map((by) => ({ ...by }));
      const since = readiness.by
        .map((by) => by.endedAt)
        .toSorted((a, b) => a.localeCompare(b))
        .at(-1);
      const attention: Attention = { kind: 'after_ended', ended };
      return { ...cr, state: 'stuck', attention, since: since ?? cr.since, waitsOn: [] };
    }
    case 'waits': {
      return {
        ...cr,
        waitsOn: readiness.on.map((on) => ({ ...on })),
      };
    }
  }
}

function intakeItem(intake: IntakeInFlight): InFlightIntakeItem {
  return {
    type: 'intake',
    id: intake.intakeId,
    workItemId: intake.workItemId,
    number: intake.number,
    station: 'intake',
    state: intake.state,
    status: intake.status,
    since: intake.since,
    enteredAt: intake.createdAt,
    questionsWaiting: intake.questionsWaiting,
    proposes: intake.proposes,
    href: intake.href,
  };
}

export function composeView(input: ViewInput): InFlightLiveView {
  const changeRequests: InFlightChangeRequestItem[] = input.changeRequests.map((cr) => {
    const link = input.links.get(cr.id);
    return {
      ...raiseDraft(
        cr,
        link,
        link === undefined ? undefined : input.ownerHolds?.get(link.workItemId)?.heldAt,
      ),
      type: 'change_request',
      workItemId: link?.workItemId ?? null,
      position: link?.position ?? null,
      after: link?.after ?? [],
    };
  });
  const workItems: InFlightView['workItems'] = {};
  for (const header of input.headers) workItems[header.id] = header;
  const repositories: InFlightView['repositories'] = {};
  for (const repo of input.repositories) repositories[repo.id] = repo;
  const projects: InFlightView['projects'] = {};
  for (const project of input.projects) projects[project.id] = project;
  return {
    customerId: input.customerId,
    ...(input.productId !== null && { productId: input.productId }),
    generatedAt: input.now.toISOString(),
    done: input.done,
    outage: outageOf(input.status, input.failingSince, input.now),
    unreadable: input.unreadable,
    items: [...changeRequests, ...input.intakes.map((intake) => intakeItem(intake))],
    workItems,
    repositories,
    projects,
    typical: input.typical,
    thresholds: input.thresholds,
  };
}

// What waits for a person, the nav badges' count, split by the tab you act on it in: change
// requests waiting for you (yours) or stuck are Delivery's; intakes waiting for you and work
// items ready to close are Work's.
export function countOf(view: Pick<InFlightView, 'items'>): InFlightCount {
  const count = { yours: 0, intakes: 0, stuck: 0, readyToClose: 0 };
  for (const item of view.items) {
    if (deliveryGroupOf(item) !== 'needs_you') continue;
    if (item.type === 'work_item_ready') count.readyToClose += 1;
    else if (item.type === 'intake') count.intakes += 1;
    else if (item.state === 'stuck') count.stuck += 1;
    else count.yours += 1;
  }
  return count;
}
