// The review-panels baseline, the review contracts (_plans/review-panels.md, step 1.0.1). Taken
// before any of the plan's changes, so each later phase can tell the diffs it meant from the ones
// it did not: a phase lists its intended diffs (1.0.2), and any other change here is a bug.
// Update a snapshot only on purpose, with the reason written in the phase that does it.
//
// Per review contract — `design_review@1`, `plan_review@1`, `code_review@1`, `cr_review@1` — as
// a single reviewer is shown it, with no consolidate mode anywhere:
//
//   - which activity types it serves (its own and `alsoServes`: the level reviewers and the
//     design concern lenses), and the contract each review type's definition names
//   - its session's tools and allowed tools
//   - its submit tool: name, description and the input schema the MCP host publishes in
//     `tools/list` (the advertised shape, `advertised-shape.ts`)
//   - its output-schema section exactly as the prompt shows it (`outputSchemaSection`)
//
// The rest of this baseline is named in review-panels-baseline.spec.ts.
//
// design-review-convergence's intended diffs, per contract:
//   - every review: the submit gains `obligationId` on its findings and conditions and per
//     obligation on `upstreamConformance` (7.4); `threadId`, `toHold`, `confidence` and
//     `outOfScope` on each finding, and `closes`, `questions`, `coverage` and `readyCheck` (8.2,
//     8.4, 8.8) — all optional;
//   - `plan_review@1`: a comment's optional `stepId` (8.2: a plan's anchors are phases and steps);
//   - `cr_review@1`: an issue's `obligationId` and the protocol's finding fields, no threads (it
//     runs once).
//
// obligation-list-review-and-scoped-revision's intended diff (3.2): the producers' revise submit
// tools are added — per doer contract whose adapter can `apply` edits (the solution design, the
// release plan and the developer), its revise variant's submit tool and output-schema section, as
// `contractForRun` builds it for a revise. The review contracts above are unchanged.
//
// mvp-rework 07 (design split) 7.2's intended diff: `solution_design@1`'s revise output-schema
// section shows the stored design with its optional `altitude`, a component's `citations`
// defaulted and full depth's `analyses` optional. 7.3 adds `detailed_design@1`'s revise submit (its
// adapter applies edits by part); 7.5 changes `solution_design@1`'s submit description (`altitude`,
// no verification line).
//
// catch-environment-and-skipped-gate-gaps 2.2's intended diff: developer@1's revise submit
// inherits the full submit's instruction to ask a task for a broken checks environment and retry
// after the person's answer; its schema and every other contract stay unchanged.
//
// developer-loop-speed-and-judge-convergence 5.4's intended diff: developer@1's revise submit
// gains the optional `deferredSpecs` (envelope field and whole-report schema) and its description
// names it. No other contract changes for it.
//
// developer-loop-speed-and-judge-convergence 5.3's intended diff: release_plan@1's step (whole
// and revise schemas) gains the optional `verifiedBy: { specs }`. No other contract changes for it.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as z4mini from 'zod/v4-mini';

import { activityTypeDefinition } from '../../../src/change-requests/core/activities/activity-types.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  outputSchemaSection,
  toolWireName,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { listStructuredContracts } from '../../../src/change-requests/core/structured-contract/registry.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const REVIEW_CONTRACTS = ['design_review@1', 'plan_review@1', 'code_review@1', 'cr_review@1'];

// Every review activity type a gate runs: the level reviewers, the design concern lenses and the
// final review.
const REVIEW_TYPES = [
  'design_review_l1',
  'design_review_l2',
  'design_review_l3',
  'design_review_security',
  'design_review_ops',
  'design_review_cost',
  'plan_review_l1',
  'plan_review_l2',
  'plan_review_l3',
  'code_review_l1',
  'code_review_l2',
  'code_review_l3',
  'cr_reviewer',
];

// Exactly what the MCP SDK publishes in `tools/list` for a raw shape (`toJsonSchemaCompat` →
// zod-mini's `toJSONSchema`, draft-7, input side) — as advertised-submit-shape.spec.ts reads it.
function published(shape: z.ZodRawShape): unknown {
  return z4mini.toJSONSchema(z.object(shape), { target: 'draft-7', io: 'input' });
}

registerActivityContracts();

function contractOf(id: string) {
  const contract = listStructuredContracts().find((c) => c.id === id);
  if (contract === undefined) throw new Error(`no contract ${id}`);
  return contract;
}

describe('which contract each review type runs', () => {
  it('matches the baseline', () => {
    const byType = Object.fromEntries(
      REVIEW_TYPES.map((type) => {
        const id = activityTypeDefinition(type)?.structuredContract ?? null;
        const contract = id === null ? null : contractOf(id);
        return [
          type,
          {
            contract: id,
            submitTool:
              contract === null ? null : toolWireName(contract.serverName, contract.submitTool),
          },
        ];
      }),
    );
    expect(byType).toMatchSnapshot();
  });
});

describe('each review contract, as a single reviewer is shown it', () => {
  for (const id of REVIEW_CONTRACTS) {
    describe(id, () => {
      const contract = contractOf(id);

      it('serves, tools and submit tool', () => {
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
        if (submit === undefined) throw new Error(`${id} builds no ${contract.submitTool}`);
        const inputSchema = published(submit.inputSchema) as { properties?: object };
        expect(Object.keys(inputSchema.properties ?? {})).not.toContain('disposition');
        expect({
          activityType: contract.activityType,
          alsoServes: contract.alsoServes ?? [],
          serverName: contract.serverName,
          submitTool: contract.submitTool,
          submitWireName: toolWireName(contract.serverName, contract.submitTool),
          sessionTools: config.sessionTools.tools.map((t) => t.name),
          // model-step-tools 1.1: the run tools the engine binds beside them.
          stepTools: contract.stepTools ?? [],
          allowedTools: contract.allowedTools,
          disallowedTools: contract.disallowedTools,
          submit: {
            name: submit.name,
            description: submit.description,
            inputSchema,
          },
        }).toMatchSnapshot();
      });

      it('output-schema section, as the prompt shows it', () => {
        const section = outputSchemaSection(contract);
        expect(section).not.toContain('disposition');
        expect(section).toMatchSnapshot();
      });
    });
  }
});

// The producers' revise submits (obligation-list-review-and-scoped-revision 3.2): every doer
// contract whose adapter can apply edits, as a revise run is handed it.
const REVISE_PRODUCERS = listStructuredContracts().filter(
  (contract) =>
    contract.reviewProtocol?.side === 'doer' && contract.reviewProtocol.apply !== undefined,
);

describe("each producer's revise submit, as a revise run is shown it", () => {
  it('covers the solution design, the release plan and the developer', () => {
    expect(REVISE_PRODUCERS.map((contract) => contract.id)).toEqual(
      expect.arrayContaining(['solution_design@1', 'release_plan@1', 'developer@1']),
    );
  });

  for (const registered of REVISE_PRODUCERS) {
    describe(registered.id, () => {
      const contract = registered.forSettings?.(null, { revise: true }) ?? registered;

      it('is its revise variant', () => {
        expect(contract.revise).toBeDefined();
      });

      it('submit tool', () => {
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
        if (submit === undefined)
          throw new Error(`${registered.id} builds no ${contract.submitTool}`);
        expect({
          submitWireName: toolWireName(contract.serverName, contract.submitTool),
          sessionTools: config.sessionTools.tools.map((t) => t.name),
          submit: {
            name: submit.name,
            description: submit.description,
            inputSchema: published(submit.inputSchema),
          },
        }).toMatchSnapshot();
      });

      it('output-schema section, as the prompt shows it', () => {
        expect(outputSchemaSection(contract)).toMatchSnapshot();
      });
    });
  }
});
