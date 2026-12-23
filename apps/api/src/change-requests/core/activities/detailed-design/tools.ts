// The `rogo_detailed_design` tool server: one tool, `submit_detailed_design`.
//
// Thin by design (validate → record → persist). Whether a submission is ACCEPTABLE is the submit
// gate's, which the structured-contract host composes.

import { crFunctionalAreaListSchema, verificationEntrySchema } from '@rogo/api-schemas';
import type { ZodRawShape } from 'zod';
import { z } from 'zod';

import type {
  ContractScenario,
  ContractSessionConfig,
  ContractToolsInput,
} from '../../structured-contract/index.js';
import {
  buildSubmitTool,
  DraftState,
  isContractScenario,
} from '../../structured-contract/index.js';

import type { SubmitDetailedDesignInput } from './schema.js';
import { askedDetailedDesignSchema, submitDetailedDesignSchema, UNMAPPED_AREA } from './schema.js';

export const DETAILED_DESIGN_SERVER = 'rogo_detailed_design';
export const SUBMIT_DETAILED_DESIGN = 'submit_detailed_design';
export const DETAILED_DESIGN_CONTRACT_ID = 'detailed_design@1';

// The payload the model is asked for: the asked schema — plain answers, the lighter failure matrix
// (design-levels-adoption 6.2, 6.3) — without a revise's `fixes`, which only the revise envelope
// carries. Still a union on `depth`, so the prompt shows what full depth demands. The functional
// area list (15-functional-domain-gates) is required in what is shown: the stored schema keeps it
// optional so a detail from before parses.
const [storedFull, storedMinimal] = askedDetailedDesignSchema.options;
const shownList = {
  functionalAreas: crFunctionalAreaListSchema.describe(
    storedMinimal.shape.functionalAreas.description ?? 'The functional area list.',
  ),
};
export const advertisedDetailedDesignSchema = z.discriminatedUnion('depth', [
  storedFull.omit({ fixes: true, responses: true, responseBase: true }).extend(shownList),
  storedMinimal.omit({ fixes: true, responses: true, responseBase: true }).extend(shownList),
]);

const behaviourVerification = {
  verification: z
    .array(verificationEntrySchema)
    .default([])
    .describe(
      'One entry per requirement id the high-level components satisfy (R-ids and D-ids): how it ' +
        'will be shown satisfied and, in `strategy`, the observable result that shows it. No spec ' +
        'file and no test title: the tests are chosen after this design is approved. One you ' +
        'cannot classify is an open question naming it instead.',
    ),
};
const [advertisedFull, advertisedMinimal] = advertisedDetailedDesignSchema.options;
export const advertisedBehaviourDesignSchema = z.discriminatedUnion('depth', [
  advertisedFull.extend(behaviourVerification),
  advertisedMinimal.extend(behaviourVerification),
]);

type AdvertisedDesign =
  | typeof advertisedDetailedDesignSchema
  | typeof advertisedBehaviourDesignSchema;

const VERIFICATION_LINE =
  '- `verification`: one entry per requirement id the high-level components satisfy, naming the spec files that will show it — or an open question naming the id. A case that must hold is a requirement with a spec: a D-id of the high-level design.';
const BEHAVIOUR_VERIFICATION_LINE =
  '- `verification`: one entry per requirement id the high-level components satisfy, saying how it is shown and the observable result that shows it — or an open question naming the id. Name no spec file and no test title: the tests are chosen after this design is approved. A case that must hold is a requirement: a D-id of the high-level design.';

export function buildDetailedDesignTools(
  input: ContractToolsInput,
): ContractSessionConfig<SubmitDetailedDesignInput> {
  return detailedDesignTools(input, advertisedDetailedDesignSchema, VERIFICATION_LINE);
}

export function buildBehaviourDesignTools(
  input: ContractToolsInput,
): ContractSessionConfig<SubmitDetailedDesignInput> {
  return detailedDesignTools(input, advertisedBehaviourDesignSchema, BEHAVIOUR_VERIFICATION_LINE);
}

function detailedDesignTools(
  input: ContractToolsInput,
  advertised: AdvertisedDesign,
  verificationLine: string,
): ContractSessionConfig<SubmitDetailedDesignInput> {
  const state = new DraftState<SubmitDetailedDesignInput>(DETAILED_DESIGN_CONTRACT_ID);
  const depth = triageDepth(input.priorOutputs);
  return {
    sessionTools: {
      serverName: DETAILED_DESIGN_SERVER,
      tools: [
        buildSubmitTool({
          contract: { schema: submitDetailedDesignSchema, submitTool: SUBMIT_DETAILED_DESIGN },
          description: submitDescription(depth, input.knownAreaIds, verificationLine),
          inputSchemaShape: submitShape(depth, advertised),
          activityRecordId: input.activityRecordId,
          persister: input.persister,
          state,
        }),
      ],
    },
    state,
  };
}

function triageDepth(
  priorOutputs: Readonly<Record<string, Record<string, unknown>>>,
): ContractScenario | undefined {
  const depth = priorOutputs['design_triage']?.['depth'];
  return isContractScenario(depth) ? depth : undefined;
}

// The rules the gate holds the submit to, stated before the first call.
function submitDescription(
  depth: ContractScenario | undefined,
  knownAreaIds: string[] | undefined,
  verificationLine: string,
): string {
  const depthLine =
    depth === undefined
      ? '`depth` is the triage verdict.'
      : `\`depth\` is '${depth}' — the triage verdict; the gate refuses any other value.`;
  return [
    'Submit the detailed design. THIS CALL is the deliverable — chat prose is discarded and `design/detailed-design.md` is rendered from this payload.',
    'The gate checks the whole payload at once and lists every failing check in one rejection; fix all of them and call again once. What it holds you to:',
    `- ${depthLine}`,
    '- `files`: every file the change touches, once each. `status` is `existing` (it is there and changes), `new` (it is not there yet) or `removed`. An existing or removed file cites what in it the change touches.',
    "- `claims`: a statement the detail relies on about how existing code, configuration or docs behave is written only as a claim — not every symbol you touch — one each, ids `k1`, `k2`, …: its `kind`, the file it is about (`subject`), the `path:line` places that show it, and what it asserts (`expected`, in the kind's shape). The narrative cites a claim by id (`claim:k1`) and never states current behaviour on its own. The gate checks each claim against the code: one the code contradicts is refused with what is there; one it cannot check as stated (the subject is not the file that declares or emits it, a `fields` claim on something that is no log call) is refused for you to restate or drop.",
    "- `components`: the approved high-level design's keys (P1, P2, …), never one of your own. Every high-level component is served by at least one file or artifact.",
    '- `otherArtifacts`: what is not a path — a migration, setting, env variable, seed row, assignment, dependency or document — each once by `kind` and `name`.',
    verificationLine,
    "- `interfaceChanges`: each realises one of the high-level design's interfaces, by its id (`realises: I1`); a data-model change names the interface it travels on where it has one.",
    "- At depth 'full', `analyses` does only what the triage demanded. The failure matrix is one row per dependency whose failure behaviour the change affects: what the change does when it fails, guidance for the developer — no mode is owed. A row resolved as an accepted risk or a derived requirement names one in the high-level design's register.",
    '- No phases and no order: the planner does that.',
    '- A component, interface, functional area, risk or D-id the change needs and the high-level design lacks is an open question naming it, never an invention — the high-level design is then redone.',
    "- `functionalAreas`: the high-level design's functional area list, refined — every file and artifact lands in one of its entries; each new functional area gets its folder (`dir`), and its map files (`_rogo/functional-area-list.yaml` and `<dir>/_rogo/policy.yaml` on a central list, the folder's `_rogo/policy.yaml` on the older format) are on `files`; a new file never lands in `unmapped` on a mapped repository. An entry no file lands in carries an `unusedReason`; one you drop goes in `droppedFunctionalAreas` with why.",
    `- ${areasLine(knownAreaIds)}`,
  ].join('\n');
}

function areasLine(knownAreaIds: string[] | undefined): string {
  if (knownAreaIds === undefined) return 'This repository has no code map: leave `areas` out.';
  if (knownAreaIds.length === 0) {
    return `This repository's code map declares no functional areas: every \`areas\` is ['${UNMAPPED_AREA}'] unless the functional area list has a new functional area for it.`;
  }
  const ids = knownAreaIds.map((id) => `'${id}'`).join(', ');
  return `Every \`areas\` uses only these ids: ${ids}, or a new functional area on the list.`;
}

// The minimal option advertises every field (its depth-specific `analyses` optional), with the
// discriminator pinned to the triage's depth when one is known. The handler and the gate re-parse
// with the real union.
function submitShape(
  depth: ContractScenario | undefined,
  advertised: AdvertisedDesign,
): ZodRawShape {
  const minimal = advertised.options.find(
    (option) => option.shape.depth.safeParse('minimal').success,
  );
  if (minimal === undefined) {
    throw new Error(
      'submitDetailedDesignSchema no longer has a minimal-depth option — tools.ts is stale.',
    );
  }
  const { shape } = minimal;
  const depthSchema =
    depth === undefined
      ? z.enum(['minimal', 'full'])
      : z.literal(depth).describe(`Fixed by the triage verdict: '${depth}'.`);
  return { ...shape, depth: depthSchema };
}
