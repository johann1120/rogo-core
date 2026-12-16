// Tech debt: a cost the code carries today. Shaped as one change request of
// kind `chore`, with the approach and what it trades, both in its notes.

import { z } from 'zod';

import { ONE_CHANGE_REQUEST_RULES } from '../gate/proposal.js';

import type { IntakeKind, IntakeKindExample } from './kind.js';
import { settledDecisions } from './settled.js';
import { ownerShapeLine } from './shape-line.js';

// Both required: the notes rule refuses a proposal without either.
export const techDebtNotesSchema = z.object({
  approach: z.string().trim().min(1).max(600).describe('How the debt is paid down.'),
  tradeoff: z
    .string()
    .trim()
    .min(1)
    .max(600)
    .describe('What the approach trades: what it costs, risks or gives up.'),
});

const WORDING: ReadonlyMap<string, string> = new Map([['Category', 'What kind of debt it is']]);

export const techDebtKind: IntakeKind = {
  kind: 'tech_debt',
  promptSection: (workItem, ownerShape) =>
    [
      `## Shaping ${workItem.displayNumber}, a Tech debt item`,
      '',
      'Tech debt is a cost the code carries today. Shape paying it down as one change request, of kind chore.',
      '- Say how in notes.approach, and what that approach trades (what it costs, risks or gives up) in notes.tradeoff.',
      '- Its form says what carrying it costs and may propose a fix: take the fix as a starting point, not as decided.',
      ownerShape === undefined
        ? '- It is always one change request: answer proceed, never needs_epic, and never ask the person about Epics. What it cannot cover goes in its scope.out with the reason.'
        : ownerShapeLine(ownerShape),
    ].join('\n'),
  blocks: [],
  carried: (workItem) => settledDecisions(workItem, WORDING),
  notesSchema: techDebtNotesSchema,
  gateRules: [...ONE_CHANGE_REQUEST_RULES],
  crKind: () => 'chore',
};

export const techDebtExample: IntakeKindExample = {
  notes: {
    approach: 'Pay the debt down in one change, where the work item says it lives.',
    tradeoff: 'The area is changed while it lands, so other work in it waits for the merge.',
  },
  plan: false,
};
