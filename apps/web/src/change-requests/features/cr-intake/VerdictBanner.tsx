// The verdict when it is not proceed (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4f "The verdicts"): what the analyst concluded, with its reason. The
// footer carries what the person can do about it.

import type { ProposalDraft } from '@rogo/api-schemas';

import { Banner } from '@/shared/components/ui/banner';
import { Brief } from '@/shared/components/ui/brief';
import { AGENT_VOICE } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

export interface VerdictBannerProps {
  readonly verdict: ProposalDraft['verdict'];
  readonly changeRequestCount: number;
  // A CR the analyst names as a duplicate, in words ("rogo-admin CR-12").
  readonly duplicateChangeRequest: string | null;
}

export function verdictHeadline(
  verdict: ProposalDraft['verdict'],
  changeRequestCount: number,
  duplicateChangeRequest: string | null,
): string | null {
  switch (verdict?.outcome) {
    case 'needs_epic': {
      // A suggestion: the shape is the person's (_plans/intake-reruns-and-ask-about-intake.md, 3.6).
      return `The analyst suggests an Epic (${String(changeRequestCount)} change requests)`;
    }
    case 'duplicate_of': {
      const target = verdict.duplicateOf?.workItem ?? duplicateChangeRequest ?? 'other work';
      return `The analyst thinks ${target} already covers this`;
    }
    case 'reject':
    case 'defer': {
      return 'The analyst recommends not doing this now';
    }
    default: {
      return null;
    }
  }
}

export function VerdictBanner({
  verdict,
  changeRequestCount,
  duplicateChangeRequest,
}: VerdictBannerProps) {
  const headline = verdictHeadline(verdict, changeRequestCount, duplicateChangeRequest);
  if (headline === null) return null;
  return (
    <Banner tone={verdict?.outcome === 'needs_epic' ? 'info' : 'warning'} className="mx-3">
      <div className="flex flex-col gap-1">
        <b>{headline}</b>
        <Brief items={verdict?.reason ?? []} className={cn('block', AGENT_VOICE)} />
      </div>
    </Banner>
  );
}
