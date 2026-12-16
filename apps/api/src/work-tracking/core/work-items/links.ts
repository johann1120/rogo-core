// The rules of a work item's change requests and an Epic's plan
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4d). Pure,
// over what a store holds: the fake and the Prisma store each read the rows
// inside their transaction and ask these what to write, so the contract
// proves one set of rules, not two.
//
// - A CR has one work item. Linking it again to the same work item from the
//   same source returns that link; from another source, or to another work
//   item, is refused.
// - A link's `after` names only CRs already linked to the same work item, and
//   never makes a CR come after itself. It is written as `change_request_order`
//   rows (stage 4, 7a), the one source of every order, an Epic's included; a
//   stored link's `after` is read back from them, and may name CRs of other
//   work items.
// - The position is the next free one of the work item: max + 1, from 1.
// - A plan belongs to an Epic, and its waves name only its linked CRs. Waves
//   group the order; they do not hold it.

import type { StoredEpicPlan, WorkItemKind, WorkItemStatus } from '@rogo/api-schemas';

import {
  type DoneWhenRef,
  type LinkChangeRequestInput,
  type LinkedWorkItem,
  type LinkSource,
  WorkItemLinkRefusedError,
} from '../ports/WorkItemChangeRequests.port.js';

import { aKindAtStart, kindRules } from './kinds.js';

// A person's link, from the pane.
export const MANUAL_SOURCE: LinkSource = { feature: 'manual', id: null };

export interface StoredLink {
  workItemId: string;
  changeRequestId: string;
  repositoryId: string;
  position: number;
  covers: DoneWhenRef[];
  after: string[];
  source: LinkSource;
  // The Epic's plan version it started or was restated under (stage 4, 7c); null before.
  planVersion: number | null;
  createdAt: Date;
}

export interface StoredPlan {
  workItemId: string;
  version: number;
  plan: StoredEpicPlan;
  source: LinkSource;
  createdAt: Date;
}

// The work item a link is made on, as the store read it.
export interface LinkTarget {
  id: string;
  kind: WorkItemKind;
  status: WorkItemStatus;
}

export type LinkDecision =
  | { readonly kind: 'existing'; readonly link: StoredLink }
  | { readonly kind: 'insert'; readonly position: number; readonly after: string[] };

// An Initiative's change requests are its Epics'.
export function takesNoChangeRequests(kind: WorkItemKind): WorkItemLinkRefusedError {
  return new WorkItemLinkRefusedError(
    'TAKES_NO_CHANGE_REQUESTS',
    `${aKindAtStart(kind)} has no change requests of its own; its Epics do.`,
  );
}

export function sameSource(a: LinkSource, b: LinkSource): boolean {
  return a.feature === b.feature && a.id === b.id;
}

// Whether `from` comes after `target`, following `after` through the links.
function reaches(
  links: ReadonlyMap<string, readonly string[]>,
  from: string,
  target: string,
): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined || seen.has(id)) continue;
    if (id === target) return true;
    seen.add(id);
    stack.push(...(links.get(id) ?? []));
  }
  return false;
}

// What `link` writes. `existing` is the CR's link on any work item, and
// `owner` that work item, named; `links` are the target's own.
export function decideLink(
  target: LinkTarget,
  input: LinkChangeRequestInput,
  existing: StoredLink | null,
  owner: LinkedWorkItem | null,
  links: readonly StoredLink[],
): LinkDecision {
  if (kindRules(target.kind).changeRequests === 'none') throw takesNoChangeRequests(target.kind);
  if (existing !== null) {
    if (existing.workItemId !== target.id) {
      throw new WorkItemLinkRefusedError(
        'ALREADY_LINKED',
        `The change request belongs to ${owner?.displayNumber ?? 'another work item'} already.`,
        owner === null ? {} : { workItem: owner },
      );
    }
    if (sameSource(existing.source, input.source)) return { kind: 'existing', link: existing };
    throw new WorkItemLinkRefusedError(
      'LINKED_FROM_ANOTHER_SOURCE',
      'The change request is linked to this work item already, from another source.',
    );
  }
  const after = [...new Set(input.after)];
  if (after.includes(input.changeRequestId)) {
    throw new WorkItemLinkRefusedError('AFTER_CYCLE', 'A change request cannot come after itself.');
  }
  const linked = new Set(links.map((link) => link.changeRequestId));
  const outside = after.filter((id) => !linked.has(id));
  if (outside.length > 0) {
    throw new WorkItemLinkRefusedError(
      'AFTER_OUTSIDE_WORK_ITEM',
      'It can come only after change requests of the same work item.',
      { changeRequestIds: outside },
    );
  }
  const graph = new Map(links.map((link) => [link.changeRequestId, link.after]));
  if (after.some((id) => reaches(graph, id, input.changeRequestId))) {
    throw new WorkItemLinkRefusedError('AFTER_CYCLE', 'That order would go round in a circle.');
  }
  const position = links.reduce((max, link) => Math.max(max, link.position), 0) + 1;
  return { kind: 'insert', position, after };
}

// The status a work item moves to when a CR is linked: In Progress from To
// Do only. Null: it stays as it is.
export function statusOnLink(status: WorkItemStatus): WorkItemStatus | null {
  return status === 'todo' ? 'in_progress' : null;
}

// Refuses a plan for anything but an Epic, and a plan whose waves name a CR
// not linked to it.
export function checkPlan(
  target: LinkTarget,
  plan: StoredEpicPlan,
  links: readonly StoredLink[],
): void {
  if (kindRules(target.kind).changeRequests !== 'many') {
    throw new WorkItemLinkRefusedError('NOT_AN_EPIC', 'Only an Epic has a plan.');
  }
  const linked = new Set(links.map((link) => link.changeRequestId));
  const unlinked = plan.waves
    .flatMap((wave) => wave.changeRequests)
    .filter((id) => !linked.has(id));
  if (unlinked.length > 0) {
    throw new WorkItemLinkRefusedError(
      'PLAN_NAMES_UNLINKED',
      'The plan names change requests that are not linked to the Epic.',
      { changeRequestIds: [...new Set(unlinked)] },
    );
  }
}

function withWaves(plan: StoredEpicPlan, waves: StoredEpicPlan['waves']): StoredEpicPlan {
  return { ...plan, waves };
}

// The plan with a CR placed in the wave after the last wave holding anything
// it comes after (the first wave when it comes after nothing), made when
// there is none. Null when the plan places it there already.
export function placeInPlan(
  plan: StoredEpicPlan,
  changeRequestId: string,
  after: readonly string[],
): StoredEpicPlan | null {
  // Placed among the waves as they are without it; a wave it leaves empty
  // goes afterwards, so it can take its own place back.
  const cleared = plan.waves.map((wave) => ({
    ...wave,
    changeRequests: wave.changeRequests.filter((id) => id !== changeRequestId),
  }));
  const into =
    cleared.findLastIndex((wave) => wave.changeRequests.some((id) => after.includes(id))) + 1;
  const placed =
    into < cleared.length
      ? cleared.map((wave, index) =>
          index === into
            ? { ...wave, changeRequests: [...wave.changeRequests, changeRequestId] }
            : wave,
        )
      : [...cleared, { changeRequests: [changeRequestId], why: 'Linked by hand.' }];
  const waves = placed.filter((wave) => wave.changeRequests.length > 0);
  return JSON.stringify(waves) === JSON.stringify(plan.waves) ? null : withWaves(plan, waves);
}

// The plan without a CR, a wave it empties dropped. Null when the plan does
// not name it.
export function withoutInPlan(
  plan: StoredEpicPlan,
  changeRequestId: string,
): StoredEpicPlan | null {
  if (!plan.waves.some((wave) => wave.changeRequests.includes(changeRequestId))) return null;
  return withWaves(
    plan,
    plan.waves
      .map((wave) => ({
        ...wave,
        changeRequests: wave.changeRequests.filter((id) => id !== changeRequestId),
      }))
      .filter((wave) => wave.changeRequests.length > 0),
  );
}

// The link `unlink` removes, or why it may not: only a link made by hand, and
// only one nothing else comes after. `dependents`: the CRs that come after it,
// in any work item (stage 4, 7a: `change_request_order`).
export function decideUnlink(
  links: readonly StoredLink[],
  changeRequestId: string,
  dependents: readonly string[],
): StoredLink {
  const link = links.find((l) => l.changeRequestId === changeRequestId);
  if (link === undefined) {
    throw new WorkItemLinkRefusedError('NOT_LINKED', 'The change request is not linked to it.');
  }
  if (!sameSource(link.source, MANUAL_SOURCE)) {
    throw new WorkItemLinkRefusedError(
      'NOT_LINKED_BY_HAND',
      'An intake linked this change request; only a link made by hand is removed.',
    );
  }
  if (dependents.length > 0) {
    throw new WorkItemLinkRefusedError(
      'OTHERS_COME_AFTER',
      'Other change requests come after this one.',
      { changeRequestIds: [...dependents] },
    );
  }
  return link;
}

// What a new link on an Epic comes after when the person does not say: every
// CR of the plan's last wave, or, with no plan, the CRs nothing comes after.
export function defaultAfter(links: readonly StoredLink[], plan: StoredEpicPlan | null): string[] {
  const linked = new Set(links.map((link) => link.changeRequestId));
  const lastWave = plan?.waves.at(-1)?.changeRequests.filter((id) => linked.has(id)) ?? [];
  if (lastWave.length > 0) return lastWave;
  const before = new Set(links.flatMap((link) => link.after));
  return links.map((link) => link.changeRequestId).filter((id) => !before.has(id));
}
