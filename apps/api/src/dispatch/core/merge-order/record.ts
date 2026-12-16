import type {
  IMergeOrders,
  MergeOrderCandidate,
} from '../../../change-requests/core/ports/MergeOrders.port.js';
import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import { conflictOf } from '../decide/decide.js';
import { type DispatchFacts, repositorySettingsOf } from '../facts/facts.js';
import { codeWindowOf, runningOf } from '../place/window.js';

export async function recordOverlapMergeOrders(
  facts: DispatchFacts,
  orders: IMergeOrders,
): Promise<number> {
  const window = codeWindowOf(facts).filter(
    (cr) => repositorySettingsOf(facts, cr.ref.repositoryId).decision === 'degree',
  );
  if (window.length === 0) return 0;
  const running = new Set(
    [...facts.repositorySettings.keys(), ...window.map((cr) => cr.ref.repositoryId)].flatMap(
      (repositoryId) => runningOf(facts, repositoryId).map((cr) => cr.ref.id),
    ),
  );
  const pairs = new Map<string, MergeOrderCandidate>();
  for (const left of window)
    for (const right of window) {
      if (
        left.ref.id >= right.ref.id ||
        left.ref.repositoryId !== right.ref.repositoryId ||
        (!running.has(left.ref.id) && !running.has(right.ref.id))
      )
        continue;
      // Scored in sync (`decide.ts`); a pair already ordered keeps its order and its time.
      const conflict = conflictOf(left, right, facts);
      if (conflict.degree < 3) continue;
      pairs.set(conflict.pairKey, {
        pairKey: conflict.pairKey,
        leftChangeRequestId: left.ref.id,
        leftRef: left.ref.displayNumber,
        rightChangeRequestId: right.ref.id,
        rightRef: right.ref.displayNumber,
        degree: conflict.degree as 3 | 4 | 5,
        reason: conflict.reason,
        evidenceDigest: sha256(
          canonicalJson({ pairKey: conflict.pairKey, degree: conflict.degree }),
        ),
        scoredAt: facts.now.toISOString(),
      });
    }
  return orders.reconcile({
    customerId: facts.customerId,
    changeRequestIds: window.map((cr) => cr.ref.id),
    pairs: [...pairs.values()],
    at: facts.now,
  });
}
