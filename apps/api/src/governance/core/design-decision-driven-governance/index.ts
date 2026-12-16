// Public surface of the decision store: compile it, score it, write it.

export { compileDecisionIndex } from './compile.js';
export type { PromotionOutcome, PromotionTrigger } from './on-approval.js';
export { promoteOnApproval } from './on-approval.js';
export type { PromoteDecisionsInput, PromoteDecisionsResult } from './promote.js';
export { promoteDecisions } from './promote.js';
export {
  DEFAULT_DECISION_STATUS,
  DEFAULT_RELEVANCE_LIMIT,
  filterByStatus,
  rankDecisions,
  scoreDecision,
  selectRelevant,
} from './relevance.js';
export type { RenderDecisionInput } from './render.js';
export {
  DECISION_ARTIFACT_TYPE,
  DECISIONS_DIR,
  decisionId,
  decisionPath,
  renderDecision,
  renderDecisions,
} from './render.js';
