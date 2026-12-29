// What the proposals dialog says about one proposal (CR-9): its one-line summary and source for
// the list's row, the provenance said once for the detail's meta line, the draft's fields beyond
// its title and description in the form's order, and why a write was refused. Pure, so the row
// and the detail derive the same words.

import type { WorkItemProposalKind, WorkItemProposalWire } from '@rogo/api-schemas';
import { firstLine } from '@rogo/api-schemas/primitives';

import { BrowserApiError } from '@/shared/lib/browserApi';

import { KIND_FORM } from './kindForm';

export const STATUS_WORD = {
  pending: 'Proposed',
  accepted: 'Accepted',
  declined: 'Declined',
} as const;

// The description's first line that says anything.
export function summaryLine(proposal: WorkItemProposalWire): string {
  return firstLine(proposal.draft.description);
}

// Who proposed it: a person by their sub, a System by its name.
export function proposerName(proposal: WorkItemProposalWire): string {
  return proposal.proposer.kind === 'person' ? proposal.proposer.sub : proposal.proposer.name;
}

// Where it came from, for the row: its change request, else who proposed it.
export function sourceOf(proposal: WorkItemProposalWire): string {
  return proposal.changeRequestRef ?? proposerName(proposal);
}

// The provenance, each fact once: who proposed it, which of a System's bots, and its change
// request. A value equal to one already said is left out, as is one that is not there.
export function metaParts(proposal: WorkItemProposalWire): string[] {
  const parts = [
    proposerName(proposal),
    proposal.proposedBy,
    proposal.changeRequestRef === null ? null : `from ${proposal.changeRequestRef}`,
  ];
  const said: string[] = [];
  for (const part of parts) {
    if (part === null || part.trim() === '' || said.includes(part)) continue;
    said.push(part);
  }
  return said;
}

type DraftKey = Exclude<keyof WorkItemProposalWire['draft'], 'title' | 'description'>;

interface FieldSpec {
  readonly key: DraftKey;
  readonly label: string;
}

const DONE_WHEN: FieldSpec = { key: 'acceptanceCriteria', label: 'Done when' };

// The form's own words for a text field of the kind.
function formField(kind: WorkItemProposalKind, key: DraftKey): FieldSpec {
  // eslint-disable-next-line security/detect-object-injection -- kind is a closed union
  const form = KIND_FORM[kind];
  const label = [...form.own, ...form.folded].find((field) => field.key === key)?.label ?? key;
  return { key, label };
}

// Every field the draft may carry beyond its title and description, in the form's order.
const REMAINING: Readonly<Record<WorkItemProposalKind, readonly FieldSpec[]>> = {
  request: [formField('request', 'why'), DONE_WHEN, { key: 'requestType', label: 'Type' }],
  bug: [
    formField('bug', 'expected'),
    formField('bug', 'steps'),
    { key: 'environment', label: 'Environment' },
    formField('bug', 'evidence'),
    formField('bug', 'proposedFix'),
    DONE_WHEN,
    { key: 'severity', label: 'Severity' },
  ],
  tech_debt: [
    formField('tech_debt', 'cost'),
    formField('tech_debt', 'proposedFix'),
    { key: 'foundIn', label: 'Found in' },
    DONE_WHEN,
    { key: 'category', label: 'Category' },
  ],
};

// The draft as it would be filed, past what the detail already leads with: its fields as the
// form labels them, in its order, the empty ones left out.
export function remainingFields(
  proposal: WorkItemProposalWire,
): { label: string; value: string }[] {
  const draft = proposal.draft;
  const files = draft.attachmentIds?.length ?? 0;
  return [
    ...REMAINING[proposal.kind].flatMap(({ key, label }) => {
      // eslint-disable-next-line security/detect-object-injection -- a fixed key of the table above
      const value = draft[key];
      return typeof value !== 'string' || value.trim() === '' ? [] : [{ label, value }];
    }),
    ...(files === 0 ? [] : [{ label: 'Files', value: `${String(files)} attached` }]),
  ];
}

// Why a write was refused, in a line; the problem with the project said beside its field.
export function refusalOf(error: unknown): { message: string | null; project: string | null } {
  if (!(error instanceof BrowserApiError)) {
    return { message: 'It was not saved: the request failed. Try again.', project: null };
  }
  const problems =
    (error.details as { problems?: { field: string; message: string }[] } | null)?.problems ?? [];
  const project = problems.find((p) => p.field === 'projectIds')?.message ?? null;
  const others = problems.filter((p) => p.field !== 'projectIds').map((p) => p.message);
  if (others.length > 0) return { message: others.join(' '), project };
  return { message: project === null ? error.message : null, project };
}
