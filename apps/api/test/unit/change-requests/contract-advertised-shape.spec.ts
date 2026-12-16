// What the model can SAY, not just what it can call.
//
// A submit tool advertises an input schema to the SDK. Every contract's real
// schema is the authority on what a payload may contain, but four contracts
// hand-wrote the advertised shape instead of deriving it — on the Zod 3 belief
// that a `.refine()`d object is a ZodEffects with no `.shape`. Under Zod 4 it
// keeps its shape, so the copies bought nothing and could only drift.
//
// They did. `design_review` and `plan_review` never advertised
// `documentConformance`, a field their gate DEMANDS. An unadvertised key does
// not arrive as an array: the SDK stringifies it, the real schema rejects it
// `expected array, received string`, and the model cannot fix that from its
// side — it retries until its turns run out. On the rig it killed all four
// design reviews of a change request at once, and the failure surfaced as
// "finished without calling submit_design_review" after nineteen submit calls.
//
// So: a contract's advertised shape must name every field its schema accepts.
// Advertising MORE is fine (a shape may describe a union's widest form); a
// field the schema knows and the tool hides is the bug.

import { describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { listStructuredContracts } from '../../../src/change-requests/core/structured-contract/registry.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

// The keys a schema accepts, when it is (or wraps) an object. A union — the
// design contract's depth union — reports the keys of every member, because a
// tool that advertises only one member hides the other's fields.
function schemaKeys(schema: unknown): string[] | undefined {
  const s = schema as {
    shape?: Record<string, unknown>;
    options?: unknown[];
    def?: { innerType?: unknown };
    _def?: { innerType?: unknown; schema?: unknown };
  };
  if (s.shape !== undefined) return Object.keys(s.shape);
  if (Array.isArray(s.options)) {
    const keys = new Set<string>();
    for (const option of s.options) {
      for (const key of schemaKeys(option) ?? []) keys.add(key);
    }
    return keys.size > 0 ? [...keys] : undefined;
  }
  const inner = s.def?.innerType ?? s._def?.innerType ?? s._def?.schema;
  return inner === undefined ? undefined : schemaKeys(inner);
}

describe('every contract advertises its whole schema', () => {
  registerActivityContracts();
  const contracts = listStructuredContracts();

  it('registers at least one contract (guards against a vacuous sweep)', () => {
    expect(contracts.length).toBeGreaterThan(0);
  });

  for (const contract of contracts) {
    it(`${contract.id}: its submit tool hides no field the schema accepts`, () => {
      const config = contract.buildTools({
        worktreePath: '/work/tree',
        crDocsDir: '/work/tree/_rogo/change-requests/CR-1-x',
        activityRecordId: 'ar-1',
        changeRequestId: 'cr-1',
        phaseId: null,
        planPhaseId: null,
        persister: new FakeArtifactPersister(createInMemoryStore()),
        priorOutputs: {},
      });
      const submit = config.sessionTools.tools.find((t) => t.name === contract.submitTool);
      expect(submit, `${contract.id} builds no ${contract.submitTool} tool`).toBeDefined();

      // What the model is ASKED for: the contract's `advertisedSchema` when it
      // declares one — its schema minus the fields `normalise` fills
      // (pipeline-efficiency #1d) — which the tool may leave out, and only
      // those.
      const accepted = schemaKeys(contract.advertisedSchema ?? contract.schema);
      // A schema with no object shape at all (nothing today) has no keys to
      // hide — the sweep has nothing to say about it.
      if (accepted === undefined) return;

      const advertised = new Set(Object.keys(submit?.inputSchema ?? {}));
      const hidden = accepted.filter((key) => !advertised.has(key));
      expect(hidden, `${contract.submitTool} hides ${hidden.join(', ')}`).toEqual([]);
    });

    // The other direction of the pair: leaving a field out is fine, asking for
    // one the stored schema would strip or refuse is not.
    if (contract.advertisedSchema !== undefined) {
      const advertisedSchema = contract.advertisedSchema;
      it(`${contract.id}: its advertisedSchema asks for no field its schema lacks`, () => {
        const stored = new Set(schemaKeys(contract.schema));
        const extra = (schemaKeys(advertisedSchema) ?? []).filter((key) => !stored.has(key));
        expect(extra).toEqual([]);
        expect(typeof contract.normalise, `${contract.id} leaves fields out but fills none`).toBe(
          'function',
        );
      });
    }
  }
});

// review-gate-robustness 4b; design-review-convergence 7.4 — `attestsObligations` is what puts
// "Obligations you attest" in a reviewer's prompt and the ledger rule on its gate, so it must be
// set on exactly the contracts whose payload carries `upstreamConformance`.
describe('attestsObligations matches the schema', () => {
  registerActivityContracts();
  const contracts = listStructuredContracts();

  for (const contract of contracts) {
    it(`${contract.id}: attestsObligations iff its schema accepts upstreamConformance`, () => {
      const accepts = (schemaKeys(contract.schema) ?? []).includes('upstreamConformance');
      expect(contract.attestsObligations !== undefined).toBe(accepts);
    });
  }
});
