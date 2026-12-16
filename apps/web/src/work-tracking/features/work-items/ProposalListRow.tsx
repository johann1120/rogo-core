'use client';

// One proposal in the proposals dialog's list (CR-9): one short row to scan — its kind, title and
// status, the description's first line and where it came from. Nothing else: its rationale, its
// draft and what a person may do with it are the detail's. An option of the dialog's listbox,
// which moves the selection with the arrow keys; a click or Enter shows its detail.

import type { WorkItemProposalWire } from '@rogo/api-schemas';
import type { KeyboardEvent } from 'react';

import { Pill } from '@/shared/components/ui/pill';
import { proposalStatusChip } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import { KindIcon } from '@/work-tracking/components/work-items/KindIcon';

import { STATUS_WORD, sourceOf, summaryLine } from './proposalFields';

export function ProposalListRow({
  proposal,
  selected,
  focusable,
  onSelect,
}: {
  readonly proposal: WorkItemProposalWire;
  readonly selected: boolean;
  // The one option the list's Tab stop lands on (roving tabindex).
  readonly focusable: boolean;
  readonly onSelect: () => void;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    onSelect();
  };
  return (
    <div
      role="option"
      aria-selected={selected}
      tabIndex={focusable ? 0 : -1}
      data-proposal-id={proposal.id}
      className={cn(
        'flex cursor-pointer flex-col gap-0.5 px-3 py-2 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50',
        selected && 'bg-accent/10 hover:bg-accent/10',
      )}
      onClick={onSelect}
      onKeyDown={onKeyDown}
    >
      <div className="flex min-w-0 items-center gap-2">
        <KindIcon
          kind={proposal.kind}
          size={14}
          labelled
          className="shrink-0 text-muted-foreground"
        />
        <span className="min-w-0 flex-1 truncate font-medium">{proposal.draft.title}</span>
        <Pill className={cn('shrink-0', proposalStatusChip(proposal.status))}>
          {STATUS_WORD[proposal.status]}
        </Pill>
      </div>
      <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate" data-testid="proposal-summary">
          {summaryLine(proposal)}
        </span>
        <span className="shrink-0" data-testid="proposal-source">
          {sourceOf(proposal)}
        </span>
      </div>
    </div>
  );
}
