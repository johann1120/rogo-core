// The told assurance level a change request's assignments resolve at is read off the design
// triage's output through the workflow's one reader of routing facts, `projectStepOutput`
// (plan-review-on-the-shared-doer-reviewer-base 2.4): `forWorkflow.assuranceLevel` first, the
// flat record's top-level key after.

import { afterEach, describe, expect, it } from 'vitest';
import {
  resolveAssignmentForChangeRequest,
  toldAssuranceLevel,
} from '../../../src/agent-execution/core/assignments/resolve-for-change-request.js';
import {
  registerEffectiveAgentResolver,
  resetEffectiveAgentResolver,
} from '../../../src/agent-execution/core/ports/EffectiveAgentResolver.port.js';
import type { ResolveAgentInput } from '../../../src/change-requests/core/domain/inputs.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';

function triageOutput(output: Record<string, unknown> | null): string[] {
  const asked: string[] = [];
  registerPriorOutputReader({
    latestOutput: (_crId, activityType) => {
      asked.push(activityType);
      return Promise.resolve(output);
    },
    latestOutputsPerPhase: () => Promise.resolve([]),
    latestCrLevelOutput: () => Promise.resolve(null),
  });
  return asked;
}

afterEach(() => {
  resetPriorOutputReader();
  resetEffectiveAgentResolver();
});

describe('toldAssuranceLevel (the change request’s)', () => {
  it('reads a flat triage record’s top-level level, as it always did', async () => {
    const asked = triageOutput({ shape: 'design_triage', assuranceLevel: 3, depth: 'full' });
    expect(await toldAssuranceLevel('cr-1')).toBe(3);
    expect(asked).toEqual(['design_triage']);
  });

  it('reads the level from forWorkflow first', async () => {
    triageOutput({ forWorkflow: { assuranceLevel: 1 } });
    expect(await toldAssuranceLevel('cr-1')).toBe(1);
    triageOutput({ assuranceLevel: 3, forWorkflow: { assuranceLevel: 2 } });
    expect(await toldAssuranceLevel('cr-1')).toBe(2);
  });

  it('is not told when the triage has not run or states no level it knows', async () => {
    triageOutput(null);
    expect(await toldAssuranceLevel('cr-1')).toBeUndefined();
    triageOutput({ forWorkflow: { assuranceLevel: 'high' } });
    expect(await toldAssuranceLevel('cr-1')).toBeUndefined();
  });

  it('hands the resolver the level forWorkflow states', async () => {
    triageOutput({ forWorkflow: { assuranceLevel: 3 } });
    const inputs: ResolveAgentInput[] = [];
    registerEffectiveAgentResolver({
      resolve: (input) => {
        inputs.push(input);
        return Promise.resolve(null);
      },
    });
    await resolveAssignmentForChangeRequest({
      activityType: 'solution_architect',
      repositoryId: 'repo',
      changeRequestId: 'cr-1',
    });
    expect(inputs).toEqual([
      {
        activityType: 'solution_architect',
        repositoryId: 'repo',
        changeRequestId: 'cr-1',
        assuranceLevel: 3,
      },
    ]);
  });
});
