// What a run tells governance's tools (model-step-tools Phase 5): the documents it owes and the
// change request's pinned superset (5.2), the ledger contexts its gate judges with (5.3). A change request's run facts (`CrRunFacts`) extend these,
// so governance's tools bind to it as git's do; a fact a run does not have is absent, and the tool
// that needs it is refused at bind time.

import type { SessionToolResponseLimit } from '../../../agent-execution/core/ports/session-tools.js';
import type { RunCodeMap } from '../code-map-driven-governance/code-map-read.js';
import type { RunDecisions } from '../design-decision-driven-governance/decision-read.js';
import type { RunDocuments } from '../document-driven-governance/document-read.js';
import type { RunObligations } from '../obligation-ledger/owed-view.js';

export interface GovernanceRunFacts {
  // The run's delivered documents and the pinned superset (5.2).
  readonly documents?: RunDocuments;
  // The ledger contexts its gate judges with (5.3): what it answers, what it attests.
  readonly obligations?: RunObligations;
  // The code map of each repository it reads, and the change request's areas (5.4).
  readonly codeMap?: RunCodeMap;
  // The decision store as the change request sees it (5.5).
  readonly decisions?: RunDecisions;
  readonly responseLimit?: SessionToolResponseLimit;
}
