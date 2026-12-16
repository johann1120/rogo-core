// What the pane says for each kind (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 2, "The work item pane"): each kind speaks its own language — a Bug
// says what happened and what should happen, Tech debt what it costs. The
// labels, hints and examples here; the rules are the api's (`kinds.ts`).

import { GUIDANCE_LABEL, type WorkItemKind } from '@rogo/api-schemas';

export interface TextFieldSpec {
  // The draft's key.
  key: string;
  label: string;
  hint: string;
  required?: boolean;
}

export interface KindForm {
  // The title field's example.
  example: string;
  description: TextFieldSpec;
  // Written below the description, always shown.
  own: readonly TextFieldSpec[];
  // Folded behind a "+ label" button until added, always shown once filled.
  folded: readonly TextFieldSpec[];
  // "Done when": every kind but an Initiative.
  doneWhen: { placeholder: string } | null;
}

export const DONE_WHEN_HINT =
  'One per line; each becomes an acceptance criterion on the change request. Leave it empty and intake will ask.';

// The proposed approach (_plans/plans-in-rogo-work-units.md, 1.6), folded on every kind one change
// request designs: kept apart from what is needed, so design can tell the two apart.
const GUIDANCE: TextFieldSpec = {
  key: 'guidance',
  label: GUIDANCE_LABEL,
  hint: 'How you would build it: design follows these steps unless the code says otherwise, and says why where it departs.',
};

export const KIND_FORM: Record<WorkItemKind, KindForm> = {
  initiative: {
    example: 'e.g. Audit trail across Rogo and Rogo Admin',
    description: {
      key: 'description',
      label: 'Outcome',
      hint: 'What is true when it is done.',
      required: true,
    },
    own: [
      { key: 'successMeasure', label: 'Success measure', hint: 'How you will know it worked.' },
    ],
    folded: [],
    doneWhen: null,
  },
  epic: {
    example: 'e.g. Evidence events from the pipeline',
    description: { key: 'description', label: 'Goal', hint: 'What it delivers.', required: true },
    own: [],
    folded: [
      {
        key: 'outOfScope',
        label: 'Out of scope',
        hint: "Becomes the change requests' out-of-scope list.",
      },
    ],
    doneWhen: { placeholder: 'What must be true' },
  },
  request: {
    example: 'e.g. Let an operator reopen a closed change request',
    description: {
      key: 'description',
      label: "What's needed",
      hint: 'The need, in the words of whoever asked.',
      required: true,
    },
    own: [],
    folded: [
      { key: 'why', label: 'Why it matters', hint: 'Who it helps, and what it unblocks.' },
      GUIDANCE,
    ],
    doneWhen: { placeholder: 'What must be true' },
  },
  bug: {
    example: 'e.g. Facts are lost when the worker restarts',
    description: {
      key: 'description',
      label: 'What happened',
      hint: 'What you saw, and where.',
      required: true,
    },
    own: [
      {
        key: 'expected',
        label: 'What should happen',
        hint: 'The fix is checked against this.',
        required: true,
      },
      {
        key: 'steps',
        label: 'Steps to reproduce',
        hint: 'Numbered steps someone else can follow.',
      },
    ],
    folded: [
      {
        key: 'evidence',
        label: 'Evidence',
        hint: 'Links to logs, traces, correlation ids or screenshots.',
      },
      { key: 'proposedFix', label: 'Proposed fix', hint: 'How you would fix it, if you know.' },
      GUIDANCE,
    ],
    doneWhen: { placeholder: 'What must be true once it is fixed' },
  },
  tech_debt: {
    example: 'e.g. Session service reads the change request in 40 places',
    description: {
      key: 'description',
      label: 'What it is',
      hint: 'What the debt is, and where it lives.',
      required: true,
    },
    own: [
      {
        key: 'cost',
        label: 'What it costs',
        hint: 'What carrying it slows down or puts at risk.',
        required: true,
      },
    ],
    folded: [
      { key: 'proposedFix', label: 'Proposed fix', hint: 'How you would pay it down.' },
      GUIDANCE,
    ],
    doneWhen: { placeholder: 'What must be true' },
  },
};

export const REQUEST_TYPE_OPTIONS = [
  { value: 'feature', label: 'Feature' },
  { value: 'change', label: 'Change' },
  { value: 'chore', label: 'Chore' },
  { value: '', label: 'Let intake decide' },
] as const;

export const TECH_DEBT_CATEGORIES = [
  'code',
  'design',
  'tests',
  'dependencies',
  'docs',
  'operations',
  'security',
] as const;
