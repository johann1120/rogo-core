// Single-source re-export of the design-review wire shapes. The verdict is
// shared with the human surface on purpose — a headless reviewer and a person
// must produce the SAME record, or "what was approved" means two things.

import type {
  DetailedDesignReviewVerdict,
  DesignReviewVerdict as WireDesignReviewVerdict,
} from '@rogo/api-schemas';

export type { ReviewComment, ReviewCondition } from '@rogo/api-schemas';

// The verdict a design-review contract handles: the wire verdict, and — on the reviewers of a
// claim-stating design, whose schema spreads them (both families since verified-review-cycle
// 11.1) — its claim challenges (3.5).
export type DesignReviewVerdict = WireDesignReviewVerdict &
  Partial<Pick<DetailedDesignReviewVerdict, 'claimChallenges'>>;
export {
  designReviewVerdictSchema,
  renderVerdictSummary,
  verdictDecision,
} from '@rogo/api-schemas';
