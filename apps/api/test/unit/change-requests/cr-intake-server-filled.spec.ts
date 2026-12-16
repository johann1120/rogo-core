// What Rogo fills in a change request intake's proposal (model-step-tools 2.2): each proposed
// change request's acceptance criteria numbered `R<n>-AC<k>` on the submit and the draft paths, the
// model shown criteria with no id, and `notes` advertised as the intake's kind's own schema.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { crIntakeContract } from '../../../src/change-requests/core/cr-intake/contract.js';
import { bugNotesSchema } from '../../../src/change-requests/core/cr-intake/kinds/bug.js';
import {
  advertisedProposalSchema,
  INTAKE_KIND_PARAMETER,
  INTAKE_PURPOSE_PARAMETER,
  numberProposalCriteria,
} from '../../../src/change-requests/core/cr-intake/server-filled.js';
import { buildIntakeTools } from '../../../src/change-requests/core/cr-intake/tools.js';

function toolShape(stepParameters: Record<string, unknown>, tool: string): z.ZodRawShape {
  const config = buildIntakeTools({
    owner: { kind: 'feature', feature: 'cr_intake', id: 'intake-1', customerId: 'customer-1' },
    workspace: { cwd: '/nonexistent/intake', readOnlyDirs: [] },
    mergeDraft: () => Promise.resolve(),
    priorOutputs: {},
    stepParameters,
  });
  const found = config.sessionTools.tools.find((t) => t.name === tool);
  if (found === undefined) throw new Error(`no ${tool}`);
  return found.inputSchema;
}

const CRITERION = { criterion: 'An invoice for VAT number GB123 shows GB123.', shape: 'example' };

describe('acceptance criteria numbered by Rogo', () => {
  it("numbers each proposed change request's criteria by position, whatever was sent", () => {
    const raw = {
      changeRequests: [
        {
          key: 'a',
          requirements: [
            { id: 'R1', acceptanceCriteria: [{ ...CRITERION, id: 'AC1' }, CRITERION] },
            { id: 'R2', acceptanceCriteria: [{ ...CRITERION, id: 'AC5' }] },
          ],
        },
        { key: 'b', requirements: [{ id: 'R1', acceptanceCriteria: [CRITERION] }] },
      ],
    };
    const numbered = numberProposalCriteria(raw) as typeof raw;
    const ids = numbered.changeRequests.map((cr) =>
      cr.requirements.map((r) => r.acceptanceCriteria.map((c) => (c as { id?: string }).id)),
    );
    expect(ids).toEqual([[['R1-AC1', 'R1-AC2'], ['R2-AC1']], [['R1-AC1']]]);
  });

  it('is the contract’s normalise; a shape it does not know is left for the schema', () => {
    expect(crIntakeContract.normalise?.({ changeRequests: 'x' }, {} as never)).toEqual({
      changeRequests: 'x',
    });
  });
});

describe('what the model is asked for', () => {
  it('a criterion with no id, on the submit and the draft tools', () => {
    for (const tool of ['submit_proposal', 'update_proposal']) {
      const parsed = z.object(toolShape({}, tool)).safeParse({
        changeRequests: [
          { key: 'a', requirements: [{ id: 'R1', acceptanceCriteria: [CRITERION] }] },
        ],
      });
      const issues = parsed.success ? [] : parsed.error.issues.map((i) => i.path.join('.'));
      expect(
        issues.filter((path) => path.includes('acceptanceCriteria.0.id')),
        tool,
      ).toEqual([]);
    }
    const advertised = JSON.stringify(
      z.toJSONSchema(advertisedProposalSchema(), { io: 'input', unrepresentable: 'any' }),
    );
    expect(advertised).toContain('send no id');
  });

  it("`notes` as the run's kind takes them: a Bug's cause is an object, not a string", () => {
    const bug = { [INTAKE_KIND_PARAMETER]: 'bug', [INTAKE_PURPOSE_PARAMETER]: 'shape' };
    for (const tool of ['submit_proposal', 'update_proposal']) {
      const notes = toolShape(bug, tool)['notes'];
      expect(notes, tool).toBeDefined();
      expect(
        JSON.stringify(z.toJSONSchema(notes as z.ZodType, { io: 'input', unrepresentable: 'any' })),
        tool,
      ).toContain('cause');
    }
    expect(bugNotesSchema.safeParse({ cause: 'a string' }).success).toBe(false);
    // A run that did not say its kind keeps the free record.
    expect(toolShape({}, 'submit_proposal')['notes']).toBeDefined();
  });
});
