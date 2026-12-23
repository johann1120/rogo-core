// What Rogo fills in a submitted design, and the shape the architect is asked
// for without it (pipeline-efficiency #1d) — the contract's `normalise` and
// `advertisedSchema`, a pair: whatever the first fills, the second leaves out.
//
//   - `derivedRequirements` — the union of every decision's own
//     `derivedRequirements` (`derived.ts`). CR-3 and CR-2 were refused for a
//     registry that missed an entry the decisions already declared.
//   - `mustCoverEcho[].item` — the triage point's text, looked up by the id the
//     row carries. The model was retyping points the triage had just written.
//   - `assumptions` sent as the bare list of items, the `{ none: false }`
//     wrapper left off (CR-2/CR-3: `expected object, received array`).
//
// The STORED schema is unchanged: every field above is still in
// `submitDesignSchema`, filled here before it parses, so a stored design and
// the contract id read exactly as before. Runs AFTER the generic shape repairs
// (`shape-repair.ts`): a JSON string is already the value it spelled.
//
// The other way round, one thing is asked for that the stored schema leaves
// optional: the high-level design (`highLevel`, and each component's `key` and
// `kind`) — required in the advertised shape and in the file-mode shape
// (`fileDesignSchema`), optional when stored (see the section at the end).

import {
  componentKindSchema,
  crFunctionalAreaListSchema,
  DESIGN_ALTITUDE_HIGH,
  designComponentKeySchema,
  designHighLevelDesignSchema,
} from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

import { mergeDecisions, registryFromDecisions, withDeclaredRegistry } from './derived.js';
import type { DesignGateContext, MustCoverPoint } from './gate.js';
import { sameMustCoverId } from './gate.js';
import type { RecordDesignDecisionInput } from './schema.js';
import { recordDesignDecisionSchema, submitDesignSchema } from './schema.js';

export function normaliseDesign(
  raw: Record<string, unknown>,
  ctx: Pick<DesignGateContext, 'draft' | 'triage'>,
): Record<string, unknown> {
  return fillMustCoverEcho(
    fillDerivedRequirements(wrapAssumptions(raw), ctx.draft.decisions()),
    ctx.triage.mustCover,
  );
}

// ── assumptions ─────────────────────────────────────────────────────────────

// A non-empty list of item objects is `{ none: false, items }` — the only
// branch that holds items. Strings are NOT wrapped (the 2026-09-21 decision on
// `designAssumptionsSchema`: a paragraph is never turned into an assumption),
// and an EMPTY list is not `{ none: true }`: that branch needs a `reason` saying
// why nothing was assumed, and inventing one would be a guess. Both are left for
// the schema to refuse.
function wrapAssumptions(raw: Record<string, unknown>): Record<string, unknown> {
  const assumptions = raw['assumptions'];
  if (!Array.isArray(assumptions) || assumptions.length === 0) return raw;
  if (!assumptions.every((item) => isRecord(item))) return raw;
  return { ...raw, assumptions: { none: false, items: assumptions } };
}

// ── derivedRequirements ────────────────────────────────────────────────────

// The registry the decisions declare — submitted and recorded alike, the
// submitted copy winning on an id, exactly as the gate merges them — plus any
// entry the payload carried for a D-id no decision declares (`derived.ts` says
// why that is kept). A submitted decision the schema will refuse contributes
// nothing here; its refusal is the one the model needs.
function fillDerivedRequirements(
  raw: Record<string, unknown>,
  recorded: readonly RecordDesignDecisionInput[],
): Record<string, unknown> {
  const submitted = Array.isArray(raw['decisions'])
    ? raw['decisions'].flatMap((entry: unknown) => {
        const parsed = recordDesignDecisionSchema.safeParse(entry);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
  const declared = registryFromDecisions(mergeDecisions(submitted, recorded));
  // Not advertised, so a host strips it before it gets here; a host that does
  // not may hand over anything. Only a list can carry entries worth keeping.
  const supplied: unknown[] = Array.isArray(raw['derivedRequirements'])
    ? raw['derivedRequirements']
    : [];
  return { ...raw, derivedRequirements: withDeclaredRegistry(declared, supplied) };
}

// ── mustCoverEcho ──────────────────────────────────────────────────────────

// A row whose id names a triage point carries that point: its canonical id and
// its text, whatever the model typed. A row with no id is left alone — the gate
// still matches it by text. A row whose id names NO point has no text to fill;
// its id stands in as the label (a sent `item` is kept), so the schema passes
// and the gate's must-cover rule names the point that is actually missing —
// the refusal the model can act on, instead of "item: expected string" for a
// field it was never asked for.
function fillMustCoverEcho(
  raw: Record<string, unknown>,
  points: readonly MustCoverPoint[],
): Record<string, unknown> {
  const echo = raw['mustCoverEcho'];
  if (!Array.isArray(echo)) return raw;
  return { ...raw, mustCoverEcho: echo.map((row: unknown) => filledRow(row, points)) };
}

function filledRow(row: unknown, points: readonly MustCoverPoint[]): unknown {
  if (!isRecord(row)) return row;
  const id = row['id'];
  if (typeof id !== 'string' || id.trim() === '') return row;
  const point = points.find((candidate) => sameMustCoverId(id, candidate.id));
  if (point !== undefined) return { ...row, id: point.id, item: point.point };
  return row['item'] === undefined ? { ...row, item: id } : row;
}

// ── the advertised shape ────────────────────────────────────────────────────

// The advertised and file-mode shapes derived from one submit union — the registered one, or one
// built for a change request's frozen caps (`contract.ts`, `forSettings`).
export function designSchemasFor(submit: SubmitDesignSchema) {
  const [storedFull, storedMinimal] = submit.options;
  if (
    !storedFull.shape.depth.safeParse('full').success ||
    !storedMinimal.shape.depth.safeParse('minimal').success
  ) {
    throw new Error(
      'submitDesignSchema options are no longer [full, minimal] — server-filled.ts is stale.',
    );
  }

  // An echo row as the model writes it: the triage point's id, and where the
  // design answers it. `where` is the stored field itself, so its cap is the one
  // the gate holds.
  const advertisedEcho = z
    .array(
      z.object({
        id: z
          .string()
          .max(20)
          .describe("The mustCover point's id from the triage verdict (C1, C2, …)."),
        where: storedMinimal.shape.mustCoverEcho.unwrap().element.shape.where,
      }),
    )
    .default([])
    .describe(
      'One row per mustCover point in the triage verdict: its id and the design doc/section ' +
        "that answers it. Rogo fills in the point's text from the triage.",
    );

  // ── the high-level design, asked for as required ─────────────────────────
  // (_plans/high-level-design/plan.md, 6.1.) The stored schema has `highLevel`
  // and each component's `key` and `kind` optional, so a design recorded before
  // them still parses; the gate demands them on every new submission. Whatever
  // the architect is SHOWN has them required, so it is never told it may leave
  // them out: the advertised shape below (the prompt in tool mode, and the
  // registered `submit_design` tool, so a host refuses a submit without them
  // before the gate) and the file-mode shape (`fileDesignSchema`).
  // The high-level design (_plans/mvp-rework/07-design-split.md) cites no files: a component is
  // shown without `citations`, which the detailed design carries file by file.
  const keyedComponents = z
    .array(
      storedMinimal.shape.components.element
        .extend({
          key: designComponentKeySchema,
          kind: componentKindSchema,
        })
        .omit({ citations: true }),
    )
    .min(1);
  // The approach without its diagrams: the detailed design draws them.
  const highLevelApproach = storedMinimal.shape.approach.omit({ diagrams: true });
  // `extend` keeps an existing key where it was, so the field order is the stored one. `altitude`
  // is required in both shown shapes and filled by nothing: a file and the Null host never pass
  // through `normalise`, and a marker the gate branches on has to be in what the author writes.
  // The CR functional area list (15-functional-domain-gates) replaces `mapProposal` in what the
  // architect is shown: required here, and the proposal left out. Stored, both stay optional so a
  // design from before parses.
  const withFunctionalAreas = {
    functionalAreas: crFunctionalAreaListSchema.describe(
      storedMinimal.shape.functionalAreas.description ?? 'The functional area list.',
    ),
  };
  const withHighLevel = {
    ...withFunctionalAreas,
    altitude: z
      .literal(DESIGN_ALTITUDE_HIGH)
      .describe(
        "Always 'high': this is the high-level design. Files, analyses and verification are the detailed design's.",
      ),
    approach: highLevelApproach,
    components: keyedComponents,
    highLevel: designHighLevelDesignSchema,
  };
  // What the high-level design leaves to the detailed design — the interface and data-model
  // changes, the analyses and the verification — is not in the submit union at all
  // (design-levels-adoption 5.2): only a stored design carries it.

  return {
    // Each depth's option without the registry Rogo derives (and without a revise's `fixes`,
    // which only the revise envelope carries — obligation-list-review 3.2), with the echo row
    // above and the high-level design required. Still a union on `depth`, so the
    // prompt shows what full depth demands.
    advertised: z.discriminatedUnion('depth', [
      storedFull
        .omit({
          derivedRequirements: true,
          fixes: true,
          responses: true,
          responseBase: true,
          mapProposal: true,
        })
        .extend({ mustCoverEcho: advertisedEcho, ...withHighLevel }),
      storedMinimal
        .omit({
          derivedRequirements: true,
          fixes: true,
          responses: true,
          responseBase: true,
          mapProposal: true,
        })
        .extend({ mustCoverEcho: advertisedEcho, ...withHighLevel }),
    ]),
    // What a person writing `result.json` by hand is shown (the contract's
    // `fileSchema`): the WHOLE stored schema — a file never passes through
    // `normalise`, so nothing above is filled for them — with the high-level
    // design required as it is in the advertised shape. Shown only; the file is
    // read with the stored schema and judged by the gate.
    file: z.discriminatedUnion('depth', [
      storedFull
        .omit({ fixes: true, responses: true, responseBase: true, mapProposal: true })
        .extend(withHighLevel),
      storedMinimal
        .omit({ fixes: true, responses: true, responseBase: true, mapProposal: true })
        .extend(withHighLevel),
    ]),
  };
}

type SubmitDesignSchema = typeof submitDesignSchema;
export type AdvertisedDesignSchema = ReturnType<typeof designSchemasFor>['advertised'];

const registered = designSchemasFor(submitDesignSchema);
export const advertisedDesignSchema = registered.advertised;
export const fileDesignSchema = registered.file;
