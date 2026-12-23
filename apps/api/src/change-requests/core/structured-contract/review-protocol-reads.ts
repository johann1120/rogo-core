// The registered contracts' reading of a stored delivery, as the run audit's review-cycle checks
// need it (verified-review-cycle 0.5; `run-insights/core/run-audit/ports/ReviewProtocolReads.port.ts`):
// which parts a doer's revise changed (its adapter's `whatChanged`, the revise scope rule's and
// the cycle brief's vocabulary), which of them a reviewer's anchor names (`partsAt` and
// `partMatches`, the scope rule's matching), and where a review's findings point (`findingsOf`).
// The composition root hands it to `registerAuditChecks`; the run audit never reaches a contract
// itself (depcruise `run-audit-imports-only-its-ports`).
//
// A stored output names its contract (`contractId`) and carries its `payload`, read through that
// contract's stored schema (`protocolContractLookup`), as the gate's history reads it. PURE. Null
// whenever it cannot say: an unknown contract, one with no protocol, the wrong side, no `partsAt`,
// a payload the stored schema no longer reads, or an adapter that throws on it.

import { getLogger } from '../../../logger.js';
import { readDelivery } from '../doer-reviewer/delivery.js';
import { partMatches } from '../review-protocol/adapter.js';
import { findingHistoryOf } from '../review-protocol/finding-history.js';
import { protocolContractLookup } from './protocol-lookup.js';

type StoredOutput = Readonly<Record<string, unknown>>;

function deliveryOf(output: StoredOutput) {
  const stored = readDelivery(output);
  const { contractId } = stored;
  const payload = stored.read.payloads.stored;
  if (contractId === null || payload === null || typeof payload !== 'object') {
    return null;
  }
  const contract = protocolContractLookup(contractId);
  if (contract === null) return null;
  const read = contract.readPayload(payload);
  return read === null ? null : { contractId, adapter: contract.reviewProtocol, payload: read };
}

// An adapter that throws on a stored payload says nothing: the audit counts it unknown.
function guarded<T>(what: string, read: () => T | null): T | null {
  try {
    return read();
  } catch (error) {
    getLogger().warn({ err: error, read: what }, 'run_audit.review_protocol_read.threw');
    return null;
  }
}

export const reviewProtocolReads = {
  findingHistoryOf,
  changedParts(previous: StoredOutput, next: StoredOutput): string[] | null {
    return guarded('changedParts', () => {
      const before = deliveryOf(previous);
      const after = deliveryOf(next);
      if (before === null || before.contractId !== after?.contractId) return null;
      if (after.adapter.side !== 'doer') return null;
      return [...new Set(after.adapter.whatChanged(before.payload, after.payload))];
    });
  },

  partsChangedAt(
    anchor: string,
    reviewed: StoredOutput,
    changed: readonly string[],
  ): string[] | null {
    return guarded('partsChangedAt', () => {
      const delivery = deliveryOf(reviewed);
      if (delivery?.adapter.side !== 'doer' || delivery.adapter.partsAt === undefined) return null;
      const named = delivery.adapter.partsAt(anchor, delivery.payload);
      return changed.filter((part) => partMatches(part, named));
    });
  },

  findingAnchorsOf(review: StoredOutput): ReadonlyMap<string, string | null> | null {
    return guarded('findingAnchorsOf', () => {
      const delivery = deliveryOf(review);
      if (delivery?.adapter.side !== 'reviewer') return null;
      return new Map(
        delivery.adapter
          .findingsOf(delivery.payload)
          .map((finding) => [finding.id, finding.anchor]),
      );
    });
  },
};
