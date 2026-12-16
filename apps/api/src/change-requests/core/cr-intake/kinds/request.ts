// A Request: a need, shaped as one change request. Its CR kind is the type
// its form settled, or, when the form left it open, the one intake decides.

import { type RequestKind, requestKindSchema } from '@rogo/api-schemas';
import { z } from 'zod';

import type { WorkItemForIntake } from '../../../../work-tracking/core/ports/WorkItemReader.port.js';
import { crKindStated, ONE_CHANGE_REQUEST_RULES } from '../gate/proposal.js';

import type { IntakeKind, IntakeKindExample } from './kind.js';
import { settledDecisions } from './settled.js';
import { ownerShapeLine } from './shape-line.js';

// The reader's label for a Request's type (`core/work-items/kinds.ts`).
const TYPE = 'Type';

const WORDING: ReadonlyMap<string, string> = new Map([[TYPE, 'What kind of change it is']]);

// The form's words are the kind's name capitalised: Feature, Change, Chore.
function settledType(workItem: WorkItemForIntake): RequestKind | undefined {
  const value = workItem.settled.find((fact) => fact.name === TYPE)?.value.toLowerCase();
  const parsed = requestKindSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export const requestKind: IntakeKind = {
  kind: 'request',
  promptSection: (workItem, ownerShape) => {
    const type = settledType(workItem);
    return [
      `## Shaping ${workItem.displayNumber}, a Request`,
      '',
      'A Request is a need. Shape it as one change request, in the repository where the need lives.',
      type === undefined
        ? "- Its form left the type open: set the change request's kind yourself: feature, change or chore."
        : `- Its form settled the type, ${type}: set it as the change request's kind.`,
      ownerShape === undefined
        ? '- It is always one change request: answer proceed, never needs_epic, and never ask the person about Epics or how many change requests it takes. What one change request cannot cover goes in its scope.out with the reason.'
        : ownerShapeLine(ownerShape),
      '- It has no notes and no plan.',
    ].join('\n');
  },
  blocks: [],
  carried: (workItem) => settledDecisions(workItem, WORDING),
  notesSchema: z.object({}),
  gateRules: [...ONE_CHANGE_REQUEST_RULES, crKindStated],
  crKind: (workItem) => settledType(workItem),
};

export const requestExample: IntakeKindExample = { notes: {}, plan: false };
