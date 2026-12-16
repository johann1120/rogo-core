'use client';

// A proposal in the thread (_plans/target-chat-and-attachments.md, 5.2). Two forms:
//
// - **A form binds it** (`onFocusField`): one line, "3 fields proposed", which takes the reader to
//   the first open field. The proposal lands in the field it changes, not in the chat.
// - **Nothing binds it**: the full list — each field, its proposed value, and Accept or Dismiss;
//   a decided field says what was decided.
//
// What it renders is a `ProposalView`: the thread's item, or the conversation read's proposal,
// which holds the decisions made out of the transcript's sight.

import type { TargetProposalOutcome, TargetProposalWire } from '@rogo/api-schemas';
import { countOf } from '@rogo/api-schemas/primitives';
import type { ProposalFieldDecision } from '@/agent-execution/components/agent-session/projection';
import { Button } from '@/shared/components/ui/button';
import { cn } from '@/shared/lib/utils';

export interface ProposalView {
  readonly proposalId: string;
  readonly changes: Readonly<Record<string, unknown>>;
  readonly rationale: string;
  readonly decisions: readonly ProposalFieldDecision[];
  readonly status: 'pending' | 'decided';
}

export function proposalViewOf(proposal: TargetProposalWire): ProposalView {
  return {
    proposalId: proposal.id,
    changes: proposal.changes,
    rationale: proposal.rationale,
    decisions: proposal.decisions.map((d) => ({ field: d.field, outcome: d.outcome })),
    status: proposal.status,
  };
}

// The fields still waiting for a person, in the order the model proposed them.
export function openFields(proposal: ProposalView): string[] {
  return Object.keys(proposal.changes).filter(
    (field) => !proposal.decisions.some((d) => d.field === field),
  );
}

export interface ProposalCardProps {
  readonly proposal: ProposalView;
  // A field's label; its key otherwise.
  readonly labelOf?: ((field: string) => string) | undefined;
  // A form binds the proposal: the card is one line that takes the reader to this field.
  readonly onFocusField?: ((field: string) => void) | undefined;
  // Nothing binds it: a person's Accept or Dismiss on one field, with the value it proposed.
  readonly onDecide?:
    | ((field: string, outcome: TargetProposalOutcome, value: unknown) => void)
    | undefined;
  readonly disabled?: boolean;
}

export function ProposalCard({
  proposal,
  labelOf,
  onFocusField,
  onDecide,
  disabled = false,
}: ProposalCardProps) {
  const fields = Object.keys(proposal.changes);
  const open = openFields(proposal);
  const label = (field: string): string => labelOf?.(field) ?? field;

  if (onFocusField !== undefined) {
    const first = open[0] ?? fields[0];
    return (
      <div className="text-sm" data-testid="proposal-card" data-status={proposal.status}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-auto gap-1 p-0 font-normal text-muted-foreground hover:bg-transparent hover:text-foreground"
          disabled={first === undefined}
          onClick={() => {
            if (first !== undefined) onFocusField(first);
          }}
          data-testid="proposal-focus"
        >
          <span aria-hidden>▸</span>
          {countOf(fields.length, 'field')} proposed
          {proposal.status === 'decided' && ' · decided'}
        </Button>
      </div>
    );
  }

  return (
    <div
      className={cn(
        'flex flex-col gap-2 border-l-2 pl-3 text-sm',
        proposal.status === 'pending' ? 'border-accent' : 'border-border',
      )}
      data-testid="proposal-card"
      data-status={proposal.status}
    >
      <div className="text-muted-foreground text-xs">
        {countOf(fields.length, 'field')} proposed
        {proposal.status === 'decided' && ' · decided'}
      </div>
      {proposal.rationale === '' ? null : (
        <p className="text-muted-foreground">{proposal.rationale}</p>
      )}
      <ul className="flex flex-col gap-2">
        {Object.entries(proposal.changes).map(([field, value]) => {
          const decision = proposal.decisions.find((d) => d.field === field);
          return (
            <li key={field} className="flex flex-col gap-0.5" data-testid="proposal-field">
              <span className="font-medium text-xs">{label(field)}</span>
              <ProposedValue value={value} />
              {decision === undefined ? (
                <div className="flex gap-3">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-auto p-0 text-xs"
                    disabled={disabled || onDecide === undefined}
                    aria-label={`Accept ${label(field)}`}
                    onClick={() => onDecide?.(field, 'accepted', value)}
                  >
                    Accept
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-auto p-0 text-muted-foreground text-xs"
                    disabled={disabled || onDecide === undefined}
                    aria-label={`Dismiss ${label(field)}`}
                    onClick={() => onDecide?.(field, 'dismissed', value)}
                  >
                    Dismiss
                  </Button>
                </div>
              ) : (
                <span className="text-muted-foreground text-xs">{decision.outcome}</span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// A form's value: text as itself, a list as its items, nothing as "empty".
function ProposedValue({ value }: { readonly value: unknown }) {
  if (value === null || value === undefined || value === '') {
    return <span className="text-muted-foreground italic">empty</span>;
  }
  if (Array.isArray(value)) {
    return (
      <ul className="flex flex-col gap-0.5">
        {value.map((entry, index) => (
          // A proposed list may repeat an entry; its place is its identity.
          // biome-ignore lint/suspicious/noArrayIndexKey: the list is never reordered
          <li key={index}>· {typeof entry === 'string' ? entry : JSON.stringify(entry)}</li>
        ))}
      </ul>
    );
  }
  return (
    <p className="line-clamp-6 whitespace-pre-wrap">
      {typeof value === 'string' ? value : JSON.stringify(value)}
    </p>
  );
}
