// A Bug: behaviour that is wrong today. Reproduce it from the evidence where
// it can be, state the cause, and shape the fix as one change request of kind
// `bug`. Its first "Done when" line, DW1, is What should happen: the fix is
// checked against it.

import { z } from 'zod';

import { missingCitations } from '../gate/per-cr.js';
import { ONE_CHANGE_REQUEST_RULES, proposalRepositoryIds } from '../gate/proposal.js';
import type { GateRule } from '../gate/rules.js';

import type { IntakeKind, IntakeKindExample } from './kind.js';
import { settledDecisions } from './settled.js';
import { ownerShapeLine } from './shape-line.js';

export const bugNotesSchema = z.object({
  reproduced: z
    .enum(['yes', 'no', 'not_tried'])
    .describe('Whether you reproduced the bug from its evidence: yes, no, or not_tried.'),
  cause: z
    .object({
      description: z.string().min(1).max(600),
      citation: z
        .string()
        .min(1)
        .max(200)
        .describe(
          'Where the cause is: a path or path:line in the checkout, of a file that exists.',
        ),
    })
    .optional()
    .describe('What goes wrong, and where.'),
  why: z
    .string()
    .min(1)
    .max(600)
    .optional()
    .describe('When reproduced is no and the cause is not found: why.'),
});

const WORDING: ReadonlyMap<string, string> = new Map([['Severity', 'How severe the bug is']]);

// A cause with a citation, or `reproduced: no` with why. Only when the
// proposal shapes change requests: a Bug found to be a duplicate owes no cause.
const causeStated: GateRule = (proposal, ctx) => {
  const { outcome } = proposal.verdict;
  if (outcome !== 'proceed' && outcome !== 'needs_epic') return [];
  const parsed = bugNotesSchema.safeParse(proposal.notes);
  // Notes that do not parse are the notes rule's finding.
  if (!parsed.success) return [];
  const { reproduced, cause, why } = parsed.data;
  if (cause === undefined) {
    if (reproduced === 'no' && (why?.trim() ?? '') !== '') return [];
    return [
      {
        where: 'proposal',
        rule: 'bug_cause_missing',
        message:
          'State the cause in notes.cause: what goes wrong, with a citation (a path or path:line). When you cannot find it, set notes.reproduced to no and say why in notes.why.',
      },
    ];
  }
  // The cause is a claim about the code as it is today, as a currentBehavior
  // citation is: checked in the checkouts where the fix goes.
  const repositories = proposalRepositoryIds(proposal);
  const checkouts = repositories.flatMap((id) => {
    const listing = ctx.listings.get(id);
    return listing === undefined ? [] : [listing];
  });
  if (checkouts.length === 0) return [];
  const found = checkouts.some(
    (listing) => missingCitations([cause.citation], listing).length === 0,
  );
  if (found) return [];
  return [
    {
      where: 'proposal',
      rule: 'bug_cause_citation_missing',
      message: `notes.cause cites ${cause.citation}, which does not exist in the checkout the fix goes in. Cite a file that exists today, as a bare path or path:line.`,
    },
  ];
};

export const bugKind: IntakeKind = {
  kind: 'bug',
  promptSection: (workItem, ownerShape) => {
    const expected = workItem.doneWhen[0];
    return [
      `## Shaping ${workItem.displayNumber}, a Bug`,
      '',
      'A Bug is behaviour that is wrong today. Shape the fix as one change request, of kind bug.',
      '- Reproduce it from the evidence where you can: its steps, environment and evidence, then the code path they lead to. Record in notes.reproduced whether you did: yes, no, or not_tried.',
      '- State the cause in notes.cause: what goes wrong, with a citation (a path or path:line in the checkout, of a file that exists).',
      '- When you cannot find the cause, set notes.reproduced to no and say why in notes.why.',
      ...(expected === undefined
        ? []
        : [
            `- ${expected.id} is What should happen: "${expected.text}". The fix is checked against it.`,
          ]),
      ownerShape === undefined
        ? '- It is always one change request: answer proceed, never needs_epic, and never ask the person about Epics. What the fix cannot cover goes in its scope.out with the reason.'
        : ownerShapeLine(ownerShape),
    ].join('\n');
  },
  blocks: [],
  carried: (workItem) => settledDecisions(workItem, WORDING),
  notesSchema: bugNotesSchema,
  gateRules: [...ONE_CHANGE_REQUEST_RULES, causeStated],
  crKind: () => 'bug',
};

export const bugExample: IntakeKindExample = {
  notes: { reproduced: 'no', why: 'The Null intake reads no code and runs nothing.' },
  plan: false,
};
