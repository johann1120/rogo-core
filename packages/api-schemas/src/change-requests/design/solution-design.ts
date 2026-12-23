// `submit_design` — the solution architect's deliverable (design-stage
// req §§2–8, 26–28, 31, 33–34).
//
// Wire shapes only. The field caps here replaced the old prompt's 150-word
// rule (req §16): brevity is a contract the schema enforces, not an
// instruction the model may drift from. Everything zod cannot see — coverage
// against the requirement universe, whether a cited path exists and names a
// symbol that is there, whether the demanded analysis was actually
// discharged — lives in the pure gate.

import { z } from 'zod';
import { isKebabCase, policyFileSchema } from '../../governance/area-map.js';
import { documentConformanceSchema } from '../../governance/documents.js';
import { facts } from '../../shared/common.js';
import {
  crFunctionalAreaListSchema,
  droppedFunctionalAreaSchema,
} from '../functional-area-list.js';
import {
  claimsShape,
  doerProtocolReplyShape,
  reviseEnvelopeShape,
  reviseFixesField,
  storedFindingRevisionShape,
} from '../review-protocol.js';
import { proposedDecisionSchema } from './decision-memory.js';
import {
  componentKindSchema,
  DESIGN_COMPONENT_KEY_PATTERN,
  designHighLevelDesignSchema,
} from './high-level-design.js';

// ── shared atoms ───────────────────────────────────────────────────────────

// A named symbol: identifier segments joined by `.`, `::` or `#` — a function,
// a field path, `Class::method`, `Class#method` — or a dotted event name like
// `harness.run.error` (a segment may carry `-`, as event and config keys do).
// A joiner must be followed by a new segment's first character (the lookaheads),
// which keeps the pattern linear — no nested quantifier.
export const CITATION_SYMBOL_PATTERN =
  /^[A-Za-z_$](?:[\w$-]|\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$/;

// A single lowercase word this common occurs in nearly every file, so finding
// it proves nothing: name the identifier it is part of instead. Only a bare,
// undotted lowercase word is held to this list — `error` is refused,
// `harness.run.error` and `ErrorKind` are not.
export const GENERIC_CITATION_SYMBOLS: ReadonlySet<string> = new Set([
  'error',
  'errors',
  'data',
  'config',
  'value',
  'values',
  'result',
  'results',
  'true',
  'false',
  'null',
  'undefined',
  'none',
  'type',
  'name',
  'key',
  'item',
  'items',
  'list',
  'string',
  'number',
  'object',
  'array',
  'function',
  'return',
  'const',
  'state',
  'status',
  'message',
  'options',
  'input',
  'output',
  'event',
  'index',
  'default',
  'this',
  'self',
]);

export const citationSchema = z.object({
  path: z.string().min(1).max(300), // repo-root-relative
  line: z.number().int().positive().optional(),
  // What the cited code actually DOES. Shown to the reviewer next to the
  // claim (req §5), who checks it against the file. The submit gate checks
  // two things mechanically: that `path` exists in the worktree snapshot
  // taken before the run, and that a named `symbol` (unless `proposed`)
  // occurs in that file outside a comment line — the file is read just
  // before the gate (`prepareGate`, design-review-convergence 5.3). Whether
  // the justification is TRUE is the reviewer's judgment; the post-submit
  // validation pass that once checked it is retired (`solution-design/gate.ts`).
  justification: z.string().min(1).max(300),
  // The event, function, field or limit the claim names. A design that names
  // one names it as the code spells it, so the gate can look: CR-5's design
  // named a log event the cited file never emits.
  symbol: z
    .string()
    .min(3)
    .max(200)
    .regex(CITATION_SYMBOL_PATTERN, {
      message:
        'a symbol is an identifier as the code spells it — `runHeadless`, `AcpSession.close`, ' +
        '`Foo::bar`, `Class#method` — or a dotted event name like `harness.run.error`',
    })
    .refine((symbol) => !GENERIC_CITATION_SYMBOLS.has(symbol), {
      message:
        'a generic word occurs in nearly every file and proves nothing — name the identifier ' +
        'or event it is part of',
    })
    .optional()
    .describe(
      'The event, function, field or limit the claim names, spelled as in `path`. The gate ' +
        'greps `path` for it outside comments and refuses the submit if absent: grep first.',
    ),
  // The design INTRODUCES `symbol`: it does not exist yet, so the gate does
  // not look for it. `path` must still exist — cite where it will live.
  proposed: z
    .boolean()
    .optional()
    .describe('true when this design introduces `symbol`: the gate does not look for it.'),
});
export type Citation = z.infer<typeof citationSchema>;

export const requirementRefSchema = z.string().regex(/^[RD]\d+$/);

// Every red cell in an analysis names one of exactly three resolutions
// (req §28). "Noted" is not among them.
export const redCellResolutionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('mitigation'), text: z.string().min(1).max(400) }),
  z.object({ kind: z.literal('accepted_risk'), riskId: z.string().min(1) }),
  z.object({
    kind: z.literal('derived_requirement'),
    requirementId: z.string().regex(/^D\d+$/),
  }),
]);

// ── record_design_decision (req §§24, 31, 33) ─────────────────────────────

export const recordDesignDecisionSchema = proposedDecisionSchema.extend({
  // Stable id within this design, so the payload's registry can point back.
  id: z.string().min(1).max(60),
  // Obligations this decision CREATES — registered into the trace spine so a
  // consequence of a design decision is tracked like any requirement (req §33).
  derivedRequirements: z
    .array(
      z.object({
        id: z.string().regex(/^D\d+$/),
        statement: facts({
          describe:
            'The obligation this decision creates, one sentence per entry — the same shape as ' +
            'an intake requirement statement. Never join obligations with semicolons.',
        }),
        rationale: z.string().min(1).max(600),
      }),
    )
    .default([]),
});
export type RecordDesignDecisionInput = z.infer<typeof recordDesignDecisionSchema>;

// ── the code map, from the design's side (architect-grooms-the-code-map) ──

// The one area id that is not in any map: "this lands somewhere nobody has
// mapped". Accepted by the gate on purpose — a design that says so is more
// useful than one that invents an area to satisfy a rule — and counted, so
// the reviewer sees how much of the design has no home.
export const UNMAPPED_AREA = 'unmapped';

const POLICY = policyFileSchema.shape;

// A proposed change to the code map comes in two halves, because the map
// keeps them in two places (_plans/functional-areas/functional-area-hierarchy.md,
// 2.7):
//
//   the DEFINITION   what a functional area is — id, name, purpose, parent,
//                    cross-cutting. It goes on the central list,
//                    `_rogo/functional-area-list.yaml`.
//   the FOLDER       which folder is its code (`dir`) and the rules for
//                    touching that code — the process labels and
//                    `coversSubfolders`. They go in that folder's
//                    `_rogo/policy.yaml`, which only POINTS at the id.
//
// A repository with no central list is on the older format: there the
// definition and the labels both go into the folder's own policy file, as
// they always did, and approval never creates a list.
//
// The halves are separate shapes, spread into ONE flat object rather than
// nested: a design stored before the split parses unchanged, and readers that
// run inside a workflow (`review-lenses.ts`) read the labels where they have
// always been.

// The definition. `features` is the older format's alone: the central list
// carries none — a capability a requester would name on its own is a level-3
// functional area, a child.
const mapDefinitionShape = {
  name: POLICY.name.unwrap(),
  purpose: POLICY.purpose.unwrap(),
  // Functional parent, by id, at any level of the hierarchy.
  parent: POLICY.parent,
  crossCutting: POLICY.crossCutting,
  features: POLICY.features,
};

// The process labels a policy file may carry, verbatim from the policy
// schema so a proposal can never name a value the compiler would reject.
const policyLabelsShape = {
  sensitivity: POLICY.sensitivity,
  rigor: POLICY.rigor,
  maturity: POLICY.maturity,
  contractSurface: POLICY.contractSurface,
  risk: POLICY.risk,
};

// What a folder's policy says besides the ids it points at.
const mapFolderFieldsShape = {
  coversSubfolders: POLICY.coversSubfolders,
  ...policyLabelsShape,
};
// Their names, for the readers that route a proposal's fields to a folder.
export const MAP_FOLDER_FIELDS = [
  'coversSubfolders',
  'sensitivity',
  'rigor',
  'maturity',
  'contractSurface',
  'risk',
] as const satisfies readonly (keyof typeof mapFolderFieldsShape)[];

// Repo-root-relative folder, `.` for the root. Its location IS its scope,
// exactly as for every other policy file.
const mapDirSchema = z.string().min(1).max(300);

// A proposed change to the code map. Modelled on the triage's
// `scopeProposal`: a proposal, routed to a human with the design, never
// applied without one. The files are rendered from the validated proposal by
// code on approval (`promote-map.ts`), never retyped by a model.
export const mapProposalSchema = z.discriminatedUnion('kind', [
  // A NEW functional area, at any level: its definition, and — when it has a
  // folder of its own — that folder, which comes to point at it. With no
  // folder it reads its parent's files. The folder fields need the folder.
  z.object({
    kind: z.literal('add'),
    functionalArea: z
      .string()
      .min(1)
      .max(64)
      .refine(isKebabCase, 'functionalArea must be kebab-case'),
    ...mapDefinitionShape,
    dir: mapDirSchema.optional(),
    ...mapFolderFieldsShape,
    // Why the nearest existing functional area is the wrong home for this
    // code — the sentence the reviewer judges the proposal on.
    reason: z.string().min(1).max(500),
  }),
  // An EXISTING functional area: a field patch on its definition, on one
  // folder's labels, or both — and with `dir`, that folder comes to point at
  // it. Fields left out are left alone.
  z
    .object({
      kind: z.literal('amend'),
      functionalArea: z.string().min(1).max(64),
      // The folder the folder fields are set on, which (with a central list)
      // also comes to point at the functional area. Left out, they go to its
      // one folder — with a central list, only when it has exactly one; in
      // the older format, the folder that defines it.
      dir: mapDirSchema.optional(),
      changes: z
        .object({
          name: POLICY.name,
          purpose: POLICY.purpose,
          // Explicit null removes the parent, making the definition a root.
          parent: POLICY.parent.nullable(),
          crossCutting: z.boolean().optional(),
          features: z.array(z.string().max(200)).optional(),
          ...mapFolderFieldsShape,
        })
        .default({}),
      reason: z.string().min(1).max(500),
    })
    .refine(
      (entry) =>
        entry.dir !== undefined ||
        Object.values(entry.changes).some((value) => value !== undefined),
      {
        message:
          'an amendment must change at least one field, or name a folder (dir) to point at the functional area',
      },
    ),
]);
export type MapProposal = z.infer<typeof mapProposalSchema>;
export type MapProposalAdd = Extract<MapProposal, { kind: 'add' }>;
export type MapProposalAmend = Extract<MapProposal, { kind: 'amend' }>;

// ── submit_design building blocks ─────────────────────────────────────────

// What the high-level design's views name a component by (_plans/high-level-design/plan.md,
// 6.1). `P`, not the Epic's `K`: an Epic's K-keys reach its change requests' requirements, so
// the architect would otherwise see two K1s.
export const designComponentKeySchema = z
  .string()
  .regex(DESIGN_COMPONENT_KEY_PATTERN)
  .describe(
    "This component's key — P1, P2, … in the order the components are listed, each used once. " +
      "The high-level design's views name the component by it.",
  );

// Where in the code map something lands — a component, or a file of the detailed design.
// Optional; `unmapped` alone or real ids, never both.
export const designAreasSchema = z
  .array(z.string().min(1).max(64))
  .min(1)
  .optional()
  .refine((areas) => areas === undefined || !areas.includes(UNMAPPED_AREA) || areas.length === 1, {
    message: `'${UNMAPPED_AREA}' may not be combined with a real area`,
  });

export const designComponentSchema = z.object({
  // `key` and `kind` (high-level design, 6.1) are optional in the SCHEMA so designs and drafts
  // recorded before them still parse — the `areas` precedent below. The GATE demands both on
  // every new submission, and the shape the architect is shown has them required
  // (`server-filled.ts` in the solution-design activity).
  key: designComponentKeySchema.optional(),
  name: z.string().min(1).max(120),
  kind: componentKindSchema.optional(),
  change: z.enum(['new', 'modified', 'removed']),
  // Each entry is one short, standalone statement of what the component does.
  responsibility: facts({
    describe:
      'What the component does, one responsibility per entry. Never a paragraph joined ' +
      'with semicolons.',
  }),
  satisfies: z.array(requirementRefSchema).default([]), // [] for pure plumbing
  // req §5 — every component grounded, in a whole design. The high-level design cites no files
  // (_plans/mvp-rework/07-design-split.md): the detailed design does, file by file. So the stored
  // schema defaults it, and the GATE demands one citation per component of a design that is not
  // `altitude: 'high'` — every design recorded before the split.
  citations: z.array(citationSchema).default([]),
  // Where in the code map the component lands: one or more declared area
  // ids, ids this payload's own `mapProposal` adds, or `[unmapped]` — a
  // component genuinely spanning several areas names all of them, but
  // `unmapped` means "nowhere to live" so it may never sit alongside a real
  // id. Optional in the SCHEMA so designs recorded before the map existed
  // still parse — the GATE demands it whenever the repository has a map
  // (the `documentConformance` precedent).
  areas: designAreasSchema,
});

// A road NOT taken. The chosen approach is `approach`, never an entry here —
// an alternative owes a `whyRejected`, and the one you picked has none.
export const designAlternativeSchema = z.object({
  id: z.string().min(1).max(60),
  title: z.string().min(1).max(120),
  isDoNothing: z.boolean(),
  // Elaboration, not a caption: a straw man is how a design pretends to have
  // considered alternatives. `max: 8, entry: 250` kept the 2000 it shipped with;
  // `max: 9` adds the summary in front, so the summary does not cost a fact.
  approach: facts({
    max: 9,
    entry: 250,
    describe:
      'How this alternative would work, one fact per entry — elaborated, not a caption; ' +
      'the gate refuses an alternative thinner than half the longest.',
  }),
  tradeoffs: z.object({
    pros: z.array(z.string().max(300)).min(1),
    cons: z.array(z.string().max(300)).min(1),
  }),
  whyRejected: facts({
    describe:
      'Why this alternative loses to the chosen approach, one fact per entry. Every entry ' +
      'in alternatives is a road not taken — never list the chosen approach itself here.',
  }),
});

const ALTERNATIVES_DESCRIBE =
  'The roads NOT taken: exactly one do-nothing option plus at least two real alternatives ' +
  'at full depth, each elaborated at comparable length. The chosen approach is `approach`, ' +
  'not an entry here.';

// ── the contracted analyses (req §28) ─────────────────────────────────────
// Keyed by name; the triage demands by key and the gate checks discharge
// through `ANALYSIS_PAYLOAD_KEY` (design/triage.ts) so the two never drift.

export const strideRowSchema = z.object({
  element: z.string().min(1).max(120), // component or flow
  threat: z.enum(['spoofing', 'tampering', 'repudiation', 'info_disclosure', 'dos', 'elevation']),
  scenario: z.string().min(1).max(400),
  resolution: redCellResolutionSchema,
});

export const failureCellSchema = z.object({
  dependency: z.string().min(1).max(120),
  mode: z.enum(['timeout', 'error', 'partial_failure']),
  behavior: z.string().min(1).max(400), // the forced answer per edge
  resolution: redCellResolutionSchema,
  // A behaviour that names a signal — the log event a timeout raises, the
  // cap that stops a retry — cites it, `symbol` and all, so the gate checks
  // it like any other citation. Optional: "the error propagates" names none.
  citations: z
    .array(citationSchema)
    .max(10)
    .optional()
    .describe('A behaviour that names an event, limit or function cites it, with `symbol`.'),
});

export const capacityLineSchema = z.object({
  quantity: z.string().min(1).max(120), // "webhook bursts/min"
  formula: z.string().min(1).max(300),
  inputs: z
    .array(
      z.object({
        name: z.string().max(80),
        value: z.string().max(80),
        // Cited numbers, not vibes.
        source: citationSchema,
      }),
    )
    .min(1),
  result: z.string().min(1).max(120),
  headroom: z.string().max(200).optional(),
});

export const designAnalysesSchema = z.object({
  strideRows: z.array(strideRowSchema).optional(),
  failureMatrix: z.array(failureCellSchema).optional(),
  capacityMath: z.array(capacityLineSchema).optional(),
});

// ── verification seam (req §§26–27) ───────────────────────────────────────
// The fields exist now; evidence-producing agents come later. What matters
// today is that "how would we know this is satisfied" is answered per
// requirement rather than left blank.
export const verificationEntrySchema = z.object({
  requirementId: requirementRefSchema,
  method: z.enum(['test', 'analysis', 'inspection', 'demonstration']),
  shape: z.enum(['example', 'invariant', 'protocol', 'lifecycle']),
  strategy: z.string().min(1).max(400),
});

export const designRiskSchema = z.object({
  id: z.string().min(1).max(60),
  risk: z.string().min(1).max(400),
  severity: z.enum(['low', 'medium', 'high']),
  accepted: z.boolean(),
  mitigation: z.string().max(400).optional(),
  // Survives into planning (req §35) — a risk with no owner is a risk nobody
  // revisits.
  owner: z.enum(['design', 'operator', 'requester']),
  trigger: z.string().min(1).max(300), // what makes it fire / earn a revisit
});

export const designOpenQuestionSchema = z.object({
  question: z.string().min(1).max(300),
  owner: z.enum(['requester', 'design', 'operator']),
  blocking: z.boolean(),
  // "I cannot classify this requirement's verification" lands here rather
  // than as a blank verification row.
  requirementId: requirementRefSchema.optional(),
});

// Present-or-explicitly-absent (req §2): silence about assumptions is the
// failure mode, so the schema makes silence unrepresentable.
//
// DECISION, 2026-09-21 (agent-submit-reliability-and-diagnosis 2c): this stays
// strict, and a string is NOT coerced into it. A 27B model sent a paragraph
// here seventeen times running and the run burned to its token cap, which
// makes loosening the schema look like the fix. It is not:
//
//   - coercing `string → { none: false, items: [...] }` would turn the banned
//     paragraph into one legal "assumption" and silently defeat the very gate
//     this shape exists to be;
//   - simplifying the union trades design quality, permanently and for every
//     model, against one weak model's convenience.
//
// What changed instead: the rejection now shows the expected shape and a
// minimal valid value (`structured-contract/rejection-hint.ts`), and a run
// that keeps being refused is ended rather than left to burn. If a model still
// cannot meet the contract after that, the answer is a better model for that
// step — `solution_architect` moves to the OpenRouter DeepSeek row, as the L3
// reviews already did.
//
// `type: 'object'` is published beside the union's `oneOf` (cr:test,
// 2026-09-24). A bare `oneOf` names no type, and a field whose published
// schema names no type arrives as a JSON STRING: on the rig every
// `submit_design` carried a valid `{"none":false,"items":[…]}` here as text —
// `{}` included — while every typed sibling arrived as an object, and all ten
// submits were refused `expected object, received string`. Both branches are
// objects, so this states what the union already requires; nothing it accepts
// or refuses changes.
export const designAssumptionsSchema = z
  .discriminatedUnion('none', [
    z.object({
      none: z.literal(false),
      items: z
        .array(
          z.object({
            assumption: z.string().min(1).max(400), // falsifiable statement
            insteadOfAsking: z.string().max(300).optional(), // the question it replaced
          }),
        )
        .min(1),
    }),
    z.object({
      none: z.literal(true),
      reason: facts({ describe: 'Why nothing had to be assumed, one fact per entry.' }),
    }),
  ])
  .meta({ type: 'object' });

// ── submit_design — depth-discriminated (req §§3, 9) ──────────────────────

// The caps a submitted design is held to (settings-registry 5.1, decision 5): the setting
// `design.maxNarrativeChars` drives the submit schema, the advertised tool schema and the
// prompt's schema section. A reader of a STORED design never takes them — it reads at the fixed
// ceiling (`storedSubmitDesignSchema`).
export interface SolutionDesignCaps {
  // `approach.narrative`, in characters.
  readonly maxNarrativeChars: number;
}

export const SOLUTION_DESIGN_SUBMIT_CAPS = {
  maxNarrativeChars: 240_000,
} as const satisfies SolutionDesignCaps;

// The highest `maxNarrativeChars` the setting allows, and what every stored-design reader reads at.
export const DESIGN_NARRATIVE_CEILING = 2_400_000;

// A diagram the design draws: Mermaid, under a title.
export const designDiagramSchema = z.object({
  title: z.string().max(120),
  mermaid: z.string().min(1).max(4000),
});

// An interface or data-model change, grounded in the code it changes — the detailed design's
// (`detailed-design.ts`), and a whole design's from before the architect named interfaces
// (design-levels-adoption 5.2): read back from a stored design, never asked of the architect.
export const databaseTargetSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('prisma_model'),
    path: z.string().min(1).max(300),
    model: z.string().regex(/^[A-Za-z_]\w*$/),
  }),
  z.object({
    kind: z.literal('sql_table'),
    schema: z.string().min(1).max(120),
    table: z.string().min(1).max(120),
  }),
]);
export type DatabaseTarget = z.infer<typeof databaseTargetSchema>;

// A legacy design's exact citation still needs its source bytes to distinguish a model/table
// from a field, enum or index. The evidence adapter resolves it, never a prose-name heuristic.
export const plannedDatabaseTargetSchema = z.union([
  databaseTargetSchema,
  z.object({
    kind: z.literal('citation'),
    path: z.string().min(1).max(300),
    symbol: z.string().min(1).max(200),
  }),
]);
export type PlannedDatabaseTarget = z.infer<typeof plannedDatabaseTargetSchema>;

export const designChangeEntrySchema = z.object({
  name: z.string().max(120),
  change: z.string().max(400),
  citations: z.array(citationSchema).min(1),
  databaseTarget: databaseTargetSchema
    .optional()
    .describe(
      'The exact model or schema-qualified table this change edits, including a proposed new entity. Name the Prisma schema file and model, or the SQL schema and table; never guess from prose. Used for the factual overlap collision floor.',
    ),
});

// The far end of an interface that leaves the change: a provider, a caller, a system the request
// names — anything that is not one of the design's components.
export const EXTERNAL_INTERFACE_END = 'external';
export const DESIGN_INTERFACE_ID_PATTERN = /^I\d+$/;

// An interface between two of the high-level design's components, or between one and something
// outside the change (design-levels-adoption 5.1): what flows where — never its schema, its route
// shape or its file. A route the request names is the `carries` of the interface it travels on.
// The detailed design makes each one concrete. Whether `from` and `to` are components this design
// has is the advisory check `architect.interfaces`'s, not the schema's.
export const designInterfaceSchema = z.object({
  id: z
    .string()
    .regex(DESIGN_INTERFACE_ID_PATTERN)
    .describe("This interface's id — I1, I2, … in the order listed, each used once."),
  from: z
    .string()
    .regex(DESIGN_COMPONENT_KEY_PATTERN)
    .describe('The key of the component it starts at (P1, P2, …).'),
  to: z
    .string()
    .regex(/^(?:P\d+|external)$/)
    .describe(
      `The key of the component it reaches, or '${EXTERNAL_INTERFACE_END}' for something outside the change.`,
    ),
  carries: z
    .string()
    .min(1)
    .max(400)
    .describe(
      'What flows across it, in a sentence — the request, event or data and which way it goes. ' +
        'Never its schema, its fields or a file.',
    ),
});
export type DesignInterface = z.infer<typeof designInterfaceSchema>;

// How far down a design goes (_plans/mvp-rework/07-design-split.md). `high`: the architect's
// high-level design — components, areas, decisions and risks, no files; the detailed design
// (`detailed_design@1`) carries the files, the analyses and the verification. Absent: a whole
// design from before the split, judged as one.
export const DESIGN_ALTITUDE_HIGH = 'high';

const designBaseShapeFor = (caps: SolutionDesignCaps) => ({
  // Optional when stored: absent is a whole design from before the split. The shapes the
  // architect is shown require it (`server-filled.ts`); nothing fills it.
  altitude: z.literal(DESIGN_ALTITUDE_HIGH).optional(),
  // `max: 8` kept the 1500 it shipped with; `max: 9` adds the summary in front,
  // so the summary does not cost a fact. Kept an array of facts on
  // purpose, and never coerced from a string — see the decision on
  // `designAssumptionsSchema` above: a paragraph accepted as a single "fact"
  // passes the check while defeating what it checks for.
  context: facts({
    max: 9,
    describe:
      'The forces at play, one fact per entry — what exists today, what the request changes, ' +
      'what constrains the design. Never a paragraph joined with semicolons.',
  }),
  goals: z.array(z.string().max(300)).min(1),
  nonGoals: z.array(z.string().max(300)).default([]), // may be empty, never absent
  approach: z.object({
    // `entry` used to pin this at 300, below the `facts()` default, and 300 is
    // one of the caps the models overran (contract-submit-retry-loops
    // Phase 2). It now takes the shared default rather than holding its own
    // number — one less place a cap drifts out of step with the evidence.
    summary: facts({
      describe:
        'The approach in facts, one per entry — the shape of the change, not the ' +
        'narrative. Never a paragraph joined with semicolons.',
    }),
    // The design writes each checklist's answers as a `### <Name>` section here
    // (design-review-convergence 7.7); its length is the setting's, not a number fixed here.
    narrative: z.string().min(1).max(caps.maxNarrativeChars),
    diagrams: z.array(designDiagramSchema).default([]),
  }),
  components: z.array(designComponentSchema).min(1),
  // The one page a reviewer reads first (high-level design, 6.1): the change's profile, a
  // headline and 0–3 views naming the components above by key. Optional in the SCHEMA, like
  // `key` and `kind` on a component: a design recorded before it still parses, and renders
  // without the section. The gate demands it on every new submission.
  highLevel: designHighLevelDesignSchema.optional(),
  // Changes this design proposes to the code map itself — new areas its
  // components land in, amendments to areas whose definition no longer
  // holds. Reviewed with the design; written as files only on approval.
  mapProposal: z.array(mapProposalSchema).default([]),
  // The CR functional area list as this design leaves it (_plans/mvp-rework/15-functional-domain-
  // gates.md): every functional area the change involves — existing, new and amended — completing
  // what intake proposed. It replaces `mapProposal` in what the architect is shown (the advertised
  // and file shapes require it and leave `mapProposal` out); optional here so a design stored
  // before it parses.
  functionalAreas: crFunctionalAreaListSchema
    .optional()
    .describe(
      'The functional areas this change involves: every one the incoming list names, kept or ' +
        'dropped; every one a component lands in; a `new` entry for a functional area the code ' +
        'map does not have yet (with `name`, `purpose`, `parent`, and its folder in `dir` when ' +
        'you know it), an `amend` entry for one whose definition or folder changes.',
    ),
  // An entry of the incoming list this design drops, each with why — a dropped entry is never
  // silent (`functional_area_dropped_silently`).
  droppedFunctionalAreas: z
    .array(droppedFunctionalAreaSchema)
    .default([])
    .describe('Entries of the incoming functional area list this design drops, each with why.'),
  // The interfaces between the components (design-levels-adoption 5.1), by id. Replaced the
  // `interfaceChanges` and `dataModelChanges` the architect once wrote (5.2): those are the
  // detailed design's, and a design stored with them still reads them (`storedDesignShapeFor`).
  interfaces: z
    .array(designInterfaceSchema)
    .default([])
    .describe(
      'The interfaces between your components, I1, I2, …: what flows from one component to ' +
        `another, or to or from something outside the change ('${EXTERNAL_INTERFACE_END}'). ` +
        'Name what flows, never its schema or a file.',
    ),
  // Every `record_design_decision` call is merged in by the gate, so this
  // may repeat recorded decisions or leave them out; a decision that appears
  // in both keeps the submitted version.
  decisions: z
    .array(recordDesignDecisionSchema)
    .default([])
    .describe(
      'Decisions not yet recorded with record_design_decision. Recorded ones are merged in ' +
        'automatically — do not retype them.',
    ),
  // The registry (req §33): the union of every decision's derivedRequirements,
  // each pointing back at the decision that spawned it.
  derivedRequirements: z
    .array(
      z.object({
        id: z.string().regex(/^D\d+$/),
        statement: facts({
          describe:
            'The obligation this decision creates, one sentence per entry — the same shape as ' +
            'an intake requirement statement. Never join obligations with semicolons.',
        }),
        rationale: z.string().min(1).max(600),
        fromDecisionId: z.string().min(1).max(60),
      }),
    )
    .default([]),
  risks: z.array(designRiskSchema).default([]),
  assumptions: designAssumptionsSchema,
  openQuestions: z.array(designOpenQuestionSchema).default([]),
  notAddressed: z
    .array(
      z.object({
        id: requirementRefSchema,
        reason: z.string().min(1).max(600),
      }),
    )
    .default([]),
  // One row per delivered BLOCKING `_rogo` document (doc-catalog Phase 5).
  // Optional with a default so payloads from CRs that predate the catalog
  // still parse — the GATE, not the schema, demands rows.
  documentConformance: z.array(documentConformanceSchema).default([]),
  // Echo of the triage obligations this design answers; the gate cross-checks
  // it against what the triage actually demanded — by `id` when given, else
  // by the item text.
  mustCoverEcho: z
    .array(
      z.object({
        // The triage's own id for the point (`C1`, `C2`, …) — copy it from the
        // triage verdict. With the id present the item text is free.
        id: z.string().max(20).optional().describe('The mustCover id from the triage verdict.'),
        item: z.string().max(300),
        where: z.string().max(200), // the doc/section that covers it
      }),
    )
    .default([])
    .describe(
      'One row per mustCover point in the triage verdict: its id, the point, and the ' +
        'design doc/section that answers it.',
    ),
  // What exists today that the design relies on, as typed claims (verified-review-cycle 11.1, as
  // the detailed design states them, 1.3): its statements of current behaviour, apart from what it
  // proposes. Optional so a design stored before them parses. Not on the revise envelope: a revise
  // edits them part by part (`claim <id>`), and the ones it does not name carry from the base.
  ...claimsShape,
  // The review protocol (design-review-convergence 8.2): a reply per open review thread, weakest
  // points, answers. The design's own `decisions`, `alternatives` and `assumptions` are its
  // decisions and assumptions (its adapter maps them). Optional, so stored designs parse.
  ...doerProtocolReplyShape,
  // A revise's `fixes` (obligation-list-review-and-scoped-revision 3.2), kept on the merged
  // payload. Never asked for in a whole submit: the advertised and file shapes leave it out.
  fixes: reviseFixesField,
  ...storedFindingRevisionShape,
});

// What a design stored before the architect worked at its level carries besides the submit shape
// (design-levels-adoption 5.2): the interface and data-model changes, the verification and the
// analyses — the detailed design's now, never asked of the architect. A stored design still reads
// them, every one optional, so a design from before parses and renders as it did, and a revise
// of one carries them from its base (`withCarriedFields`, `solution-design/gate.ts`). `interfaces`
// is optional here, not defaulted: a design stored before it names none and renders without the
// section.
const designStoredShapeFor = (caps: SolutionDesignCaps) => ({
  ...designBaseShapeFor(caps),
  interfaces: z.array(designInterfaceSchema).optional(),
  interfaceChanges: z.array(designChangeEntrySchema).optional(),
  dataModelChanges: z.array(designChangeEntrySchema).optional(),
  verification: z.array(verificationEntrySchema).optional(),
  analyses: designAnalysesSchema.optional(),
});

/** The fields a design stored before 5.2 may carry that the architect is no longer asked for. */
export const LEGACY_DESIGN_FIELDS = [
  'interfaceChanges',
  'dataModelChanges',
  'verification',
  'analyses',
] as const;

// The union on `depth` over a shape. Do-nothing plus at least two real alternatives at full depth
// (req §4): the count is zod's; whether they are genuine alternatives rather than straw men is the
// critic's judgment, not a schema's.
function byDepth<TShape extends z.ZodRawShape>(shape: TShape) {
  return z.discriminatedUnion('depth', [
    z.object({
      ...shape,
      depth: z.literal('full'),
      alternatives: z.array(designAlternativeSchema).min(3).describe(ALTERNATIVES_DESCRIBE),
    }),
    z.object({
      ...shape,
      depth: z.literal('minimal'),
      alternatives: z.array(designAlternativeSchema).default([]).describe(ALTERNATIVES_DESCRIBE), // allowed, not demanded
    }),
  ]);
}

// The submit_design union built for `caps`: what the architect submits — at its level, with no
// files, analyses or verification. Pure: every call builds fresh instances (each `facts()` list
// registered as one), so a schema built for one run's caps never leaks into another's.
export function submitDesignSchemaFor(caps: SolutionDesignCaps) {
  return byDepth(designBaseShapeFor(caps));
}

// The stored union built for `caps`: the submit shape and every field a design stored before 5.2
// carries — what a stored design is read with (at the ceiling, below).
function storedDesignSchemaFor(caps: SolutionDesignCaps) {
  return byDepth(designStoredShapeFor(caps));
}

export const submitDesignSchema = submitDesignSchemaFor(SOLUTION_DESIGN_SUBMIT_CAPS);

// Readers of stored designs: held to the fixed ceiling, never the submit caps (decision 5), so a
// design accepted under any value the setting allows reads back.
export const storedSubmitDesignSchema = storedDesignSchemaFor({
  maxNarrativeChars: DESIGN_NARRATIVE_CEILING,
});
// A design as every reader holds it: the stored shape, so a design from before 5.2 is one too —
// what a submit parses is one with the older fields absent.
export type SubmitDesignInput = z.infer<typeof storedSubmitDesignSchema>;

// ── the revise envelope (obligation-list-review-and-scoped-revision 3.2) ──
//
// What `submit_design` takes on a revise — the run after a review round failed: the base it
// edits, the edits by part, which failed entries each fixes, and the protocol fields of a whole
// submit. Its answers (`documentConformance`) merge onto the base's by document and obligation
// number: send only the rows you change. Rogo merges the edits onto the base, then judges, stores
// and renders the whole design. A whole design is still accepted on a revise, unchanged.
export const reviseDesignSchema = z.object({
  ...reviseEnvelopeShape,
  documentConformance: z
    .array(documentConformanceSchema)
    .optional()
    .describe(
      'Only the answer rows you change — a row by documentId, its items by n; every other ' +
        'answer carries from your previous work unchanged.',
    ),
  ...doerProtocolReplyShape,
});
export type ReviseDesignInput = z.infer<typeof reviseDesignSchema>;

// ── structured revision inputs ────────────────────────────────────────────

export const contradictionFlagSchema = z.object({
  decisionMemoryId: z.string(), // the accepted decision contradicted
  byDecisionId: z.string(), // the draft decision that contradicts it
  note: z.string(),
});
export type ContradictionFlag = z.infer<typeof contradictionFlagSchema>;

// The crash-proof draft: every mutation is mirrored into
// `ActivityRecord.outputData` the moment it happens, and a restarted or
// re-run execution rebuilds from THIS, never from memory.
export const solutionDesignDraftSchema = z.object({
  shape: z.literal('solution_design_draft'),
  decisions: z.array(recordDesignDecisionSchema).default([]),
  // Structured feedback awaiting resolution at the next submit; the gate
  // refuses a resubmit that ignores it. A draft stored while the retired
  // validation pass ran also carries `citationFindings`; this object is not
  // strict, so that key is stripped on parse and the draft still hydrates.
  contradictionFlags: z.array(contradictionFlagSchema).default([]),
  submitted: storedSubmitDesignSchema.optional(),
});
export type SolutionDesignDraft = z.infer<typeof solutionDesignDraftSchema>;
