// The known facts (verified-review-cycle 10, `_docs/features/known-facts.md`): a claim refuted by
// a document becomes a proposed fact; a person accepts it on the change request page; it is
// delivered by functional area to later change requests' doers and verifier, written into the
// target repository's `_rogo/facts/<area>.md` by the next change request touching its area, and
// flagged for retirement once its own source stops saying it.
//
// `knownFacts()` is the process's service over the wired store; null while none is wired (a unit
// test's process), and then no fact is proposed, delivered or written.

import { findKnownFactStore } from '../ports/KnownFacts.port.js';

import { changeRequestsForKnownFacts } from './change-requests.js';
import { KnownFactsService } from './service.js';

export { factDocumentsOf, knownFactTextsOf, withFactDocuments } from './delivery.js';
export {
  FACT_ARTIFACT_TYPE,
  type FactEntry,
  factDocumentArtifact,
  parseFactDocument,
  renderFactDocument,
} from './document.js';
export {
  FACTS_DIR,
  factDocumentId,
  factDocumentPath,
  factKeyOf,
  isDocumentPath,
  isFactDocumentPath,
  type KnownFactRecord,
  wireOf,
} from './fact.js';
export {
  type FactProposal,
  isDocumentEvidenced,
  proposalsFromRefutations,
  type Refutation,
} from './proposal.js';
export {
  type CrHandoffStanding,
  KnownFactNotFoundError,
  KnownFactRefusedError,
  type KnownFactsChangeRequests,
  KnownFactsService,
  type RunFacts,
} from './service.js';
export { type FactStanding, standingOf } from './standing.js';
export type { KnownFactActor } from './transitions.js';

let cached: { store: object; service: KnownFactsService } | undefined;

/** The process's known-facts service, or null when no store is wired. */
export function knownFacts(): KnownFactsService | null {
  const store = findKnownFactStore();
  if (store === null) return null;
  if (cached?.store !== store) {
    cached = {
      store,
      service: new KnownFactsService({ store, changeRequests: changeRequestsForKnownFacts() }),
    };
  }
  return cached.service;
}
