import { submitFileChangesSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import type { DeveloperGateContext } from '../../../src/change-requests/core/activities/developer/gate.js';
import { developerContract } from '../../../src/change-requests/core/activities/developer/index.js';
import {
  type ReviseBase,
  reviseForDocuments,
} from '../../../src/change-requests/core/review-protocol/revise-base.js';
import { reviseScopeFindings } from '../../../src/change-requests/core/review-protocol/revise-scope-rule.js';
import { judgeGate } from '../../../src/change-requests/core/structured-contract/obligations.js';
import { carriedAnswersOf } from '../../../src/change-requests/core/structured-contract/revise-carry.js';
import { mergeRevise } from '../../../src/change-requests/core/structured-contract/revise-merge.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';

const SPEC = 'apps/web/test/e2e/grafana-pricing-states.e2e.spec.ts';
const basePayload = submitFileChangesSchema.parse({
  summary: ['The earlier phase.'],
  fileChanges: [{ filePath: 'src/a.ts', operation: 'modify', isTest: false, summary: ['Fix.'] }],
  deferredSpecs: [SPEC],
  documentConformance: [
    {
      documentId: 'rule.log-through-getlogger',
      status: 'not_applicable',
      reason: 'Earlier round.',
    },
    {
      documentId: 'check.observability-design',
      status: 'not_applicable',
      reason: 'Earlier round.',
    },
  ],
});

function base(): ReviseBase {
  return {
    baseRecordId: 'cr-18-base',
    baseDigest: payloadDigest(basePayload),
    basePayload,
    failedList: [
      {
        source: 'verifier',
        reviewer: 'local_verification',
        recordId: 'verify-1',
        output: 'Fix src/a.ts.',
        files: ['src/a.ts'],
      },
    ],
  };
}

function context(revise: ReviseBase): DeveloperGateContext {
  return {
    listing: null,
    pathExists: null,
    draft: null,
    plannedStepIds: [],
    areaIndex: {
      format: 'none',
      areas: [],
      definitions: [],
      hubs: [],
      warnings: [],
      errors: [],
      hierarchyErrors: [],
    },
    documents: {
      profile: {
        schemaVersion: 1,
        profileDigest: 'round-2',
        warnings: [],
        entries: [],
      },
      pathExists: null,
      acceptedDecisionIds: [],
    },
    deliveredPaths: new Set([SPEC, 'src/a.ts']),
    finalFix: true,
    revise,
  };
}

describe('CR-18: the carried base cannot make the fix impossible', () => {
  for (const escapePath of ['ordinary fix', 'needsDesignChange', 'blocked step'] as const) {
    it(`${escapePath}: removes only retired answers before merge AND bounded scope, keeps deferred specs`, () => {
      const old = base();
      const clean = reviseForDocuments(old, []);
      if (clean === undefined) throw new Error('missing base');
      const ctx = context(clean);
      if (escapePath === 'blocked step') ctx.plannedStepIds = ['S1'];
      const merged = mergeRevise(developerContract, ctx, {
        base: { recordId: old.baseRecordId, digest: old.baseDigest },
        edits: [],
        ...(escapePath === 'needsDesignChange' && { needsDesignChange: 'The design must change.' }),
        ...(escapePath === 'blocked step' && {
          steps: [{ step: 'S1', status: 'blocked', note: 'Needs a design decision.' }],
        }),
      });
      if (merged.kind !== 'merged') throw new Error(JSON.stringify(merged));
      const candidate = developerContract.schema.parse(merged.payload);
      expect(candidate.deferredSpecs).toEqual([SPEC]);
      expect(candidate.documentConformance).toEqual([]);
      expect(reviseScopeFindings(developerContract, candidate, ctx)).toEqual([]);
      expect(judgeGate(developerContract, candidate, ctx)).toBeNull();
      expect(carriedAnswersOf(developerContract.answersObligations, candidate, ctx)).toMatchObject({
        from: old.baseRecordId,
        droppedDocuments: ['rule.log-through-getlogger', 'check.observability-design'],
      });
      expect(old.basePayload).toEqual(basePayload);
      expect(clean.baseDigest).toBe(old.baseDigest);
    });
  }

  it('keeps delivered rows and is idempotent; unknown authored rows are still refused', () => {
    const old = base();
    const clean = reviseForDocuments(old, [{ id: 'rule.log-through-getlogger' }]);
    expect(clean?.droppedDocuments).toEqual(['check.observability-design']);
    expect(reviseForDocuments(clean, [{ id: 'rule.log-through-getlogger' }])).toBe(clean);
    const fullyClean = reviseForDocuments(old, []);
    if (fullyClean === undefined) throw new Error('missing base');
    expect(judgeGate(developerContract, basePayload, context(fullyClean))?.codes).toContain(
      'doc_unknown_id',
    );
  });
});
