// The `rogo_solution_design` tool server (§1.3): `record_design_decision` and
// `submit_design`.
//
// Thin by design — validate → state → persist → return. The crash-proof rule
// is the whole reason `record_design_decision` exists as a tool rather than a
// payload field: a headless run cannot resume, so a decision made in turn
// three has to be durable before turn four, and the rehydrated draft is what
// carries it across a restart.
//
// Nothing here judges whether the SUBMISSION is acceptable: that is the
// submit gate, composed once by the structured-contract host. A tool that
// also judged itself would give the model two different rejection voices for
// the same mistake.

import type { ZodRawShape } from 'zod';
import { z } from 'zod';

import type {
  ContractScenario,
  ContractSessionConfig,
  ContractToolsInput,
} from '../../structured-contract/index.js';
import { buildSubmitTool, isContractScenario } from '../../structured-contract/index.js';

import type { SubmitDesignInput } from './schema.js';
import { recordDesignDecisionSchema, submitDesignSchema, UNMAPPED_AREA } from './schema.js';
import type { AdvertisedDesignSchema } from './server-filled.js';
import { advertisedDesignSchema } from './server-filled.js';
import { DesignSessionState } from './state.js';

export const SOLUTION_DESIGN_SERVER = 'rogo_solution_design';
export const RECORD_DESIGN_DECISION = 'record_design_decision';
export const SUBMIT_DESIGN = 'submit_design';
export const SOLUTION_DESIGN_CONTRACT_ID = 'solution_design@1';

export interface SolutionDesignToolsInput extends ContractToolsInput {
  // Ids from `_rogo/decisions/`, so a `supersedes` naming nobody is rejected
  // at the call rather than surviving until submit. Undefined = the host has
  // not wired the store for this run; the check is skipped and gate rule 9
  // still catches it — the same "no map, skip the check" precedent
  // `knownAreaIds` set in the intake tools.
  knownDecisionMemoryIds?: string[];
}

// The tool server for one submit schema and its advertised shape — the registered pair, or the
// pair built for a change request's frozen caps (`contract.ts`, `forSettings`).
export function solutionDesignToolsFor(
  schema: typeof submitDesignSchema,
  advertised: AdvertisedDesignSchema,
): (input: SolutionDesignToolsInput) => ContractSessionConfig<SubmitDesignInput> {
  return (input) => buildTools(input, schema, advertised);
}

export const buildSolutionDesignTools = solutionDesignToolsFor(
  submitDesignSchema,
  advertisedDesignSchema,
);

function buildTools(
  input: SolutionDesignToolsInput,
  schema: typeof submitDesignSchema,
  advertised: AdvertisedDesignSchema,
): ContractSessionConfig<SubmitDesignInput> {
  const state = new DesignSessionState(SOLUTION_DESIGN_CONTRACT_ID);
  const persistDraft = async (): Promise<void> => {
    await input.persister.mergeOutputData(input.activityRecordId, state.draftPatch());
  };
  const depth = triageDepth(input.priorOutputs);

  return {
    sessionTools: {
      serverName: SOLUTION_DESIGN_SERVER,
      tools: [
        {
          name: RECORD_DESIGN_DECISION,
          description:
            'Record a design decision the MOMENT you make it — ADR-shaped, with the forces that produced it. Tag one-way doors honestly: the tag changes how this design is reviewed. A decision that contradicts an accepted one must name it in `supersedes`.',
          inputSchema: recordDesignDecisionSchema.shape,
          handler: async (raw, ctx) => {
            const parsed = recordDesignDecisionSchema.safeParse(raw);
            if (!parsed.success) {
              throw new Error(`${RECORD_DESIGN_DECISION} input invalid: ${parsed.error.message}`);
            }
            const decision = parsed.data;
            assertKnownSupersedes(decision.supersedes, input.knownDecisionMemoryIds);

            state.recordToolCall(RECORD_DESIGN_DECISION, raw);
            state.recordDecision(decision);
            // Durable before the model hears "recorded" (§1.3).
            await persistDraft();

            ctx.emitEvent({
              kind: 'decision.recorded',
              actor: 'agent',
              refId: decision.id,
              decision,
              total: state.decisions().length,
            });
            return { recorded: decision.id, total: state.decisions().length };
          },
        },
        buildSubmitTool({
          contract: { schema, submitTool: SUBMIT_DESIGN },
          description: submitDesignDescription(depth, input.knownAreaIds),
          inputSchemaShape: submitDesignShape(advertised, depth),
          activityRecordId: input.activityRecordId,
          persister: input.persister,
          // `draftPatch()` is the design state's, so the ONE mergeOutputData
          // the submit tool performs persists the recorded decisions and the
          // outstanding findings alongside the submitted payload.
          state,
        }),
      ],
    },
    state,
  };
}

// Corrective, not fatal: naming an id nobody made is a mistake the model can
// fix in-session, and the message hands it the ids it may actually use.
function assertKnownSupersedes(supersedes: string | undefined, known: string[] | undefined): void {
  if (supersedes === undefined || known === undefined) return;
  if (known.includes(supersedes)) return;
  throw new Error(
    `supersedes must name an id from _rogo/decisions/; known ids: ${known.join(', ') || '(the store is empty)'}. ` +
      `Drop the field or name one of those, then call ${RECORD_DESIGN_DECISION} again.`,
  );
}

// The depth the triage set, read from its HOISTED output — the same field
// the workflow branches on and `buildGateContext` reads. Undefined when no
// triage output was handed in (a hermetic tools test); then the shape falls
// back to advertising both depths, exactly as it did before the triage's
// verdict was pinned into the tool.
function triageDepth(
  priorOutputs: Readonly<Record<string, Record<string, unknown>>>,
): ContractScenario | undefined {
  const depth = priorOutputs['design_triage']?.['depth'];
  return isContractScenario(depth) ? depth : undefined;
}

// How a map proposal is shaped — the gate's rule 13, stated before the first
// call, for both formats: the tools are not told which one the repository is
// on.
const MAP_PROPOSAL_LINE =
  "`functionalAreas`: the change request's functional area list as this design leaves it — keep every entry of the incoming list (completing it) or drop it in `droppedFunctionalAreas` with why; list every functional area a component lands in. A new one (status 'new') names its `parent` when it sits inside an existing functional area, and `dir` for a folder of its own (or leave the folder to the detailed design); process labels and `coversSubfolders` belong to that folder, so they need a `dir`. An amendment (status 'amend') lists only what changes in `changes`. An entry no component lands in needs an `unusedReason`. The coder writes a new functional area into the map during development — never you.";

// The rules the gate will hold the submit to, stated BEFORE the first call
// rather than discovered one rejection at a time (design-gate-one-round).
// The depth and the area ids are per-run facts, so the text is built per run.
function submitDesignDescription(
  depth: ContractScenario | undefined,
  knownAreaIds: string[] | undefined,
): string {
  const depthLine =
    depth === undefined
      ? '`depth` is the triage verdict.'
      : `\`depth\` is '${depth}' — the triage verdict; the gate refuses any other value.`;
  return [
    'Submit the design. THIS CALL is the deliverable — chat prose is discarded and no document you write by hand is read.',
    'The gate checks the whole payload at once and lists every failing check in one rejection; fix all of them and call again once. What it holds you to:',
    `- ${depthLine}`,
    "- `mustCoverEcho`: one row per mustCover point in the triage verdict, carrying that point's `id` (C1, C2, …) and `where` — the design section that answers it. Rogo fills in the point's text.",
    "- `decisions`: only what you have not already recorded with record_design_decision — recorded decisions are merged in for you. An obligation a decision creates goes in that decision's own `derivedRequirements`; Rogo builds the design's registry from them.",
    "- `altitude` is 'high': this is the high-level design — components, areas, the interfaces between them, decisions, risks and the views. No files, symbols, schemas, mechanics, analyses or verification: the detailed design carries them, file by file.",
    "- `interfaces`: one per interface between your components, ids I1, I2, … in order — `from` a component's key, `to` a component's key or 'external' (something outside the change), and what it `carries`: what flows across it, never its schema or a file. A route the request names is what its interface carries. An interface whose `from` or `to` names no component is reported to your reviewer.",
    "- `claims`: a statement about how existing code, configuration or docs behave today is written only as a claim — one each, ids `k1`, `k2`, …: its `kind`, the file it is about (`subject`), the `path:line` places that show it, and what it asserts (`expected`, in the kind's shape). The design cites a claim by id (`claim:k1`) and never states current behaviour on its own. The gate checks each claim against the code: one the code contradicts is refused with what is there; one it cannot check as stated is refused for you to restate or drop. A design that relies on nothing existing states none.",
    '- `alternatives` are the roads NOT taken — never the chosen approach; each carries `whyRejected`.',
    '- `components`: every one has its own `key` (P1, P2, … in the order listed) and a `kind` (its runtime role).',
    "- `highLevel`: required — the change's `profile`, a one-sentence `headline`, and 0–3 `views`. A view names components only by those keys, and must show something that changes.",
    '- `documentConformance.locator`: exactly one repo path (or one `path — test name` / one path:line), never two paths or a path plus a remark. An obligation marked `answered in the work` cites the design itself — `<CR docs folder>/design/design.md#<heading>` of the section that answers it — never existing code.',
    `- ${areasLine(knownAreaIds)}`,
    `- ${MAP_PROPOSAL_LINE}`,
  ].join('\n');
}

// What `areas` may hold here: nothing (no map), only `unmapped` or a proposal
// (a map that declares no functional areas), or one of the declared ids — at
// any depth of the hierarchy, folderless ones included.
function areasLine(knownAreaIds: string[] | undefined): string {
  if (knownAreaIds === undefined) return 'This repository has no code map: leave `areas` out.';
  if (knownAreaIds.length === 0) {
    return `This repository's code map declares no functional areas: every component's \`areas\` is ['${UNMAPPED_AREA}'] unless your functionalAreas lists a new functional area it lands in.`;
  }
  const ids = knownAreaIds.map((id) => `'${id}'`).join(', ');
  return `Every component's \`areas\` uses only these ids: ${ids} — at whatever depth fits — or a new functional area your functionalAreas lists, and never ['${UNMAPPED_AREA}'] on a change request with a functional area list.`;
}

// The tool host wants a ZodRawShape, and `submit_design` is a discriminated
// UNION — there is no single shape to hand it. The MINIMAL option is the
// permissive one (its depth-specific fields are optional), so it advertises
// every field with the discriminator pinned to the triage's depth when one is
// known — the model never chooses a depth — and widened to both when none
// is. Nothing is actually loosened: the tool handler and the submit gate
// both re-parse with the real union, so a full-depth payload missing its
// alternatives is still rejected — just by the gate's voice rather than the
// SDK's. It is the ADVERTISED union's option (`server-filled.ts`): what the
// contract's `normalise` fills is not asked for.
function submitDesignShape(
  advertised: AdvertisedDesignSchema,
  depth: ContractScenario | undefined,
): ZodRawShape {
  const minimal = advertised.options.find(
    (option) => option.shape.depth.safeParse('minimal').success,
  );
  if (minimal === undefined) {
    throw new Error(
      'advertisedDesignSchema no longer has a minimal-depth option — tools.ts is stale.',
    );
  }
  const depthSchema =
    depth === undefined
      ? z.enum(['minimal', 'full'])
      : z.literal(depth).describe(`Fixed by the triage verdict: '${depth}'.`);
  return { ...minimal.shape, depth: depthSchema };
}
