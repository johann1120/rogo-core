'use client';

// Below the pane's text (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 2, "Below the text"): an Initiative lists its Epics, each opening in
// the pane, and "Add epic"; every other kind lists its change requests
// (`ChangeRequestsSection`, stage 2 chunk 4d).

import type { WorkItemKind, WorkItemRef } from '@rogo/api-schemas';

import {
  ChangeRequestsSection,
  type ChangeRequestsSectionProps,
} from '@/change-requests/components/ChangeRequestsSection';
import { Button } from '@/shared/components/ui/button';
import { WORK_ITEM_STATUS } from '@/shared/lib/status';
import { KindIcon } from '@/work-tracking/components/work-items/KindIcon';
import { StatusIcon } from '@/work-tracking/components/work-items/StatusIcon';

const HEADING = 'text-xs font-medium uppercase tracking-wide text-muted-foreground';
const SUBROW =
  'h-auto min-h-8.5 w-full justify-start gap-2 rounded-none px-3 py-1.5 text-left text-[13px] font-normal';

export function PaneRelated({
  kind,
  epics,
  onOpenEpic,
  changeRequests,
}: {
  readonly kind: WorkItemKind;
  // An Initiative's Epics.
  readonly epics: readonly WorkItemRef[];
  readonly onOpenEpic: (displayNumber: string) => void;
  // Every other kind's change requests.
  readonly changeRequests: ChangeRequestsSectionProps;
}) {
  if (kind !== 'initiative') return <ChangeRequestsSection {...changeRequests} />;
  return (
    <section aria-label="Epics" className="flex flex-col gap-1.5">
      <div className="flex items-baseline gap-2">
        <h3 className={HEADING}>Epics</h3>
        <span className="text-[11px] text-muted-foreground">{epics.length}</span>
      </div>
      {/* Add epic is the pane's main action, in its header. */}
      {epics.length === 0 ? <p className="text-xs text-muted-foreground">No epics yet.</p> : null}
      <ul className="flex flex-col divide-y overflow-hidden rounded-md border empty:hidden">
        {epics.map((epic) => (
          <li key={epic.id}>
            <Button
              type="button"
              variant="ghost"
              className={SUBROW}
              onClick={() => {
                onOpenEpic(epic.displayNumber);
              }}
            >
              <KindIcon kind="epic" size={14} />
              <span className="min-w-10 shrink-0 font-mono text-xs text-muted-foreground">
                {epic.displayNumber}
              </span>{' '}
              <span className="min-w-0 flex-1 truncate">{epic.title}</span>{' '}
              <span className="inline-flex shrink-0 items-center gap-1.5 text-muted-foreground">
                <StatusIcon status={epic.status} />
                {WORK_ITEM_STATUS[epic.status].label}
              </span>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
