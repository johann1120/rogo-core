'use client';

// A review's follow-ups, under its obligation ledger (design-review-convergence 8.5; kept by
// obligation-list-review-and-scoped-revision decision 5): the out-of-scope findings it raised at
// its gate, proposed as Tech debt work items for a person to accept or decline on the Work items
// page. One line each: what it says, the reviewer that raised it, where it stands, and a link — to
// the work item once one is filed, to the proposal on the Work items page until then.
//
// The proposals are the page's one read (`CrFollowUpsProvider`); without it nothing renders.

import type { WorkItemProposalWire } from '@rogo/api-schemas';
import { useCrFollowUps } from '@/change-requests/features/review-follow-ups/api';
import { activityLabel, activityLabels } from '@/change-requests/lib/activityLabel';
import { Pill } from '@/shared/components/ui/pill';
import { proposalStatusChip } from '@/shared/lib/status';
import type { ActivityRecordRow, CrSnapshot } from '../../lib/snapshotTypes';
import { followUpsOfReview, followUpText } from './reviewFollowUpsModel';
import { Section } from './stepPanelKit';

const STATUS_WORD = { pending: 'proposed', accepted: 'accepted', declined: 'declined' } as const;

function FollowUpLink({ proposal }: { readonly proposal: WorkItemProposalWire }) {
  // A plain link, never a client navigation: the proposal's route sets the page's customer.
  if (proposal.workItemRef !== null) {
    return (
      <a
        className="font-mono text-foreground underline"
        href={`/work-items?item=${encodeURIComponent(proposal.workItemRef)}`}
        data-testid="review-follow-up-link"
      >
        {proposal.workItemRef}
      </a>
    );
  }
  return (
    <a
      className="text-foreground underline"
      href={`/work-item-proposals/${proposal.id}`}
      data-testid="review-follow-up-link"
    >
      open on Work items
    </a>
  );
}

export function ReviewFollowUpList({
  followUps,
  labelOf,
}: {
  readonly followUps: readonly WorkItemProposalWire[];
  readonly labelOf: (activityType: string) => string;
}) {
  if (followUps.length === 0) return null;
  const pending = followUps.filter((f) => f.status === 'pending').length;
  return (
    <Section
      title={`Follow-ups (${String(followUps.length)})`}
      hint={
        pending > 0
          ? `Outside this change, never blocking it. ${String(pending)} waiting on a person on the Work items page.`
          : 'Outside this change, never blocking it.'
      }
    >
      <ul className="space-y-1.5 text-xs" data-testid="review-follow-ups">
        {followUps.map((followUp) => (
          <li
            key={followUp.id}
            className="flex flex-wrap items-center gap-1.5"
            data-testid="review-follow-up"
            data-status={followUp.status}
          >
            <Pill className={proposalStatusChip(followUp.status)}>
              {STATUS_WORD[followUp.status]}
            </Pill>
            <span className="text-foreground">{followUpText(followUp)}</span>
            <span className="text-muted-foreground">
              {followUp.proposedBy === null
                ? '· raised in review'
                : `· ${labelOf(followUp.proposedBy)}`}
            </span>
            <FollowUpLink proposal={followUp} />
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** The follow-ups one review raised at its gate, from the page's read. */
export function ReviewFollowUps({
  record,
  snapshot,
}: {
  readonly record: ActivityRecordRow | null;
  readonly snapshot: CrSnapshot | undefined;
}) {
  const proposals = useCrFollowUps();
  if (record === null || snapshot === undefined || proposals.length === 0) return null;
  const labels = activityLabels(snapshot);
  return (
    <ReviewFollowUpList
      followUps={followUpsOfReview(proposals, record, snapshot)}
      labelOf={(activityType) => activityLabel(labels, activityType)}
    />
  );
}
