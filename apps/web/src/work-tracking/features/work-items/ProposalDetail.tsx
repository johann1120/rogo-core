'use client';

// One proposal in the proposals dialog's detail (_plans/cr-retro/bots-work-items-messaging-routines.md,
// 1.8; CR-9). It says each fact once, the essential first:
//
// - its title and status, then one meta line — who proposed it, which bot, the change request it
//   came from and how long ago — and nowhere else
// - What (the description) and Why (the rationale), as written — a Review follow-ups proposal's
//   description folded at its marker line (CR-12): the model-written summary shown, the reviewer's
//   original finding in a closed disclosure beneath it
// - the rest of the draft as it would be filed, in the form's order
// - what a person may do with it:
//   - pending: Accept — straight away when its change request gives the project, otherwise after
//     picking one (and after picking one when the api says the change request gives none), the
//     project the proposal names already picked — or Decline, with a note if they like
//   - accepted with no work item (its filing did not finish): File it
//   - accepted and filed: a link that opens the work item in the pane
//   - declined: Reconsider, which puts it back to pending
//
// The forms are the workspace's (`useProposals`' entry for this proposal), so a picked project or
// a note outlives selecting another proposal and closing the dialog, and a proposal with a write in
// flight stays disabled whenever it is shown. The person edits the filed work item in the pane
// afterwards; this files the draft as it is.

import {
  type ChoiceProduct,
  REVIEW_FOLLOW_UPS_SYSTEM_ID,
  splitOriginalFinding,
  type WorkItemProposalWire,
} from '@rogo/api-schemas';
import { useId } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { Label } from '@/shared/components/ui/label';
import { Pill } from '@/shared/components/ui/pill';
import { RelativeTime } from '@/shared/components/ui/relative-time';
import { Select } from '@/shared/components/ui/select';
import { Textarea } from '@/shared/components/ui/textarea';
import { proposalStatusChip } from '@/shared/lib/status';
import { KindIcon } from '@/work-tracking/components/work-items/KindIcon';

import { metaParts, remainingFields, STATUS_WORD } from './proposalFields';
import type { ProposalEntry, Proposals } from './useProposals';

// A work item filed from a proposal, handed to the page with the visit it was filed in.
export type OnFiled = (proposalId: string, displayNumber: string, visit: number) => void;

// Accept, once a project is picked.
function AcceptForm({
  products,
  entry,
  onProject,
  onAccept,
  onProblem,
  onCancel,
}: {
  readonly products: readonly ChoiceProduct[];
  readonly entry: ProposalEntry;
  readonly onProject: (projectId: string) => void;
  readonly onAccept: (projectId: string) => void;
  readonly onProblem: (problem: string) => void;
  readonly onCancel: () => void;
}) {
  const fieldId = `${useId()}-project`;
  const problem = entry.projectProblem;
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (entry.projectId === '') onProblem('Pick the project it is filed in.');
        else onAccept(entry.projectId);
      }}
    >
      <Field className="min-w-56">
        <Label htmlFor={fieldId}>Project</Label>
        <Select
          id={fieldId}
          value={entry.projectId}
          disabled={entry.busy}
          aria-invalid={problem === null ? undefined : true}
          aria-describedby={`${fieldId}-hint`}
          onChange={(event) => {
            onProject(event.target.value);
          }}
        >
          <option value="">Pick a project</option>
          {products
            .filter((product) => product.projects.length > 0)
            .map((product) => (
              <optgroup key={product.id} label={product.name}>
                {product.projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </optgroup>
            ))}
        </Select>
        <FieldHint id={`${fieldId}-hint`} tone={problem === null ? 'muted' : 'error'}>
          {problem ?? 'Where it is filed. You edit the rest in the pane once it is.'}
        </FieldHint>
      </Field>
      <div className="flex gap-2 pb-5">
        <Button type="submit" size="sm" disabled={entry.busy}>
          Accept and file
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={entry.busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

// Decline, with a note if they like.
function DeclineForm({
  entry,
  onNote,
  onDecline,
  onCancel,
}: {
  readonly entry: ProposalEntry;
  readonly onNote: (note: string) => void;
  readonly onDecline: () => void;
  readonly onCancel: () => void;
}) {
  const fieldId = `${useId()}-note`;
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        onDecline();
      }}
    >
      <Field>
        <Label htmlFor={fieldId}>Why not (optional)</Label>
        <Textarea
          id={fieldId}
          rows={2}
          maxLength={2000}
          value={entry.note}
          disabled={entry.busy}
          onChange={(event) => {
            onNote(event.target.value);
          }}
        />
        <FieldHint>
          The bot is told; it does not propose this key again until it is reconsidered.
        </FieldHint>
      </Field>
      <div className="flex gap-2">
        <Button type="submit" variant="destructive" size="sm" disabled={entry.busy}>
          Decline
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={entry.busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

// What was decided: File it for an accept with no work item, the work item once filed, and
// Reconsider for a decline.
function Decided({
  proposal,
  busy,
  onFile,
  onReconsider,
  onOpenItem,
}: {
  readonly proposal: WorkItemProposalWire;
  readonly busy: boolean;
  readonly onFile: () => void;
  readonly onReconsider: () => void;
  readonly onOpenItem: (displayNumber: string) => void;
}) {
  const who = proposal.decidedBy ?? 'a person';
  if (proposal.status === 'declined') {
    const why = proposal.note === null ? '.' : `: ${proposal.note}`;
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] text-muted-foreground">{`Declined by ${who}${why}`}</span>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onReconsider}>
          Reconsider
        </Button>
      </div>
    );
  }
  if (proposal.idea !== undefined)
    return (
      <p className="text-[13px] text-muted-foreground">
        Accepted by {who}, captured as <span>{proposal.idea.title}</span>.
      </p>
    );
  const ref = proposal.workItemRef;
  if (ref === null) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] text-muted-foreground" data-testid="proposal-not-filed">
          {`Accepted by ${who}; ${proposal.captureAsIdea === true ? 'its idea was not captured' : 'its work item was not filed'}`}
          {proposal.filingError === null ? (
            '.'
          ) : (
            <span className="text-warning">{`: ${proposal.filingError}.`}</span>
          )}
        </span>
        <Button type="button" size="sm" disabled={busy} onClick={onFile}>
          File it
        </Button>
      </div>
    );
  }
  return (
    <span className="text-[13px] text-muted-foreground">
      {`Accepted by ${who}, filed as `}
      <Button
        type="button"
        variant="link"
        className="h-auto p-0 text-[13px]"
        onClick={() => {
          onOpenItem(ref);
        }}
      >
        {ref}
      </Button>
    </span>
  );
}

function Actions({
  proposal,
  products,
  workspace,
  onFiled,
}: {
  readonly proposal: WorkItemProposalWire;
  readonly products: readonly ChoiceProduct[];
  readonly workspace: Proposals;
  readonly onFiled: OnFiled;
}) {
  const id = proposal.id;
  const entry = workspace.entry(id);

  // The work item filed opens in the pane, asked for with the visit the write was made in.
  const filing = (write: () => Promise<{ workItem: { displayNumber: string } | null } | null>) => {
    const visit = workspace.visit;
    void write().then((result) => {
      if (result?.workItem) onFiled(id, result.workItem.displayNumber, visit);
    });
  };
  const accept = (projectId?: string): void => {
    filing(() => workspace.accept(id, projectId));
  };

  if (proposal.status !== 'pending') {
    return (
      <Decided
        proposal={proposal}
        busy={entry.busy}
        onFile={() => {
          filing(() => workspace.fileIt(id));
        }}
        onReconsider={() => {
          void workspace.reconsider(id);
        }}
        onOpenItem={(displayNumber) => {
          onFiled(id, displayNumber, workspace.visit);
        }}
      />
    );
  }
  if (entry.mode === 'accepting') {
    return (
      <AcceptForm
        products={products}
        entry={entry}
        onProject={(projectId) => {
          workspace.editEntry(id, { projectId });
        }}
        onAccept={accept}
        onProblem={(projectProblem) => {
          workspace.editEntry(id, { projectProblem });
        }}
        onCancel={() => {
          workspace.cancelEntry(id);
        }}
      />
    );
  }
  if (entry.mode === 'declining') {
    return (
      <DeclineForm
        entry={entry}
        onNote={(note) => {
          workspace.editEntry(id, { note });
        }}
        onDecline={() => {
          void workspace.decline(id);
        }}
        onCancel={() => {
          workspace.cancelEntry(id);
        }}
      />
    );
  }
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        type="button"
        size="sm"
        disabled={entry.busy}
        onClick={() => {
          if (proposal.changeRequestId !== null) {
            accept();
            return;
          }
          workspace.editEntry(id, {
            mode: 'accepting',
            ...(entry.projectId === '' &&
              proposal.fileInProjectId !== undefined && { projectId: proposal.fileInProjectId }),
          });
        }}
      >
        Accept
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={entry.busy}
        onClick={() => {
          workspace.editEntry(id, { mode: 'declining' });
        }}
      >
        Decline
      </Button>
    </div>
  );
}

export function ProposalDetail({
  proposal,
  products,
  workspace,
  onFiled,
}: {
  readonly proposal: WorkItemProposalWire;
  // The customer's products and their projects: where an accept files it.
  readonly products: readonly ChoiceProduct[];
  readonly workspace: Proposals;
  readonly onFiled: OnFiled;
}) {
  const headingId = useId();
  const error = workspace.entry(proposal.id).error;
  const fields = remainingFields(proposal);
  // Only the Review follow-ups System's descriptions fold; any other is shown whole, as written.
  const split =
    proposal.proposer.kind === 'system' && proposal.proposer.id === REVIEW_FOLLOW_UPS_SYSTEM_ID
      ? splitOriginalFinding(proposal.draft.description)
      : null;
  return (
    <article aria-labelledby={headingId} className="flex flex-col gap-4 p-4">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="hidden self-start @max-[920px]/split:inline-flex"
        onClick={workspace.showList}
      >
        All proposals
      </Button>
      <header className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <KindIcon kind={proposal.kind} size={16} labelled className="text-muted-foreground" />
          <h3 id={headingId} className="text-base font-semibold">
            {proposal.draft.title}
          </h3>
          <Pill className={proposalStatusChip(proposal.status)}>
            {STATUS_WORD[proposal.status]}
          </Pill>
        </div>
        <p className="text-xs text-muted-foreground" data-testid="proposal-meta">
          {`${metaParts(proposal).join(' · ')} · `}
          <RelativeTime iso={proposal.createdAt} />
        </p>
      </header>
      <section className="flex flex-col gap-1">
        <h4 className="text-xs font-medium text-muted-foreground">What</h4>
        <p className="whitespace-pre-wrap text-[13px] leading-5">
          {split === null ? proposal.draft.description : split.summary}
        </p>
        {split === null ? null : (
          // Keyed by the visit and the proposal: another selection or customer visit opens closed.
          <Disclosure
            key={`${String(workspace.visit)}:${proposal.id}`}
            summary="Reviewer's original finding"
            summaryClassName="text-xs text-muted-foreground"
            className="text-[13px]"
          >
            <p className="whitespace-pre-wrap pt-1 leading-5">{split.original}</p>
          </Disclosure>
        )}
      </section>
      <section className="flex flex-col gap-1">
        <h4 className="text-xs font-medium text-muted-foreground">Why</h4>
        <p className="whitespace-pre-wrap text-[13px] leading-5">{proposal.rationale}</p>
      </section>
      {fields.length === 0 ? null : (
        <dl className="flex flex-col gap-2 text-[13px]" aria-label="The draft as it would be filed">
          {fields.map((field) => (
            <div key={field.label} className="flex flex-col gap-0.5">
              <dt className="text-xs text-muted-foreground">{field.label}</dt>
              <dd className="whitespace-pre-wrap">{field.value}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="flex flex-col gap-2 border-t pt-3">
        <Actions proposal={proposal} products={products} workspace={workspace} onFiled={onFiled} />
        {error === null ? null : (
          <FieldHint tone="error" role="alert">
            {error}
          </FieldHint>
        )}
      </div>
    </article>
  );
}
