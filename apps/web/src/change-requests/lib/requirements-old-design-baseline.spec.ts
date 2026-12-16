// The high-level design baseline, requirement links on an old-shape design
// (_plans/high-level-design/plan.md, Phase 0, step 0.2). Taken before any of the plan's changes:
// a design recorded today has no `highLevel` and its components no `key` or `kind`, and after the
// plan its requirement links must still resolve. `derivedRequirementsOf` parses every design
// record with `submitDesignSchema` and skips one that fails (`requirements.ts:40-42`), so a field
// the old payload lacks and the schema requires would silently drop every D-id. Never edited to
// pass: a phase that changes one of these names its intended diff.
//
// The records are CR-3's, as the develop database stored them — the same JSON the api's baselines
// read (`apps/api/test/fixtures/prior-outputs/cr-3/`), read from disk, not imported. Pure logic,
// no jsdom.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { record, snapshot } from '../../shared/lib/__fixtures__/snapshot';
import {
  derivedRequirementsOf,
  requirementAssignment,
  requirementById,
  requirementsOf,
} from './requirements';

const CR3 = path.resolve(import.meta.dirname, '../../../../api/test/fixtures/prior-outputs/cr-3');

function cr3(type: string): Record<string, unknown> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- repo-constant fixture path
  return JSON.parse(readFileSync(path.join(CR3, `${type}.json`), 'utf8')) as Record<
    string,
    unknown
  >;
}

// Each stored record as the snapshot carries it: the output data, payload included.
function cr3Snapshot() {
  return snapshot({
    crActivityRecords: ['request_intake', 'solution_architect', 'release_planner'].map(
      (activityType) => record({ activityType, outputData: cr3(activityType) }),
    ),
  });
}

describe('requirement links on an old-shape design (CR-3)', () => {
  it('every derived requirement the design made is read', () => {
    const derived = derivedRequirementsOf(cr3Snapshot());
    expect(derived.map((d) => [d.id, d.fromDecisionId])).toMatchInlineSnapshot(`
      [
        [
          "D1",
          "dm-3-balance-helper-in-amounts",
        ],
        [
          "D2",
          "dm-3-guard-and-flip-in-integer-cents",
        ],
        [
          "D3",
          "dm-3-guard-and-flip-in-integer-cents",
        ],
        [
          "D4",
          "dm-3-add-payment-single-mutation",
        ],
        [
          "D5",
          "dm-3-payments-absent-normalized-at-read",
        ],
        [
          "D6",
          "dm-3-paidat-accepts-date-or-timestamp",
        ],
      ]
    `);
    expect(derived).toEqual(
      (cr3('solution_architect')['payload'] as { derivedRequirements: unknown[] })
        .derivedRequirements,
    );
  });

  it('every R- and D-id resolves, to its kind and its phase', () => {
    const snap = cr3Snapshot();
    const ids = [...requirementsOf(snap).map((r) => r.id), 'D1', 'D2', 'D3', 'D4', 'D5', 'D6'];
    expect(
      ids.map((id) => {
        const detail = requirementById(snap, id);
        return [id, detail?.kind ?? null, requirementAssignment(snap, id)];
      }),
    ).toMatchSnapshot();
  });
});
