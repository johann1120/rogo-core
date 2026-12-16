// The change request agent interface's intake tools (_plans/change-request-agent-interface.md,
// 4.8): change request intake as `/api/cr-intake` does it, asked for by the operator's bot.
//
// The acts need a person's approval (`policy.ts`, `GATED_TOOL_NAMES`): the call is stored and
// answered `needs_approval` with the link, and runs only on an approve, on the intake as it was
// asked on (its status, its versions, the questions waiting). Each answers `actToolResultSchema`.
//   intake_create            start an intake on a work item (`POST /intakes`)
//   intake_answer            answer the waiting batch, or change one earlier answer
//   intake_comment           a comment on a part of the proposal
//   intake_message           a message to a hosted session
//   intake_skip              skip the waiting batch, with a word
//   intake_approve           approve the submitted version: it creates the change requests
//   intake_continue_as_epic  a `needs_epic` intake goes on as an Epic
//   intake_close             end a submitted intake that will not proceed
//   intake_cancel            cancel an open intake
//   intake_resume            open a parked hosted session again
//   intake_rerun             run the analyst again on an intake left with nothing running
//   intake_decide_shape      the person's shape: one change request or an Epic
//   intake_restart           cancel the intake and start a new one on its work item, in one act
//   draft_from_attachment    draft a request's text from an attached file (stores nothing)
//
// The reads beside them, which change nothing and need no approval:
//   intake_read        the intake's facts — what the acts are fingerprinted with
//   intake_behind      how far each pinned repository's default branch moved since
//   explain_intake     the intake put together, with a next action naming a tool
//   intake_proposal    one proposal version whole
//   intake_logs        its log lines (`cr_logs`' paging and grouping)
//   intake_transcript  the analyst's turns
//   intake_list        a work item's intakes
//   (_plans/intake-reruns-and-ask-about-intake.md, Phase 5)

import { z } from 'zod';

import { intakeAnswerSchema } from '../cr-intake/proposal.js';
import { intakeAnswerItemSchema } from '../cr-intake/routes.js';

import { actToolResultSchema } from './act-tools.js';
import { crLogGroupSchema } from './read-tools.js';

const customerId = z.uuid();
const intakeId = z.uuid();
// Why the agent acts: on the audit line, and on the approval page when a person decides.
const reason = z.string().trim().min(1).max(2000);

const onIntake = { customerId, intakeId };

// ── Inputs: the acts ────────────────────────────────────────────────────────

// `purpose: 'rework'` on an Epic with a plan reworks it; `reworkReason` (the route's `reason`) is
// then required.
export const intakeCreateInputSchema = z
  .object({
    customerId,
    workItemId: z.uuid(),
    purpose: z.enum(['shape', 'rework']).default('shape'),
    reworkReason: z.string().trim().min(1).max(4000).optional(),
    reason,
  })
  .refine((body) => body.purpose !== 'rework' || body.reworkReason !== undefined, {
    message: 'A rework says why: give its reworkReason.',
    path: ['reworkReason'],
  });

// Exactly one of: `answers`, the waiting batch's answers (`POST /intakes/:id/answers`); `change`,
// one earlier answer changed (`PUT /intakes/:id/answers/:questionId`).
export const intakeAnswerInputSchema = z
  .object({
    ...onIntake,
    answers: z.array(intakeAnswerItemSchema).min(1).max(5).optional(),
    change: z
      .object({ questionId: z.string().regex(/^Q\d+$/), answer: intakeAnswerSchema })
      .optional(),
    reason,
  })
  .refine((body) => (body.answers === undefined) !== (body.change === undefined), {
    message: 'Give exactly one of answers (the waiting batch) or change (one earlier answer)',
    path: ['answers'],
  });

export const intakeCommentInputSchema = z.object({
  ...onIntake,
  // 'C1.scope', 'decisions.D5', 'understood'.
  anchor: z.string().min(1).max(80),
  text: z.string().min(1).max(4000),
  reason,
});

export const intakeMessageInputSchema = z.object({
  ...onIntake,
  text: z.string().min(1).max(4000),
  reason,
});

export const intakeSkipInputSchema = z.object({
  ...onIntake,
  text: z.string().min(1).max(4000),
  reason,
});

export const intakeApproveInputSchema = z.object({
  ...onIntake,
  // The version the agent read (`intake_read`'s `submittedVersion`): approve refuses any other.
  version: z.number().int().positive(),
  // An edited title, by the change request's key ('C1').
  titles: z.record(z.string().regex(/^C\d+$/), z.string().min(1).max(200)).optional(),
  reason,
});

export const intakeOnlyInputSchema = z.object({ ...onIntake, reason });

// The person's shape (_plans/intake-reruns-and-ask-about-intake.md, 3.4): `one` change request or
// an `epic`. It records the decision and runs the analyst again; "Go on as an Epic" stays
// `intake_continue_as_epic`.
export const intakeDecideShapeInputSchema = z.object({
  ...onIntake,
  shape: z.enum(['one', 'epic']),
  reason,
});

// Cancel the intake and start a new one on the same work item (its carried decisions and the
// owner's shape kept), with an optional first message to the new analyst.
export const intakeRestartInputSchema = z.object({
  ...onIntake,
  message: z.string().trim().min(1).max(4000).optional(),
  reason,
});

// `workItemId`: the work item the draft is for — the approval's subject. The file must be an
// attachment of the customer's. `draft: false` answers the planned note without a model call.
export const draftFromAttachmentInputSchema = z.object({
  customerId,
  workItemId: z.uuid(),
  attachmentId: z.uuid(),
  draft: z.boolean(),
  reason,
});

export const CR_INTAKE_TOOL_INPUTS = {
  intake_create: intakeCreateInputSchema,
  intake_answer: intakeAnswerInputSchema,
  intake_comment: intakeCommentInputSchema,
  intake_message: intakeMessageInputSchema,
  intake_skip: intakeSkipInputSchema,
  intake_approve: intakeApproveInputSchema,
  intake_continue_as_epic: intakeOnlyInputSchema,
  intake_close: intakeOnlyInputSchema,
  intake_cancel: intakeOnlyInputSchema,
  intake_resume: intakeOnlyInputSchema,
  intake_rerun: intakeOnlyInputSchema,
  intake_decide_shape: intakeDecideShapeInputSchema,
  intake_restart: intakeRestartInputSchema,
  draft_from_attachment: draftFromAttachmentInputSchema,
} as const;

export type CrIntakeToolName = keyof typeof CR_INTAKE_TOOL_INPUTS;
export type CrIntakeToolInput<T extends CrIntakeToolName> = z.infer<
  (typeof CR_INTAKE_TOOL_INPUTS)[T]
>;

export const CR_INTAKE_TOOL_RESULTS = Object.fromEntries(
  Object.keys(CR_INTAKE_TOOL_INPUTS).map((name) => [name, actToolResultSchema]),
) as Record<CrIntakeToolName, typeof actToolResultSchema>;

// ── Inputs: the reads ───────────────────────────────────────────────────────

export const intakeReadInputSchema = z.object(onIntake);
export const intakeBehindInputSchema = z.object(onIntake);
export const explainIntakeInputSchema = z.object(onIntake);
// `version` left out: the newest.
export const intakeProposalInputSchema = z.object({
  ...onIntake,
  version: z.number().int().positive().optional(),
});
// As `cr_logs` reads (`crLogsInputSchema`), by the intake: every line of its runs carries its id.
export const intakeLogsInputSchema = z.object({
  ...onIntake,
  sinceMinutes: z.number().int().min(1).max(1440).optional(),
  limit: z.number().int().min(1).max(500).default(200),
  level: z.enum(['debug', 'info', 'warn', 'error']).default('warn'),
  narrative: z.boolean().default(false),
  after: z
    .string()
    .regex(/^\d{1,25}:\d{1,9}$/, 'after is the `next` an intake_logs read returned')
    .optional(),
});
export const intakeTranscriptInputSchema = z.object({
  ...onIntake,
  limit: z.number().int().min(1).max(200).default(40),
});
export const intakeListInputSchema = z.object({ customerId, workItemId: z.uuid() });

export const CR_INTAKE_READ_TOOL_INPUTS = {
  intake_read: intakeReadInputSchema,
  intake_behind: intakeBehindInputSchema,
  explain_intake: explainIntakeInputSchema,
  intake_proposal: intakeProposalInputSchema,
  intake_logs: intakeLogsInputSchema,
  intake_transcript: intakeTranscriptInputSchema,
  intake_list: intakeListInputSchema,
} as const;

export type CrIntakeReadToolName = keyof typeof CR_INTAKE_READ_TOOL_INPUTS;

// ── Results: the reads ──────────────────────────────────────────────────────

export const intakeFactsSchema = z.object({
  id: z.uuid(),
  customerId: z.uuid(),
  workItemId: z.uuid(),
  // 'RQ-22'
  workItemRef: z.string(),
  number: z.number().int(),
  purpose: z.string(),
  status: z.string(),
  mode: z.string(),
  verdict: z.string().nullable(),
  // The version submitted last: what `intake_approve` takes.
  submittedVersion: z.number().int().nullable(),
  latestVersion: z.number().int().nullable(),
  // The question ids of the batch waiting for an answer; empty unless it is asking.
  waiting: z.array(z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type IntakeToolFacts = z.infer<typeof intakeFactsSchema>;

export const intakeReadResultSchema = z.object({
  says: z.string(),
  intake: intakeFactsSchema,
});
export type IntakeReadResult = z.infer<typeof intakeReadResultSchema>;

export const intakeBehindResultSchema = z.object({
  says: z.string(),
  repositories: z.array(z.object({ repositoryId: z.uuid(), commits: z.number().int() })),
});
export type IntakeBehindResult = z.infer<typeof intakeBehindResultSchema>;

// How the intake's run stands (Phase 2): live, its state, how the last one ended.
export const intakeRunFactsSchema = z.object({
  live: z.boolean(),
  state: z.enum(['queued', 'running', 'unresponsive', 'closed', 'unavailable']),
  lastOutcome: z.enum(['submitted', 'failed', 'none']),
  lastFailure: z.string().nullable(),
});

export const explainIntakeResultSchema = z.object({
  says: z.string(),
  intake: intakeFactsSchema,
  run: intakeRunFactsSchema,
  // The analyst's verdict and its reasons, from the newest submitted version; null before one.
  verdictReason: z.array(z.string()).nullable(),
  // How many change requests the submitted version proposes; null before one.
  proposedChangeRequests: z.number().int().nullable(),
  // The person's shape (Phase 3): `one`, `epic`, or null when they have not decided it.
  ownerShape: z.enum(['one', 'epic']).nullable(),
  // When the version approve takes was submitted; null before one.
  submittedAt: z.string().nullable(),
  // The owner's writes since that submission (every one when nothing was submitted), oldest first.
  writesSinceSubmission: z.array(z.string()),
  // The questions of the batch waiting, as asked.
  questionsWaiting: z.array(z.object({ id: z.string(), question: z.string() })),
  // Why it failed, when it did.
  failureReason: z.string().nullable(),
  // What to do next, naming a tool; null when nothing is to be done (it is working, or it is over).
  next: z.object({ tool: z.string(), why: z.string() }).nullable(),
});
export type ExplainIntakeResult = z.infer<typeof explainIntakeResultSchema>;

export const intakeProposalResultSchema = z.object({
  says: z.string(),
  intakeId: z.uuid(),
  // Null when the intake has no version (yet, or of that number).
  version: z
    .object({
      version: z.number().int(),
      submitted: z.boolean(),
      createdAt: z.string(),
      changed: z.array(z.string()),
      // The proposal whole: a draft may leave any part out.
      proposal: z.unknown(),
    })
    .nullable(),
});
export type IntakeProposalResult = z.infer<typeof intakeProposalResultSchema>;

export const intakeLogsResultSchema = z.object({
  says: z.string(),
  intakeId: z.uuid(),
  status: z.enum(['ok', 'truncated', 'unavailable']),
  reason: z.string().nullable(),
  from: z.string().nullable(),
  to: z.string().nullable(),
  windowCappedBy: z.enum(['max_window', 'retention']).nullable(),
  lines: z.array(z.string()),
  shortenedLines: z.number().int().nonnegative(),
  groups: z.array(crLogGroupSchema),
  groupsFolded: z.number().int().nonnegative(),
  groupsOmitted: z.number().int().nonnegative(),
  // Pass as `after` (same arguments) to read on; null when nothing is left.
  next: z.string().nullable(),
});
export type IntakeLogsResult = z.infer<typeof intakeLogsResultSchema>;

export const intakeTranscriptEntrySchema = z.object({
  at: z.string().nullable(),
  role: z.string(),
  text: z.string().nullable(),
  // Each tool the turn called, by name.
  tools: z.array(z.string()),
});

export const intakeTranscriptResultSchema = z.object({
  says: z.string(),
  intakeId: z.uuid(),
  mode: z.string(),
  // A run is working on it now.
  live: z.boolean(),
  // Where the entries come from: the turns its finished runs recorded, or a hosted intake's live
  // session transcript.
  source: z.enum(['recorded', 'session', 'none']),
  total: z.number().int().nonnegative(),
  // The newest `limit`, oldest first.
  entries: z.array(intakeTranscriptEntrySchema),
});
export type IntakeTranscriptResult = z.infer<typeof intakeTranscriptResultSchema>;

export const intakeListResultSchema = z.object({
  says: z.string(),
  workItemId: z.uuid(),
  // Newest first.
  intakes: z.array(intakeFactsSchema),
});
export type IntakeListResult = z.infer<typeof intakeListResultSchema>;

export const CR_INTAKE_READ_TOOL_RESULTS = {
  intake_read: intakeReadResultSchema,
  intake_behind: intakeBehindResultSchema,
  explain_intake: explainIntakeResultSchema,
  intake_proposal: intakeProposalResultSchema,
  intake_logs: intakeLogsResultSchema,
  intake_transcript: intakeTranscriptResultSchema,
  intake_list: intakeListResultSchema,
} as const;
