// Request-intake structured channel — wire shapes shared by api + web
// (request-intake detailed design §5). These are the session tools' input
// schemas (`mcp__rogo_assessment__*`), the socket event payloads for the
// question card / decisions strip, and the confirm-route bodies.

import { z } from 'zod';

import { facts, label, submitRejectionSchema } from '../../shared/common.js';

// ── ask_owner (§5.1) ────────────────────────────────────────────────────────

export const askOwnerOptionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1).max(80),
  detail: z.string().max(200).optional(),
});
export type AskOwnerOption = z.infer<typeof askOwnerOptionSchema>;

export const askOwnerQuestionSchema = z.object({
  // Model-chosen slug, e.g. 'q-readme-target'.
  id: z.string().min(1),
  question: z.string().min(1).max(300),
  // Why this matters — one or two sentences.
  context: z.string().max(500).optional(),
  // file:line or path grounding — "there are three READMEs".
  location: z.string().max(200).optional(),
  options: z.array(askOwnerOptionSchema).max(4).optional(),
  // Option id — every question ships a default (judge-enforced).
  suggested: z.string().optional(),
});
export type AskOwnerQuestion = z.infer<typeof askOwnerQuestionSchema>;

// The FULL batch Claude has right now (HLD: "batch, don't drip"); the UI
// steps through it one question at a time.
export const askOwnerSchema = z.object({
  questions: z.array(askOwnerQuestionSchema).min(1).max(10),
});
export type AskOwnerInput = z.infer<typeof askOwnerSchema>;

// ── record_decision (§5.2) ─────────────────────────────────────────────────

export const recordDecisionSchema = z.object({
  id: z.string().min(1),
  // What had to be decided.
  decision: z.string().min(1).max(200),
  chosen: z.string().min(1).max(200),
  reason: z.string().min(1).max(400),
  // owner answered / code answered / suggested default accepted / carried
  // over from a baseline assessment (entry modes).
  source: z
    .enum(['owner', 'code', 'default', 'carried'])
    .describe(
      'Where the answer came from. This is the field the review screen sorts on, so ' +
        'it decides what the owner is asked to confirm.\n' +
        'owner: the requester said it — in the request text or answering a question.\n' +
        'code: the repository settled it and you can cite where (put the citation in ' +
        'location).\n' +
        'default: nobody said it and the code does not answer it — you chose. Every ' +
        'default is shown to the owner as an assumption to confirm, so mark a guess ' +
        'default even when it is an obvious one; calling it code or owner hides it.\n' +
        'carried: it came from the baseline assessment this request started from — ' +
        'name the source in derivedFrom.',
    ),
  questionId: z.string().optional(),
  location: z.string().max(200).optional(),
  // Provenance for carried decisions, e.g. 'CR-42/d-readme-target'.
  derivedFrom: z.string().max(200).optional(),
});
export type RecordDecisionInput = z.infer<typeof recordDecisionSchema>;

// ── submit_assessment (§5.3) — the deliverable schema ──────────────────────

// NFR categories the analyst sweeps against touched areas (detailed-design
// Phase 2). Required iff the requirement is nonfunctional.
export const nfrCategorySchema = z
  .enum(['performance', 'security', 'reliability', 'usability', 'compliance', 'operability'])
  .describe(
    'Which quality the nonfunctional requirement constrains — required exactly when type is ' +
      'nonfunctional.\n' +
      'performance: speed, throughput, latency, resource cost.\n' +
      'security: who may do what, what stays secret, what must be proven.\n' +
      'reliability: staying correct under failure — retries, durability, recovery.\n' +
      'usability: what a person can understand and do without being told.\n' +
      'compliance: an external rule the change must satisfy (licence, regulation, policy).\n' +
      'operability: running and diagnosing it in production — logs, metrics, rollback.',
  );
export type NfrCategory = z.infer<typeof nfrCategorySchema>;

// Structured acceptance criterion — individually addressable ('R3-AC1'),
// born test-shaped: a concrete example or an invariant.
export const acceptanceCriterionSchema = z.object({
  id: z.string().min(1), // '<requirementId>-AC<n>', e.g. 'R3-AC1'
  criterion: z.string().min(1).max(300),
  shape: z
    .enum(['example', 'invariant'])
    .describe(
      'example: one concrete case with its expected result — given this input, this ' +
        'happens. Write the values, not the category of values.\n' +
        'invariant: something that holds for every case. The submit gate checks the ' +
        'phrasing: an invariant has to be worded as one (never, always, must, only, ' +
        'cannot, at most, at least, within, every, all, none). A sentence about one ' +
        'case labelled invariant is rejected — label it example instead.',
    ),
});
export type AcceptanceCriterion = z.infer<typeof acceptanceCriterionSchema>;

// A claim about behavior (current or proposed), grounded in the repository —
// citation is a path or path:line.
export const behaviorClaimSchema = z.object({
  description: z.string().min(1).max(500),
  citation: z.string().min(1).max(200),
});
export type BehaviorClaim = z.infer<typeof behaviorClaimSchema>;

export const assessmentRequirementSchema = z
  .object({
    // 'R1', 'R2', … — stable across amendment: persisting requirements keep
    // their id, retired ids are never reused, new ids continue past the
    // draft's persisted high-water mark.
    id: z
      .string()
      .min(1)
      .describe(
        "'R' followed by a number — R1, R2, R3 … — and nothing else. The gate rejects any " +
          'other form (cr1-r1, REQ-1, r1).',
      ),
    // The row's heading — a label to scan, not the statement's first sentence.
    title: label(),
    type: z
      .enum(['functional', 'nonfunctional', 'constraint'])
      .describe(
        'functional: the system must DO something a user or caller can observe.\n' +
          'nonfunctional: a quality the doing must have — how fast, how safe, how ' +
          'operable. Name the quality in nfrCategory.\n' +
          'constraint: a limit on HOW the work is done rather than on the result — ' +
          'an ordering, a compatibility promise, a technology the change must use or ' +
          'avoid. If it can be phrased as observable behaviour, it is functional, not ' +
          'a constraint.',
      ),
    nfrCategory: nfrCategorySchema.optional(),
    // Rewritten, well-formed (ISO 29148: unambiguous, verifiable), one
    // obligation per entry — singular applies per entry; the lint enforces it.
    statement: facts({
      describe:
        'The requirement, one obligation per entry — each a well-formed, verifiable ' +
        'sentence (unambiguous, singular). One entry when the requirement is one ' +
        'obligation. Never join obligations with semicolons.',
    }),
    acceptanceCriteria: z.array(acceptanceCriterionSchema).min(1),
    // What the system does today vs what is asked for — each grounded.
    currentBehavior: behaviorClaimSchema.optional(),
    proposedBehavior: behaviorClaimSchema.optional(),
    rationale: z.string().max(300).optional(),
    // Provenance for carried-over requirements (entry modes): the source,
    // e.g. 'CR-42/R3'.
    derivedFrom: z.string().max(200).optional(),
  })
  .refine((r) => r.type !== 'nonfunctional' || r.nfrCategory !== undefined, {
    message: 'nfrCategory is required when type is nonfunctional',
    path: ['nfrCategory'],
  })
  .refine((r) => r.type === 'nonfunctional' || r.nfrCategory === undefined, {
    message: 'nfrCategory is only allowed when type is nonfunctional',
    path: ['nfrCategory'],
  });
export type AssessmentRequirement = z.infer<typeof assessmentRequirementSchema>;

// Defect taxonomy on the original request text — a smell without a fix is a
// complaint, so every smell carries a suggested rewrite.
export const assessmentSmellCodeSchema = z
  .enum([
    'ambiguous',
    'vague_term',
    'missing_constraint',
    'unverifiable',
    'contradiction',
    'dangling_reference',
    'compound',
  ])
  .describe(
    'The defect in the REQUEST TEXT this excerpt shows — a fault in how it was ' +
      'written, never a fault in the system.\n' +
      'ambiguous: it reads two ways and both are plausible.\n' +
      'vague_term: a word with no fixed meaning here — "fast", "simple", "robust", ' +
      '"properly".\n' +
      'missing_constraint: a limit the reader has to invent — which environment, ' +
      'which users, what happens to existing data.\n' +
      'unverifiable: nothing would settle whether it was delivered.\n' +
      'contradiction: two parts of the request cannot both hold.\n' +
      'dangling_reference: it points at something that does not exist or cannot be ' +
      'found — a file, a screen, a prior decision.\n' +
      'compound: several obligations in one sentence; they need separating before ' +
      'either can be judged.',
  );
export type AssessmentSmellCode = z.infer<typeof assessmentSmellCodeSchema>;

export const assessmentSmellSchema = z.object({
  code: assessmentSmellCodeSchema,
  where: z.string().min(1).max(200),
  // The offending text, verbatim.
  excerpt: z.string().min(1).max(300),
  suggestedRewrite: z.string().min(1).max(500),
});
export type AssessmentSmell = z.infer<typeof assessmentSmellSchema>;

export const assessmentOpenQuestionSchema = z.object({
  question: z.string().max(300),
  owner: z
    .enum(['requester', 'design', 'operator'])
    .describe(
      'Who is the only one who can answer it.\n' +
        'requester: it is about what they want — which behaviour is right, what the ' +
        'change is for. Nobody else can settle it.\n' +
        'design: the code or the design step answers it; it is open only because it ' +
        'has not been read or decided yet. Never send one of these to the requester.\n' +
        'operator: it needs whoever runs this system or its environment — access, ' +
        'credentials, an environment or policy call.',
    ),
  blocking: z
    .boolean()
    .describe(
      'True only when the work cannot honestly start without the answer. A blocking ' +
        'question is shown to the requester as one they have to answer before the ' +
        'request moves, so it holds the whole change request. False means design can ' +
        'proceed on a stated assumption — record that assumption as a decision with ' +
        "source 'default' rather than leaving the question to imply it. When in doubt " +
        'ask non-blocking: an unnecessary block costs the requester a round trip.',
    ),
});
export type AssessmentOpenQuestion = z.infer<typeof assessmentOpenQuestionSchema>;

// Code-map classification (functionality-map plan): which functional areas
// the change touches. `area` is an id from the repo's compiled code map, at
// any depth of its hierarchy (the submit gate checks), or 'unmapped' when the
// repo declares no fitting functional area
// (_plans/functional-areas/functional-area-hierarchy.md, 4.1).
export const assessmentAreaSchema = z.object({
  area: z
    .string()
    .min(1)
    .max(64)
    .describe(
      "A functional area id from the repo's code map, at any depth; pick the most specific " +
        'one the request supports. Kebab-case exactly as the map declares it ' +
        "(e.g. 'getting-paid') — not its name — or 'unmapped' when no functional area " +
        "fits, or with status 'new' the id of a functional area this change creates. The " +
        'gate rejects any other value.',
    ),
  role: z
    .enum(['primary', 'touched'])
    .describe(
      'primary: the functional area this change is ABOUT — where the behaviour being ' +
        'asked for lives. At least one functional area is primary; a request that ' +
        'genuinely spans a functional area and a cross-cutting one (styling, logging) ' +
        'may mark both.\n' +
        'touched: the change reaches into it but the functional area is not what the ' +
        'request is about — a caller that must be updated, a test that must follow.',
    ),
  // 600, not 200. This is the cap the plan verified reaches the model as
  // `{"type":"string","maxLength":200}` — it was told, in machine-readable
  // form, and overran it nine times in one activity
  // (contract-submit-retry-loops).
  reason: z.string().min(1).max(600),
  // The CR functional area list (_plans/mvp-rework/15-functional-domain-gates.md): intake's
  // entries are revision 1 of it. Optional on the schema so stored intakes parse; the submit gate
  // demands `status` of every new submission (`functional_area_status_missing`).
  status: z
    .enum(['existing', 'new'])
    .optional()
    .describe(
      "existing: an id the code map declares, or 'unmapped'. new: a functional area the map " +
        'does not have and this change needs — a capability of its own; give it a kebab-case id, ' +
        'a `name`, a `purpose` and, when it sits inside a declared one, its `parent`. The ' +
        'high-level design keeps it (placing it in a folder) or drops it with a reason.',
    ),
  name: z.string().min(1).max(120).optional().describe("A new functional area's name."),
  purpose: z
    .string()
    .min(1)
    .max(500)
    .optional()
    .describe("A new functional area's purpose: what it does for someone, one sentence."),
  parent: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe("A new functional area's parent, by a declared id; left out, it is top-level."),
  // Padding's escape (15): why an entry no changed file lands in is listed anyway.
  unusedReason: z.string().min(1).max(300).optional(),
});
export type AssessmentArea = z.infer<typeof assessmentAreaSchema>;

// Request kind — steers the analyst's interview (a bug interview ≠ a
// feature interview) and lands on the CR at persist.
export const requestKindSchema = z
  .enum(['bug', 'feature', 'change', 'chore'])
  .describe(
    'What kind of request this is. It steers the interview and it SELECTS DOCUMENTS: ' +
      'a repository document scoped to one kind reaches that kind and no other, so a ' +
      'misread kind silently drops the standards the change should have met.\n' +
      'bug: the system already fails to do what it is documented or expected to do — ' +
      'there is a wrong behaviour that can be reproduced.\n' +
      'feature: a capability that does not exist yet.\n' +
      'change: a capability that exists and must behave differently — a rule, ' +
      'threshold, shape or wording that moves.\n' +
      'chore: nothing a user or caller can observe changes — dependency bumps, ' +
      'renames, docs, tests, tooling.\n' +
      'A kind the requester stated wins over your reading; if you disagree, raise it ' +
      'as an open question instead of reclassifying silently.',
  );
export type RequestKind = z.infer<typeof requestKindSchema>;

// The HLD's full verb set. Every verdict's rationale is requester-visible.
export const assessmentVerdictSchema = z
  .object({
    outcome: z
      .enum(['proceed', 'proceed_when_answered', 'reject', 'duplicate_of', 'defer', 'split'])
      .describe(
        'The verdict on the request as a whole. It heads the assessment document and ' +
          'it is what the requester is told, in these words — so every value other ' +
          'than proceed has to be one you would defend to them.\n' +
          'proceed: the requirements below are complete enough to design against, and ' +
          'nothing is left open that would block starting.\n' +
          'proceed_when_answered: the same, except at least one open question is ' +
          'blocking. Use this when the answer is owed by the requester and they are ' +
          'not here to give it — never as a way to avoid deciding.\n' +
          'reject: it should not be built — it contradicts an accepted decision, or ' +
          'asks for something this system deliberately does not do. Not for "unclear": ' +
          'unclear is a blocking open question, not a rejection.\n' +
          'duplicate_of: an existing change request already covers this ask. Name it ' +
          'in duplicateOf; the requester is shown that request instead of this one.\n' +
          'defer: worth doing, but not now — it waits on something outside this ' +
          'request. The reason must name the event that would unblock it; "later" is ' +
          'not an event.\n' +
          'split: this is more than one request and the parts can proceed ' +
          'independently. Each entry in childRequests is drafted as its own change ' +
          'request, so write each to stand alone without the others.\n' +
          'Answer proceed when the request is one workable ask and you can name what ' +
          'to build; reach for the others only when one of them is actually true.',
      ),
    reason: facts({
      describe:
        'Why this verdict, one fact per entry — requester-visible. Never a paragraph ' +
        'joined with semicolons.',
    }),
    // Required iff outcome is duplicate_of: the surviving CR (e.g. 'CR-42').
    duplicateOf: z.string().min(1).max(64).optional(),
    // Required non-empty iff outcome is split: drafted child-request texts
    // (created via EntryDrafter, each linked to the parent).
    childRequests: z.array(z.string().min(1).max(5000)).max(10).optional(),
  })
  .refine((v) => (v.outcome === 'duplicate_of') === (v.duplicateOf !== undefined), {
    message: 'duplicateOf is required exactly when outcome is duplicate_of',
    path: ['duplicateOf'],
  })
  .refine(
    (v) =>
      (v.outcome === 'split') === (v.childRequests !== undefined && v.childRequests.length > 0),
    {
      message: 'childRequests (non-empty) is required exactly when outcome is split',
      path: ['childRequests'],
    },
  );
export type AssessmentVerdict = z.infer<typeof assessmentVerdictSchema>;

// What the change covers and leaves out, and what holds how it is done — a
// CR's, whether intake ran inside it or change request intake proposed it
// (stage 2, chunk 4e).
export const assessmentScopeSchema = z.object({
  in: z.array(z.string().max(200)).min(1),
  out: z.array(z.string().max(200)),
});

export const assessmentConstraintSchema = z.object({
  // Rebase first, migration order, compatibility…
  constraint: z.string().max(300),
  why: facts({ describe: 'Why the constraint holds, one fact per entry.' }),
});

export const submitAssessmentSchema = z.object({
  request: z.object({
    // The ask, in the analyst's own words — heads every rendered doc.
    restated: facts({
      describe:
        'The request restated in your own words, one fact per entry — what is asked for, ' +
        'not how. Never a paragraph joined with semicolons.',
    }),
    kind: requestKindSchema,
  }),
  verdict: assessmentVerdictSchema,
  requirements: z.array(assessmentRequirementSchema).min(1),
  // Defect list on the original text, not prose.
  smells: z.array(assessmentSmellSchema),
  // Must ⊇ everything record_decision captured (the PreToolUse gate checks).
  decisions: z.array(recordDecisionSchema),
  scope: assessmentScopeSchema,
  // At least one 'primary' plus any 'touched' functional areas, each at any
  // depth; ids from the repo's code map or 'unmapped' (gate-checked against
  // the compiled map).
  areas: z.array(assessmentAreaSchema).min(1),
  constraints: z.array(assessmentConstraintSchema),
  // Goal: empty.
  openQuestions: z.array(assessmentOpenQuestionSchema),
  handover: z.literal('needs').optional(),
});
export type SubmitAssessmentInput = z.infer<typeof submitAssessmentSchema>;

// ── Confirm route body (§7.3) ──────────────────────────────────────────────

export const assessmentConfirmBodySchema = z
  .object({
    action: z.enum(['approve', 'amend']),
    comments: z.string().max(8000).optional(),
  })
  .refine((body) => body.action !== 'amend' || (body.comments?.trim().length ?? 0) > 0, {
    message: 'comments are required when action is amend',
    path: ['comments'],
  });
export type AssessmentConfirmBody = z.infer<typeof assessmentConfirmBodySchema>;

// ── Revision route body (ux-one-surface Phase B) ───────────────────────────
// The owner edited the request document mid-assessment; the full current text
// is delivered into the running session (distinct framing from amend).

export const assessmentRevisionBodySchema = z.object({
  text: z.string().min(1).max(100_000),
});
export type AssessmentRevisionBody = z.infer<typeof assessmentRevisionBodySchema>;

// ── Owner answers (socket `owner_answer`, §7.2) ────────────────────────────

export const ownerAnswerItemSchema = z
  .object({
    questionId: z.string().min(1),
    optionId: z.string().optional(),
    text: z.string().max(4000).optional(),
  })
  .refine((a) => a.optionId !== undefined || a.text !== undefined, {
    message: 'an answer needs an optionId or text',
  });
export type OwnerAnswerItemWire = z.infer<typeof ownerAnswerItemSchema>;

// ── Draft shape stored in ActivityRecord.outputData (§5.2) ─────────────────

export const assessmentAskedQuestionSchema = askOwnerQuestionSchema.extend({
  answered: z.boolean(),
});
export type AssessmentAskedQuestion = z.infer<typeof assessmentAskedQuestionSchema>;

// Incrementally-upserted draft — everything the gate or a restart needs is
// here, never memory-only (crash-proof rule §5.2).
//
// Compat: drafts are transient, zero data migration. An old-shape `submitted`
// is discarded explicitly here (`.catch(undefined)` — treated as no
// submission) while decisions/askedQuestions survive; PERSIST detects the
// discard and takes the existing degraded path. Known limit: a discard also
// resets `ridHighWater`, so R-id stability holds only within a draft's
// lifetime.
export const assessmentDraftSchema = z.object({
  shape: z.literal('assessment_draft'),
  decisions: z.array(recordDecisionSchema).default([]),
  askedQuestions: z.array(assessmentAskedQuestionSchema).default([]),
  // eslint-disable-next-line unicorn/prefer-top-level-await, unicorn/no-useless-undefined -- zod schema fallback, not a promise chain
  submitted: submitAssessmentSchema.optional().catch(undefined),
  // Highest numeric R-id ever submitted in this draft — retired ids are
  // never reused; new ids continue past this mark (the retired-highest case
  // is undetectable without it).
  ridHighWater: z.number().int().nonnegative().optional(),
  // Every denied `submit_assessment` (contract-submit-retry-loops Phase 1).
  // Intake is the one activity a person watches live, so a retry here costs
  // someone's attention, not just tokens — which is why it is recorded rather
  // than left to a log grep.
  rejections: z.array(submitRejectionSchema).default([]),
});
export type AssessmentDraft = z.infer<typeof assessmentDraftSchema>;
