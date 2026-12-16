// A whole-pass comparison recorded without sending the proposed releases.
import type { DispatchChangeRequest, DispatchFacts } from '../facts/facts.js';
import { repositorySettingsOf } from '../facts/facts.js';
import { nextStart } from './decide.js';

export interface ShadowRelease {
  changeRequestId: string;
  degree: number;
  allowance: number;
  reason: string;
}
export interface ShadowComparison {
  at: string;
  actual: string[];
  proposed: ShadowRelease[];
  differences: { changeRequestId: string; actual: boolean; proposed: boolean; reason: string }[];
}

export function shadowOf(facts: DispatchFacts, actual: readonly string[]): ShadowComparison {
  const released: DispatchChangeRequest[] = [];
  const proposed: ShadowRelease[] = [];
  // Each hypothetical claim changes both capacity and the window before the next decision.
  const shadowFacts: DispatchFacts = {
    ...facts,
    changeRequests: facts.changeRequests.filter(
      (cr) => repositorySettingsOf(facts, cr.ref.repositoryId).decision === 'shadow',
    ),
  };
  for (;;) {
    const decision = nextStart(shadowFacts, released);
    if (decision === null) break;
    const { candidate, degree, allowance, reason } = decision;
    released.push(candidate);
    proposed.push({ changeRequestId: candidate.ref.id, degree, allowance, reason });
  }
  const proposedIds = new Set(proposed.map((release) => release.changeRequestId));
  const actualIds = new Set(actual);
  const differences = [...new Set([...actual, ...proposedIds])]
    .filter((id) => actualIds.has(id) !== proposedIds.has(id))
    .map((id) => ({
      changeRequestId: id,
      actual: actualIds.has(id),
      proposed: proposedIds.has(id),
      reason:
        proposed.find((release) => release.changeRequestId === id)?.reason ??
        'legacy released; degree policy held on its current window, score, order or capacity',
    }));
  return { at: facts.now.toISOString(), actual: [...actual], proposed, differences };
}
