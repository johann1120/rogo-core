import { findingContract } from './finding-contract.js';
// The registered contracts as the review protocol's history reads them
// (design-review-convergence 8.1): a stored output names its contract by id, and the fold reads
// that output's payload through the contract's own stored schema and adapter. A contract that is
// not registered, or declares no protocol, contributes nothing — a history is never refused over
// one record.

import type { ReviewProtocolAdapter } from '../review-protocol/adapter.js';
import type { ProtocolContract } from '../review-protocol/deliveries.js';
import { listStructuredContracts } from './registry.js';

/** A registered contract by id, as the protocol's history reads it; null when it has none. */
export function protocolContractLookup(
  contractId: string,
): ProtocolContract<ReviewProtocolAdapter<unknown, unknown>> | null {
  const contract = listStructuredContracts().find((candidate) => candidate.id === contractId);
  const adapter = contract?.reviewProtocol;
  if (contract === undefined || adapter === undefined) return null;
  const schema = contract.storedSchema ?? contract.schema;
  return {
    readPayload: (payload, revision) => {
      const selected =
        revision === 2 && adapter.side === 'reviewer' ? findingContract(contract).schema : schema;
      const parsed = selected.safeParse(payload);
      return parsed.success ? parsed.data : null;
    },
    reviewProtocol: adapter,
  };
}
