// The change request agent interface's tool table (_plans/change-request-agent-interface.md, 1.4),
// built as the ops toolset's is (`run-insights/features/bot-tools/ops-tools.ts`): every read tool
// by name, its description, and its arguments parsed by its schema before it runs. The tools
// themselves are in `read-tools.ts`, each a thin call to a service.

import {
  CR_ACT_TOOL_INPUTS,
  CR_ANSWER_TOOL_INPUTS,
  CR_APPROVAL_TOOL_INPUTS,
  CR_ASSIST_WORKSPACE_TOOL_INPUTS,
  CR_CHECKS_TOOL_INPUTS,
  CR_DISPATCH_TOOL_INPUTS,
  CR_DRAFT_TOOL_INPUTS,
  CR_INTAKE_READ_TOOL_INPUTS,
  CR_INTAKE_TOOL_INPUTS,
  CR_NEXT_ACTION_TOOL_INPUTS,
  CR_READ_TOOL_INPUTS,
  CR_RECOVERY_TOOL_INPUTS,
  CR_SIGNAL_TOOL_INPUTS,
  CR_TICKET_TOOL_INPUTS,
  type CrActToolName,
  type CrAnswerToolName,
  type CrApprovalToolName,
  type CrAssistWorkspaceToolName,
  type CrChecksToolName,
  type CrDispatchToolName,
  type CrDraftToolName,
  type CrIntakeReadToolName,
  type CrIntakeToolName,
  type CrNextActionToolName,
  type CrReadToolName,
  type CrRecoveryToolName,
  type CrSignalToolName,
  type CrTicketToolName,
} from '@rogo/api-schemas';
import type { ZodObject } from 'zod';

import type {
  CatalogTool,
  ToolMeta,
  Toolset,
} from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import { registerActToolExecutors as registerPersonCardExecutors } from '../../../platform/features/agent-interface/act-tool.js';
import { catalogTool, rowOf } from '../../../platform/features/mcp/catalog-tool.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ToolCaller } from '../../../shared/core/domain/actor.js';
import { ACT_ALONE_TOOLS, UNBLOCK_TOOLS } from './act-alone-tools.js';
import { registerActToolExecutors } from './act-tools.js';
import { APPROVAL_TOOLS, WITHDRAW_CARD } from './approval-tools.js';
import { ASK_WORKSPACE_ACT_TOOLS, ASK_WORKSPACE_READ_TOOLS } from './assist-workspace-tools.js';
import { ANSWER_TOOLS, CR_CHECKS_TOOLS } from './chat-read-tools.js';
import { CONFLICT_TOOLS } from './conflict-tools.js';
import { DISPATCH_TOOLS, NEXT_TO_RUN_TOOLS } from './dispatch-tools.js';
import { DRAFT_TOOLS } from './draft-tools.js';
import { INTAKE_READ_TOOLS, INTAKE_TOOLS } from './intake-tools.js';
import { NEXT_ACTION_ACT_TOOLS, nextActions } from './next-action-tools.js';
import { PLAN_AMEND_TOOLS } from './plan-amend-tools.js';
import {
  conflictStatus,
  crAudit,
  crChanges,
  crDocuments,
  crEvents,
  crLogs,
  crTiming,
  crWhy,
  dispatchCheck,
  dispatchReport,
  explainCr,
  findCr,
  listCrs,
  listPermissions,
  redoPreviewTool,
  whatsWaiting,
} from './read-tools.js';
import { crRecord, crTrySubmit } from './record-tools.js';
import { RECOVERY_TOOLS } from './recovery-tools.js';
import { crRemote } from './remote-tool.js';
import { RUN_NOTE_TOOLS } from './run-note-tools.js';
import { SIGNAL_TOOLS } from './signal-tools.js';
import { SKIP_TOOLS } from './skip-tools.js';
import { TICKET_TOOLS } from './ticket-tools.js';
import { crTranscript } from './transcript-tool.js';

export type { OperationsSystem } from './read-tools.js';

export type CrToolName =
  | CrAnswerToolName
  | CrChecksToolName
  | CrAssistWorkspaceToolName
  | CrReadToolName
  | CrApprovalToolName
  | CrActToolName
  | CrSignalToolName
  | CrDraftToolName
  | CrDispatchToolName
  | CrIntakeToolName
  | CrIntakeReadToolName
  | CrRecoveryToolName
  | CrTicketToolName
  | CrNextActionToolName;

// One tool as the catalog and the HTTP MCP hold it (`run` parses its arguments).
export interface AgentTool extends CatalogTool {
  readonly name: CrToolName;
}

// Every read runs for any caller: the operations System over HTTP, a person through a model.
const TOOLS: Record<
  CrReadToolName | 'next_actions',
  {
    description: string;
    run: (caller: ToolCaller, args: never, viewer: Viewer) => Promise<unknown>;
  }
> = {
  whats_waiting: {
    description:
      'Every change request waiting for a person (state `yours`), each with its cause — the ticket, gate or conflict it waits on — a sentence, and the tool to call next. One customer’s, or every customer’s.',
    run: whatsWaiting,
  },
  cr_record: {
    description:
      'Read one whole step record, its delivered payload, revise base, carried answers, delivered documents and decoded last refusal. Large records are paged with offset.',
    run: crRecord,
  },
  cr_try_submit: {
    description:
      'Try a candidate payload or revise envelope against this record’s real submit checks. Reads current candidate-dependent facts; saves and executes nothing.',
    run: crTrySubmit,
  },
  list_crs: {
    description:
      'The change requests in flight, filtered by state (`yours | stuck | moving | queued | held | paused | done`), cause (`attention.kind`) and customer; `done` adds finished work over a period. Each with its cause, a sentence and its next action.',
    run: listCrs,
  },
  find_cr: {
    description:
      'The change requests a number names (`CR 4`), finished ones too: numbers are per repository, so one number can name several — `repository` (its name or id) narrows to one. Each with its id, which every other tool takes; when none matches, each repository’s newest number.',
    run: findCr,
  },
  explain_cr: {
    description:
      'One change request put together: where it is and why (its facts), what failed or parked it, what the workflow reports, the park triage’s suggestion, what a redo of the parked step would replace, its redo requests and its pull request. The failure carries `causeChain` and `evidence`; `cr_logs` has the lines around it.',
    run: explainCr,
  },
  cr_why: {
    description: [
      'Use for /cr why or questions about why a change request failed, stalled or was rejected. Read only. Returns the problem, attempt, checks and document index for investigation.',
      'For review failures use cr_documents to compare every round’s review with the producer’s output, including earlier approvals. Read the request through cr_record and compare the accepted design, plan, cr_changes and base code where available. Distinguish recurring gaps from new or out-of-scope demands.',
      'For failed checks use cr_checks to compare the failing test with the base. For a failed step follow the innermost cause and evidence, then cr_logs, cr_timing, cr_events and cr_transcript as needed. For a human wait identify who must decide what and since when.',
      'Answer in up to five short lines of plain language unless asked for detail. Lead with the underlying cause, give one concrete example, identify where the error lies and why fixes missed it, judge Rogo’s handling separately, then recommend one fix. Label inference and say what evidence is missing if inconclusive. Never retry or change anything as part of diagnosis.',
    ].join(' '),
    run: crWhy,
  },
  cr_changes: {
    description:
      'What a change request changed: every phase’s files merged, or one phase’s (`phaseId`); with `phaseId` and `path`, that file’s diff.',
    run: crChanges,
  },
  cr_documents: {
    description:
      'The documents its steps committed, by step key (`<stepId>/cycle-<n>`). With `path`, that one document’s content alone (no index), a page at a time: `truncated` and `nextOffset` say more follows, and `offset: <nextOffset>` reads on; `total` is its length.',
    run: crDocuments,
  },
  cr_events: {
    description:
      'Its events, oldest first, from `since`, each with its `id`; `types` keeps only those event types (filtered before `limit`). An event whose data is over 4 KB comes back as its size and a preview: read it with its `eventId` and `full: true`, a page of its serialized data at a time (`dataPage`: `text`, `offset`, `nextOffset`, `total`; `offset: <nextOffset>` reads on). With `turns: true`, the agent trace too — each model turn with the tools it called and whether each was refused. Reading the trace is audited.',
    run: crEvents,
  },
  cr_transcript: {
    description:
      'What an agent step’s own session did, read from the harness’s transcript — while the step is still running, which `cr_events` turns cannot show. Without `activityRecordId`, the running attempt, else the latest. Each entry: when, what the model said, the tools it called with their input, each result and whether it was an error; and when the session last wrote and how long it has been idle. Says why when the transcript cannot be read. Reading it is audited. A system step (verify, commit, close, merge: its agent is the System) has no session: it answers with `system` — its status, error and its own log lines at info so far, e.g. each check `local_verification` has started.',
    run: crTranscript,
  },
  cr_logs: {
    description:
      'The first read for why it failed or what it did: its log lines across the api and the worker, found by its id, its workflow id and its correlation ids, bounded in time and lines; says when the log store could not be read or the read was cut. Every line a run causes carries the change request’s id, and a failure line names its cause and carries `evidence` — the reply or output it was decided on; quote it rather than guess. Default: warn and error lines; on a parked change request the failed attempt’s lines at any level too, errors and its warnings kept first. `level: "info"` reads the run’s narrative (steps, agents, tool calls, gates, git, parks), `"debug"` every line, `"error"` errors alone; `narrative: true` merges its audit lines in by time. A result stops at a size budget; `next` says where to go on: pass it as `after` (same arguments) to read on in time order, with no line lost or repeated. `activityRecordId` reads one attempt’s own lines over its own window, in time order — e.g. a running system step’s checks.',
    run: crLogs,
  },
  cr_audit: {
    description:
      'The run audit of its final record: every check with its outcome, the findings and what the run cost — or that the audit is pending, or that there is no final record yet.',
    run: crAudit,
  },
  cr_timing: {
    description:
      'Where its wall clock and tokens went, per activity record — turns, rejected submits, cost — and the intake that made it; `text` is what `pnpm cr:timing` prints.',
    run: crTiming,
  },
  dispatch_report: {
    description:
      'The Dispatcher’s report for one customer: what runs next and why it is held, what is out of date with its suggestion, what overlaps, and what it did.',
    run: dispatchReport,
  },
  dispatch_check: {
    description:
      'Whether one change request is out of date against what landed on its base; `fresh` fetches its repository first. Also its own branch: its head here, on the remote, and a step’s commit still waiting to be pushed.',
    run: dispatchCheck,
  },
  cr_remote: {
    description:
      'Its branch on the remote, its pull request and its CI, in one read: the branch’s head here and on the remote (and a push still pending), the newest pull request for it — state, mergeable, review decision, draft — and the check runs on its head with their conclusions. Says when the remote or the host could not be read.',
    run: crRemote,
  },
  list_permissions: {
    description:
      'The permissions in force for one customer to run two overlapping change requests together.',
    run: listPermissions,
  },
  redo_preview: {
    description:
      'What a redo from one step (`activityType`, with `phaseId` for a phase’s own step) would replace, and its earlier redo requests. Previews only: nothing is redone. To drop one step of the plan, `skip_step` — not a redo.',
    run: redoPreviewTool,
  },
  conflict_status: {
    description:
      'Its open merge conflict with its target branch, every conflict in it with the proposal and the decision, and whether it is parked on it; null when there is none.',
    run: conflictStatus,
  },
  // _docs/features/next-actions.md: the one answer to "what can be done with this now".
  next_actions: {
    description:
      'What can be done with one thing that waits — a change request’s park (`type: park`, its change request id), a ticket, an ask, an intake, a Dispatcher finding — and what each choice keeps or drops, keep-first; the first is the one that keeps the work. Each offer carries the `subject` with its version to pass to `act`. Free; nothing is done.',
    run: nextActions,
  },
};

// Each tool's row in the toolset catalog (_plans/mvp-rework/11-rogo-toolsets.md, R3): `systems`
// for the tools keyed to the calling System (its own requests and signals), `card` for every act a
// person through a model may be offered. Exhaustive: a new tool does not compile without its row.
const READ: ToolMeta = { effect: 'read', card: false, callers: 'any' };
const ACT: ToolMeta = { effect: 'act', card: true, callers: 'any' };
// A tool with a `mode` (`readOrActTool`, _plans/dispatcher-keeps-work-moving.md 4.3): held as a
// read, so any caller reads freely and no card is shown for one; its act is never run here — it is
// filed as an approval request a person decides on its page.
const READ_OR_ACT: ToolMeta = { effect: 'read', card: false, callers: 'any' };
// A read that holds the call while it waits (`cr_wait`): a System and a person's own editor only —
// a conversation's model would hold its turn for the whole wait.
const WAIT_READ: ToolMeta = { effect: 'read', card: false, callers: 'any', editorOnly: true };

export const CR_TOOL_META: Record<CrToolName, ToolMeta> = {
  whats_waiting: READ,
  list_crs: READ,
  find_cr: READ,
  explain_cr: READ,
  cr_why: READ,
  cr_changes: READ,
  cr_documents: READ,
  cr_events: READ,
  cr_transcript: READ,
  cr_record: READ,
  cr_try_submit: READ,
  cr_logs: READ,
  cr_audit: READ,
  cr_timing: READ,
  dispatch_report: READ,
  dispatch_check: READ,
  cr_remote: READ,
  list_permissions: READ,
  redo_preview: READ,
  conflict_status: READ,
  next_actions: READ,
  // The chats' reads (model-step-tools 10.1, 10.2): the editor's answer blocks, the recorded checks.
  answer_cr_now: READ,
  answer_cr_reviews: READ,
  answer_cr_timing: READ,
  answer_cr_changes: READ,
  answer_cr_errors: READ,
  answer_env: READ,
  answer_waiting: READ,
  cr_checks: READ,
  cr_run_check: READ,
  cr_hotfix: ACT,
  act: ACT,
  intake_read: READ,
  intake_behind: READ,
  explain_intake: READ,
  intake_proposal: READ,
  intake_logs: READ,
  intake_transcript: READ,
  intake_list: READ,
  pending_approvals: READ,
  recent_signals: READ,
  cr_wait: WAIT_READ,
  withdraw_request: ACT,
  reconcile_cr: ACT,
  retry_step: ACT,
  resume_cr: ACT,
  start_ready_draft: ACT,
  unblock_cr: READ_OR_ACT,
  next_to_run: READ_OR_ACT,
  recover_cr: ACT,
  resolve_conflict: ACT,
  edit_draft: ACT,
  set_areas: ACT,
  delete_draft: ACT,
  start_cr: ACT,
  release_preview_lease: ACT,
  allow_together: ACT,
  revoke_permission: ACT,
  dismiss: ACT,
  intake_create: ACT,
  intake_answer: ACT,
  intake_comment: ACT,
  intake_message: ACT,
  intake_skip: ACT,
  intake_approve: ACT,
  intake_continue_as_epic: ACT,
  intake_close: ACT,
  intake_cancel: ACT,
  intake_resume: ACT,
  intake_rerun: ACT,
  intake_decide_shape: ACT,
  intake_restart: ACT,
  draft_from_attachment: ACT,
  approve: ACT,
  reject: ACT,
  answer_ticket: ACT,
  answer_ask: ACT,
  redo_from_step: ACT,
  cancel_session: ACT,
  design_review_verdict: ACT,
  pause_cr: ACT,
  cancel_cr: ACT,
  restart_cr: ACT,
  note_to_run: ACT,
  skip_step: ACT,
  plan_amend: ACT,
};

// Every tool, its arguments parsed by its schema before it runs.
export function agentTools(): AgentTool[] {
  const inputs = new Map<string, ZodObject>(
    Object.entries({
      ...CR_READ_TOOL_INPUTS,
      ...CR_ASSIST_WORKSPACE_TOOL_INPUTS,
      ...CR_RECOVERY_TOOL_INPUTS,
      ...CR_APPROVAL_TOOL_INPUTS,
      ...CR_ACT_TOOL_INPUTS,
      ...CR_SIGNAL_TOOL_INPUTS,
      ...CR_DRAFT_TOOL_INPUTS,
      ...CR_DISPATCH_TOOL_INPUTS,
      ...CR_INTAKE_TOOL_INPUTS,
      ...CR_INTAKE_READ_TOOL_INPUTS,
      ...CR_TICKET_TOOL_INPUTS,
      ...CR_NEXT_ACTION_TOOL_INPUTS,
      ...CR_ANSWER_TOOL_INPUTS,
      ...CR_CHECKS_TOOL_INPUTS,
    }),
  );
  // The approval tools (2.6), the act tools (3.4) and the signal tool (5.8) beside the read tools.
  const all = {
    ...TOOLS,
    ...APPROVAL_TOOLS,
    ...ACT_TOOLS,
    ...READ_OR_ACT_TOOLS,
    ...SIGNAL_TOOLS,
    ...INTAKE_READ_TOOLS,
    ...ASK_WORKSPACE_READ_TOOLS,
    ...ANSWER_TOOLS,
    ...CR_CHECKS_TOOLS,
  };
  return Object.entries(all).map(([key, tool]) => {
    const name = key as CrToolName;
    const schema = inputs.get(name);
    if (schema === undefined) throw new Error(`no input schema for ${name}`);
    return { ...catalogTool(name, rowOf(CR_TOOL_META, name, 'meta row'), tool, schema), name };
  });
}

// The `rogo-cr` toolset for the catalog, with the domain-error mapping its MCP route serves with.
export function crToolset(errorOf: Toolset['errorOf']): Toolset {
  return { id: 'rogo-cr', tools: agentTools(), errorOf };
}

// The act tools (3.4; Phase 4 adds its gated tools here): each acts alone when the policy allows,
// else files an approval request.
const ACT_TOOLS = {
  ...ACT_ALONE_TOOLS,
  ...CONFLICT_TOOLS,
  ...DRAFT_TOOLS,
  ...DISPATCH_TOOLS,
  ...INTAKE_TOOLS,
  ...TICKET_TOOLS,
  ...RUN_NOTE_TOOLS,
  ...SKIP_TOOLS,
  ...PLAN_AMEND_TOOLS,
  ...RECOVERY_TOOLS,
  ...NEXT_ACTION_ACT_TOOLS,
  ...ASK_WORKSPACE_ACT_TOOLS,
};

// The tools with a `mode` (4.1, 4.2): a read runs at once, an act is filed for approval.
const READ_OR_ACT_TOOLS = { ...UNBLOCK_TOOLS, ...NEXT_TO_RUN_TOOLS };

// Registers every act tool's approval executor — from the composition root and the integration
// harness, never at import.
export function registerActExecutors(): void {
  registerActToolExecutors([
    ...Object.values(ACT_TOOLS),
    ...Object.values(READ_OR_ACT_TOOLS).map((tool) => tool.act),
  ]);
  registerPersonCardExecutors([WITHDRAW_CARD]);
}
