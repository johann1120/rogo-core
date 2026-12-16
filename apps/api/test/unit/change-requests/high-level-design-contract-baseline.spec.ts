// The high-level design baseline, what later phases change and nothing pinned until now
// (_plans/high-level-design/plan.md, Phase 0, step 0.4). Taken before any of the plan's changes.
// Never edited to pass: a phase that changes one of these names its intended diff.
//
//   - The architect's resolved prompt: `solution_architect` through the real `PromptResolver`
//     over the repository's own `_docs/prompts` (the files the deploy installs as PROMPT_ROOT) —
//     its lead blocks, the template interpolated for a fixed CR, and its appended blocks. No
//     delivered document profile (`documents: null`), so the shared repository-documents section
//     is left out, as in `review-panels-prompt-baseline.spec.ts`. Phase 3.3 edits it.
//   - The advertised `submit_design` and `submit_proposal` schemas: their JSON byte size, and no
//     `$ref`. A `$ref` anywhere in the published document makes the whole submit tool advertise
//     untyped, with only a warning (`advertised-shape.ts:66`, `:84-89`). Phase 2.1 measures
//     against these numbers.
//
// "Published" is measured the way `advertised-shape.ts` (`publishedSchema`) converts a tool's
// shape: `z.toJSONSchema(z.object(shape), { io: 'input', unrepresentable: 'any' })`, serialised
// with `JSON.stringify` and counted in UTF-8 bytes. For each tool it is measured twice: on the
// shape the submit tool is REGISTERED with (what `tools/list` shows; built by the real tool
// builders), and on the contract's own schema it advertises from.
//
// mvp-rework 07 (design split) 7.5's intended diff: the architect works at high level. Its
// resolved prompt gains the Altitude section, guardrail 1 becomes "read the code, cite nothing",
// the analyses and verification guardrails move to the detailed design, and `grounding.md` leaves
// its blocks. The advertised `submit_design` requires `altitude` and leaves out a component's
// `citations`, `approach.diagrams`, `interfaceChanges`, `dataModelChanges`, `analyses` and
// `verification` — 85,624 → the size below; registered 42,878/42,884/42,836 → 35,594/35,600/35,552.
//
// design-levels-adoption Phase 5's intended diff: the architect names the interfaces between its
// components. The advertised `submit_design` gains `interfaces` (after `droppedFunctionalAreas`)
// — 114,834 → 116,722; registered 57,483/57,489/57,441 → 58,427/58,433/58,385 — and the resolved
// prompt gains the interfaces paragraph and done-line, says the architect never names files,
// symbols, schemas, mechanics or verification, and lists `interface I1` among a revise's parts
// (29,236 → 30,298 bytes).
//
// The `continueAsEpic` message is pinned in `high-level-design-epic-plan-baseline.int.spec.ts`.

import { proposalSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { type ZodRawShape, z } from 'zod';
import { advertisedDesignSchema } from '../../../src/change-requests/core/activities/solution-design/server-filled.js';
import { buildSolutionDesignTools } from '../../../src/change-requests/core/activities/solution-design/tools.js';
import { buildIntakeTools } from '../../../src/change-requests/core/cr-intake/tools.js';
import type { ContractSessionConfig } from '../../../src/change-requests/core/structured-contract/index.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

// ── the advertised submit schemas ──────────────────────────────────────────

// As `advertised-shape.ts` publishes a shape.
function published(schema: z.ZodType): string {
  return JSON.stringify(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }));
}

function measure(schema: z.ZodType): { bytes: number; hasRef: boolean } {
  const text = published(schema);
  return { bytes: Buffer.byteLength(text, 'utf8'), hasRef: text.includes('"$ref"') };
}

// Every top-level property the registered shape publishes, with whether it carries a type. A
// `$ref` in the source shape would publish every one of them as `{}` (untyped).
function typedProperties(shape: ZodRawShape): Record<string, boolean> {
  const doc = z.toJSONSchema(z.object(shape), { io: 'input', unrepresentable: 'any' }) as {
    properties?: Record<string, Record<string, unknown>>;
  };
  return Object.fromEntries(
    Object.entries(doc.properties ?? {}).map(([key, value]) => [
      key,
      Object.keys(value).length > 0,
    ]),
  );
}

function submitShapeOf(config: ContractSessionConfig, name: string): ZodRawShape {
  const tool = config.sessionTools.tools.find((t) => t.name === name);
  if (tool === undefined) throw new Error(`no ${name} tool`);
  return tool.inputSchema;
}

function designSubmitShape(depth?: 'full' | 'minimal'): ZodRawShape {
  const config = buildSolutionDesignTools({
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
    activityRecordId: 'record-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    persister: new FakeArtifactPersister(createInMemoryStore()),
    priorOutputs: depth === undefined ? {} : { design_triage: { depth, payload: {} } },
  });
  return submitShapeOf(config, 'submit_design');
}

function proposalSubmitShape(): ZodRawShape {
  const config = buildIntakeTools({
    owner: {
      kind: 'feature',
      feature: 'cr_intake',
      id: 'intake-1',
      customerId: 'customer-1',
    },
    workspace: { cwd: '/nonexistent/intake', readOnlyDirs: [] },
    mergeDraft: () => Promise.resolve(),
    priorOutputs: {},
    stepParameters: {},
  });
  return submitShapeOf(config, 'submit_proposal');
}

describe('the advertised submit_design schema', () => {
  // Phase 6.1's intended diff: `highLevel` and each component's `key` and `kind`, required, in
  // both depth options — 36,557 → 72,245 bytes here; registered 18,339/18,345/18,297 →
  // 36,183/36,189/36,141 (full/minimal/unknown); `highLevel` joins the fields after `components`.
  // design-review-convergence 5.3's intended diff: a citation's `symbol` and `proposed`, and the
  // failure cell's `citations` — 72,245 → 77,535 here; registered → 38,828/38,834/38,786.
  // Phases 7–8's intended diff: per-item conformance answers (7.3), `replies`, `weakestPoints`,
  // `answers` (8.2/8.4) and `readyCheck` (8.8) — 77,535 → 85,795 here; registered →
  // 42,958/42,964/42,916. 7.7's `approach.narrative` cap 4000 → 12000 — 85,795 → 85,797 here;
  // registered → 42,959/42,965/42,917. in-session-doer-validation 4.2's `readyCheck` bound
  // 80 → 1000 (every `must` is asked) — 85,797 → 85,801 here; registered → 42,961/42,967/42,919.
  // in-session-doer-validation 5.4's `judgeReply` on each conformance item (366 bytes a depth;
  // nothing else of Phases 1–10 reaches `submit_design` — 6.1's attestation `locator` is a
  // reviewer's field) — 85,801 → 86,533 here; registered → 43,327/43,333/43,285.
  // in-session-doer-validation 1.5's `name_test` locator form `path — test name` in the
  // conformance `locator` description (67 bytes a depth) — 86,533 → 86,667 here; registered →
  // 43,394/43,400/43,352. The `approach.narrative` cap 12000 → 240000, now the setting
  // `design.maxNarrativeChars` — 86,667 → 86,669 here; registered → 43,395/43,401/43,353.
  // mvp-rework 07 (design split) 7.2's intended diff: the stored schema's optional `altitude` (its
  // first field), a component's `citations` defaulted and full depth's `analyses` optional —
  // 85,571 → 85,624 here; registered 42,846/42,852/42,804 → 42,878/42,884/42,836; `altitude`
  // leads the top-level fields.
  // mvp-rework 15 (functional domain gates) 15.5's intended diff: `mapProposal` leaves the
  // advertised shape and the required `functionalAreas` (the CR functional area list) and
  // `droppedFunctionalAreas` come in; still no $ref.
  it('the contract advertises from a schema with no $ref, of this size', () => {
    expect(measure(advertisedDesignSchema)).toMatchInlineSnapshot(`
      {
        "bytes": 116722,
        "hasRef": false,
      }
    `);
  });

  for (const depth of ['full', 'minimal', undefined] as const) {
    it(`registered with the triage depth ${depth ?? 'unknown'}: no $ref, every field typed, this size`, () => {
      const shape = designSubmitShape(depth);
      expect(Object.values(typedProperties(shape)).every(Boolean)).toBe(true);
      expect(Object.keys(typedProperties(shape))).toEqual(Object.keys(shape));
      expect(measure(z.object(shape))).toMatchSnapshot();
    });
  }

  it('its top-level fields, in order', () => {
    expect(Object.keys(designSubmitShape())).toMatchSnapshot();
  });
});

// Phase 5.1, the intended diff: `epicPlan` gains `highLevel` and its components `kind`, so both
// mvp-rework 15 (15.3): each proposed change request's areas gain `status`, `name`, `purpose`,
// `parent` and `unusedReason` (revision 1 of its functional area list) — 40067 → 41001 bytes.
// sizes move from 22457 to 40067 bytes (the high-level design schema and the kind union), still
// with no `$ref`; the top-level fields are unchanged.
describe('the advertised submit_proposal schema', () => {
  it('the contract advertises from a schema with no $ref, of this size', () => {
    expect(measure(proposalSchema)).toMatchInlineSnapshot(`
      {
        "bytes": 41001,
        "hasRef": false,
      }
    `);
  });

  it('registered: no $ref, every field typed, this size', () => {
    const shape = proposalSubmitShape();
    expect(Object.values(typedProperties(shape)).every(Boolean)).toBe(true);
    expect(Object.keys(typedProperties(shape))).toEqual(Object.keys(shape));
    expect(measure(z.object(shape))).toMatchInlineSnapshot(`
      {
        "bytes": 41074,
        "hasRef": false,
      }
    `);
  });

  it('its top-level fields, in order', () => {
    expect(Object.keys(proposalSubmitShape())).toMatchInlineSnapshot(`
      [
        "verdict",
        "understood",
        "changeRequests",
        "decisions",
        "notes",
        "epicPlan",
        "rework",
      ]
    `);
  });
});
