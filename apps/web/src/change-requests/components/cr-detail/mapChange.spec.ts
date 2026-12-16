// `deriveMapChange` — pure selector, no rendering. Fixtures are built with
// real `.parse()` calls against `mapProposalSchema` / `scopeVerdictSchema` so
// a spec never encodes a shape the real schemas would reject.

import { mapProposalSchema, scopeVerdictSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { changeRequest, record, snapshot } from '../../../shared/lib/__fixtures__/snapshot';

import { deriveMapChange } from './mapChange';

// A minimal, schema-valid `add` map proposal for the given area id — the
// `mapProposal[]` shape `submit_design` writes onto its own record.
function addProposal(functionalArea: string) {
  return mapProposalSchema.parse({
    kind: 'add',
    dir: `apps/api/src/features/${functionalArea}`,
    functionalArea,
    name: 'A new area',
    purpose: 'Owns something nothing else owns yet.',
    reason: 'No existing area is the right home for this.',
  });
}

function architectRecord(areas: readonly string[]) {
  return record({
    id: 'rec-architect',
    activityType: 'solution_architect',
    outputData: {
      submitted: { mapProposal: areas.map((area) => addProposal(area)) },
    },
  });
}

function checkedCommitterRecord(unexpectedAreas: readonly string[]) {
  return record({
    id: 'rec-committer',
    activityType: 'phase_committer',
    outputData: {
      scopeVerdict: scopeVerdictSchema.parse({
        kind: 'checked',
        expectedAreas: ['billing'],
        files: [],
        inScope: 0,
        outOfScope: unexpectedAreas.length,
        unexpectedAreas,
      }),
    },
  });
}

describe('deriveMapChange', () => {
  // 15-functional-domain-gates (15.10): a design with the change request's functional area list
  // names its new and amended functional areas there.
  it('reads the new and amended entries of a design’s functional area list', () => {
    const snap = snapshot({
      changeRequest: changeRequest(),
      crActivityRecords: [
        record({
          id: 'rec-architect',
          activityType: 'solution_architect',
          outputData: {
            payload: {
              mapProposal: [],
              functionalAreas: [
                { status: 'existing', functionalAreaId: 'billing', role: 'primary', reason: 'r' },
                {
                  status: 'new',
                  functionalAreaId: 'reporting-exports',
                  role: 'touched',
                  reason: 'r',
                  name: 'Exports',
                  purpose: 'Exports reports.',
                },
              ],
            },
          },
        }),
      ],
    });
    expect(deriveMapChange(snap, checkedCommitterRecord(['reporting-exports', 'billing']))).toEqual(
      { areas: ['reporting-exports'] },
    );
  });

  it('returns null when no unexpected area overlaps the design proposal', () => {
    const snap = snapshot({
      changeRequest: changeRequest(),
      crActivityRecords: [architectRecord(['reporting-exports'])],
    });
    const result = deriveMapChange(snap, checkedCommitterRecord(['some-other-area']));
    expect(result).toBeNull();
  });

  it('returns the overlapping area when one unexpected area matches the proposal', () => {
    const snap = snapshot({
      changeRequest: changeRequest(),
      crActivityRecords: [architectRecord(['reporting-exports'])],
    });
    const result = deriveMapChange(snap, checkedCommitterRecord(['reporting-exports']));
    expect(result).toEqual({ areas: ['reporting-exports'] });
  });

  it('returns null when there is no solution_architect record', () => {
    const snap = snapshot({
      changeRequest: changeRequest(),
      crActivityRecords: [],
    });
    const result = deriveMapChange(snap, checkedCommitterRecord(['reporting-exports']));
    expect(result).toBeNull();
  });

  it('returns null when the scope verdict is unclassified', () => {
    const snap = snapshot({
      changeRequest: changeRequest(),
      crActivityRecords: [architectRecord(['reporting-exports'])],
    });
    const committer = record({
      activityType: 'phase_committer',
      outputData: {
        scopeVerdict: scopeVerdictSchema.parse({
          kind: 'unclassified',
          reason: 'no classification',
          changedFiles: 3,
        }),
      },
    });
    expect(deriveMapChange(snap, committer)).toBeNull();
  });

  it('returns null when the scope verdict is unavailable', () => {
    const snap = snapshot({
      changeRequest: changeRequest(),
      crActivityRecords: [architectRecord(['reporting-exports'])],
    });
    const committer = record({
      activityType: 'phase_committer',
      outputData: {
        scopeVerdict: scopeVerdictSchema.parse({
          kind: 'unavailable',
          reason: 'diff could not be read',
        }),
      },
    });
    expect(deriveMapChange(snap, committer)).toBeNull();
  });

  it('returns null when the committer record is null', () => {
    const snap = snapshot({
      changeRequest: changeRequest(),
      crActivityRecords: [architectRecord(['reporting-exports'])],
    });
    expect(deriveMapChange(snap, null)).toBeNull();
  });

  it('carries every overlapping area when more than one matches', () => {
    const snap = snapshot({
      changeRequest: changeRequest(),
      crActivityRecords: [architectRecord(['reporting-exports', 'billing-jobs'])],
    });
    const result = deriveMapChange(
      snap,
      checkedCommitterRecord(['reporting-exports', 'billing-jobs', 'unrelated-area']),
    );
    expect(result).toEqual({ areas: ['reporting-exports', 'billing-jobs'] });
  });

  it('uses the latest solution_architect record when there were multiple attempts', () => {
    const snap = snapshot({
      changeRequest: changeRequest(),
      crActivityRecords: [
        architectRecord(['stale-proposal']),
        record({
          id: 'rec-architect-2',
          activityType: 'solution_architect',
          outputData: { submitted: { mapProposal: [addProposal('reporting-exports')] } },
        }),
      ],
    });
    const result = deriveMapChange(snap, checkedCommitterRecord(['stale-proposal']));
    expect(result).toBeNull();
  });

  // functional-area-hierarchy 2.7: a proposal may have no folder, and an
  // amendment may point a folder at an existing functional area — code
  // landing under either id is the design's doing. One entry the schema no
  // longer accepts does not hide the others.
  it('reads a folderless addition and a pointing amendment, entry by entry', () => {
    const snap = snapshot({
      changeRequest: changeRequest(),
      crActivityRecords: [
        record({
          id: 'rec-architect',
          activityType: 'solution_architect',
          outputData: {
            submitted: {
              mapProposal: [
                mapProposalSchema.parse({
                  kind: 'add',
                  functionalArea: 'retrying-a-step',
                  name: 'Retrying a step',
                  purpose: 'Runs a failed step again.',
                  parent: 'running-steps',
                  reason: 'A capability of its own.',
                }),
                { kind: 'add', functionalArea: 'not-a-proposal' },
                mapProposalSchema.parse({
                  kind: 'amend',
                  functionalArea: 'web',
                  dir: 'apps/docs',
                  reason: 'The docs site is part of the web app.',
                }),
              ],
            },
          },
        }),
      ],
    });
    const result = deriveMapChange(
      snap,
      checkedCommitterRecord(['retrying-a-step', 'web', 'not-a-proposal']),
    );
    expect(result).toEqual({ areas: ['retrying-a-step', 'web'] });
  });
});
