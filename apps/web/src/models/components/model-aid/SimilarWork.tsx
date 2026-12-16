// "Already in the list?" (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 3b): the open work items the model finds like the one being written,
// under its title. Each is a `WorkItemRef` with its status and the model's
// reason; a click opens it (`onOpen`), so the person can see for themselves
// before writing a second one. The answer comes from `useAid` over
// `fetchSimilarWork`; this only shows it, inside `ModelAid`.

import type { SimilarWorkSuggestion, WorkItemStatus } from '@rogo/api-schemas';
import { WORK_ITEM_STATUS } from '@/shared/lib/status';
import { StatusIcon } from '@/work-tracking/components/work-items/StatusIcon';
import { WorkItemRef } from '@/work-tracking/components/work-items/WorkItemRef';

import { ModelAid } from './ModelAid';
import type { AidState } from './useAid';

function statusLabel(status: WorkItemStatus): string {
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  return WORK_ITEM_STATUS[status].label;
}

function SimilarWork({
  state,
  suggestions,
  onDismiss,
  onOpen,
  className,
}: {
  readonly state: AidState;
  readonly suggestions: readonly SimilarWorkSuggestion[];
  readonly onDismiss: () => void;
  /** Open a suggested work item, by id (the pane). Without it, each is a plain link. */
  readonly onOpen?: ((id: string) => void) | undefined;
  readonly className?: string | undefined;
}) {
  // A ready answer with nothing in it shows nothing.
  const shown = state === 'ready' && suggestions.length === 0 ? 'idle' : state;
  return (
    <ModelAid
      state={shown}
      title="Already in the list?"
      dismissLabel="Dismiss the similar work"
      thinkingLabel="Looking for similar work"
      onDismiss={onDismiss}
      className={className}
    >
      <ul className="flex flex-col gap-1.5">
        {suggestions.map(({ workItem, reason }) => (
          <li key={workItem.id} className="flex min-w-0 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-2">
              <WorkItemRef item={workItem} onOpen={onOpen} />
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-muted-foreground">
                <StatusIcon status={workItem.status} size={12} />
                {statusLabel(workItem.status)}
              </span>
            </span>
            <span className="text-xs text-muted-foreground">{reason}</span>
          </li>
        ))}
      </ul>
    </ModelAid>
  );
}

export { SimilarWork };
