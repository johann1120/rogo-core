// In-memory IReviewFollowUps (design-review-convergence 8.5): keeps every follow-up it was asked
// to file, once per change request, step and ref — as the real one files a proposal key once.

import type {
  IReviewFollowUps,
  ReviewFollowUp,
} from '../../../../change-requests/core/ports/ReviewFollowUps.port.js';

export class FakeReviewFollowUps implements IReviewFollowUps {
  readonly filed: ReviewFollowUp[] = [];
  async fileRequired(followUps: readonly ReviewFollowUp[]): Promise<void> {
    await this.file(followUps);
  }

  file(followUps: readonly ReviewFollowUp[]): Promise<void> {
    for (const followUp of followUps) {
      const known = this.filed.some(
        (f) =>
          f.changeRequestId === followUp.changeRequestId &&
          f.stepId === followUp.stepId &&
          f.ref === followUp.ref,
      );
      if (!known) this.filed.push(followUp);
    }
    return Promise.resolve();
  }
}
