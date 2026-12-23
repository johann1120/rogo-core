import { findingHistoryRowSchema } from '../review-protocol.js';
// The change request agent interface's read tools (_plans/change-request-agent-interface.md, 1.1
// and 1.4): Rogo's MCP server for the operator's bot at
// `/api/change-requests/agent-interface/mcp`, which only the operations System calls. Nothing
// here changes state. Every result is written for a model: a `says` sentence plus ids, and every
// change request in it names its next action (`crSummarySchema`, `crFactsSchema`).

import { z } from 'zod';

import { inFlightStateSchema } from '../../dispatch/in-flight/state.js';
import { dispatchPermissionSchema } from '../../dispatch/permission.js';
import { dispatchReportSchema, inputsCheckSchema } from '../../dispatch/report.js';
import { runAuditResponseSchema } from '../../run-insights/run-audit/run-audit.js';
import { baseConflictViewSchema } from '../base-conflict.js';
import {
  crStatusSchema,
  redoPreviewSchema,
  redoPreviewViewSchema,
  redoRequestViewSchema,
  workflowEventOnWireSchema,
} from '../change-request.js';
import { changedFileWireSchema } from '../changes.js';
import { crViewMergeOrderSchema } from '../cr-view.js';
import { parkSuggestionSchema } from '../decide/park-suggestion.js';

import { crCauseKindSchema, crFactsSchema, crSummarySchema } from './cr-facts.js';

const changeRequestId = z.uuid();
const customerId = z.uuid();
const activityType = z.string().trim().min(1).max(100);
// One file in the repository, relative to its root.
const repoPath = z.string().trim().min(1).max(500);

// ── Inputs ──────────────────────────────────────────────────────────────────

// Every change request whose state is `yours`, each with its cause and its next action.
export const whatsWaitingInputSchema = z.object({
  // One customer's; omitted: every customer's.
  customerId: customerId.optional(),
});

// The in-flight read, filtered. Every filter is optional; together they narrow.
export const listCrsInputSchema = z.object({
  customerId: customerId.optional(),
  state: z.array(inFlightStateSchema).min(1).max(7).optional(),
  cause: z.array(crCauseKindSchema).min(1).max(14).optional(),
  // Finished work too, over this period; omitted: open work only.
  done: z.enum(['today', '7d', '30d']).optional(),
  limit: z.number().int().min(1).max(200).default(50),
});

// The change requests a number names (`CR 4`): numbers are per repository, so one number can name
// several. `repository` (a name or an id) narrows to one; finished work is found too. Every other
// tool takes the id this answers with (_plans/mvp-rework/14-skills-for-my-sessions.md, 3.2).
export const findCrInputSchema = z.object({
  number: z.number().int().min(1),
  repository: z.string().trim().min(1).max(200).optional(),
});

// One change request put together: its facts, what the workflow says, the park suggestion, the
// redo preview of a parked step and the PR.
export const explainCrInputSchema = z.object({ changeRequestId });

// `part` (model-step-tools 5.1): one part of the change request's record, read by its owner;
// absent, the whole record of `activityRecordId`, as before. `id` names the part's item — a record
// id, a design or plan part (`P1.S2`), an assessment file, a phase, a document's path.
export const CR_RECORD_PARTS = [
  'record',
  'delivery',
  'verdict',
  'design',
  'detailed_design',
  'plan',
  'intake',
  'assessment',
  'round_diff',
  'verification',
  'documents',
] as const;
export const crRecordInputSchema = z.object({
  changeRequestId,
  activityRecordId: z.uuid().optional(),
  part: z.enum(CR_RECORD_PARTS).optional(),
  id: z.string().min(1).max(200).optional(),
  offset: z.number().int().min(0).default(0),
});
export const crTrySubmitInputSchema = z.object({
  changeRequestId,
  activityRecordId: z.uuid(),
  candidate: z.record(z.string(), z.unknown()),
});

// What it changed: every phase's files, or one phase's; with `path`, that one file's diff.
export const crChangesInputSchema = z.object({
  changeRequestId,
  phaseId: z.uuid().optional(),
  path: repoPath.optional(),
  // With `path`: where the diff's page starts — the `next` an earlier page returned
  // (model-step-tools 1.2). Absent: its first page.
  page: z
    .string()
    .max(19)
    .refine(
      (cursor) =>
        cursor.split('.').length <= 2 && cursor.split('.').every((part) => /^\d{1,9}$/u.test(part)),
      {
        message: 'a page cursor is the `next` an earlier page returned',
      },
    )
    .optional(),
});

// The documents its steps wrote. `stepKey` (`<stepId>/cycle-<n>`) narrows to one step's round;
// `path` returns that one document's content.
export const crDocumentsInputSchema = z.object({
  changeRequestId,
  activityRecordId: z.uuid().optional(),
  stepKey: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[^/]+\/cycle-\d+$/, 'stepKey is <stepId>/cycle-<n>')
    .optional(),
  path: repoPath.optional(),
  // With `path`: where the page starts, in characters into the file (the last read's
  // `nextOffset`). A file is read a page at a time (_plans/cr-assist-tool-limits.md, 2.1).
  offset: z.number().int().nonnegative().optional(),
});

// Its events, oldest first; with `turns`, the agent trace (model turns and tool calls) too. Each
// event's `data` is capped (`CR_EVENT_DATA_MAX_BYTES`); one event read by `eventId` with `full`
// comes back whole (_plans/failure-logging-and-diagnosis.md, 6.5).
export const crEventsInputSchema = z.object({
  changeRequestId,
  // ISO time; only events after it.
  since: z.iso.datetime({ offset: true }).optional(),
  limit: z.number().int().min(1).max(500).default(100),
  turns: z.boolean().default(false),
  // Only events of these types (`cr.workflow.failed`, …), filtered before the page is cut.
  types: z.array(z.string().trim().min(1).max(100)).min(1).max(50).optional(),
  // One event, by the id `cr_events` returned for it; `since`, `limit` and `types` then do not
  // apply.
  eventId: z.string().trim().min(1).max(100).optional(),
  // With `eventId`: its `data` uncapped, a page at a time when it is large. Refused without one.
  full: z.boolean().optional(),
  // With `eventId` and `full`: where the page of its serialized `data` starts, in characters (the
  // last read's `dataPage.nextOffset`) (_plans/cr-assist-tool-limits.md, 2.2). Refused otherwise.
  offset: z.number().int().nonnegative().optional(),
});

// An event's `data` larger than this, serialized, is replaced by
// `{ truncated: <its bytes>, preview: <its first characters> }` in `cr_events`.
export const CR_EVENT_DATA_MAX_BYTES = 4096;

// What an agent step's own session did, read from the harness's transcript — while the step is
// still running, which `cr_events` turns cannot (they are written when the run ends)
// (_plans/cr-live-session-transcript-tool.md). Without `activityRecordId`: the change request's
// running attempt, else its latest agent attempt. The newest `limit` turns are returned.
export const crTranscriptInputSchema = z.object({
  changeRequestId,
  activityRecordId: z.uuid().optional(),
  limit: z.number().int().min(1).max(200).default(40),
});

// Its warn and error lines across services, by its correlation ids, through the bounded
// diagnostics read. Without `sinceMinutes` the window reaches back to its earliest attempt's start,
// or an hour, whichever is longer — or, when it is parked, is the attempt the park is about, from
// its start to the park a minute either side, with that attempt's own lines at any level; it is
// capped at 24 hours and at the log store's retention.
//
// `level` and `narrative` (_plans/run-logging/run-logging-and-error-handling.md, 1.3) widen the
// read to the run's story: `level` is the lowest level read (`info` the narrative, `debug` every
// line, `error` errors alone), `narrative: true` merges its audit lines (kind "audit") in by time.
// The defaults — warn, no audit lines — are the read as it was.
export const CR_LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type CrLogLevel = (typeof CR_LOG_LEVELS)[number];
export const crLogsInputSchema = z.object({
  changeRequestId,
  sinceMinutes: z.number().int().min(1).max(1440).optional(),
  limit: z.number().int().min(1).max(500).default(200),
  level: z.enum(CR_LOG_LEVELS).default('warn'),
  narrative: z.boolean().default(false),
  // Page on, in time order, from a read's `next` (_plans/cr-assist-tool-limits.md, 2.3):
  // `"<timestamp ns>:<lines to skip at it>"`.
  after: z
    .string()
    .regex(/^\d{1,25}:\d{1,9}$/, 'after is the `next` a cr_logs read returned')
    .optional(),
  // Page through this attempt's own lines (its record id, its correlation id), over its own time
  // window, in time order (2.3).
  activityRecordId: z.uuid().optional(),
});

// The run audit of its final record.
export const crAuditInputSchema = z.object({ changeRequestId });

// Where its wall clock and its tokens went, per activity record.
export const crTimingInputSchema = z.object({ changeRequestId });

// The Dispatcher's report for one customer: what is next, out of date, overlapping, and its
// suggestions.
export const dispatchReportInputSchema = z.object({ customerId });

// Why one change request is not starting: its out-of-date finding. `fresh` fetches its repository
// first.
export const dispatchCheckInputSchema = z.object({
  changeRequestId,
  fresh: z.boolean().default(false),
});

// Its remote branch, pull request and CI (_plans/cr-assist-tool-limits.md, 5.4): the branch's head
// in Rogo's clone and on the remote, a push still pending, the newest pull request and the check
// runs on its head.
export const crRemoteInputSchema = z.object({ changeRequestId });

// The allow-together permissions in force for one customer.
export const listPermissionsInputSchema = z.object({ customerId });

// What a redo from a step would replace, and the change request's earlier redo requests.
export const redoPreviewInputSchema = z.object({
  changeRequestId,
  activityType,
  phaseId: z.string().trim().min(1).max(100).optional(),
});

// Its open merge conflict with the target branch, every conflict in it.
export const conflictStatusInputSchema = z.object({ changeRequestId });

// Every read tool, by name: what the route serves, and what its spec lists.
export const CR_READ_TOOL_INPUTS = {
  whats_waiting: whatsWaitingInputSchema,
  list_crs: listCrsInputSchema,
  find_cr: findCrInputSchema,
  explain_cr: explainCrInputSchema,
  cr_why: explainCrInputSchema,
  cr_record: crRecordInputSchema,
  cr_try_submit: crTrySubmitInputSchema,
  cr_changes: crChangesInputSchema,
  cr_documents: crDocumentsInputSchema,
  cr_events: crEventsInputSchema,
  cr_transcript: crTranscriptInputSchema,
  cr_logs: crLogsInputSchema,
  cr_audit: crAuditInputSchema,
  cr_timing: crTimingInputSchema,
  dispatch_report: dispatchReportInputSchema,
  dispatch_check: dispatchCheckInputSchema,
  cr_remote: crRemoteInputSchema,
  list_permissions: listPermissionsInputSchema,
  redo_preview: redoPreviewInputSchema,
  conflict_status: conflictStatusInputSchema,
} as const;

export type CrReadToolName = keyof typeof CR_READ_TOOL_INPUTS;
export type CrReadToolInput<T extends CrReadToolName> = z.infer<(typeof CR_READ_TOOL_INPUTS)[T]>;

// ── Results ─────────────────────────────────────────────────────────────────

// `says`: what the result means, in a sentence or two, for the model to pass on.
const says = z.string();

export const whatsWaitingResultSchema = z.object({
  says,
  changeRequests: z.array(crSummarySchema),
});
export type WhatsWaitingResult = z.infer<typeof whatsWaitingResultSchema>;

export const listCrsResultSchema = z.object({
  says,
  changeRequests: z.array(crSummarySchema),
  // How many matched before `limit`.
  total: z.number().int().nonnegative(),
  truncated: z.boolean(),
});
export type ListCrsResult = z.infer<typeof listCrsResultSchema>;

export const findCrMatchSchema = z.object({
  changeRequestId,
  displayNumber: z.string(),
  title: z.string(),
  repositoryId: z.uuid(),
  repositoryName: z.string(),
  customerId,
  status: crStatusSchema,
});
export type FindCrMatch = z.infer<typeof findCrMatchSchema>;

export const findCrResultSchema = z.object({
  says,
  // Newest first, at most 20; a repository name two customers hold lists both.
  matches: z.array(findCrMatchSchema),
  // Filled only when nothing matched: each repository's newest change request number, so the
  // reader sees which numbers exist.
  newest: z.array(z.object({ repositoryName: z.string(), crNumber: z.number().int().positive() })),
});
export type FindCrResult = z.infer<typeof findCrResultSchema>;

// Which kind of failure a step's or workflow's failure was, as the workflow read it from Temporal.
export const temporalFailureKindSchema = z.enum([
  'application',
  'timeout',
  'server',
  'cancelled',
  'terminated',
  'unknown',
]);
export type TemporalFailureKind = z.infer<typeof temporalFailureKindSchema>;

// One error of a failed record's cause chain, as `activity_records.error_detail` keeps it
// (_plans/cr-diagnosis-finds-the-cause.md 1.4, 2.3): the error's name, its message (bounded and
// secret-scrubbed), and its own code when it has one (a Prisma `P2010`, a Node `ECONNRESET`).
// `evidence`: the output the failure was decided on — a model's reply, a subprocess's output —
// as a bounded (4 KB), secret-scrubbed excerpt (_plans/run-logging/run-logging-and-error-handling.md
// 2.3); absent on an error decided on no output.
export const crCauseEntrySchema = z.object({
  name: z.string(),
  message: z.string(),
  code: z.string().optional(),
  evidence: z.string().optional(),
});
export type CrCauseEntry = z.infer<typeof crCauseEntrySchema>;

// How much of a failure's evidence a text answer (`explain_cr`'s `says`, `answer_cr_now`) prints;
// the JSON keeps it whole.
export const EVIDENCE_TEXT_MAX = 1024;

// The start of a failure's evidence for a text answer, and whether it was cut there.
export function evidenceExcerpt(
  evidence: string,
  max: number = EVIDENCE_TEXT_MAX,
): { text: string; cut: boolean } {
  const trimmed = evidence.trim();
  if (trimmed.length <= max) return { text: trimmed, cut: false };
  return { text: trimmed.slice(0, max).trimEnd(), cut: true };
}

// How the failed record's harness run ended, and whether the failure came after it
// (_plans/cr-diagnosis-finds-the-cause.md 2.2). Read from the record, its `agent_sessions` and
// its `agent_turns`.
export const crAttemptSchema = z.object({
  activityRecordId: z.string(),
  // The latest session's harness and model (the model that answered, else the one asked for).
  harness: z.string().nullable(),
  model: z.string().nullable(),
  // The harness's own stop reason for the latest session (`end_turn`, `max_turns`, …); null when
  // it reported none.
  stopReason: z.string().nullable(),
  // The turns the harness reported, summed over the record's sessions; null when none reported.
  turns: z.number().int().nonnegative().nullable(),
  // The turns captured in `agent_turns` for the record — 0 when none were recorded.
  turnsRecorded: z.number().int().nonnegative(),
  // Its submit calls and the ones refused, as `cr_timing` counts them.
  submits: z.number().int().nonnegative(),
  rejectedSubmits: z.number().int().nonnegative(),
  // What its sessions cost, in USD; null when none was priced.
  costUsd: z.number().nonnegative().nullable(),
  // The run returned on its own and the record failed on an error thrown after it (a save of
  // the session, a check after the run).
  failedAfterRun: z.boolean(),
});
export type CrAttempt = z.infer<typeof crAttemptSchema>;

export const explainCrResultSchema = z.object({
  findingHistory: z.array(findingHistoryRowSchema).optional(),
  reconciliation: z.array(z.string()).optional(),
  mergeOrders: z.array(crViewMergeOrderSchema).optional(),
  says,
  changeRequestId,
  displayNumber: z.string(),
  title: z.string(),
  status: z.string(),
  // Null when it is not in the in-flight read: failed, cancelled, or completed more than 30 days
  // ago. `says` then names its status, and there is nothing to call next.
  changeRequest: crSummarySchema.nullable(),
  facts: crFactsSchema.nullable(),
  // What failed or parked it, where and why; null while nothing did.
  problem: z
    .object({
      kind: z.enum(['blocked', 'failed']),
      reason: z.string().nullable(),
      activityType: z.string().nullable(),
      phaseId: z.string().nullable(),
      activityRecordId: z.string().nullable(),
      // A gate that ran out of cycles: an override may let it through.
      overridable: z.boolean(),
      at: z.string(),
      // What kind of failure `reason` is, from the failure the workflow recorded with it
      // (_plans/failure-logging-and-diagnosis.md, 6.4); null when it recorded none — a change
      // request that failed or parked before that was recorded, or a park that is no failed call.
      failureKind: temporalFailureKindSchema.nullable(),
      // The ApplicationFailure type, else the error's type (`TimeoutFailure`, `ServerFailure`, …).
      failureType: z.string().nullable(),
      // A timeout's type (`START_TO_CLOSE`, `HEARTBEAT`, …).
      timeoutType: z.string().nullable(),
      // The failed record's cause chain, outermost first, innermost (what actually failed) last;
      // null when none was recorded. Optional: an api from before it does not send it.
      causeChain: z.array(crCauseEntrySchema).nullable().optional(),
      // The innermost cause's evidence, whole (the innermost link of the chain that carries one;
      // run-logging-and-error-handling 2.11): what the failure was decided on, such as the judge's
      // reply. The chain's entries leave it out, so it is sent once. Null when none was kept.
      // Optional: an api from before it does not send it.
      evidence: z.string().nullable().optional(),
    })
    .nullable(),
  // How the failed record's run ended (2.2); null when the problem names no failed record with a
  // session. Optional: an api from before it does not send it.
  attempt: crAttemptSchema.nullable().optional(),
  // The workflow as the engine reports it; null for a draft, or when it could not be asked.
  workflow: z
    .object({
      workflowId: z.string(),
      // `workflow`: the numbers are live; `db`: it never started, has closed or cannot answer.
      source: z.literal('projection'),
      generation: z.number().int().nonnegative(),
      seq: z.number().int().nonnegative(),
      updatedAt: z.iso.datetime(),
      status: z.string(),
      currentActivityType: z.string().nullable(),
      paused: z.boolean().nullable(),
      // Why it is not live, or the error the workflow holds: a workflow task that cannot replay
      // is said here.
      problem: z.string().nullable(),
      // The activity the workflow waits on, as the engine describes it; null when none is
      // pending or the engine could not be asked. `lastFailure`: why its last attempt failed,
      // null on a first attempt (_plans/failure-logging-and-diagnosis.md, 6.4).
      pendingActivity: z
        .object({
          activityType: z.string(),
          attempt: z.number().int(),
          lastFailure: z
            .object({
              message: z.string(),
              type: z.string(),
              failureKind: temporalFailureKindSchema,
            })
            .nullable(),
        })
        .nullable(),
    })
    .nullable(),
  parkSuggestion: parkSuggestionSchema.nullable(),
  // What a redo of the parked or failed step would replace; null when it is not parked on a step,
  // or the redo could not be previewed.
  redo: redoPreviewSchema.nullable(),
  // Its redo requests, newest first.
  redoRequests: z.array(redoRequestViewSchema),
  prUrl: z.string().nullable(),
  // How fresh the read is (_plans/cr-assist-tool-limits.md, Phase 4): the projection every other
  // field comes from, beside the live workflow's own state (its `getState` query, under a
  // timeout). Compared on `(generation, seq)`: `behind` when the live one is further. `read`:
  // `read`, `unreadable` (the query timed out or failed), or `none` (a draft or a closed
  // workflow: nothing live to ask). Absent from a server before it.
  freshness: z
    .object({
      projected: z.object({ generation: z.number().int(), seq: z.number().int() }).nullable(),
      live: z.object({ generation: z.number().int(), seq: z.number().int() }).nullable(),
      behind: z.boolean(),
      projectedAt: z.string().nullable(),
      read: z.enum(['read', 'unreadable', 'none']),
    })
    .optional(),
});
export type ExplainCrResult = z.infer<typeof explainCrResultSchema>;

export const crChangesResultSchema = z.object({
  says,
  changeRequestId,
  phaseId: z.string().nullable(),
  from: z.string().nullable(),
  to: z.string().nullable(),
  files: z.array(changedFileWireSchema),
  // Set when `path` was asked: one page of that file's diff, cut at its hunks (model-step-tools
  // 1.2). `truncated`: the store cut the diff, or more pages follow; read on from `next`. `next` is
  // absent from a server before paging.
  diff: z
    .object({
      path: z.string(),
      diff: z.string(),
      truncated: z.boolean(),
      next: z.string().nullable().optional(),
    })
    .nullable(),
});
export type CrChangesResult = z.infer<typeof crChangesResultSchema>;

export const crDocumentsResultSchema = z.object({
  says,
  changeRequestId,
  documents: z.array(
    z.object({
      // `<stepId>/cycle-<n>`.
      stepKey: z.string(),
      activityType: z.string().nullable(),
      activityRecordId: z.string().nullable(),
      path: z.string(),
      // The run the step's record ran in (activity-data-model 5.1): the list is grouped by run.
      // Null for a record outside runs; absent from a server before run history.
      run: z.number().int().positive().nullable().optional(),
    }),
  ),
  // Set when `path` was asked: one page of that document's content, null when it is nowhere to be
  // read. `truncated` when more follows: read on from `nextOffset` (2.1). `offset`, `nextOffset`
  // and `total` (its length in characters) are absent when there is no content, and from a server
  // before paging.
  file: z
    .object({
      path: z.string(),
      content: z.string().nullable(),
      truncated: z.boolean(),
      offset: z.number().int().nonnegative().optional(),
      nextOffset: z.number().int().nonnegative().nullable().optional(),
      total: z.number().int().nonnegative().optional(),
    })
    .nullable(),
});
export type CrDocumentsResult = z.infer<typeof crDocumentsResultSchema>;

export const crTurnSchema = z.object({
  activityRecordId: z.string(),
  activityType: z.string().nullable(),
  turnIndex: z.number().int().nonnegative(),
  startedAt: z.string().nullable(),
  // The tools the turn called, and whether each call was refused.
  toolCalls: z.array(z.object({ name: z.string(), isError: z.boolean() })),
  // The turn's text, cut short.
  text: z.string().nullable(),
});
export type CrTurn = z.infer<typeof crTurnSchema>;

export const crEventsResultSchema = z.object({
  says,
  changeRequestId,
  // Each with its stable `id`. A `data` over `CR_EVENT_DATA_MAX_BYTES` is
  // `{ truncated: <bytes>, preview: <string> }`: read it whole with `eventId` and `full`.
  events: z.array(workflowEventOnWireSchema.extend({ id: z.string() })),
  // Null when `turns` was not asked.
  turns: z.array(crTurnSchema).nullable(),
  truncated: z.boolean(),
  // One event read with `full` whose serialized `data` is over a page (2.2): that page, the event's
  // `data` then its size and preview. Absent otherwise, and from a server before paging.
  dataPage: z
    .object({
      text: z.string(),
      offset: z.number().int().nonnegative(),
      nextOffset: z.number().int().nonnegative().nullable(),
      total: z.number().int().nonnegative(),
    })
    .optional(),
});
export type CrEventsResult = z.infer<typeof crEventsResultSchema>;

// One entry of a session's transcript: what the model said and called (`assistant`), or what was
// sent to it — a tool's result, or a message such as a completion check's follow-up (`user`).
export const crTranscriptEntrySchema = z.object({
  at: z.string().nullable(),
  role: z.enum(['assistant', 'user']),
  // Its text, cut short; null when it has none.
  text: z.string().nullable(),
  // The tools it called: name, the input in one short line.
  toolCalls: z.array(z.object({ name: z.string(), input: z.string() })),
  // The tool results it carries: whether each was an error, and its first characters.
  toolResults: z.array(z.object({ isError: z.boolean(), text: z.string() })),
});
export type CrTranscriptEntry = z.infer<typeof crTranscriptEntrySchema>;

// Why a transcript could not be read: no agent attempt; no session row naming its harness and
// session; a harness that keeps no transcript Rogo reads; the file not there (yet).
export const crTranscriptUnreadableSchema = z.enum([
  'no_attempt',
  'no_session',
  'harness_keeps_none',
  'not_found',
]);
export type CrTranscriptUnreadable = z.infer<typeof crTranscriptUnreadableSchema>;

export const crTranscriptResultSchema = z.object({
  says,
  changeRequestId,
  // The attempt read; null when there is none.
  activityRecordId: z.string().nullable(),
  activityType: z.string().nullable(),
  // Whether the attempt is still running.
  running: z.boolean(),
  harness: z.string().nullable(),
  sessionId: z.string().nullable(),
  // Null when the transcript was read; else why not.
  unreadable: crTranscriptUnreadableSchema.nullable(),
  startedAt: z.string().nullable(),
  // When the transcript's last entry was written, and how long ago that was at the read.
  lastAt: z.string().nullable(),
  idleMs: z.number().nonnegative().nullable(),
  // Every entry in the transcript, and the number of tool calls and of errored tool results.
  total: z.number().int().nonnegative(),
  toolCalls: z.number().int().nonnegative(),
  toolErrors: z.number().int().nonnegative(),
  // The newest `limit` entries, oldest first.
  entries: z.array(crTranscriptEntrySchema),
  // A system step (its agent row is `type: 'system'`: verify, commit, close, merge) has no
  // session: its own log lines at info so far, oldest first, and its outcome so far
  // (_plans/cr-assist-tool-limits.md, 3.2). Its transcript fields are then empty: `unreadable`
  // null, no harness, no entries. Null for an agent step; absent from a server before it.
  system: z
    .object({
      status: z.string(),
      completedAt: z.string().nullable(),
      errorMessage: z.string().nullable(),
      // Its own lines (`cr_logs { activityRecordId, level: "info" }`); empty when unread.
      logLines: z.array(z.string()),
      // Why its lines could not be read; null when they were.
      logsUnavailable: z.string().nullable(),
      // More lines follow: `cr_logs` with `activityRecordId` and this as `after`.
      next: z.string().nullable(),
    })
    .nullable()
    .optional(),
});
export type CrTranscriptResult = z.infer<typeof crTranscriptResultSchema>;

// One group of a change request's log lines: its service, level, message and error, how many
// lines, the first and last time, and one example. `errMessage` is the error's whole message —
// pino's carries its cause chain (`outer: inner: innermost`) — cut only past
// CR_LOG_GROUP_MAX_ERR_CHARS; `sample` is one raw line, cut past CR_LOG_GROUP_MAX_SAMPLE_CHARS.
export const CR_LOG_GROUP_MAX_ERR_CHARS = 4000;
export const CR_LOG_GROUP_MAX_SAMPLE_CHARS = 500;
export const crLogGroupSchema = z.object({
  service: z.string(),
  level: z.string(),
  message: z.string(),
  errType: z.string().nullable(),
  errMessage: z.string().nullable(),
  // The example's own fields, `key=value`, when its lines carry no error.
  detail: z.string().nullable(),
  count: z.number().int().positive(),
  first: z.string().nullable(),
  last: z.string().nullable(),
  sample: z.string(),
});
export type CrLogGroup = z.infer<typeof crLogGroupSchema>;

export const crLogsResultSchema = z.object({
  says,
  changeRequestId,
  // `unavailable`: no correlation ids, or the log store did not answer (`reason` says which);
  // `truncated`: more lines matched than `limit`; `ok`: every line in the window.
  status: z.enum(['ok', 'truncated', 'unavailable']),
  reason: z.string().nullable(),
  correlationIds: z.array(z.string()),
  // Correlation ids left out of the query, the oldest first.
  correlationIdsOmitted: z.number().int().nonnegative(),
  // The window read (ISO); null when unavailable.
  from: z.string().nullable(),
  to: z.string().nullable(),
  // The window asked for reached further back than allowed and was cut by this.
  windowCappedBy: z.enum(['max_window', 'retention']).nullable(),
  // Each line as the log store holds it (its JSON), oldest first; a long one cut, and said.
  lines: z.array(z.string()),
  shortenedLines: z.number().int().nonnegative(),
  // The lines read, grouped (`groupLogs`, log-groups.ts), newest group first
  // (_plans/cr-diagnosis-finds-the-cause.md, 3.3). Optional, as every field below: an api from
  // before them sends none, and a reader groups `lines` itself.
  groups: z.array(crLogGroupSchema).optional(),
  // SDK "Activity failed" lines left out of `groups`: our own line says the same attempt.
  groupsFolded: z.number().int().nonnegative().optional(),
  // The oldest groups past the cap, left out.
  groupsOmitted: z.number().int().nonnegative().optional(),
  // The window is this record's attempt — the one the park is about, from its start to the park,
  // a minute either side (3.1) — and its own lines are read at any level (3.2). Null when the
  // window is the default or `sinceMinutes`.
  attemptRecordId: z.string().nullable().optional(),
  // Where to read on from: pass it as `after` (2.3). Null when nothing is left. A read cut at the
  // size budget sets it too.
  next: z.string().nullable().optional(),
});
export type CrLogsResult = z.infer<typeof crLogsResultSchema>;

export const crAuditResultSchema = z.object({
  says,
  changeRequestId,
  audit: runAuditResponseSchema,
});
export type CrAuditResult = z.infer<typeof crAuditResultSchema>;

export const crTimingResultSchema = z.object({
  says,
  changeRequestId,
  totals: z.object({
    // First activity start to last activity end, gaps included.
    wallMs: z.number().nonnegative(),
    // The union of the activity intervals.
    criticalPathMs: z.number().nonnegative(),
    agentLoopMs: z.number().nonnegative(),
    tokensIn: z.number().int().nonnegative(),
    tokensOut: z.number().int().nonnegative(),
    // What it cost, over the activities that ran here; null when nothing was priced.
    costUsd: z.number().nullable(),
    // How much of costUsd is estimated (API-equivalent, list price) rather than charged (plan 5.5):
    // each session split by its own route. Null when costUsd is; absent from a server before it.
    costEstimatedUsd: z.number().nonnegative().nullable().optional(),
  }),
  // One per activity record, in start order.
  activities: z.array(
    z.object({
      activityType: z.string(),
      // The build's phase number; null for a step of the change request itself.
      phase: z.number().int().nullable(),
      cycle: z.number().int(),
      attempt: z.number().int(),
      status: z.string(),
      wallMs: z.number().nonnegative().nullable(),
      agentLoopMs: z.number().nonnegative().nullable(),
      turns: z.number().int().nonnegative(),
      // Submit calls, and how many were rejected on their payload.
      submits: z.number().int().nonnegative(),
      rejectedSubmits: z.number().int().nonnegative(),
      tokensIn: z.number().int().nonnegative(),
      tokensOut: z.number().int().nonnegative(),
      // What it cost (plan 5.5), each session split by its own route. costUsd: its sessions' total,
      // null when any is unpriced or it filed none. costEstimated: true when a known estimate
      // above 0 contributes (a lower bound's included), false when its sessions show none, null
      // when it filed no session. costEstimatedUsd: that known estimated part, null with no
      // session. All three absent from a server before them.
      costUsd: z.number().nonnegative().nullable().optional(),
      costEstimated: z.boolean().nullable().optional(),
      costEstimatedUsd: z.number().nonnegative().nullable().optional(),
      // Loaded from a cr:test seed, not run.
      seeded: z.boolean(),
    }),
  ),
  // The change request intake that made it; null for one made any other way.
  intake: z
    .object({
      intakeId: z.string(),
      number: z.number().int(),
      status: z.string(),
      sessions: z.number().int().nonnegative(),
      wallMs: z.number().nonnegative(),
      turns: z.number().int().nonnegative(),
      tokensIn: z.number().int().nonnegative(),
      tokensOut: z.number().int().nonnegative(),
      costUsd: z.number().nullable(),
    })
    .nullable(),
  // The whole of what `pnpm cr:timing` prints for it, intake section included.
  text: z.string(),
});
export type CrTimingResult = z.infer<typeof crTimingResultSchema>;

export const dispatchReportResultSchema = z.object({ says, report: dispatchReportSchema });
export type DispatchReportResult = z.infer<typeof dispatchReportResultSchema>;

// A change request's branch, here and on its remote (5.2): its head in Rogo's clone (`local`), on
// the remote (`remote`, null when the branch is not there), and the head a step committed but could
// not push (`pushPending`, `refs/rogo/push-pending/<branch>`). `remoteRead` says whether the
// remote answered; `remoteReason` why not.
export const crBranchSchema = z.object({
  name: z.string(),
  local: z.string().nullable(),
  remote: z.string().nullable(),
  pushPending: z.string().nullable(),
  remoteRead: z.enum(['read', 'unreadable']),
  remoteReason: z.string().nullable(),
});
export type CrBranch = z.infer<typeof crBranchSchema>;

// Also its branch (5.2): null when it has none yet; absent from a server before it.
export const dispatchCheckResultSchema = z.object({
  says,
  check: inputsCheckSchema,
  branch: crBranchSchema.nullable().optional(),
});
export type DispatchCheckResult = z.infer<typeof dispatchCheckResultSchema>;

// `cr_remote` (5.4): its branch (null when it has none), the host's newest pull request for it and
// the check runs on its head. `host` is `none` for a change request without a branch, `unreadable`
// when the host did not answer; a host without pull requests (a `file://` repository) reads as no
// pull request and no checks.
export const crRemoteResultSchema = z.object({
  says,
  changeRequestId,
  branch: crBranchSchema.nullable(),
  pullRequest: z
    .object({
      number: z.number().int(),
      url: z.string(),
      state: z.enum(['open', 'closed', 'merged']),
      mergeable: z.boolean().nullable(),
      reviewDecision: z.enum(['approved', 'changes_requested']).nullable(),
      draft: z.boolean(),
      headSha: z.string().nullable(),
    })
    .nullable(),
  checks: z.array(
    z.object({
      name: z.string(),
      status: z.string(),
      conclusion: z.string().nullable(),
      url: z.string().nullable(),
    }),
  ),
  host: z.enum(['read', 'unreadable', 'none']),
  hostReason: z.string().nullable(),
});
export type CrRemoteResult = z.infer<typeof crRemoteResultSchema>;

export const listPermissionsResultSchema = z.object({
  says,
  customerId,
  permissions: z.array(dispatchPermissionSchema),
});
export type ListPermissionsResult = z.infer<typeof listPermissionsResultSchema>;

export const redoPreviewResultSchema = z.object({
  says,
  changeRequestId,
  // With the run a redo would replace (`runId`).
  preview: redoPreviewViewSchema,
  // Its redo requests, newest first.
  requests: z.array(redoRequestViewSchema),
});
export type RedoPreviewResult = z.infer<typeof redoPreviewResultSchema>;

export const conflictStatusResultSchema = z.object({
  says,
  changeRequestId,
  // Null when it has no open merge conflict.
  conflict: baseConflictViewSchema.nullable(),
});
export type ConflictStatusResult = z.infer<typeof conflictStatusResultSchema>;

export const crRecordResultSchema = z.object({
  says,
  changeRequestId,
  // The record read, for a part that names one; null for a part of the change request itself.
  activityRecordId: z.uuid().nullable(),
  part: z.enum(CR_RECORD_PARTS).optional(),
  record: z.object({
    text: z.string(),
    offset: z.number().int().nonnegative(),
    nextOffset: z.number().int().nonnegative().nullable(),
    total: z.number().int().nonnegative(),
  }),
});
export type CrRecordResult = z.infer<typeof crRecordResultSchema>;
export const crTrySubmitResultSchema = z.object({
  says,
  changeRequestId,
  activityRecordId: z.uuid(),
  verdict: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('accepted'), payload: z.unknown() }),
    z.object({
      kind: z.literal('gate'),
      refusal: z.looseObject({ reason: z.string(), codes: z.array(z.string()) }),
    }),
    z.looseObject({ kind: z.literal('schema'), issues: z.array(z.unknown()) }),
    z.object({ kind: z.literal('merge_refused'), code: z.string(), reason: z.string() }),
  ]),
});
export type CrTrySubmitResult = z.infer<typeof crTrySubmitResultSchema>;

export const crWhyResultSchema = explainCrResultSchema
  .pick({
    changeRequestId: true,
    displayNumber: true,
    title: true,
    status: true,
    problem: true,
    attempt: true,
    freshness: true,
  })
  .extend({
    cause: crFactsSchema.shape.cause,
    since: crFactsSchema.shape.since.nullable(),
    says,
    checks: z.string(),
    documents: crDocumentsResultSchema.shape.documents,
  });
export type CrWhyResult = z.infer<typeof crWhyResultSchema>;

// Every read tool's result, by name.
export const CR_READ_TOOL_RESULTS = {
  whats_waiting: whatsWaitingResultSchema,
  list_crs: listCrsResultSchema,
  find_cr: findCrResultSchema,
  explain_cr: explainCrResultSchema,
  cr_why: crWhyResultSchema,
  cr_record: crRecordResultSchema,
  cr_try_submit: crTrySubmitResultSchema,
  cr_changes: crChangesResultSchema,
  cr_documents: crDocumentsResultSchema,
  cr_events: crEventsResultSchema,
  cr_transcript: crTranscriptResultSchema,
  cr_logs: crLogsResultSchema,
  cr_audit: crAuditResultSchema,
  cr_timing: crTimingResultSchema,
  dispatch_report: dispatchReportResultSchema,
  dispatch_check: dispatchCheckResultSchema,
  cr_remote: crRemoteResultSchema,
  list_permissions: listPermissionsResultSchema,
  redo_preview: redoPreviewResultSchema,
  conflict_status: conflictStatusResultSchema,
} as const satisfies Record<CrReadToolName, z.ZodType>;

export type CrReadToolResult<T extends CrReadToolName> = z.infer<(typeof CR_READ_TOOL_RESULTS)[T]>;
