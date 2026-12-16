// One repository's unmerged implementation, and the candidates ready to join it. Pure.
import { currencyOf } from '../design-currency/currency.js';
import {
  type DispatchChangeRequest,
  type DispatchFacts,
  isWaiting,
  releaseClaimed,
} from '../facts/facts.js';
import { inCodeMap } from '../facts/meet.js';
import { placeOf } from './place.js';

export function implementationGate(
  cr: DispatchChangeRequest,
  facts: Pick<DispatchFacts, 'changeRequests' | 'unmerged'>,
): boolean {
  if (cr.waitsOnWorkItems.length > 0) return false;
  const waiting = new Set(
    [...facts.changeRequests, ...facts.unmerged].map((other) => other.ref.id),
  );
  return !cr.predecessors.some((id) => waiting.has(id));
}

export function codeWindowOf(
  facts: Pick<DispatchFacts, 'changeRequests' | 'unmerged'>,
  repositoryId?: string,
): DispatchChangeRequest[] {
  const work = [
    ...facts.changeRequests.filter((cr) => cr.ref.started && placeOf(cr) !== 'designing'),
    ...facts.unmerged,
  ];
  return [
    ...new Map(
      work
        .filter((cr) => repositoryId === undefined || cr.ref.repositoryId === repositoryId)
        .map((cr) => [cr.ref.id, cr]),
    ).values(),
  ];
}

export function runningOf(
  facts: Pick<DispatchFacts, 'changeRequests'>,
  repositoryId: string,
): DispatchChangeRequest[] {
  return facts.changeRequests.filter((cr) => {
    const place = placeOf(cr);
    return (
      cr.ref.started &&
      cr.ref.repositoryId === repositoryId &&
      (place === 'running' || place === 'claimed')
    );
  });
}

export function candidatesOf(facts: DispatchFacts, repositoryId?: string): DispatchChangeRequest[] {
  return facts.changeRequests.filter((cr) => {
    if (repositoryId !== undefined && cr.ref.repositoryId !== repositoryId) return false;
    if (
      placeOf(cr) !== 'designing' ||
      cr.stepped === true ||
      !isWaiting(cr) ||
      releaseClaimed(cr) ||
      cr.readiness === 'ended' ||
      cr.predecessorEnded === true
    )
      return false;
    const tree = facts.trees.get(cr.ref.repositoryId);
    if (tree?.hasCodeMap !== true || tree.invalid) return false;
    if (![...cr.declared, ...cr.designed].every((id) => inCodeMap(tree, id))) return false;
    return implementationGate(cr, facts) && currencyOf(cr, facts).kind === 'current';
  });
}
