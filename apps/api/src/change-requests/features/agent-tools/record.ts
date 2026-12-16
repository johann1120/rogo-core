// The record's run tools (model-step-tools 5.1): `cr_record` — one part of the change request's
// record, read by its owner (`readCrPart`), within the run's upstream by accepted id and its own
// attempts. The same core function the operator's `cr_record` calls (two thin wrappers, one name).
// Presentation only.

import { z } from 'zod';

import { pagedResult } from '../../../agent-execution/core/ports/session-tool-pager.js';
import { ToolCallRefusedError } from '../../../agent-execution/core/ports/session-tools.js';
import { CR_PARTS, type CrPart, CrPartRefused } from '../../core/deliverables/cr-parts.js';
import { crRunTool } from '../../core/run-tools/run-facts.js';

export const crRecordTool = crRunTool({
  name: 'cr_record',
  description:
    "Read one part of this change request's record instead of opening Rogo's files: `design`, " +
    '`detailed_design` or `plan` (its parts, or one by `id` — `P1.S2`), `delivery` or `verdict` ' +
    'of an upstream record by `id`, `round_diff` (what changed since a delivery `id`), `intake`, ' +
    '`assessment` (a file by `id`), `verification`, or a whole `record`. Only your upstream and ' +
    'your own attempts are readable. A long answer is paged: `page` set to `next`.',
  inputShape: {
    part: z.enum(CR_PARTS),
    id: z.string().min(1).max(200).optional(),
    page: z.string().max(20).optional(),
  },
  needs: ['crRecord', 'responseLimit'],
  bind: (facts) => async (input) => {
    const id = typeof input['id'] === 'string' ? input['id'] : undefined;
    try {
      const answer = await facts.crRecord(input['part'] as CrPart, id);
      return pagedResult(
        answer,
        facts.responseLimit,
        typeof input['page'] === 'string' ? input['page'] : null,
      );
    } catch (error) {
      if (error instanceof CrPartRefused) throw new ToolCallRefusedError(error.message);
      throw error;
    }
  },
});

// `phase_steps` (model-step-tools 8.4): the developer's plan phase, step by step, as the plan file
// holds it now, with what the phase's earlier attempts reported (`phaseStepsOf`).
export const phaseStepsTool = crRunTool({
  name: 'phase_steps',
  description:
    "Your plan phase's steps as the plan file holds them now — what each does, its files, its " +
    'doneMeans, its status and note — and the status and note each earlier attempt of this phase ' +
    'submitted for it.',
  inputShape: {
    page: z
      .string()
      .max(20)
      .optional()
      .describe('Only to read on: the `next` an earlier answer returned.'),
  },
  needs: ['phaseSteps', 'responseLimit'],
  bind: (facts) => async (input) =>
    pagedResult(
      await facts.phaseSteps(),
      facts.responseLimit,
      typeof input['page'] === 'string' ? input['page'] : null,
    ),
});
