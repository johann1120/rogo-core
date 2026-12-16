// Single-source re-export of this activity's wire schema.

// `SubmitCodeReviewInput` is what the submit tool accepts; `CodeReviewPayload` is what a
// record holds — the contract reads every payload as one, because a stored record may carry
// the old `split_required` verdict and `changedLoc` (cr-throughput-review-and-verification
// Phase 1).
export type {
  CodeReviewFinding,
  CodeReviewPayload,
  SubmitCodeReviewInput,
} from '@rogo/api-schemas';
export { submitCodeReviewGateSchema, submitCodeReviewSchema } from '@rogo/api-schemas';
