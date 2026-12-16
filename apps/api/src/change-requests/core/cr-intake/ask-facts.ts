// What "Ask about this intake" reads of an intake (_plans/intake-reruns-and-ask-about-intake.md,
// 6.1): its customer, how it is named ("B-20 intake 1"), where it stands, the owner's shape and the
// repositories it reads. Handed to the `intake` Ask start (`core/assist-starts/intake.ts`) from the
// composition root, which is the only edge into cr-intake — the start itself never imports it.

import { getIntakeStore } from './ports/IntakeStore.port.js';
import { type OwnerShape, ownerShapeOf } from './shape.js';
import type { IntakeStatus, IntakeVerdict } from './types.js';

export interface IntakeAskFacts {
  readonly customerId: string;
  readonly workItemId: string;
  // 'B-20', as the work item was numbered when the intake last read it.
  readonly workItemRef: string;
  // 1, 2… per work item.
  readonly number: number;
  readonly status: IntakeStatus;
  readonly verdict: IntakeVerdict | null;
  // The owner's decided shape (theirs, or carried from an earlier intake); absent: not decided.
  readonly ownerShape?: OwnerShape;
  // The repositories it reads (those it pinned a commit of).
  readonly repositoryIds: readonly string[];
}

// The intake's facts; null when there is no such intake.
export async function intakeAskFacts(intakeId: string): Promise<IntakeAskFacts | null> {
  const store = getIntakeStore();
  const intake = await store.get(intakeId);
  if (intake === null) return null;
  const shape = ownerShapeOf(await store.decisions(intakeId));
  return {
    customerId: intake.customerId,
    workItemId: intake.workItemId,
    workItemRef: intake.workItemRef,
    number: intake.number,
    status: intake.status,
    verdict: intake.verdict,
    ...(shape !== undefined && { ownerShape: shape }),
    repositoryIds: Object.keys(intake.pinned),
  };
}
