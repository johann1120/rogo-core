// `prior-outputs` — the one reader of the intake's requirement set and the
// one membership rule every gate applies through it. Pure: fixtures only.

import { describe, expect, it } from 'vitest';

import {
  detailedDesignAreas,
  detailedDesignFiles,
  intakeRequirementIds,
  readIntakeRequirements,
  unknownRequirementIds,
} from '../../../src/change-requests/core/structured-contract/prior-outputs.js';
import { detailedDesignPrior } from '../../_helpers/detailed-design-record.js';

describe('readIntakeRequirements', () => {
  it('is unknown when no intake ran', () => {
    expect(readIntakeRequirements({})).toEqual({ known: false });
    expect(intakeRequirementIds({})).toEqual([]);
  });

  it('is unknown when the intake recorded no requirements — a degraded run, never an empty set', () => {
    expect(readIntakeRequirements({ request_intake: { submitted: {} } })).toEqual({ known: false });
    expect(readIntakeRequirements({ request_intake: { submitted: { requirements: [] } } })).toEqual(
      { known: false },
    );
    // A malformed set reads as none, not as a crash.
    expect(
      readIntakeRequirements({ request_intake: { submitted: { requirements: 'R1' } } }),
    ).toEqual({ known: false });
  });

  it('is known, with the ids, when the interactive assessment recorded them under `submitted`', () => {
    const prior = { request_intake: { submitted: { requirements: [{ id: 'R1' }, { id: 'R2' }] } } };
    expect(readIntakeRequirements(prior)).toEqual({ known: true, ids: ['R1', 'R2'] });
    expect(intakeRequirementIds(prior)).toEqual(['R1', 'R2']);
  });

  it('reads the structured contract shape under `payload` the same way', () => {
    const prior = {
      request_intake: { payload: { requirements: [{ id: 'R1' }] }, kind: 'feature' },
    };
    expect(readIntakeRequirements(prior)).toEqual({ known: true, ids: ['R1'] });
  });
});

describe('unknownRequirementIds — the one membership rule', () => {
  it('skips the check when the requirement set is unknown', () => {
    expect(unknownRequirementIds(['R9'], [])).toBeNull();
  });

  it('passes when every named id is known', () => {
    expect(unknownRequirementIds(['R1', 'R1'], ['R1', 'R2'])).toBeNull();
  });

  it('returns the ids nobody recorded, deduped, in payload order', () => {
    expect(unknownRequirementIds(['R9', 'R1', 'R8', 'R9'], ['R1', 'R2'])).toEqual(['R9', 'R8']);
  });
});

// The detailed design's hoisted facts (_plans/mvp-rework/07-design-split.md): what 08's planner
// and 10's overlap read.
describe('the detailed design readers', () => {
  const prior = {
    detailed_design: {
      payload: {},
      files: [
        { path: 'src/a.ts', status: 'existing', areas: ['billing'] },
        { path: 'src/a.spec.ts', status: 'new', areas: [] },
        { path: 'src/gone.ts', status: 'removed', areas: ['billing', 'ledger'] },
        // Malformed entries read as nothing, never a crash.
        { path: 'src/b.ts', status: 'moved', areas: [] },
        { status: 'new' },
        'src/c.ts',
      ],
      areas: ['billing', 'ledger', 7],
    },
  };

  it('reads the files with their status and areas', () => {
    expect(detailedDesignFiles(prior)).toEqual([
      { path: 'src/a.ts', status: 'existing', areas: ['billing'] },
      { path: 'src/a.spec.ts', status: 'new', areas: [] },
      { path: 'src/gone.ts', status: 'removed', areas: ['billing', 'ledger'] },
    ]);
  });

  it('reads the areas union', () => {
    expect(detailedDesignAreas(prior)).toEqual(['billing', 'ledger']);
  });

  // The record as the real contract hoists it (08's test seam, `detailed-design-record.ts`):
  // a removed file keeps its status, `unmapped` stays on the file and leaves the union.
  it('reads the record the detailed design contract stores', () => {
    const recorded = {
      detailed_design: detailedDesignPrior({
        files: [
          { path: 'src/a.ts', status: 'existing', areas: ['billing'] },
          { path: 'src/gone.ts', status: 'removed', areas: ['unmapped'] },
        ],
        otherArtifacts: [{ kind: 'setting', name: 'billing.limit', areas: ['ledger'] }],
      }),
    };
    expect(detailedDesignFiles(recorded)).toEqual([
      { path: 'src/a.ts', status: 'existing', areas: ['billing'] },
      { path: 'src/gone.ts', status: 'removed', areas: ['unmapped'] },
    ]);
    expect(detailedDesignAreas(recorded)).toEqual(['billing', 'ledger']);
  });

  it('reads nothing when no detailed design ran', () => {
    expect(detailedDesignFiles({})).toEqual([]);
    expect(detailedDesignAreas({})).toEqual([]);
    expect(detailedDesignFiles({ detailed_design: { files: 'src/a.ts' } })).toEqual([]);
  });
});
