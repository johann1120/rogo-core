// `submit_design_triage` — the design-stage router's deliverable
// (design-stage req §1, §§28–32, §36).
//
// Wire shapes only. The rules that cannot be expressed as a shape (coherence,
// the area rigor floor, citation honesty, scope-verb grounding) live in the
// activity's pure gate; the field limits here ARE the brevity contract that
// replaced the old prompt's word cap (req §16).

import { z } from 'zod';

import { facts } from '../../shared/common.js';
import { proposedDecisionSchema } from './decision-memory.js';

// ── routing verdict (req §1, §30) ──────────────────────────────────────────

// Two depths, never zero: a design always runs, and the triage picks its
// LEVEL. `minimal` is the floor even for a change that is fully specified.
export const designDepthSchema = z.enum(['minimal', 'full']);
export type DesignDepth = z.infer<typeof designDepthSchema>;

export const triageConfidenceSchema = z.enum(['low', 'medium', 'high']);
export type TriageConfidence = z.infer<typeof triageConfidenceSchema>;

// ── demandable analyses (req §28) ──────────────────────────────────────────
// The id IS the contract name: solution-design defines the payload shape each
// id names and its gate enforces presence + shape when one was demanded.
// Declared here (the demander), imported there (the discharger).
export const analysisKindSchema = z.enum(['threat_model', 'failure_modes', 'capacity']);
export type AnalysisKind = z.infer<typeof analysisKindSchema>;

// THE single kind → payload-key mapping. Both gates resolve through this map,
// so nobody hand-writes 'failureMatrix' anywhere else and the demander cannot
// drift from the discharger.
export const ANALYSIS_PAYLOAD_KEY = {
  threat_model: 'strideRows',
  failure_modes: 'failureMatrix',
  capacity: 'capacityMath',
} as const satisfies Record<AnalysisKind, string>;

export const ANALYSIS_KINDS = analysisKindSchema.options;

export const requiredAnalysisSchema = z.object({
  kind: analysisKindSchema,
  // The element / flow / dependency set the analysis must cover.
  target: z.string().min(1).max(300),
  // 600, not 300: `requiredAnalyses.N.reason` is one of the caps the models
  // overran repeatedly (contract-submit-retry-loops Phase 2).
  reason: z.string().min(1).max(600),
});
export type RequiredAnalysis = z.infer<typeof requiredAnalysisSchema>;

// ── obligations on the design ──────────────────────────────────────────────

export const mustCoverItemSchema = z.object({
  id: z.string().min(1).max(20), // 'C1', 'C2', …
  point: z.string().min(1).max(300), // the named decision point
  location: z.string().max(200).optional(), // file:line / path / area id
});
export type MustCoverItem = z.infer<typeof mustCoverItemSchema>;

// Location-tied (req §1): a risk is somewhere, never free-floating.
//
// `kind` is not a label for a report — it ROUTES. `migration` floors the depth
// at `full` (gate G3b) and escalates the review to L3, and on a repo whose
// areas declare no rigor class it is the ONLY thing that can raise either. A
// judgement that consequential cannot be left to a bare word list, so the
// criteria are on the wire (the same fix that made `depth` repeatable).
export const triageRiskSchema = z.object({
  risk: z.string().min(1).max(300),
  location: z.string().min(1).max(200), // file:line, path, or area id
  kind: z
    .enum(['coupling', 'migration', 'compatibility', 'performance', 'security', 'other'])
    .describe(
      'What KIND of risk this is. Answer from what the change moves, not from how ' +
        'it feels.\n' +
        'migration: a PERSISTED SHAPE or a PUBLISHED CONTRACT moves — stored data, a ' +
        'schema, a wire format, an API an existing caller already depends on. Records ' +
        'that were written before the change still exist and still have to be read. ' +
        'Adding an optional field to a stored record IS this. So is a new column, a ' +
        'backfill, a renamed key, a changed default that old rows never got. ' +
        '"Additive, so nothing breaks" does not make it something else — this is the ' +
        'one kind that says the change cannot simply be reverted.\n' +
        'coupling: it reaches across a boundary — one part now depends on another ' +
        "part's internals, or two things must change together to stay correct.\n" +
        'compatibility: two versions must coexist — an old client and a new server, ' +
        'a rolling deploy, a feature flag with both paths live. Nothing stored moves; ' +
        'if something stored does move, it is a migration.\n' +
        'performance: it can make something materially slower or costlier under real ' +
        'load.\n' +
        'security: it touches who may do what, what stays secret, or what has to be ' +
        'proven before an action is allowed.\n' +
        'other: a real, located risk that is none of the above. Not a bucket for an ' +
        'unsure migration — when in doubt between migration and anything else, it is ' +
        'a migration.',
    ),
});
export type TriageRisk = z.infer<typeof triageRiskSchema>;

// ── question split (req §36) ───────────────────────────────────────────────

export const designQuestionSchema = z.object({
  id: z.string().min(1).max(20),
  question: z.string().min(1).max(300),
  location: z.string().max(200).optional(),
});

export const requesterQuestionSchema = z.object({
  id: z.string().min(1).max(20),
  question: z.string().min(1).max(300),
  context: z.string().max(500).optional(),
  // blocking parks the workflow; non-blocking → design proceeds on the
  // recorded assumption.
  blocking: z.boolean(),
  // Required when NOT blocking (gate G5): what design assumes if the
  // requester never answers.
  assumptionIfUnanswered: z.string().max(300).optional(),
});
export type RequesterQuestion = z.infer<typeof requesterQuestionSchema>;

// ── area rigor input (req §29) ─────────────────────────────────────────────
// One reading per area the assessment classified: the class the compiled
// index declares (null = the area declares none). On a submit Rogo fills it
// from the index (the contract's `normalise`, pipeline-efficiency #9a), so the
// model is not asked for `rigor` at all. The gate recomputes from the index
// and rejects misquotes — a backstop for that filler, and the whole check for
// a hand-written result.json.
export const areaRigorReadingSchema = z.object({
  area: z.string().min(1).max(64),
  rigor: z
    .enum(['minimal', 'full'])
    .nullable()
    .describe(
      'COPY the class this area declares in the compiled code map — do not judge it. ' +
        'null when the area declares none. The gate recomputes every reading from the ' +
        'index and refuses a misquote, so this is a transcription, and the set of ' +
        'readings is also the blast radius: one row per area the assessment ' +
        'classified, no more and no fewer.',
    ),
});
export type AreaRigorReading = z.infer<typeof areaRigorReadingSchema>;

// ── scope verbs (req §32) — proposed, routed to a human, never auto ────────

export const scopeProposalSchema = z.discriminatedUnion('verb', [
  z.object({
    verb: z.literal('split'),
    slices: z
      .array(
        z.object({
          title: z.string().min(1).max(120),
          rationale: z.string().min(1).max(300),
          // R-ids each drafted child slice would carry (gate G6).
          requirementIds: z.array(z.string().min(1)).min(1),
        }),
      )
      .min(2),
  }),
  z.object({
    verb: z.literal('defer'),
    untilEvent: z.string().min(1).max(200),
    reason: facts({ describe: 'Why not now, one fact per entry — what the event settles.' }),
  }),
  z.object({
    verb: z.literal('decline'),
    // Id of the accepted decision in `_rogo/decisions/` this request
    // contradicts (gate G6 — a decline without a real citation cannot submit).
    contradictsDecision: z.string().min(1).max(200),
    reason: facts({
      describe: 'How the request contradicts that decision, one fact per entry.',
    }),
  }),
]);
export type ScopeProposal = z.infer<typeof scopeProposalSchema>;

// ── the deliverable ────────────────────────────────────────────────────────

export const submitDesignTriageSchema = z.object({
  request: z.object({
    restated: facts({
      describe:
        'The request restated in your own words, one fact per entry — what is asked for, ' +
        'not how. Never a paragraph joined with semicolons.',
    }),
  }),
  verdict: z.object({
    // The one field that used to carry no `describe` at all. It asked for
    // `minimal | full` with the criteria living only in a code comment the
    // model never sees — so the same change came back `full` on one run and
    // `minimal` on the next, each with defensible reasoning, and the `minimal`
    // one could not survive its own design review (the reviewers' standing
    // must-fix was "no alternatives are written anywhere in the design set").
    // The words now mean something on the wire.
    depth: designDepthSchema.describe(
      "How much design this change gets. Answer 'full' if ANY of these holds, " +
        "'minimal' only if NONE of them does.\n" +
        '(1) It changes a PERSISTED SHAPE or a PUBLISHED CONTRACT — anything ' +
        'stored data or an existing caller has already committed to. Adding an ' +
        'optional field to a stored record IS this: old records that lack the ' +
        'field, and old readers that do not know it, both still exist. ' +
        '"Additive, so nothing breaks" is not a reason to answer minimal.\n' +
        '(2) There is MORE THAN ONE VIABLE APPROACH and the choice has ' +
        'consequences a later reader would need explained. A full design writes ' +
        'alternatives.md; if you answer minimal, no record of the rejected ' +
        'options is ever written.\n' +
        '(3) The change is NOT CLEANLY REVERSIBLE — undoing it needs more than ' +
        'reverting the commit.\n' +
        "Otherwise answer 'minimal': one obvious approach, nothing stored or " +
        'published moves, and nothing a later reader would have to reconstruct. ' +
        'Minimal is the floor, never zero — a design always runs. Size alone ' +
        'decides nothing: a one-line change that moves a stored shape is full, ' +
        'and a large change that only adds isolated code is minimal.\n' +
        "If you are unsure whether a criterion holds, answer 'full'. A borderline " +
        'change designed at full depth costs one extra document; the same change ' +
        'designed at minimal reaches review with no record of what was weighed, ' +
        'and the review cannot add one.',
    ),
    confidence: triageConfidenceSchema,
    reason: facts({
      describe:
        'Why this depth, one fact per entry — what in the code or the request drives it. ' +
        'Name which of the depth criteria each entry answers. A `minimal` verdict must ' +
        'state explicitly that no persisted shape or published contract moves, that only ' +
        'one approach is viable, and that the change reverts cleanly — a bare assertion ' +
        'that the change is small is not a reason. Never a paragraph joined with semicolons.',
    }),
  }),
  rigor: z.object({
    readings: z.array(areaRigorReadingSchema),
    // "No class declared → triage judges and says so explicitly" (req §29).
    judgedWithoutDeclaredClass: z.boolean(),
  }),
  mustCover: z.array(mustCoverItemSchema).default([]),
  requiredAnalyses: z.array(requiredAnalysisSchema).default([]),
  risks: z.array(triageRiskSchema).default([]),
  questions: z.object({
    forDesign: z.array(designQuestionSchema).default([]),
    forRequester: z.array(requesterQuestionSchema).default([]),
  }),
  // `nullish`, not `optional`: a model with nothing to propose writes
  // `scopeProposal: null` at least as readily as it omits the key, and an
  // `.optional()` that rejects null spends a whole run teaching it the
  // difference — observed on the rig, where one triage run died on exactly
  // this ("expected object, received null") after four identical runs passed.
  // Absent and null mean the same thing here, so the wire accepts both and the
  // readers treat null as absent.
  scopeProposal: scopeProposalSchema.nullish(),
  // req §30: even a minimal triage records decisions — "record everything,
  // scale only the review". The hosting step renders these into `_rogo/decisions/`
  // exactly as the design step does.
  decisions: z.array(proposedDecisionSchema).default([]),
});
export type SubmitDesignTriageInput = z.infer<typeof submitDesignTriageSchema>;

// ── routing, derived by CODE from the validated payload ────────────────────

// What `toOutput` hoists to the TOP LEVEL of outputData — `runBranch` matches
// `out[whenField]` and nothing else, so these are never nested.
//
// `depth` is the whole verdict. Triage decides how MUCH design happens, never
// whether it happens: a design always runs, and there is no skip route to
// hoist.
export const designTriageRoutingSchema = z.object({
  depth: designDepthSchema,
  // The floor the gate enforced — the audit trail for req §29 (null = none).
  rigorFloor: z.enum(['minimal', 'full']).nullable(),
});
export type DesignTriageRouting = z.infer<typeof designTriageRoutingSchema>;
