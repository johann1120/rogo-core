// `submit_release_plan` — the planner's deliverable (_plans/mvp-rework/08-planner.md).
//
// The planner slices. It reads the high-level design and the detailed design and puts the
// detailed design's files into phases, by the phase rules (_plans/mvp-rework/06-phase-rules.md):
// one phase is the default and a complete plan; a split names its reason (`splitReason`) on every
// phase; a phase that names code names the tests for it. Phase ids are the planner's own.
// `PhaseSynthesizer` creates one phase row per entry here, in order, so the id set is the contract
// between the plan, plan review and the phase rows.
//
// A plan stored before the merge carries what the planning triage's slicing left on it: its
// declared `deviations` from the triage, and a small phase's `standaloneReason`. The STORED
// schema keeps both readable; the submit asks for neither.

import { z } from 'zod';
import { documentConformanceSchema } from '../../governance/documents.js';
import { facts, legacyFacts } from '../../shared/common.js';
import {
  claimsShape,
  doerProtocolShape,
  reviseEnvelopeShape,
  reviseFixesField,
  storedFindingRevisionShape,
} from '../review-protocol.js';
import { PLAN_STEP_DOES_CEILING, planStepVerifiedBySchema } from './plan-file.js';

// A file the phase touches. `status` is the planner's claim about the repo as
// it stands BEFORE the phase runs — the gate checks `existing` paths against
// the worktree, which is why "new" is declared rather than inferred from a
// failed lookup.
export const releasePlanFileSchema = z.object({
  path: z.string().min(1).max(300),
  status: z.enum(['existing', 'new']),
  // A path the detailed design did not list (08): allowed with the reason, which plan review reads.
  // The other way — a detailed-design file in no phase — is always refused.
  notInDesignReason: z
    .string()
    .max(300)
    .optional()
    .describe(
      "Only for a path that is not on the detailed design's file list: why this phase changes it " +
        'anyway. Omit it for every listed path.',
    ),
});
export type ReleasePlanFile = z.infer<typeof releasePlanFileSchema>;

// The fewest files a phase names in a plan of more than one phase, unless its
// `splitReason` is `risk_first` or `stricter_review` (the gate's small-phase rule,
// pipeline-efficiency #4; 06 D4). Every phase costs a developer session and a code
// review of its own: on CR-3 a full phase took 25-28 min, 15-16 of them review.
// 3 because CR-2 planned a 2-file `dashboard` phase between two larger ones —
// work that size is cheaper inside a neighbour than beside it.
export const MIN_FILES_PER_PHASE = 3;

// A declared departure from the planning triage's slicing, on a plan stored before the planner
// sliced (08): read, never asked for. `fromTriage` names the triage ids consumed; `to` names the
// plan ids produced (empty = dropped).
export const releasePlanDeviationSchema = z.object({
  fromTriage: z.array(z.string().min(1).max(20)).min(1),
  to: z.array(z.string().min(1).max(20)).default([]),
  why: z.string().min(1).max(600),
});
export type ReleasePlanDeviation = z.infer<typeof releasePlanDeviationSchema>;

// Why a plan of more than one phase splits where it does (06 D1): the closed list. The kind is the
// reason for the boundary, named on every phase of the split.
export const SPLIT_REASON_KINDS = ['risk_first', 'stricter_review', 'one_run'] as const;
export type SplitReasonKind = (typeof SPLIT_REASON_KINDS)[number];

export const splitReasonSchema = z
  .object({
    kind: z.enum(SPLIT_REASON_KINDS),
    // No `.min(1)`: a blank `why` gets the gate's corrective voice (`split_unreasoned`).
    why: z.string().max(300),
  })
  .optional()
  .describe(
    'Only in a plan of more than one phase, and then on every phase: the reason for the boundary ' +
      'this phase sits on, named on both sides of it. risk_first: the split proves a riskiestPart ' +
      'before the phases that name its phase in after build on it. stricter_review: the split ' +
      'keeps the files under a rigor: full folder in their own phase, so their L3 code review ' +
      'stays off the rest. one_run: the work does not fit one developer run. An order dependency, ' +
      'a layer, or rollout order are not reasons: phases share one branch and merge together.',
  );

// What `phases` is (06, "Edits — schema text"): on the submit and the advertised shape alike.
export const RELEASE_PLAN_PHASES_DESCRIBE =
  'How the work is split, in the order it is built. One phase is the default and a complete ' +
  'plan. A phase is a group of changes that together are tested and proven on its own: with it ' +
  'and the phases before it landed, its tests show its requirements hold; Rogo runs the ' +
  "repository's checks. Split only for a reason in `splitReason`; a split that leaves either side " +
  'unprovable is not a phase boundary.';

// What `claims` is on a plan (verified-review-cycle 11.2): the repository as it stands before the
// first phase, never what a phase makes.
const RELEASE_PLAN_CLAIMS_DESCRIBE =
  'What the repository has today that the plan relies on — every statement about existing ' +
  'code, scripts, configuration or docs, one claim each: a script the plan relies on (`command`), a ' +
  'file or symbol a phase builds on (`exists`). Rogo checks each against the repository as it ' +
  "stands before the first phase. What the plan's own phases create is no claim: the phases " +
  'state it. An obligation answer cites a claim as `claim:<id>`.';

// A small phase's reason on a plan stored before 06: kept readable on the stored phase.
const standaloneReasonField = z
  .string()
  .max(300)
  .optional()
  .describe(
    `Only for a phase that names fewer than ${String(MIN_FILES_PER_PHASE)} files in a plan of ` +
      'more than one phase: the rollout order the code depends on that makes it ship on its ' +
      'own — a migration that must land before the code that reads it, a flag that must ' +
      'exist before the code that checks it. Omit it otherwise: a small phase without one ' +
      'merges into a neighbour.',
  );

// The caps a submitted release plan is held to (settings-registry 5.1, decision 5): they drive
// the submit schema, the advertised tool schema and the prompt's schema section. A reader of a
// STORED plan never takes them — it reads at the fixed ceiling (`storedReleasePlanSchema`).
export interface ReleasePlanCaps {
  // A step's `does` entries, the summary included.
  readonly maxDoesEntries: number;
}

// Today's caps: a step's `does` is a summary plus up to 3 actions, 4 in all.
export const RELEASE_PLAN_SUBMIT_CAPS = { maxDoesEntries: 4 } as const satisfies ReleasePlanCaps;

// The release-plan schemas that carry a cap, built for `caps`. Pure: every call builds fresh
// instances (each `facts()` list registered as one), so a schema built for one run's caps never
// leaks into another's. The uncapped schemas above are shared.
export function releasePlanSchemas(caps: ReleasePlanCaps) {
  // A step the developer follows, in order, to deliver the phase. `does` and
  // `doneMeans` are schema-capped for shape (a summary and its actions —
  // `maxDoesEntries` counts the summary; any length of verifiable statements)
  // but never schema-forced non-empty on `doneMeans` — an empty `doneMeans`
  // gets the gate's `done_means_empty` corrective voice instead of a raw zod
  // error, same as an empty phase does today.
  const step = z.object({
    id: z.string().min(1).max(20),
    // Short imperative title — one action.
    title: z.string().min(1).max(120),
    does: facts({
      max: caps.maxDoesEntries,
      describe:
        'What the developer does to complete this step, one action per entry, one sentence each.',
    }),
    // Paths this step touches. Must be a subset of the phase's own `files` —
    // the gate's `step_file_unknown` rule checks it. `[]` is legal for a step
    // whose action changes no file (carrying out a `beyondCode` entry, a manual
    // walk); the phase itself still names files.
    files: z.array(z.string().min(1).max(300)).default([]),
    // Verifiable statements the developer confirms this step against before
    // reporting it done.
    doneMeans: z.array(z.string().min(1).max(600)).default([]),
    // Step ids (in the same phase) this step depends on. Empty means "after the
    // previous step" — the tool that enforces order applies that default, not
    // the schema.
    after: z.array(z.string().min(1).max(20)).default([]),
    // The spec files this step writes that only local verification can run (developer-loop-
    // speed-and-judge-convergence 5.3) — carried into `plan.yaml` and the verification run's
    // manifest. It does not relax `doneMeans`: that still names only what the developer's
    // sandbox can do, and the gate refuses one naming a required verification script or
    // `check:all`. Optional: a plan stored before it parses.
    verifiedBy: planStepVerifiedBySchema
      .optional()
      .describe(
        'Only when this step writes spec files its sandbox cannot run (e2e or browser specs): ' +
          'their paths, which local verification runs. doneMeans still names only what the ' +
          'developer can do itself.',
      ),
    // The requirements this step's specs show (design-levels-adoption 9.3): the requirement → spec
    // link of a plan no detailed design preceded (a `minimal` triage), where the high-level design
    // names no verification. Read by the central requirement-spec check and carried into
    // `plan.yaml`. Optional: a plan stored before it, and a plan after a detailed design, have none.
    verifies: z
      .array(z.string().min(1).max(20))
      .optional()
      .describe(
        'Only when no detailed design ran (the message says so): the requirement ids (R1, R2, …) ' +
          "this step's specs show hold — the spec files among its files, or in its verifiedBy. " +
          'Every requirement the plan satisfies is named by the step that writes its spec.',
      ),
  });

  const phase = z.object({
    // The planner's own phase id ('P1', 'P2', …).
    id: z.string().min(1).max(20),
    // Short imperative title — becomes the phase row's name.
    title: z.string().min(1).max(120),
    // What the phase delivers — becomes the phase row's description.
    delivers: facts({
      describe:
        'What this phase delivers, one deliverable per entry — a capability, a migration, ' +
        'a document. Never a paragraph joined with semicolons.',
    }),
    // The files this phase touches. Never schema `.min(1)`-forced: a phase with
    // none gets the gate's corrective voice instead — a phase names files, and
    // work beyond code alone is not a phase (pipeline-efficiency #4).
    files: z
      .array(releasePlanFileSchema)
      .default([])
      .describe(
        "The files this phase changes, from the detailed design's file list, each `existing` " +
          'or `new`. When the phase names code, its tests are among them.',
      ),
    // Why the plan splits at this phase (06): on every phase of a plan of more than one.
    splitReason: splitReasonSchema,
    // A small phase's reason before 06. No rule reads it and the planner is not asked for it
    // (the advertised and file shapes leave it out); the submit still parses it so a revise of a
    // plan from before 06 keeps an untouched phase as its base has it.
    standaloneReason: standaloneReasonField,
    // Why a phase that names code names no test (06 D3); the gate's `phase_without_test` escape.
    noTestReason: z
      .string()
      .max(300)
      .optional()
      .describe(
        'Only for a phase that names code and no test file: why no test changes — a pure rename ' +
          'the existing tests already cover, by name, or a phase of config scripts no test runs. ' +
          "Omit it otherwise: the tests for a phase's code are in the phase.",
      ),
    // Ordering constraints, each with the why.
    after: z
      .array(
        z.object({
          phaseId: z.string().min(1).max(20),
          why: z.string().min(1).max(600),
        }),
      )
      .default([])
      .describe(
        'Earlier phases this one builds on, each with what it would be unable to do without ' +
          'them. Only phases above this one: phases run in list order.',
      ),
    // The riskiest work inside this phase (moved from the planning triage's phase, 08): what a
    // `risk_first` split proves first.
    riskiestPart: z
      .string()
      .max(300)
      .optional()
      .describe(
        'The one part of this phase most likely to go wrong or to be discovered wrong ' +
          'late — the unproven assumption, the integration nobody has exercised, the ' +
          'data that has to survive. Name the work, not the feeling ("the backfill of ' +
          'existing rows", not "this is complex"). Required on the phase a risk_first split ' +
          'proves; omit it only when the phase has no part riskier than the rest.',
      ),
    // Migrations, seed data, config, docs, rollout — the detailed design named these (its
    // non-file list) and the plan must place every one. Always the listed text: the planner picks
    // entries by id (`BC1`, …) and the contract's `normalise` writes the text, so an entry the
    // list never named is refused (pipeline-efficiency #4b).
    beyondCode: z.array(z.string().max(200)).default([]),
    // Requirement ids (assessment R-ids and design-derived D-ids) this phase
    // satisfies.
    satisfies: z.array(z.string().min(1)).min(1),
    // The high-level design's components this phase builds, by key (design-levels-adoption 9.2):
    // what a plan no detailed design preceded places, as a plan after one places its files.
    // Optional: a plan after a detailed design, and one stored before it, have none.
    components: z
      .array(z.string().min(1).max(20))
      .optional()
      .describe(
        "Only when no detailed design ran (the message says so): the high-level design's " +
          'components (P1, P2, …) this phase builds. Every component lands in a phase.',
      ),
    // Risk-register ids (the high-level design's risks) this phase revisits (moved from the
    // triage, 08). Optional rather than defaulted: a plan stored before 08 has none, and a reader
    // takes absent as none.
    revisitsRisks: z
      .array(z.string().min(1))
      .optional()
      .describe(
        "Ids from the design's risk register that this phase re-opens or has to settle. " +
          "Use the register's own ids — the gate rejects an id it never recorded.",
      ),
    // Review conditions (`checkAt: planning`) this phase discharges, each as its reviewer names
    // it in the message — `<review activity type>:<id>` (08); a plan stored before carries bare
    // ids.
    addressesConditions: z
      .array(z.string().min(1))
      .optional()
      .describe(
        'The planning conditions this phase discharges, each exactly as the message lists it ' +
          '(`design_review_l1:cond-1`). Every condition checked at planning must land in a ' +
          'phase — the gate refuses a submission that leaves one unplaced, and refuses one no ' +
          'review raised.',
      ),
    // The ordered steps the developer follows for this phase. Never schema
    // `.min(1)`-forced — an empty list gets the gate's `steps_empty` corrective
    // voice, same reasoning as `files`/`beyondCode` above.
    steps: z.array(step).default([]),
    // The new and amended functional areas the coder writes into the code map in this phase
    // (_plans/mvp-rework/15-functional-domain-gates.md), each once in the plan; its map files are
    // among this phase's `files`. Defaulted so a plan stored before 15 parses.
    createsFunctionalAreas: z
      .array(z.string().min(1).max(64))
      .default([])
      .describe(
        'The new and amended functional areas (from the functional area list) the coder writes ' +
          'into the code map in this phase — each in exactly one phase, no later than the first ' +
          'phase that puts code in its folder; its map files are among this phase’s `files`.',
      ),
  });

  const submit = z.object({
    // What the whole plan delivers — the plan document's opening, and what a
    // reviewer reads first. A list since 2026-09-24: as one string the models
    // wrote a paragraph and the card showed a wall of text.
    summary: facts({
      describe:
        'What the whole plan delivers, one fact per entry — the first thing a reviewer ' +
        'reads. One sentence each; never a paragraph, never facts joined with semicolons.',
    }),
    phases: z.array(phase).min(1).describe(RELEASE_PLAN_PHASES_DESCRIBE),
    // One row per delivered BLOCKING `_rogo` document (doc-catalog Phase 5).
    // Optional with a default so stored payloads still parse; the gate demands
    // the rows.
    documentConformance: z.array(documentConformanceSchema).default([]),
    // What exists in the repository today that the plan relies on, as typed claims
    // (verified-review-cycle 11.2): the scripts its steps run, a file or symbol a phase builds on.
    // Optional so a plan stored before them parses. What the plan's own phases create is no claim
    // — the plan states it. Not on the revise envelope: a revise edits them part by part
    // (`claim <id>`), and the ones it does not name carry from the base. The shared field
    // (`claimsShape`), described in the plan's own words.
    claims: claimsShape.claims.describe(RELEASE_PLAN_CLAIMS_DESCRIBE),
    // The review protocol (design-review-convergence 8.2): a reply per open review thread,
    // decisions, assumptions, weakest points, answers. Optional, so stored plans parse.
    ...doerProtocolShape,
    // A revise's `fixes` (obligation-list-review-and-scoped-revision 3.2), kept on the merged
    // plan. Never asked for in a whole submit: the advertised and file shapes leave it out.
    fixes: reviseFixesField,
    ...storedFindingRevisionShape,
  });

  // A plan as STORED: what a plan accepted before 08 carried stays readable — zod strips an
  // unknown key, so the stored phase and plan name them.
  const storedPhase = phase.extend({ standaloneReason: standaloneReasonField });
  const stored = submit.extend({
    phases: z.array(storedPhase).min(1),
    deviations: z.array(releasePlanDeviationSchema).default([]),
  });

  return { step, phase, submit, stored };
}

// The default instances, at today's caps — what the contract registers and what every reader
// that takes no setting uses.
export const {
  step: stepSchema,
  phase: releasePlanPhaseSchema,
  submit: submitReleasePlanSchema,
} = releasePlanSchemas(RELEASE_PLAN_SUBMIT_CAPS);
export type PlanStep = z.infer<typeof stepSchema>;
export type ReleasePlanPhase = z.infer<typeof releasePlanPhaseSchema>;
export type SubmitReleasePlanInput = z.infer<typeof submitReleasePlanSchema>;

// A release plan as STORED: one written before `summary` became a list still
// parses, and one written before 08 keeps its `deviations` and `standaloneReason`.
// Readers of records use this; the submit tool keeps the strict schema.
// Held to the fixed ceiling, never the submit caps (decision 5 / 1.4a): a plan
// accepted under any cap the setting allows reads back, and lowering the cap
// later leaves an existing plan readable.
export const storedReleasePlanSchema = z.preprocess(
  (raw) =>
    raw !== null && typeof raw === 'object' && 'summary' in raw
      ? { ...raw, summary: legacyFacts(raw.summary) }
      : raw,
  releasePlanSchemas({ maxDoesEntries: PLAN_STEP_DOES_CEILING }).stored,
);
export type StoredReleasePlan = z.infer<typeof storedReleasePlanSchema>;

// ── the revise envelope (obligation-list-review-and-scoped-revision 3.2) ──
//
// What `submit_release_plan` takes on a revise — the run after a plan review failed: the base it
// edits, the edits by part (`summary`, a phase by its id, a step as
// `<phase>.<step>`), which failed entries each fixes, and the protocol fields of a whole submit.
// Its answers (`documentConformance`) merge onto the base's by document and obligation number:
// send only the rows you change. Rogo merges the edits onto the base, then judges, stores and
// renders the whole plan. A whole plan is still accepted on a revise, unchanged.
export const reviseReleasePlanSchema = z.object({
  ...reviseEnvelopeShape,
  documentConformance: z
    .array(documentConformanceSchema)
    .optional()
    .describe(
      'Only the answer rows you change — a row by documentId, its items by n; every other ' +
        'answer carries from your previous work unchanged.',
    ),
  ...doerProtocolShape,
});
export type ReviseReleasePlanInput = z.infer<typeof reviseReleasePlanSchema>;
