'use client';

// The blocker a merge-conflict park shows (_plans/merge-conflict-with-main.md 3.3), in place of
// `ProblemBanner` — the control bar mounts it only when the park's problem carries `conflict`,
// which the api sets for the park the merge conflict belongs to and for no other. It says what
// conflicts — the target's commits not yet in this change request and the files, folded on
// `Brief` — where Claude's proposal stands and how many conflicts a person has decided, and
// leads on: Resolve the conflicts (the tool's page), Redo… (the page's redo dialog, the person
// picks the step), Cancel (the bar's own). There is no Override and no plain Resume: the
// reviewer never ran, and Resume would meet the same conflict.

import type { BaseConflictSummary } from '@rogo/api-schemas';
import Link from 'next/link';
import { STUCK_CONTROL_TITLE } from '@/change-requests/lib/workflowStuck';
import { Banner } from '@/shared/components/ui/banner';
import { Brief } from '@/shared/components/ui/brief';
import { Button } from '@/shared/components/ui/button';

import { useRedo } from '../RedoHost';
import {
  CANCEL_LABEL,
  decidedWords,
  MERGE_CONFLICT_ADVICE,
  mergeConflictBrief,
  mergeConflictTitle,
  proposalWords,
  REDO_LABEL,
  RESOLVE_LABEL,
} from './baseConflictWords';

/** The merge conflict tool's page for a change request. */
export function mergeConflictHref(changeRequestId: string): string {
  return `/change-requests/${changeRequestId}/merge-conflict`;
}

export function BaseConflictPanel({
  crId,
  conflict,
  stepLabel,
  stuck,
  busy,
  onCancel,
}: {
  readonly crId: string;
  readonly conflict: BaseConflictSummary;
  // The step it parked on, as the rail names it; null when not known.
  readonly stepLabel: string | null;
  // The workflow cannot replay: a signal would be accepted and never run.
  readonly stuck: boolean;
  // A control signal is on its way.
  readonly busy: boolean;
  readonly onCancel: () => void;
}) {
  // Null outside a change request page: no Redo… then.
  const redo = useRedo();
  const title = stuck ? STUCK_CONTROL_TITLE : undefined;
  return (
    <Banner tone="warning" className="basis-full" data-testid="cr-base-conflict">
      <div className="flex flex-col gap-1.5">
        <p className="font-medium">{mergeConflictTitle(conflict, stepLabel)}</p>
        <Brief items={mergeConflictBrief(conflict)} />
        <p data-testid="cr-base-conflict-proposal">{proposalWords(conflict)}</p>
        <p data-testid="cr-base-conflict-decided">{decidedWords(conflict)}</p>
        <p>{MERGE_CONFLICT_ADVICE}</p>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button asChild size="sm">
            <Link href={mergeConflictHref(crId)} data-testid="resolve-conflicts">
              {RESOLVE_LABEL}
            </Link>
          </Button>
          {redo?.offered === true && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={stuck || busy}
              title={title}
              onClick={() => {
                // The target's changes are what the redo is for: taken in first, which the
                // person can still untick.
                redo.open({ updateBase: true });
              }}
            >
              {REDO_LABEL}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={stuck || busy}
            title={title}
            onClick={onCancel}
          >
            {CANCEL_LABEL}
          </Button>
        </div>
      </div>
    </Banner>
  );
}
