// The validation record's stored shape (in-session-doer-validation 5.6): what the server saw happen
// to a doer's answers inside its own session — the retired obligation judge's rounds, results and
// replies, the ready-for-review turns, dropped follow-ups, the document and repository checks, the
// claim verdicts. Written by the api (`structured-contract/validation-record.ts`, which keeps the
// functions over it), kept on the record's `run` part as `validationRecord`; read here by every
// reader — the api, the web's validation views and the run audit
// (plan-review-on-the-shared-doer-reviewer-base 2.7, inventory §7.5).
//
// - `validationRecordSchema`: the whole record, strictly — what the writer keeps and the api
//   parses back (`parseValidationRecord`).
// - `readValidationRecord(raw)`: the same record read for a reader that SHOWS it (the web, the run
//   audit): a version-1 record read entry by entry — what each entry is must read, the rest of it
//   reads or takes its empty value, an entry that cannot be read is left out. Never throws.
//
// Pure: zod and the wire schemas only.

import { z } from 'zod';

import { obligationLevelSchema } from '../governance/obligations.js';
import { claimVerdictSchema } from './claim-verdicts.js';

// What one round says of one answer.
//   supports | contradicts | unsupported — the judge's call;
//   not_checked — no call: the judge was unavailable, the bytes unreadable, a cap reached, the
//                 round interrupted (`reason` says which);
//   dropped     — the judge called `contradicts` / `unsupported` (`call`), and a follow-up bound
//                 kept the doer from being told — or the run's dispute allowance had been spent
//                 (`reason`: `dispute_allowance`); either way the reviewers are shown the call.
export const JUDGE_RESULTS = [
  'supports',
  'contradicts',
  'unsupported',
  'not_checked',
  'dropped',
] as const;
export type JudgeResult = (typeof JUDGE_RESULTS)[number];

// The retired obligation judge's calls (verified-review-cycle 11.4), as a record it wrote spells
// them: nothing writes a judge round any more, and a record kept with one still reads.
const JUDGE_CALLS = ['supports', 'contradicts', 'unsupported'] as const;

// Which bound dropped a follow-up: the host's own (the change request's, or the judge's reserved
// slots), or the runner's — it stopped asking once its bound was spent.
export const FOLLOW_UP_BOUNDS = ['host', 'runner'] as const;
export type FollowUpBoundKind = (typeof FOLLOW_UP_BOUNDS)[number];

const judgedEntrySchema = z.object({
  round: z.number().int().min(1),
  obligationId: z.string(),
  documentId: z.string(),
  level: obligationLevelSchema,
  locator: z.string(),
  // The answer's further citations (`locators`, developer-loop-speed-and-judge-convergence 3.3),
  // judged together with `locator`. Absent: it cites `locator` alone.
  locators: z.array(z.string()).optional(),
  workDigest: z.string(),
  // Absent: no bytes were read for it.
  excerptDigest: z.string().optional(),
  result: z.enum(JUDGE_RESULTS),
  // The judge's call — the result itself, or what a `dropped` round's call was.
  call: z.enum(JUDGE_CALLS).optional(),
  sentence: z.string().optional(),
  quote: z.string().optional(),
  // `<route>/<model>` and family of the model that judged.
  model: z.string().optional(),
  family: z.string().optional(),
  // A `not_checked` answer's reason; a `dropped` one's bound, or `dispute_allowance`.
  reason: z.string().optional(),
  // A `not_checked` answer's judge failure (run-logging 2.3): why, in one line — the run's stop
  // reason, the parse or schema issues, the error thrown — and what it was decided on, the judge's
  // reply, scrubbed and at most 4 KB (`failureEvidence`). Absent on a record from before them.
  detail: z.string().optional(),
  evidence: z.string().optional(),
  at: z.string(),
  // A revise's seed (3.3): the delivery whose run made this call — not this run. Absent: this
  // run's own.
  carriedFrom: z.string().optional(),
});
export type JudgedEntry = z.infer<typeof judgedEntrySchema>;

const judgeRoundSchema = z.object({
  round: z.number().int().min(1),
  startedAt: z.string(),
  // Absent: the round never finished (`closeUnfinishedRounds`).
  finishedAt: z.string().optional(),
  // Judge calls the round made — what the delivery reports (`judgeCallsMade`); there is no call cap.
  calls: z.number().int().min(0),
  // The answers the round asked about, by obligation and digest.
  asked: z.array(
    z.object({
      obligationId: z.string(),
      documentId: z.string(),
      level: obligationLevelSchema,
      locator: z.string(),
      locators: z.array(z.string()).optional(),
      workDigest: z.string(),
      excerptDigest: z.string().optional(),
    }),
  ),
  // What became of the round's `contradicts` / `unsupported` calls: told to the doer, or dropped
  // at a bound. Absent: the round found nothing to tell — or it finished with something to tell
  // that was never sent, because the worker restarted before the host recorded the send
  // (`recordSent`, `headless-host.ts`). Such a round finished, so `closeUnfinishedRounds` leaves
  // it alone: it is delivered as its call (`deliveredValidation`), the doer never having seen it.
  exchange: z.enum(['sent', 'dropped']).optional(),
});
export type JudgeRound = z.infer<typeof judgeRoundSchema>;

// The doer's answer to a call (`judgeReply` on its conformance item): which round's call it
// answers, on which answer.
const judgeReplyEntrySchema = z.object({
  obligationId: z.string(),
  round: z.number().int().min(1),
  workDigest: z.string(),
  reply: z.string(),
  at: z.string(),
  // A revise's seed (3.3): the reply to a carried call, from the delivery that made it.
  carriedFrom: z.string().optional(),
});

const issuedQuestionSchema = z.object({
  ref: z.string(),
  obligationId: z.string().optional(),
  level: obligationLevelSchema.optional(),
  subject: z.string().optional(),
});

const droppedFollowUpSchema = z.object({
  checkId: z.string(),
  bound: z.enum(FOLLOW_UP_BOUNDS),
  trigger: z.string(),
  at: z.string(),
});

// One run of a document's `allowlisted_script` check (in-session-doer-validation 3.2, 3.3): its
// outcome on the work revision it ran on (`workRevisionOf`, `document-script-check.ts`) — what
// the submit gate reads, and trusts only for that very revision. `revision` null: the work could
// not be stated (a file past the read caps), and the result binds no work. `outcome` is the
// command's own: passed (exit 0), failed (any other exit), not_checked (`reason`: the key is not
// allowlisted, no package.json, the install stopped the run, a timeout, execution unavailable).
export const DOCUMENT_CHECK_OUTCOMES = ['passed', 'failed', 'not_checked'] as const;
const documentCheckEntrySchema = z.object({
  documentId: z.string(),
  script: z.string(),
  revision: z.string().nullable(),
  outcome: z.enum(DOCUMENT_CHECK_OUTCOMES),
  reason: z.string().optional(),
  command: z.string().optional(),
  exitCode: z.number().int().optional(),
  // The command's output, its tail bounded (`CHECK_OUTPUT_MAX_CHARS`).
  output: z.string().optional(),
  at: z.string(),
});
export type DocumentCheckEntry = z.infer<typeof documentCheckEntrySchema>;

// One run of the repository's own checks at the end of a round (developer-loop-speed-and-judge-
// convergence 2.6), beside the judge's rounds: `judgeRound` is the judge round it came before (the
// next round's number when it ran). `skipped`: nothing ran — a run kept on this very tree answered
// (`check-fingerprint.ts`), and `seconds` is the lookup's. `outcome`: passed, failed, unavailable
// (it threw: too little time left, an install the environment broke), or nothing_to_run (no
// package.json).
export const REPO_CHECK_OUTCOMES = ['passed', 'failed', 'unavailable', 'nothing_to_run'] as const;
const repoCheckEntrySchema = z.object({
  judgeRound: z.number().int().min(1),
  at: z.string(),
  seconds: z.number().min(0),
  skipped: z.boolean(),
  outcome: z.enum(REPO_CHECK_OUTCOMES),
});
export type RepoCheckEntry = z.infer<typeof repoCheckEntrySchema>;

const completionUnavailableSchema = z.object({
  checkId: z.string(),
  reason: z.string(),
  trigger: z.string(),
  at: z.string(),
  disposition: z.literal('execution_unavailable'),
});
export type CompletionUnavailable = z.infer<typeof completionUnavailableSchema>;

// One verdict on one claim (verified-review-cycle 3.1, 3.4): the wire verdict
// (`claimVerdictSchema`), the claim-verification round that decided it (`round`, numbered per run
// like the judge's), and what became of it with the doer — `exchange`: the finding naming it was
// sent, or a follow-up bound dropped it; `askOffered`: that finding offered the person's ask on a
// refutation that stood after counter-evidence. `carriedFrom`: a revise carried it from its base
// (`seededValidationRecord`), where it was decided; it stands only while `needsVerifying` says its
// inputs are unchanged.
// `producer`: on a reviewer's record, the producer whose claim its challenge re-verified (3.5,
// `claim-challenges.ts`) — a reviewer may attest several, each with its own `k` ids. Absent on a
// doer's own claims.
const claimVerdictEntrySchema = claimVerdictSchema.extend({
  round: z.number().int().min(1),
  at: z.string(),
  exchange: z.enum(['sent', 'dropped']).optional(),
  askOffered: z.boolean().optional(),
  carriedFrom: z.string().optional(),
  producer: z.string().optional(),
});
export type ClaimVerdictEntry = z.infer<typeof claimVerdictEntrySchema>;

// One ready-for-review turn the run was SENT (Phase 4), with the questions it issued.
const readyCheckTurnSchema = z.object({
  issuedAt: z.string(),
  questions: z.array(issuedQuestionSchema),
});

const selfReviewSchema = z.object({
  acceptedDigest: z.string(),
  tree: z.string().nullable(),
  boundAt: z.string(),
  askedAt: z.string().optional(),
});
export type SelfReviewState = z.infer<typeof selfReviewSchema>;

export const validationRecordSchema = z.object({
  version: z.literal(1),
  activityRecordId: z.string().nullable(),
  judge: z.object({
    rounds: z.array(judgeRoundSchema).default([]),
    results: z.array(judgedEntrySchema).default([]),
    replies: z.array(judgeReplyEntrySchema).default([]),
  }),
  readyCheck: z.array(readyCheckTurnSchema).default([]),
  droppedFollowUps: z.array(droppedFollowUpSchema).default([]),
  // Every run of a document's allowlisted script, in order (Phase 3). Absent: none ran — and on
  // every record kept before Phase 3.
  documentChecks: z.array(documentCheckEntrySchema).optional(),
  // Every run of the repository's checks, in order (2.6). Absent: none ran — and on every record
  // kept before.
  repoChecks: z.array(repoCheckEntrySchema).optional(),
  completionUnavailable: z.array(completionUnavailableSchema).optional(),
  // Every verdict on a claim the doer's submissions stated, in order (verified-review-cycle 3.1):
  // the latest per claim id is its standing verdict. Absent: no claim was checked — and on every
  // record kept before.
  claimVerdicts: z.array(claimVerdictEntrySchema).optional(),
  selfReview: selfReviewSchema.optional(),
});
export type ValidationRecord = z.infer<typeof validationRecordSchema>;
export type IssuedQuestionEntry = z.infer<typeof issuedQuestionSchema>;
export type DroppedFollowUp = z.infer<typeof droppedFollowUpSchema>;
export type JudgeReplyEntry = z.infer<typeof judgeReplyEntrySchema>;
export type ReadyCheckTurn = z.infer<typeof readyCheckTurnSchema>;

export function joinReadyAnswers<A extends { readonly ref: string }>(
  turns: readonly { readonly questions: readonly { readonly ref: string }[] }[],
  answers: readonly A[],
): (A | null)[][] {
  const byRef = new Map(answers.map((answer) => [answer.ref, answer]));
  const lastTurnOf = new Map<string, number>();
  for (const [at, turn] of turns.entries()) {
    for (const question of turn.questions) lastTurnOf.set(question.ref, at);
  }
  return turns.map((turn, at) =>
    turn.questions.map((question) =>
      lastTurnOf.get(question.ref) === at ? (byRef.get(question.ref) ?? null) : null,
    ),
  );
}

// ── reading a stored record for showing ──────────────────────────────────────
//
// The readers that SHOW a record (the web's validation views, the run audit) read what they can of
// it, as they always did: an entry is kept when the fields that say what it is read — a judged
// result's round, obligation, level and result; a round's number; a reply's obligation, round and
// text; a question's ref; a dropped follow-up's check and bound — and every other field is read
// when it is of its kind and given its empty value ('' / 0 / none) when it is not. On a record
// the writer kept (`validationRecordSchema`) nothing falls back: every field reads as stored.

// A stored list read entry by entry through `item`, the entries that do not read left out; no
// list reads as none.
function lenientList<T extends z.ZodType>(item: T) {
  return orElse(z.array(z.unknown()), []).transform((entries): z.output<T>[] =>
    entries.flatMap((entry: unknown) => {
      const parsed = item.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    }),
  );
}

// A field read when it is of its kind, else `fallback` — zod's fallback value, not a promise's.
function orElse<T extends z.ZodType>(schema: T, fallback: z.output<T>) {
  return schema.catch(fallback);
}

// An optional field: absent, or left out when it is not of its kind.
function optionalOf<T extends z.ZodType>(schema: T) {
  // eslint-disable-next-line unicorn/no-useless-undefined -- the fallback value IS absent
  return orElse(schema.optional(), undefined);
}

const textOr = (fallback: string) => orElse(z.string(), fallback);
const optionalText = optionalOf(z.string());
const roundNumber = z.number().int();

// A document id: the stored one, else the obligation id's part before its `#`.
function withDocumentId<T extends { obligationId: string; documentId?: string | undefined }>(
  entry: T,
): T & { documentId: string } {
  return {
    ...entry,
    documentId: entry.documentId ?? entry.obligationId.split('#')[0] ?? entry.obligationId,
  };
}

const judgedEntryReadSchema = z
  .object({
    round: roundNumber,
    obligationId: z.string(),
    documentId: optionalText,
    level: obligationLevelSchema,
    locator: textOr(''),
    locators: optionalOf(z.array(z.string())),
    workDigest: textOr(''),
    excerptDigest: optionalText,
    result: z.enum(JUDGE_RESULTS),
    call: optionalOf(z.enum(JUDGE_CALLS)),
    sentence: optionalText,
    quote: optionalText,
    model: optionalText,
    family: optionalText,
    reason: optionalText,
    detail: optionalText,
    evidence: optionalText,
    at: textOr(''),
    carriedFrom: optionalText,
  })
  .transform(withDocumentId);

const askedReadSchema = z
  .object({
    obligationId: z.string(),
    documentId: optionalText,
    level: obligationLevelSchema,
    locator: textOr(''),
    locators: optionalOf(z.array(z.string())),
    workDigest: textOr(''),
    excerptDigest: optionalText,
  })
  .transform(withDocumentId);

const judgeRoundReadSchema = z.object({
  round: roundNumber,
  startedAt: textOr(''),
  finishedAt: optionalText,
  calls: orElse(z.number().int(), 0),
  asked: lenientList(askedReadSchema),
  exchange: optionalOf(z.enum(['sent', 'dropped'])),
});

const judgeReplyReadSchema = z.object({
  obligationId: z.string(),
  round: roundNumber,
  workDigest: textOr(''),
  reply: z.string(),
  at: textOr(''),
  carriedFrom: optionalText,
});

const issuedQuestionReadSchema = z.object({
  ref: z.string().min(1),
  obligationId: optionalText,
  level: optionalOf(obligationLevelSchema),
  subject: optionalText,
});

const readyCheckTurnReadSchema = z.object({
  issuedAt: textOr(''),
  questions: lenientList(issuedQuestionReadSchema),
});

const droppedFollowUpReadSchema = z.object({
  checkId: z.string(),
  bound: z.enum(FOLLOW_UP_BOUNDS),
  trigger: textOr(''),
  at: textOr(''),
});

const validationRecordReadSchema = z.object({
  version: z.literal(1),
  activityRecordId: orElse(z.string().nullable(), null),
  judge: orElse(
    z.object({
      rounds: lenientList(judgeRoundReadSchema),
      results: lenientList(judgedEntryReadSchema),
      replies: lenientList(judgeReplyReadSchema),
    }),
    { rounds: [], results: [], replies: [] },
  ),
  readyCheck: lenientList(readyCheckTurnReadSchema),
  droppedFollowUps: lenientList(droppedFollowUpReadSchema),
  documentChecks: lenientList(documentCheckEntrySchema).optional(),
  repoChecks: lenientList(repoCheckEntrySchema).optional(),
  completionUnavailable: lenientList(completionUnavailableSchema).optional(),
  claimVerdicts: lenientList(claimVerdictEntrySchema).optional(),
  selfReview: optionalOf(selfReviewSchema),
});

/** A stored validation record as a showing reader reads it (`readValidationRecord`). */
export type ValidationRecordRead = z.output<typeof validationRecordReadSchema>;
export type JudgedEntryRead = ValidationRecordRead['judge']['results'][number];

/**
 * A stored validation record read for showing: null unless it is a version-1 record; each list
 * entry by entry, as the header above says. Never throws.
 */
export function readValidationRecord(raw: unknown): ValidationRecordRead | null {
  const parsed = validationRecordReadSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}
