// Baseline of one change request's functional areas BEFORE the CR functional area list
// (_plans/mvp-rework/15-functional-domain-gates.md, 15.1): what intake classified, what lands on
// the CR row's `metadata.areas` and what the phase commit's scope verdict judges against (the
// intake read is intake-classification-baseline.spec.ts's, the `mapProposal` promotion
// unit/governance/promote-map.spec.ts's). Pinned on a central map shaped like
// `sample-repo`'s (`make-fixture-repo.sh`).
//
// 15 replaces the list's storage and its writers for a CR created after it; this pins the pre-15
// path, which a CR without an intake revision keeps (the plan, "CRs from before 15"). Cases that
// 15 changes for a new CR are said where they are.

import type { CompiledAreaIndex } from '@rogo/api-schemas';
import { projectFunctionalAreas } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { nullRequestIntakePayload } from '../../../src/change-requests/core/activities/request-intake/null-payload.js';
import { areasFromPriorOutputs } from '../../../src/change-requests/core/domain/cr-areas.js';
import {
  classificationOf,
  recordOf,
} from '../../../src/change-requests/core/pipeline/intake-result-writer.js';
import { designProposedAreas } from '../../../src/change-requests/core/structured-contract/prior-outputs.js';
import { compileAreaIndexFromFiles } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import { checkContainment } from '../../../src/governance/core/code-map-driven-governance/containment.js';

const LIST = `functionalAreas:
  - id: sample-app
    name: Sample App
    purpose: The fixture application as a whole.
  - id: arithmetic
    name: Arithmetic
    purpose: Adding numbers up and showing the answer.
    parent: sample-app
  - id: reliability
    name: Reliability
    purpose: Refusing bad input with a clear error.
    parent: sample-app
  - id: styling
    name: Look and feel
    purpose: How output is presented.
    crossCutting: true
  - id: shared
    name: Shared
    purpose: Packaging, tooling, docs.
    crossCutting: true
hubs: []
`;

const MAP: Record<string, string> = {
  '_rogo/functional-area-list.yaml': LIST,
  '_rogo/policy.yaml': 'functionalAreas: [shared]\nsensitivity: normal\n',
  'src/_rogo/policy.yaml': 'functionalAreas: [arithmetic]\n',
  'src/validation/_rogo/policy.yaml': 'functionalAreas: [reliability]\n',
};

function reader(files: Record<string, string>): (relPath: string) => Promise<string | null> {
  return (relPath) => Promise.resolve(new Map(Object.entries(files)).get(relPath) ?? null);
}

async function compile(files: Record<string, string>): Promise<CompiledAreaIndex> {
  return compileAreaIndexFromFiles(Object.keys(files), reader(files));
}

// The fixture CR: intake names `arithmetic` primary and `reliability` touched.
const INTAKE = {
  ...nullRequestIntakePayload('minimal'),
  areas: [
    { area: 'arithmetic', role: 'primary' as const, reason: 'it adds numbers' },
    { area: 'reliability', role: 'touched' as const, reason: 'it refuses bad input' },
  ],
};

describe('the CR functional areas before the list (15.1 baseline)', () => {
  it('metadata.areas: the projection of the intake list — `{ area, role, reason, status }`', () => {
    // Intended diff (15.3): before, `classificationOf` put the intake areas on the metadata as
    // given; now it returns revision 1 of the list, which the list's one writer projects there.
    const classified = classificationOf(INTAKE, null);
    expect(classified.metadata).toEqual({ kind: INTAKE.request.kind });
    expect(projectFunctionalAreas(classified.functionalAreas)).toEqual([
      { area: 'arithmetic', role: 'primary', reason: 'it adds numbers', status: 'existing' },
      { area: 'reliability', role: 'touched', reason: 'it refuses bad input', status: 'existing' },
    ]);
  });

  it('scope verdict: expected = intake areas + the design’s proposed areas; an off-area file is a fact', async () => {
    const proposed = {
      request_intake: recordOf(INTAKE),
      solution_architect: { proposedAreas: ['rounding'] },
    };
    expect(designProposedAreas(proposed)).toEqual(['rounding']);
    const areas = areasFromPriorOutputs(proposed);
    expect(areas).not.toBeNull();
    const expected = areas === null ? null : { ...areas, touched: [...areas.touched, 'rounding'] };

    const index = await compile(MAP);
    const verdict = checkContainment(
      ['src/add.ts', 'src/validation/check.ts', 'README.md', 'docs/guide.md'],
      expected,
      index,
    );
    expect(verdict).toMatchObject({
      kind: 'checked',
      expectedAreas: ['arithmetic', 'reliability', 'rounding'],
      inScope: 2,
      outOfScope: 2,
      // A root-default file is `unclaimed` on a central map (labels.ts isUnclaimed).
      unexpectedAreas: ['unclaimed'],
    });
  });
});
