import { projectedTickets } from '@/change-requests/lib/projectedState';
// Which ticket (if any) puts this CR's detail page into design review.
//
// A pure predicate over the snapshot the server component already fetched,
// so the page picks its surface (`surfaceFor`) without a second round trip.
// `design_review_l1` is the L1 review gate's validator activity; its ticket
// is `human` kind (there is no agent session behind this surface — the
// reviewer IS the agent).

import type { CrSnapshot, InteractiveTicketRow } from '@/change-requests/lib/snapshotTypes';

export const DESIGN_REVIEW_ACTIVITY = 'design_review_l1';
// The detailed design's L1 review (_plans/mvp-rework/07-design-split.md): the same surface, on
// the detailed design's revisions — the server reads which design from the ticket's activity.
export const DETAILED_DESIGN_REVIEW_ACTIVITY = 'detailed_design_review_l1';

const DESIGN_REVIEW_ACTIVITIES: ReadonlySet<string> = new Set([
  DESIGN_REVIEW_ACTIVITY,
  DETAILED_DESIGN_REVIEW_ACTIVITY,
]);

export function findDesignReviewTicket(snapshot: CrSnapshot): InteractiveTicketRow | null {
  return (
    projectedTickets(snapshot).find(
      (ticket) =>
        DESIGN_REVIEW_ACTIVITIES.has(ticket.activityType) &&
        ticket.kind === 'human' &&
        ticket.status === 'pending',
    ) ?? null
  );
}
