// `submit_detailed_design` — the detailed design's deliverable (_plans/mvp-rework/07-design-split.md).
//
// The architect's high-level design says WHAT changes, component by component, and where in the
// code map it lands; the detailed design takes that approved design and says, file by file and
// artifact by artifact, HOW. It never plans or orders: no phases, no sequence — the planner does
// that from this list. It never changes a component or a functional area: a key the high-level
// design does not have, or an area it does not name, is refused or raised as an open question,
// and the high-level design is redone.
//
// Wire shapes only. What zod cannot see — a component key the high-level design does not have, a
// file that is `existing` but not in the worktree, an area nobody declares, a demanded analysis
// not done — lives in the pure gate (`activities/detailed-design/gate.ts`).

import { z } from 'zod';
import {
  carriedTableDocumentConformanceSchema,
  documentConformanceSchema,
  storedTableDocumentConformanceSchema,
} from '../../governance/documents.js';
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
import {
  capacityLineSchema,
  citationSchema,
  DESIGN_INTERFACE_ID_PATTERN,
  designAreasSchema,
  designChangeEntrySchema,
  designComponentKeySchema,
  designDiagramSchema,
  designOpenQuestionSchema,
  failureCellSchema,
  redCellResolutionSchema,
  requirementRefSchema,
  strideRowSchema,
  verificationEntrySchema,
} from './solution-design.js';

// The narrative's cap, fixed: no setting drives it (the architect's `design.maxNarrativeChars`
// is the high-level design's).
export const DETAILED_DESIGN_NARRATIVE_MAX = 60_000;

// What a file's line in the detail says about the repository BEFORE the change: it is there and
// changes (`existing`), it is created (`new`), or it goes (`removed`). The gate checks `existing`
// and `removed` against the worktree, and that a `new` one is not already there.
export const DETAILED_DESIGN_FILE_STATUSES = ['existing', 'new', 'removed'] as const;

// The high-level components a line serves, by key (`P1`, `P2`, …) — never a component of its
// own: a key the high-level design does not have is refused.
const componentsField = z
  .array(designComponentKeySchema)
  .min(1)
  .max(30)
  .describe(
    'The high-level components this serves, by their keys in the approved high-level design ' +
      '(P1, P2, …). Never a component of your own.',
  );

const changeField = facts({
  describe:
    'What changes here and why, one fact per entry — the concrete change, not the reason the ' +
    'component exists. Never a paragraph joined with semicolons.',
});

export const detailedDesignFileSchema = z.object({
  path: z.string().min(1).max(300).describe('Repo-root-relative path of the file.'),
  status: z.enum(DETAILED_DESIGN_FILE_STATUSES),
  components: componentsField,
  // The functional areas the file lands in: ids the map declares, ids the high-level design's
  // `mapProposal` adds, or `[unmapped]` alone. Optional in the SCHEMA like a component's; the
  // gate demands it whenever the repository has a map.
  areas: designAreasSchema,
  change: changeField,
  satisfies: z.array(requirementRefSchema).default([]),
  // Where the claim about an existing file rests. Optional in the schema; the gate demands one
  // for every `existing` and `removed` file.
  citations: z
    .array(citationSchema)
    .max(20)
    .default([])
    .describe(
      'For an existing or removed file: what in it the change touches, with `symbol` where it ' +
        'names one. A new file cites nothing.',
    ),
});
export type DetailedDesignFile = z.infer<typeof detailedDesignFileSchema>;

// What is not a path: a migration, a setting, an environment variable, a seed row, an
// assignment, a dependency, a document.
export const DETAILED_DESIGN_ARTIFACT_KINDS = [
  'migration',
  'setting',
  'env',
  'seed',
  'assignment',
  'dependency',
  'doc',
  'other',
] as const;

export const detailedDesignArtifactSchema = z.object({
  kind: z.enum(DETAILED_DESIGN_ARTIFACT_KINDS),
  name: z
    .string()
    .min(1)
    .max(200)
    .describe('The artifact as it is named: the setting key, the variable, the package.'),
  change: changeField,
  components: componentsField,
  areas: designAreasSchema,
});
export type DetailedDesignArtifact = z.infer<typeof detailedDesignArtifactSchema>;

// A verification entry, with the spec files that will show it and the tests in them. A `cases`
// entry is the title a test will carry. Optional, with no default: a design stored before it reads
// as it was stored, so its digest does not move.
export const detailedVerificationEntrySchema = verificationEntrySchema.extend({
  specs: z
    .array(z.string().min(1).max(300))
    .max(20)
    .default([])
    .describe('The spec files that will show it, repo-root-relative; listed in `files` too.'),
  cases: z
    .array(z.string().trim().min(1).max(200))
    .max(12)
    .optional()
    .describe(
      'The tests that show the requirement holds, each as the title its test will carry: one ' +
        'short sentence a case. The developer writes a test with exactly that title in one of ' +
        '`specs`. Owed where `method` is `test`.',
    ),
});
export type DetailedVerificationEntry = z.infer<typeof detailedVerificationEntrySchema>;

// An interface or data-model change made concrete, and the interface of the high-level design it
// realises (design-levels-adoption 6.1): `realises: I<n>`, one of the architect's `interfaces`.
// Optional in the schema — a high-level design from before interfaces names none to realise, and a
// stored detail from before parses — and whether the id is the high-level design's is the advisory
// trace check's (`design.trace`), not the schema's.
export const detailedChangeEntrySchema = designChangeEntrySchema.extend({
  realises: z
    .string()
    .regex(DESIGN_INTERFACE_ID_PATTERN)
    .optional()
    .describe(
      "The high-level design's interface this makes concrete, by its id (I1, I2, …). An " +
        'interface the high-level design does not name is an open question, never a new id.',
    ),
});
export type DetailedChangeEntry = z.infer<typeof detailedChangeEntrySchema>;

// Error handling, in the lighter form (design-levels-adoption 6.3): one row per dependency whose
// failure behaviour the change affects — what the change does when it fails, as guidance for the
// developer. No forced three modes, no per-row citations: a case that must hold is a derived
// requirement (D-id) with a spec, its row resolving to it.
export const detailedFailureRowSchema = z.object({
  dependency: z
    .string()
    .min(1)
    .max(120)
    .describe('A dependency whose failure behaviour this change affects — one row each.'),
  behavior: z
    .string()
    .min(1)
    .max(400)
    .describe('What the change does when that dependency fails, in a sentence or two.'),
  mode: failureCellSchema.shape.mode
    .optional()
    .describe('Optional: the one failure mode the row is about, when only one matters.'),
  resolution: redCellResolutionSchema
    .optional()
    .describe(
      'Optional: a case that must hold resolves to the derived requirement (D-id) its spec ' +
        "proves; an accepted one to a risk of the high-level design's register, by id.",
    ),
});
export type DetailedFailureRow = z.infer<typeof detailedFailureRowSchema>;

// A row as a detail delivered before 6.3 wrote it — one per failure mode, each with its citations:
// read back with them, and carried by a revise of it through the merge (6.6). Never asked for.
const carriedDetailedFailureRowSchema = detailedFailureRowSchema.extend({
  citations: z.array(citationSchema).max(10).optional(),
});

// The analyses the detailed design does — what the triage demands of it and nothing else. STRIDE
// rows and capacity lines keep the architect's shapes; the failure matrix is the lighter one.
function detailedAnalysesSchemaFor<
  TRow extends typeof detailedFailureRowSchema | typeof carriedDetailedFailureRowSchema,
>(row: TRow) {
  return z.object({
    strideRows: z
      .array(strideRowSchema)
      .optional()
      .describe(
        'Only when the triage demands a threat model: each row resolves to a risk or a D-id.',
      ),
    failureMatrix: z
      .array(row)
      .optional()
      .describe(
        'Only when the triage demands failure modes: one row per dependency whose failure ' +
          'behaviour the change affects.',
      ),
    capacityMath: z
      .array(capacityLineSchema)
      .optional()
      .describe('Only when the triage demands capacity: arithmetic with cited inputs.'),
  });
}

const askedDetailedAnalysesSchema = detailedAnalysesSchemaFor(detailedFailureRowSchema);
const carriedDetailedAnalysesSchema = detailedAnalysesSchemaFor(carriedDetailedFailureRowSchema);

// `rows` / `analyses`: the schemas of its answer rows and its analyses, three ways.
//
//   asked      what a detailed designer is shown (`askedDetailedDesignSchema`): plain answer rows
//              (design-levels-adoption 6.2 — no item asks for a table) and the lighter failure
//              matrix (6.3)
//   submitted  what a submit is read with (`submitDetailedDesignSchema`): the asked shape, still
//              taking a table item's `rows` and a failure row's `citations` — what a revise of a
//              detail delivered before carries from its base through the merge, so it is accepted
//              with them, not refused or stripped of them (6.6)
//   stored     what a stored detail is read with (`storedDetailedDesignSchema`): the submitted shape
//              and a reply to the retired judge on its answers (verified-review-cycle 3.6)
type AnswerRowsSchema =
  | typeof documentConformanceSchema
  | typeof carriedTableDocumentConformanceSchema
  | typeof storedTableDocumentConformanceSchema;
type DetailedAnalysesSchema =
  | typeof askedDetailedAnalysesSchema
  | typeof carriedDetailedAnalysesSchema;

const detailedDesignBaseShapeFor = <TRows extends AnswerRowsSchema>(rows: TRows) => ({
  summary: facts({
    describe:
      'The detail in facts, one per entry — what the files and artifacts below add up to. ' +
      'Never a paragraph joined with semicolons.',
  }),
  // Each checklist question's answer as a `### <Name>` section ("Side effects", "Harness impact",
  // "Observability"): the sections `design/detailed-design.md#<Name>` cites.
  narrative: z.string().min(1).max(DETAILED_DESIGN_NARRATIVE_MAX),
  diagrams: z.array(designDiagramSchema).default([]),
  files: z
    .array(detailedDesignFileSchema)
    .min(1)
    .max(400)
    .describe(
      'Every file the change touches, once each: existing, new or removed, the high-level ' +
        'components it serves and the functional areas it lands in. No phases, no order.',
    ),
  otherArtifacts: z
    .array(detailedDesignArtifactSchema)
    .max(100)
    .default([])
    .describe('What is not a path — each named once by kind and name.'),
  // The CR functional area list as the detail leaves it (_plans/mvp-rework/15-functional-domain-
  // gates.md): the high-level design's, refined — each new functional area placed in its folder
  // (`dir`, `folders`, `files`), a touched one the files reach added. Optional so a detail stored
  // before the list parses; the shape the designer is shown requires it.
  functionalAreas: crFunctionalAreaListSchema
    .optional()
    .describe(
      "The functional area list as the detail leaves it: the high-level design's entries, each " +
        'new one placed (`dir`, its folder) — every file and artifact lands in an entry here. An ' +
        'entry no file or artifact names carries an `unusedReason`. A new or amended functional ' +
        "area the high-level design did not list is the high-level design's to add: raise an " +
        'open question.',
    ),
  droppedFunctionalAreas: z
    .array(droppedFunctionalAreaSchema)
    .default([])
    .describe('Entries of the incoming list the detail drops, each with why.'),
  interfaceChanges: z.array(detailedChangeEntrySchema).default([]),
  dataModelChanges: z.array(detailedChangeEntrySchema).default([]),
  verification: z
    .array(detailedVerificationEntrySchema)
    .default([])
    .describe(
      'One entry per requirement id the high-level components satisfy (R-ids and D-ids) — how ' +
        'it will be shown satisfied and by which spec. One you cannot classify is an open ' +
        'question naming it instead.',
    ),
  openQuestions: z.array(designOpenQuestionSchema).default([]),
  // One row per delivered BLOCKING `_rogo` document; the gate demands them. Plain answers: a
  // checklist item asks one question, never a table (design-levels-adoption 6.2).
  documentConformance: z.array(rows).default([]),
  // What exists today, as typed claims (verified-review-cycle 1.3): the detail's statements of
  // current behaviour, apart from what it proposes. Optional so a detail stored before them
  // parses. Not on the revise envelope: a revise edits them part by part (`claim <id>`), and the
  // ones it does not name carry from the base.
  ...claimsShape,
  ...doerProtocolReplyShape,
  // A revise's `fixes`, kept on the merged payload. Never asked for in a whole submit.
  fixes: reviseFixesField,
  ...storedFindingRevisionShape,
});

// The depth is the triage's, echoed as the architect echoes it: at `full` the triage's demanded
// analyses are this design's to do.
function submitDetailedDesignSchemaFor<
  TRows extends AnswerRowsSchema,
  TAnalyses extends DetailedAnalysesSchema,
>(rows: TRows, analyses: TAnalyses) {
  const base = detailedDesignBaseShapeFor(rows);
  return z
    .discriminatedUnion('depth', [
      z.object({ ...base, depth: z.literal('full'), analyses }),
      z.object({ ...base, depth: z.literal('minimal'), analyses: z.optional(analyses) }),
    ])
    .meta({ type: 'object' });
}

// What the detailed designer is asked for: the shape its tool advertises and its prompt shows.
export const askedDetailedDesignSchema = submitDetailedDesignSchemaFor(
  documentConformanceSchema,
  askedDetailedAnalysesSchema,
);

// What a submit is read with: the asked shape, taking what a revise of an older detail carries.
export const submitDetailedDesignSchema = submitDetailedDesignSchemaFor(
  carriedTableDocumentConformanceSchema,
  carriedDetailedAnalysesSchema,
);
export type SubmitDetailedDesignInput = z.infer<typeof submitDetailedDesignSchema>;

// A detail as STORED (verified-review-cycle 3.6): the submit schema whose answers still take a
// `judgeReply` — one written before parses with it. What the contract reads a stored payload with
// (`storedSchema`); never what is asked for.
export const storedDetailedDesignSchema = submitDetailedDesignSchemaFor(
  storedTableDocumentConformanceSchema,
  carriedDetailedAnalysesSchema,
);

// The revise envelope: the base it edits, the edits by part, which failed entries each fixes,
// and the protocol fields of a whole submit. Answers merge by document and obligation number.
export const reviseDetailedDesignSchema = z.object({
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
export type ReviseDetailedDesignInput = z.infer<typeof reviseDetailedDesignSchema>;
