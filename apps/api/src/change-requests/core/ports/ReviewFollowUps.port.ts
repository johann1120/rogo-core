// A change request's follow-up list (design-review-convergence 8.5): a review finding that is real
// but outside the change (`outOfScope`) never blocks — it is filed here, for a person to accept or
// decline. Concrete: `WorkItemReviewFollowUps` (`core/review-protocol/follow-ups.ts`), which files
// each as a pending Tech debt work item proposal linked to the change request, through the work
// tracking domain's published `WorkItemProposals` port.

export interface ReviewFollowUp {
  origin?: 'person_override';
  changeRequestId: string;
  // The gate step it was raised in (`default-cr-5`), or the review's own step for a single cycle.
  stepId: string;
  // The finding's own id (`i2`), from round 2 of a cycling gate on with its round (`c1.r2`); a past
  // CR's carries its thread (`T3`). Together with the change request and the step it keys the
  // proposal, so filing twice files once.
  ref: string;
  // The reviewer's activity type.
  raisedBy: string;
  obligationId: string | null;
  anchor: string | null;
  text: string;
  toHold: string | null;
}

export interface IReviewFollowUps {
  // An override must retain every open finding before the gate is accepted. Repeated filing
  // uses the same proposal keys; unlike the unattended review path, a failure is propagated.
  fileRequired?(followUps: readonly ReviewFollowUp[]): Promise<void>;
  // Files each follow-up; one already filed is left as it is. Never throws for one that could
  // not be filed — it logs, and the others are still filed.
  file(followUps: readonly ReviewFollowUp[]): Promise<void>;
}

let _impl: IReviewFollowUps | undefined;

export function registerReviewFollowUps(impl: IReviewFollowUps): void {
  _impl = impl;
}

export function getReviewFollowUps(): IReviewFollowUps {
  if (!_impl) {
    throw new Error('IReviewFollowUps not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetReviewFollowUps(): void {
  _impl = undefined;
}
