// The one read of the design triage both design levels make (plan-review-on-the-shared-doer-
// reviewer-base 2.7, inventory §7.5): its hoisted depth and, off its payload, the points it must
// cover, its demanded analyses and the places it said the work is.

import { describe, expect, it } from 'vitest';

import { designTriageFacts } from '../../../src/change-requests/core/structured-contract/prior-outputs.js';

const TRIAGE = {
  shape: 'structured',
  contractId: 'design_triage@1',
  depth: 'full',
  payload: {
    depth: 'full',
    mustCover: [
      { id: 'M1', point: 'the rounding rule', location: 'src/money/round.ts:12' },
      { id: 'M2', point: 'the ledger', location: '' },
    ],
    requiredAnalyses: [{ kind: 'failure_modes' }, { kind: 'stride' }, { kind: 'failure_modes' }],
    risks: [{ location: 'src/money/round.ts' }, { location: 'src/ledger/post.ts#L3' }, {}],
  },
};

describe('designTriageFacts', () => {
  it('reads the hoisted depth and the payload facts, each analysis and location once', () => {
    expect(designTriageFacts({ design_triage: TRIAGE }, 'solution_design')).toEqual({
      depth: 'full',
      mustCover: [
        { id: 'M1', point: 'the rounding rule' },
        { id: 'M2', point: 'the ledger' },
      ],
      requiredAnalyses: ['failure_modes', 'stride'],
      locations: ['src/money/round.ts', 'src/ledger/post.ts'],
    });
  });

  it('reads a triage with no payload facts as none', () => {
    expect(
      designTriageFacts({ design_triage: { depth: 'minimal', payload: {} } }, 'detailed_design'),
    ).toEqual({ depth: 'minimal', mustCover: [], requiredAnalyses: [], locations: [] });
  });

  it('fails loud, naming the step, when no triage set a depth', () => {
    expect(() => designTriageFacts({}, 'detailed_design')).toThrow(
      /^detailed_design requires the design_triage prior output with a hoisted depth of 'minimal' or 'full'.*Got: undefined$/,
    );
    expect(() =>
      designTriageFacts({ design_triage: { ...TRIAGE, depth: 'deep' } }, 'solution_design'),
    ).toThrow(/^solution_design requires .* Got: "deep"$/);
  });
});
