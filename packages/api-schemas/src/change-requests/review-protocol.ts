// The review protocol's messages (design-review-convergence 8.2) — what a doer and a reviewer say
// to each other at a gate that cycles, the same at every gate. Each contract spreads these shapes
// into its own payload (the doer: solution design, release plan, developer; the reviewer: design,
// plan, code and final review), every field OPTIONAL so a payload stored before them still
// parses. What a contract's own fields mean for the protocol (which finding blocks, where it
// points, what the decisions are) its adapter says (`change-requests/core/review-protocol`).
//
// The review threads — one per concern, an id `T<n>` the system assigned, a doer's `replies` and a
// reviewer's `closes` and finding `threadId` — went with the failed list
// (obligation-list-review-and-scoped-revision 5.4): what failed reaches the next doer as the failed
// list. Their fields stay in every schema, optional, so a payload stored with them still parses;
// a submit is told to leave them out, and nothing reads them.

import { z } from 'zod';

// `T1`, `T2`, … — numbered per change request and gate step, in the order they were opened.
export const REVIEW_THREAD_ID_PATTERN = /^T\d{1,4}$/;

export const reviewThreadIdSchema = z
  .string()
  .regex(REVIEW_THREAD_ID_PATTERN)
  .describe('A retired review thread id (`T1`, `T2`, …). Leave every thread field out.');

// Where a past thread stood (8.1) — the states a past CR's `review_threads` rows hold.
// `open`: raised, not answered yet. `replied`: the doer answered,
// the reviewer has not closed it. `resolved`: closed by the reviewer. `still_open`: the reviewer
// kept it open — the doer owes another reply. `escalated`: two `disagree` replies and still
// disputed — a person decides. `deferred`: out of scope, on the CR's follow-up list.
export const REVIEW_THREAD_STATES = [
  'open',
  'replied',
  'resolved',
  'still_open',
  'escalated',
  'deferred',
] as const;
export const reviewThreadStateSchema = z.enum(REVIEW_THREAD_STATES);
export type ReviewThreadState = z.infer<typeof reviewThreadStateSchema>;

const obligationIdsSchema = z
  .array(z.string().min(3).max(90))
  .max(10)
  .optional()
  .describe('The obligations this is about (`<documentId>#<n>`), when it is about any.');

// One line a reviewer reads in one glance: an assumption or a weakest point.
const boundedLineSchema = z.object({
  text: z.string().min(1).max(200).describe('One line, at most 200 characters.'),
  obligationIds: obligationIdsSchema,
});

// ── The doer's messages ────────────────────────────────────────────────────

export const THREAD_REPLY_KINDS = ['fixed', 'disagree', 'clarified'] as const;

export const threadReplySchema = z.object({
  threadId: reviewThreadIdSchema,
  kind: z
    .enum(THREAD_REPLY_KINDS)
    .describe('How a past delivery answered a retired review thread.'),
  anchor: z.string().min(1).max(300).optional().describe('Where a past fixed reply put the fix.'),
  reason: z.string().min(1).max(500).optional().describe("A past disagree reply's reason."),
  text: z.string().min(1).max(600).optional().describe("A past clarified reply's text."),
});
export type ThreadReply = z.infer<typeof threadReplySchema>;

export const doerDecisionSchema = z.object({
  choice: z.string().min(1).max(300).describe('What you chose.'),
  rejected: z
    .array(z.string().min(1).max(300))
    .max(8)
    .describe('The options you did not take, one per entry.'),
  reason: z.string().min(1).max(500).describe('Why the choice beats them.'),
  obligationIds: obligationIdsSchema,
});
export type DoerDecision = z.infer<typeof doerDecisionSchema>;

export const reviewAnswerSchema = z.object({
  questionId: z.string().min(1).max(40).describe('The id of the reviewer question you answer.'),
  text: z.string().min(1).max(1000),
});
export type ReviewAnswer = z.infer<typeof reviewAnswerSchema>;

const repliesField = z
  .array(threadReplySchema)
  .max(100)
  .optional()
  .describe(
    'Leave it out. Review threads are retired: what failed is your failed list, and you fix it ' +
      'in the work. A past delivery keeps its replies.',
  );

const weakestPointsField = z
  .array(boundedLineSchema)
  .max(5)
  .optional()
  .describe(
    'Up to five places you are least sure of, one line each — where a reviewer should look ' +
      'first. Name the obligations they touch.',
  );

const answersField = z
  .array(reviewAnswerSchema)
  .max(10)
  .optional()
  .describe('Answers to the reviewer questions you were asked, by question id.');

// ── The "ready for review?" turn (8.8) ─────────────────────────────────────
//
// After a run's first accepted submit, a completion check asks it once — in the same session —
// whether it is ready to be reviewed on what it delivered, one concrete question per claim. The
// answer is a resubmission, which replaces the accepted one, carrying `readyCheck`: per item it
// was asked about, whether the evidence held (`confirmed`) or the run fixed it (`changed`), and
// the proof. It advises; the gate decides. The run audit compares the `changed` items with later
// disputes and splits what the gate, the ready turn and the judge caught (`review.ready_check@2`).

export const READY_CHECK_OUTCOMES = ['confirmed', 'changed'] as const;
export const readyCheckOutcomeSchema = z.enum(READY_CHECK_OUTCOMES);
export type ReadyCheckOutcome = z.infer<typeof readyCheckOutcomeSchema>;

export const readyCheckItemSchema = z.object({
  ref: z
    .string()
    .min(1)
    .max(200)
    .describe(
      'The item exactly as the ready-for-review question named it: an obligation id ' +
        '(`<documentId>#<n>`), a finding id (`c1`), a claim (`claim:<id>`), a symbol you ' +
        'introduce, an edited part, or `weakest-<n>`.',
    ),
  outcome: readyCheckOutcomeSchema.describe(
    'confirmed: the evidence holds as submitted. changed: it did not, and you fixed the work ' +
      'or the claim in this resubmission.',
  ),
  proof: z
    .string()
    .min(1)
    .max(600)
    .describe(
      'The quoted line (`path:line — text`) or the test name that shows it, or what you changed.',
    ),
});
export type ReadyCheckItem = z.infer<typeof readyCheckItemSchema>;

// The most entries one `readyCheck` carries. The doer's turn asks every `must` obligation on its
// ledger beside the 30 other questions it caps (in-session-doer-validation 4.2), so the bound has
// to hold every `must` a ledger can carry. A step is delivered at most 40 documents
// (`MAX_DELIVERED`, document-driven-governance/select.ts) and any item may be tagged `[must]`;
// nothing caps a document's items, so no constant is a proof. The longest document Rogo governs
// today holds 20 obligations, and the most `must`s one step of the largest catalog (rogo-mvp, 52
// documents) can be delivered is 119: 40 × 20 every one a `must`, plus the 30 others, is 830 —
// 1000 is that with room for a document longer than any written yet.
export const READY_CHECK_MAX_ITEMS = 1000;

const readyCheckField = z
  .array(readyCheckItemSchema)
  .max(READY_CHECK_MAX_ITEMS)
  .optional()
  .describe(
    'Only when Rogo asked "Are you ready to be reviewed on this?" after an accepted submit: one ' +
      'entry per item it named — confirmed or changed, with the proof. Leave it out otherwise.',
  );

// Spread with the doer's and the reviewer's protocol fields.
export const readyCheckShape = { readyCheck: readyCheckField };

// The doer's fields a contract with its own decisions and assumptions (the solution design:
// `decisions`, `alternatives`, `assumptions`) spreads — its adapter maps those.
export const doerProtocolReplyShape = {
  replies: repliesField,
  weakestPoints: weakestPointsField,
  answers: answersField,
  ...readyCheckShape,
};

// Every doer field, for a contract that has no decisions or assumptions of its own (the release
// plan, the developer).
export const doerProtocolShape = {
  ...doerProtocolReplyShape,
  decisions: z
    .array(doerDecisionSchema)
    .max(10)
    .optional()
    .describe(
      'The choices a reviewer could question, each with the options you rejected and why — so ' +
        'a reviewer argues with your reason, not with an option you already ruled out.',
    ),
  assumptions: z
    .array(boundedLineSchema)
    .max(5)
    .optional()
    .describe('Up to five things you assumed rather than checked, one line each.'),
};

// ── Claims: what exists, as data (verified-review-cycle 1.1) ───────────────
//
// A doer states what EXISTS — how the current code, configuration or docs behave — as typed
// claims, apart from what it proposes. Only kinds with a defined way to check them (principle 2:
// only what can be determined consistently blocks). A claim's `expected` is what it asserts, in
// its kind's own shape. Spread ONLY by an adopter (today: the detailed design) — never through
// `doerProtocolShape` / `doerProtocolReplyShape`, which would put it in every doer's tool schema.

export const BEHAVIOUR_CLAIM_KINDS = ['can_throw', 'reachable', 'failure', 'retention'] as const;
export type BehaviourClaimKind = (typeof BEHAVIOUR_CLAIM_KINDS)[number];

// What happens to an error where a call fails (`failure`): it leaves the enclosing function
// (rethrown, wrapped or uncaught); it is caught there and logged or recorded, not rethrown; it is
// caught there and dropped with no log or record; or the call is tried again.
export const FAILURE_OUTCOMES = [
  'propagates',
  'caught_logged',
  'caught_silent',
  'retried',
] as const;
export type FailureOutcome = (typeof FAILURE_OUTCOMES)[number];

export const CLAIM_KINDS = [
  'exists',
  'fields',
  'order',
  'setting',
  'command',
  'shell_flag',
  'area',
  'doc_fact',
  // Behaviour kinds (verified-review-cycle 11.3): what code DOES, the statements a code reviewer's
  // finding rests on. No deterministic check settles one: each is read by the one verifier, with a
  // certificate (`claim-verifier-prompt.ts`), and only once the bench admits its kind
  // (`claim-reading-admission.ts`).
  ...BEHAVIOUR_CLAIM_KINDS,
] as const;
export const claimKindSchema = z.enum(CLAIM_KINDS);
export type ClaimKind = z.infer<typeof claimKindSchema>;

// `k1`, `k2`, … — unique within one delivery. An upstream claim is cited with its producer.
export const CLAIM_ID_PATTERN = /^k\d{1,3}$/;
export const CLAIMS_MAX = 120;

const claimBaseShape = {
  id: z
    .string()
    .regex(CLAIM_ID_PATTERN)
    .describe('`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`.'),
  statement: z
    .string()
    .min(1)
    .max(400)
    .describe('The fact, one sentence, as you would write it in the narrative.'),
  subject: z
    .object({
      path: z.string().min(1).max(300).describe('The repo-root-relative file the fact is about.'),
      symbol: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe(
          'The symbol, event, span, setting key or script in that file, when there is one.',
        ),
    })
    .describe('Where the fact lives.'),
  locators: z
    .array(z.string().min(1).max(300))
    .max(10)
    .default([])
    .describe('The `path:line` places in the repo that show it.'),
  // Counter-evidence (verified-review-cycle 3.4): after the reading verifier refuted the claim, the
  // places the doer says show it holds — locators only, never an argument. A new input to the
  // verification (`needsVerifying`): the verifier reads them and answers again. Not part of the
  // claim's identity (`claimDigest`): adding it re-opens the verdict, it does not change the claim.
  counterEvidence: z
    .array(z.string().min(1).max(300))
    .min(1)
    .max(10)
    .optional()
    .describe(
      'Only for a claim the verifier refuted, when you hold it is right: the `path:line` places ' +
        'that show it holds — locators only, no argument. The verifier reads them and answers again.',
    ),
};

const orderedPair = z.array(z.string().min(1).max(200)).min(2).max(2);

export const claimSchema = z.discriminatedUnion('kind', [
  z.object({
    ...claimBaseShape,
    kind: z.literal('exists'),
    expected: z
      .boolean()
      .describe(
        'true: the symbol, event or span is declared or emitted at the subject; false: it is not.',
      ),
  }),
  z.object({
    ...claimBaseShape,
    kind: z.literal('fields'),
    expected: z
      .array(z.string().min(1).max(100))
      .min(1)
      .max(40)
      .describe("The log call's or object's top-level keys, every one."),
  }),
  z.object({
    ...claimBaseShape,
    kind: z.literal('order'),
    expected: orderedPair.describe('The two steps (symbols or `path:line`), first one first.'),
  }),
  z.object({
    ...claimBaseShape,
    kind: z.literal('setting'),
    expected: z
      .union([z.string().max(200), z.number(), z.boolean(), z.null()])
      .describe("The setting's default value; `subject.symbol` is its key."),
  }),
  z.object({
    ...claimBaseShape,
    kind: z.literal('command'),
    expected: z
      .object({
        script: z.string().min(1).max(100),
        flag: z.string().min(1).max(100).optional(),
      })
      .describe('The package.json script, and the flag its own argument parsing takes.'),
  }),
  z.object({
    ...claimBaseShape,
    kind: z.literal('shell_flag'),
    expected: z
      .object({ flag: z.string().min(1).max(100), value: z.string().max(200).optional() })
      .describe('A flag and its value on a shell or compose invocation at the subject.'),
  }),
  z.object({
    ...claimBaseShape,
    kind: z.literal('area'),
    expected: z
      .string()
      .min(1)
      .max(100)
      .describe("The functional area the code map gives the subject's path."),
  }),
  z.object({
    ...claimBaseShape,
    kind: z.literal('doc_fact'),
    expected: z.string().min(1).max(500).describe('The text the document says, quoted.'),
  }),
  // ── behaviour (11.3): `subject.symbol` names the function, call or store ──
  z.object({
    ...claimBaseShape,
    kind: z.literal('can_throw'),
    expected: z
      .boolean()
      .describe(
        'true: an error can escape `subject.symbol` (a function or method) to its caller — a ' +
          'throw, or a call it makes that can throw or reject and that it does not catch; false: ' +
          'none can.',
      ),
  }),
  z.object({
    ...claimBaseShape,
    kind: z.literal('reachable'),
    expected: z
      .object({
        reachable: z.boolean(),
        from: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe('The entry point it is (or is not) reached from: a symbol or `path:line`.'),
      })
      .describe(
        'Whether `subject.symbol` runs when `from` runs (called by it, directly or through other ' +
          'calls); without `from`, whether anything outside its own declaration and tests runs it.',
      ),
  }),
  z.object({
    ...claimBaseShape,
    kind: z.literal('failure'),
    expected: z
      .object({
        outcome: z.enum(FAILURE_OUTCOMES),
        within: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe('The function that makes the call, when the subject file makes it in several.'),
      })
      .describe(
        'What happens to the error when the call `subject.symbol` fails there: propagates (it ' +
          'leaves the calling function), caught_logged (caught and logged or recorded, not ' +
          'rethrown), caught_silent (caught and dropped with no log or record), retried.',
      ),
  }),
  z.object({
    ...claimBaseShape,
    kind: z.literal('retention'),
    expected: z
      .object({
        retained: z.boolean(),
        after: z
          .string()
          .min(1)
          .max(200)
          .describe('The event: "the session closes", "the run ends", "the step is cancelled".'),
      })
      .describe(
        'Whether what `subject.symbol` (a map, set, cache, table, file) holds is still kept after ' +
          '`after` — false when that path removes or clears it.',
      ),
  }),
]);
export type Claim = z.infer<typeof claimSchema>;

const claimsField = z
  .array(claimSchema)
  .max(CLAIMS_MAX)
  .superRefine((claims, ctx) => {
    const seen = new Set<string>();
    for (const [i, c] of claims.entries()) {
      if (seen.has(c.id))
        ctx.addIssue({
          code: 'custom',
          path: [i, 'id'],
          message: `claim id ${c.id} is used twice`,
        });
      seen.add(c.id);
    }
  })
  .optional()
  .describe(
    'What exists today that the design relies on — every statement about how existing code, ' +
      'configuration or docs behave, one claim each. The narrative cites them as `claim:<id>`; ' +
      'it never states current behaviour on its own.',
  );

// Spread by an adopting doer contract beside its protocol shape.
export const claimsShape = { claims: claimsField };

// ── The reviewer's messages ────────────────────────────────────────────────

export const FINDING_CONFIDENCES = ['high', 'medium', 'low'] as const;
export const findingConfidenceSchema = z.enum(FINDING_CONFIDENCES);
export type FindingConfidence = z.infer<typeof findingConfidenceSchema>;

// What a design or plan review comment is (obligation-list-review 1.2). Every kind stays readable
// — a stored review, a person's verdict — but an agent reviewer submits only the second list: a
// review is attestations, disputes and a verdict, so it asks no question, and its non-blocking
// comments are a concern outside this change (`outOfScope: true`), filed as a follow-up, and a
// `note_down`.
//
// `note_down` (design-levels-adoption 8.1): a defect BELOW the reviewer's level — a detail the
// level its doer works at does not decide. It is carried into the brief of the level the
// reviewer's level declares as its `noteDownTo` (the architect's reviewer's to the detailed
// design, the detailed design's and the planner's to the developer) and is never a send-back: it
// never blocks, never counts as a must-fix, never fails a gate and never enters a failed list.
export const NOTE_DOWN_COMMENT_KIND = 'note_down';
export const REVIEW_COMMENT_KINDS = ['must_fix', 'question', 'suggestion', 'note_down'] as const;
export type ReviewCommentKind = (typeof REVIEW_COMMENT_KINDS)[number];
export const AGENT_REVIEW_COMMENT_KINDS = ['must_fix', 'suggestion', 'note_down'] as const;

/** Whether a review comment of this kind sends nothing back: a `note_down` (8.1). */
export function isNoteDown(comment: { kind?: string | undefined }): boolean {
  return comment.kind === NOTE_DOWN_COMMENT_KIND;
}

// Spread into each review's finding (a design or plan review's comment, a code review's finding,
// a final review's issue).
export const reviewFindingProtocolShape = {
  threadId: reviewThreadIdSchema
    .optional()
    .describe('Leave it out. Review threads are retired; a past verdict keeps its thread ids.'),
  toHold: z
    .string()
    .min(1)
    .max(400)
    .optional()
    .describe(
      'What would make the work hold — the change, test or evidence that settles this. Required ' +
        'on a blocking finding: an objection nobody can discharge is a veto, not a finding.',
    ),
  activityType: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe(
      'The producer whose list carries obligationId — its activity type, as under "Obligations ' +
        'you attest". Needed only when the same obligation id is on more than one list you attest.',
    ),
  confidence: findingConfidenceSchema
    .optional()
    .describe(
      'How sure you are. A low-confidence concern never blocks: check it until you are sure, ' +
        'then dispute the obligation it fails, or drop it.',
    ),
  outOfScope: z
    .boolean()
    .optional()
    .describe(
      'true when the concern is real but outside this change. It never blocks; Rogo files it on ' +
        "the change request's follow-up list for a person to accept or decline.",
    ),
};

// ── A blocking finding's target (verified-review-cycle 5.2) ────────────────
//
// The one part of the reviewed work a blocking finding is about, in the doer's part vocabulary —
// the names a revise edits and a checkpoint digests (`change-requests/core/review-protocol/
// checkpoint.ts`): a field (`summary`), a narrative sub-part (`narrative side-effects`), a file
// (`file src/a.ts`; a developer's report names it by its path), a claim (`claim k3`), a plan phase
// or step (`P2`, `P2.S1`) — or an anchor or locator that names exactly one of them (`claim:k3`,
// `detailed-design#summary`, `src/a.ts:14`). Its obligation (`obligationId`) and this target are
// the concern a later round reads it by. Optional on the wire: a finding whose anchor already
// names one part needs none, and a payload stored before it still parses. Spread ONLY by a
// reviewer whose adapter binds findings to parts (`findingTargets`) — the design, detailed design,
// plan and code reviews — never through `reviewFindingProtocolShape`, which the final review
// spreads too. `examples`: the part names of the work that reviewer reviews.

export const FINDING_TARGET_MAX = 300;

export const findingResponseSchema = z.object({
  id: z.string().trim().min(1).max(400),
  status: z.enum(['fixed', 'disputed', 'blocked']),
  proof: z.string().trim().min(1).max(2000),
  parts: z.array(z.string().trim().min(1).max(500)).max(100).default([]),
});
export type FindingResponse = z.infer<typeof findingResponseSchema>;

const findingFact = z.string().trim().min(1).max(1000);
const behaviorComparisonSchema = z.object({ before: findingFact, after: findingFact });
export const findingRelevanceSchema = z.object({
  basis: z.enum(['obligation', 'requirement', 'regression']),
  source: findingFact.describe(
    'Applicable obligation id, requirement reference or phase-base locator.',
  ),
  path: findingFact.describe('Supported path or required deliverable affected.'),
  failure: findingFact,
  impact: findingFact,
  evidence: z.array(z.string().trim().min(1).max(400)).min(1).max(10),
  phaseBase: behaviorComparisonSchema.optional(),
  sinceReview: behaviorComparisonSchema.optional(),
  missedOriginal: findingFact.optional(),
});
export type FindingRelevance = z.infer<typeof findingRelevanceSchema>;

export const findingScopeShape = {
  relevance: findingRelevanceSchema.optional(),
  reopens: z.string().trim().min(1).max(400).optional(),
  predecessor: z.string().trim().min(1).max(400).optional(),
  files: z.array(z.string().trim().min(1).max(500)).max(100).optional(),
};

/** The `target` field of a finding, its description naming the reviewed work's parts. */
export function findingTargetShape(examples: string) {
  return {
    target: z
      .string()
      .min(1)
      .max(FINDING_TARGET_MAX)
      .optional()
      .describe(
        'The one part of the work this blocking finding is about, as the work names its parts ' +
          `(${examples}), or an anchor naming exactly one part. Required on a blocking finding ` +
          'whose anchor names several parts or none; a target naming no part of the work, or ' +
          'several, is refused. An omission targets the part that must change to hold it.',
      ),
  };
}

export const threadCloseSchema = z.object({
  threadId: reviewThreadIdSchema,
  outcome: z
    .enum(['resolved', 'still_open'])
    .describe('How a past verdict closed a retired review thread.'),
  why: z.string().min(1).max(600),
});
export type ThreadClose = z.infer<typeof threadCloseSchema>;

export const reviewQuestionSchema = z.object({
  id: z.string().min(1).max(40).describe('Your id for the question (`q1`, …).'),
  text: z.string().min(1).max(600),
  obligationIds: obligationIdsSchema,
});
export type ReviewQuestion = z.infer<typeof reviewQuestionSchema>;

export const reviewCoverageSchema = z.object({
  checked: z.array(z.string().min(1).max(200)).max(20).describe('What you checked, one line each.'),
  notChecked: z
    .array(z.string().min(1).max(200))
    .max(20)
    .describe('What you did not check, one line each — never silence about a gap.'),
  weakestPointResponses: z
    .array(
      z.object({
        index: z.number().int().min(1).max(5).describe("The weakest point's position, from 1."),
        text: z.string().min(1).max(400),
      }),
    )
    .max(5)
    .optional()
    .describe("Your answer to each of the doer's weakest points, by position."),
});
export type ReviewCoverage = z.infer<typeof reviewCoverageSchema>;

// ── An escaped finding (verified-review-cycle 5.7) ─────────────────────────
//
// Principle 3: a round judges what changed since the last checkpoint. A new blocking finding on a
// part that did not change since the delivery this reviewer last judged — nor did the code it
// cites — escaped that earlier round: it is refused as blocking, and the reviewer keeps it as an
// escape instead (`escaped: true`). It then blocks nothing here; Rogo records it, with its target
// and `toHold`, and routes it to a design correction (7.2) — never dropped. Spread ONLY by a
// reviewer whose gate's escapes are routed: the design reviews (solution design and detailed
// design). `change-requests/core/review-protocol/escape-rule.ts` holds the rule.

export const findingEscapeShape = {
  escaped: z
    .literal(true)
    .optional()
    .describe(
      'Set only when your submit was refused because a blocking finding targets a part that did ' +
        'not change since the delivery you last judged (nor did the code it cites). Keep the ' +
        'finding — its obligationId, target and toHold — with escaped: true: it no longer blocks ' +
        'this round, and Rogo routes it to a design correction. Leave it out on every other ' +
        'finding.',
    ),
};

// Spread into each review's payload.
export const reviewerProtocolShape = {
  closes: z
    .array(threadCloseSchema)
    .max(100)
    .optional()
    .describe(
      'Leave it out. Review threads are retired: every disputed obligation reaches the doer ' +
        'as its failed list. A past verdict keeps its closes.',
    ),
  questions: z
    .array(reviewQuestionSchema)
    .max(3)
    .optional()
    .describe(
      "Leave it out. An agent reviewer's question is refused: what you would ask, check in " +
        'the work yourself — then dispute the obligation it fails, or drop it.',
    ),
  coverage: reviewCoverageSchema.optional(),
  ...readyCheckShape,
};

// ── A reviewer's claim challenge (verified-review-cycle 3.5) ───────────────
//
// A reviewer does not re-derive what exists: a producer's claim the one verifier found to hold
// stands. A reviewer who holds such a claim is false files a challenge — the claim, by its
// producer and id, and the `path:line` places that show it does not hold; locators only, no
// argument. The same verifier reads them and answers again, and that answer stands: a refutation
// lets the dispute resting on the claim stand, a `holds` refuses it. Spread ONLY by a reviewer
// contract that reviews an adopter (today: the detailed design's reviewers) — never through
// `reviewerProtocolShape`, which would put it in every reviewer's tool schema.

export const CLAIM_CHALLENGES_MAX = 20;

export const claimChallengeSchema = z.object({
  activityType: z
    .string()
    .min(1)
    .max(64)
    .describe('The producer that states the claim — its activity type, as headed in your brief.'),
  claimId: z
    .string()
    .regex(CLAIM_ID_PATTERN)
    .describe("The claim's id on that producer's delivery (`k3`), as listed with its verdict."),
  locators: z
    .array(z.string().min(1).max(300))
    .min(1)
    .max(10)
    .describe(
      'The `path:line` places in the repository that show the claim does not hold — locators ' +
        'only, no argument. The verifier reads them and answers again; its answer stands.',
    ),
  toHold: z
    .string()
    .min(1)
    .max(400)
    .optional()
    .describe(
      'What the claim would have to say to hold — for the designer, never shown to the verifier.',
    ),
});
export type ClaimChallenge = z.infer<typeof claimChallengeSchema>;

const claimChallengesField = z
  .array(claimChallengeSchema)
  .max(CLAIM_CHALLENGES_MAX)
  .optional()
  .describe(
    'Only for a claim the verifier found to hold that you hold is false: one entry per claim, ' +
      'with the places that show it. A dispute of an obligation whose answer rests on such a ' +
      'claim is refused without one. Leave it out otherwise.',
  );

// Spread by a reviewer contract that reviews a claim-stating doer, beside its protocol shape.
export const claimChallengesShape = { claimChallenges: claimChallengesField };

// ── A reviewer's closed rows (verified-review-cycle 5.5) ───────────────────
//
// From round 2 on, a reviewer whose last verdict sent findings back answers each of them on the
// revised work: one row per finding, by the id its brief lists it under (the finding's concern —
// `change-requests/core/review-protocol/concern-key.ts`), `closed` with the places that show the
// revised work now holds what its `toHold` asked, or `not_closed`. Spread ONLY by a reviewer whose
// doer has parts — the design, detailed design, plan and code reviews (the adapter's
// `closedRowsOf`) — never through `reviewerProtocolShape`, which the final review spreads too.
// Optional on the wire: round 1 owes none, and a payload stored before it still parses; the
// review protocol's rule says when it is owed.

export const CLOSED_ROW_STATUSES = ['closed', 'not_closed'] as const;
export const closedRowStatusSchema = z.enum(CLOSED_ROW_STATUSES);
export type ClosedRowStatus = z.infer<typeof closedRowStatusSchema>;

export const CLOSED_ROWS_MAX = 100;

export const closedRowSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(400)
    .describe('The finding, exactly as "Findings to answer" in your brief lists its id.'),
  status: closedRowStatusSchema.describe(
    'closed: the revised work now holds what the finding’s toHold asked. not_closed: it does ' +
      'not — keep the dispute and its blocking finding.',
  ),
  evidence: z
    .array(z.string().min(1).max(300))
    .max(10)
    .default([])
    .describe(
      'The places that show it: a part of the work (`claim:k3`, `P2.S1`, ' +
        '`detailed-design#summary`) or a `path:line` in the repository — locators only. ' +
        'Required on closed.',
    ),
  note: z
    .string()
    .min(1)
    .max(400)
    .optional()
    .describe('One line, only where the places alone do not say it.'),
});
export const reviewFindingDecisionSchema = closedRowSchema.extend({
  status: z.enum(['closed', 'not_closed', 'accepted_dispute']),
});
export type ClosedRow = z.infer<typeof reviewFindingDecisionSchema>;

const closedRowsField = z
  .array(closedRowSchema)
  .max(CLOSED_ROWS_MAX)
  .optional()
  .describe(
    'Only when your brief lists "Findings to answer": one row per finding listed there, by its ' +
      'id. A finding left out, an id not listed, or closed without evidence is refused. Leave ' +
      'it out otherwise.',
  );

// Spread by a reviewer contract whose doer has parts, beside its protocol shape.
export const closedRowsShape = { closedRows: closedRowsField };

export interface ReviewFindingProtocolFields {
  threadId?: string | undefined;
  activityType?: string | undefined;
  toHold?: string | undefined;
  confidence?: FindingConfidence | undefined;
  outOfScope?: boolean | undefined;
}

export interface ReviewerProtocolFields {
  closes?: ThreadClose[] | undefined;
  questions?: ReviewQuestion[] | undefined;
  coverage?: ReviewCoverage | undefined;
  readyCheck?: ReadyCheckItem[] | undefined;
}

export interface DoerProtocolFields {
  replies?: ThreadReply[] | undefined;
  weakestPoints?: { text: string; obligationIds?: string[] | undefined }[] | undefined;
  answers?: ReviewAnswer[] | undefined;
  decisions?: DoerDecision[] | undefined;
  assumptions?: { text: string; obligationIds?: string[] | undefined }[] | undefined;
  readyCheck?: ReadyCheckItem[] | undefined;
}

// ── The revise envelope (obligation-list-review-and-scoped-revision 3.2) ───
//
// After a review round fails, the next doer fixes what failed on top of its previous accepted
// delivery — it does not resubmit the whole payload. Its submit is an envelope: the base it edits
// (the record and digest Rogo told it, refused when stale), the edits by part — each contract's
// part vocabulary: a top-level field, a keyed entry (`component P2`, `decision D1`), a narrative
// sub-part (`narrative <heading slug>`), a plan phase or step, a file — and per edited part, the
// failed entries it fixes. Rogo merges the edits onto the base and judges, stores and renders the
// whole payload. A whole payload (no `edits`) is still accepted, unchanged.

const revisePartSchema = z
  .string()
  .min(1)
  .max(200)
  .describe(
    'The part, exactly as "Your previous work" lists it (`context`, `component P2`, ' +
      '`decision D1`, `narrative side-effects`, …).',
  );

export const reviseEditSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('replace'),
    part: revisePartSchema,
    value: z
      .unknown()
      .describe("The part's whole new value, in the shape the full payload schema gives it."),
  }),
  z.object({
    op: z.literal('insert'),
    part: revisePartSchema.describe('The new part (`component P4`, `narrative rollback`).'),
    value: z.unknown().describe("The new part's value, in the full payload schema's shape."),
    after: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe('The part it goes after; absent: at the end of its list.'),
  }),
  z.object({ op: z.literal('delete'), part: revisePartSchema }),
  z.object({
    op: z.literal('order'),
    part: z
      .string()
      .min(1)
      .max(200)
      .describe('The list reordered (`components`, `decisions`, `alternatives`, `narrative`).'),
    order: z
      .array(z.string().min(1).max(200))
      .min(1)
      .max(200)
      .describe('Every part of that list, in the new order.'),
  }),
]);
export type ReviseEdit = z.infer<typeof reviseEditSchema>;

export const reviseFixesRowSchema = z.object({
  part: revisePartSchema.describe('The edited part.'),
  entries: z
    .array(z.string().min(1).max(200))
    .min(1)
    .max(20)
    .describe('The failed entry ids this edit fixes, exactly as "Failed entry ids" lists them.'),
  reason: z
    .string()
    .min(1)
    .max(600)
    .describe('Why this part had to change to fix them — one or two sentences.'),
});
export type ReviseFixesRow = z.infer<typeof reviseFixesRowSchema>;

export const reviseBaseRefSchema = z
  .object({
    recordId: z.string().min(1).max(100),
    digest: z.string().min(1).max(100),
  })
  .describe('The base you edit, exactly as "Your previous work" names it. A stale one is refused.');
export type ReviseBaseRef = z.infer<typeof reviseBaseRefSchema>;

// What every revise envelope carries; a contract spreads it beside the protocol fields of its own
// full submit (answers, replies, `readyCheck`), which merge onto the base by obligation id.
export const reviseEnvelopeShape = {
  base: reviseBaseRefSchema,
  edits: z
    .array(reviseEditSchema)
    .max(200)
    .describe(
      'Your edits to the previous work, by part. Every edit you make in this run, each time you ' +
        'submit: a resubmission is merged onto the same base, never onto your last submit.',
    ),
  fixes: z
    .array(reviseFixesRowSchema)
    .max(100)
    .default([])
    .describe(
      'One row for EVERY part you change, in bounds or not: the failed entries it fixes and ' +
        'why. A change with no row naming a failed entry is refused. A part outside the failed ' +
        'entries’ bounds is marked changed and shown to your reviewer, who reviews it.',
    ),
};

// A stored doer payload's record of what its revise fixed — kept on the merged payload, so the
// submit gate's scope rule reads it (optional: every payload before it, and every non-revise,
// has none).
export const findingFixesRowSchema = reviseFixesRowSchema.extend({
  entries: z.array(z.string().min(1).max(400)).min(1).max(CLOSED_ROWS_MAX),
});

export const findingRevisionShape = {
  fixes: z.array(findingFixesRowSchema).max(100).default([]),
  responses: z
    .array(findingResponseSchema)
    .max(CLOSED_ROWS_MAX)
    .describe(
      'One answer per open reviewer finding: fixed with changed parts and proof, disputed with counterevidence, or blocked with the missing decision, dependency or access.',
    ),
};

export const treeFindingResponsesField = z
  .array(findingResponseSchema)
  .max(CLOSED_ROWS_MAX)
  .describe(
    'One answer per open reviewer finding: `fixed` with proof — what you changed and how it ' +
      'resolves the finding — `disputed` with counterevidence, or `blocked` with the missing ' +
      'decision, dependency or access. One fix may answer several findings. `parts` is optional: ' +
      'the files that carry the fix.',
  );

export const storedFindingRevisionShape = {
  responses: findingRevisionShape.responses.optional(),
  responseBase: reviseBaseRefSchema.optional(),
};

export const reviseFixesField = z
  .array(findingFixesRowSchema)
  .max(100)
  .optional()
  .describe('Only on a revise: the failed entries each edited part fixes, and why.');

export const findingHistoryRowSchema = z.object({
  id: z.string(),
  recordId: z.string(),
  findingId: z.string(),
  predecessor: z.string().optional(),
  reopens: z.string().optional(),
  obligationId: z.string().nullable(),
  reviewer: z.string(),
  producer: z.string(),
  anchor: z.string().optional(),
  files: z.array(z.string()).optional(),
  problem: z.string(),
  toHold: z.string(),
  status: z.enum([
    'open',
    'fixed',
    'blocked',
    'disputed',
    'closed',
    'accepted_dispute',
    'not_closed',
    'require_fix',
    'superseded',
  ]),
  owner: z.enum(['doer', 'reviewer', 'person']).nullable(),
  relevance: findingRelevanceSchema.optional(),
  response: findingResponseSchema.optional(),
  responseRecordId: z.string().optional(),
  decision: reviewFindingDecisionSchema.optional(),
  decisionRecordId: z.string().optional(),
  operator: z
    .object({
      decision: z.enum(['accept_dispute', 'require_fix']),
      reason: z.string(),
      deliveryRecordId: z.string(),
    })
    .optional(),
});
export type FindingHistoryRow = z.infer<typeof findingHistoryRowSchema>;
