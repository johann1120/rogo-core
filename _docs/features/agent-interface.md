# Rogo — Agent Interface: change requests and work tracking

**Version**: 0.2
**Date**: October 19, 2026

---

## 1. What it is

A set of MCP tools and a stream of signals that let an agent see, explain and act on change
requests for the operator, across a change request's whole life: intake, drafts, dispatch,
steps, tickets, gates, merge conflicts, workflow recovery and the end.

- **Tools.** One MCP server, `rogo-cr`, at `POST /api/change-requests/agent-interface/mcp`. Read
  tools change nothing. A System's act either runs when the policy allows it or becomes an
  **approval request** a person decides at a link. An editor act runs as the person after the
  editor asks them; a conversation's act remains an approval card.
- **Signals.** Every condition that needs the operator, and every end of a change request,
  becomes one `cr.signal.*` event, delivered to the operator's bot through bot hooks.

The caller is Rogo's **operations System**, the Rogo-wide System with no customer, because the
operator watches every customer's change requests. Today that caller is rogo-bots' `release`
bot. A person reaches the tools from their own Claude Code or Codex session through a
separate, person-only route, `POST /api/agent-tools/mcp`, and the `rogo-mcp` bridge (§6.8).

A person also reaches tools **through a conversation**: a chat's hosted session mounts
the toolsets its purpose offers, each call guarded by the person's own permissions (§12). Over HTTP
the four MCPs stay System-only.

The System's policy is in code (`policy.ts`), never in a prompt. Approval routes are person-only;
a System cannot approve its own request. An editor caller is the person, and the shared act
mechanism records that person's request and immediate approval (§6.8).

Design and history: `_plans/change-request-agent-interface.md`.

§2–§9 cover the change request interface. Its work tracking counterpart, `rogo-work` (work items,
their chain, closing them and their `work.signal.*`), is §10; it shares the approvals (§6), the
action-audit context (§7), the signal outbox (§9.4) and bot-hook delivery (§9.6) with it. The
mechanisms both use live in `platform/`: the stateless MCP server
(`platform/features/mcp/stateless-server.ts`), the act mechanism
(`platform/features/agent-interface/act-tool.ts`) and the outbox
(`platform/core/agent-signals/`).

---

## 2. Connecting

| | |
|---|---|
| URL | `POST /api/change-requests/agent-interface/mcp` (local `http://localhost:14500/...`, develop `:34500`) |
| Transport | MCP streamable HTTP, stateless: one server and transport per POST, JSON responses, no session id. Built on `statelessServer` and `serve` (`platform/features/mcp/stateless-server.ts`), the helpers the bots' toolsets (`run-insights/features/bot-tools/mcp.routes.ts`) and the work tracking interface are served with too. |
| Server name | `rogo-cr` |
| Caller | The operations System only: an Auth0 machine token whose System row has `customerId: null`. A person reaches the tools through a conversation's model (§12, every act a card) or their own editor (§6.8, acts run as that person after the editor asks); never over this route. |

Who is refused, and with which code:

| Caller | Status | Code | Where |
|---|---|---|---|
| A customer's System | 403 | `OPERATIONS_ONLY` | `allowsSystems({ operations: true })` |
| A person | 403 | `SYSTEMS_ONLY` | `operationsSystemOf` (`platform/features/mcp/stateless-server.ts`), called by `mcp.routes.ts` |

These are the codes `/api/mcp/ops` returns.

**On a bypass stack** (local, develop: `AUTH_BYPASS=true`, never production) the header
`x-rogo-dev-system: rogo-ops-dev` turns the request into the seeded operations System's
(`authBypass.ts`; the row is `seedOperationsSystem` in `seed.ts`, client id `rogo-ops-dev`).
In production the operations System is registered on the Systems page with a real Auth0 machine
client, and the bot calls with that client's token.

**rogo-bots.** The `release` profile (`profiles/release/config.yaml`) has two MCP servers, one per
stack, both with the bypass header:

| Server | URL | On |
|---|---|---|
| `rogo-cr` | `http://host.docker.internal:14500/api/change-requests/agent-interface/mcp` (local) | `cli`, `api_server`, `telegram`, `webhook` |
| `rogo-cr-develop` | `http://host.docker.internal:34500/api/change-requests/agent-interface/mcp` (develop) | `cli`, `telegram`, and the develop signal route |

Each server lists the tools it offers (`tools.include`), so a tool that Rogo adds reaches the
bot only after it is reviewed in rogo-bots. The `acp` surface stays `[no_mcp]`.

### What a call returns

Every result is written for a model. It has a `says` sentence and ids, and every change request
in it names its next action (`nextAction`: a tool, alternatives, sometimes a link, and a
sentence).

A refused call is an MCP tool error (`isError: true`) whose text is
`{ "error": { code, status, message, details? } }`:

- arguments that fail their schema: `VALIDATION_FAILED`, 400, with one `{ field, message }` per
  problem;
- a domain refusal: the code and status the change-request routes would return
  (`features/errors.ts`, `toHttpError`);
- anything else: `INTERNAL`, 500. Its message stays in the log as `agent_interface.failed`.

The mapping is `refusalOf(toHttpError)` from the shared helper; each interface hands it its own
domain errors.

Inputs are Zod schemas in `packages/api-schemas/src/change-requests/agent-interface/`.

---

## 3. Facts: state, cause and next action

Every tool reads one change request the same way: `factsOf` in
`change-requests/core/agent-interface/facts.ts`. It adapts the in-flight view's typed outcome
(read through `PipelineView`, `InFlightService`) into:

- **state**: `yours | stuck | moving | queued | held | paused | done`;
- **cause**: the in-flight `attention.kind`, with the identity of what it waits on;
- **says**: one sentence;
- **nextAction**: the tool to call next.

What can be done with a subject that waits — a park, a ticket, an ask, an intake, a work item, a
Dispatcher finding, an agent approval — is the next-actions feature's answer alone
(`_docs/features/next-actions.md`): `nextAction` carries the subject's offers (`offers`,
keep-first), its tool and sentence are the primary offer's, and `next_actions` / `act` read and
send them. No tool here builds an action list of its own.

The read tools, the policy and the signal watch all use these facts, so they cannot disagree.

| Cause | Identity | Next tool (also) |
|---|---|---|
| `ticket_review` | ticket, activity type | `approve` (`reject`) |
| `ticket_task` | ticket, activity type | `answer_ticket` (`approve`, `reject`) |
| `ticket_session` | ticket, activity type | none: hand over the session link (`cancel_session`) |
| `ticket_editor` | ticket, activity type | none: hand over the editor link (`cancel_session`) |
| `ticket_ask` | ticket, activity type | `answer_ask`: the person's answer, on their card (or the CR page's form, its link) |
| `draft_ready` | the change request | `start_ready_draft` (`dispatch_check`) |
| `after_ended` | the ended work it comes after | `start_cr` (`delete_draft`) |
| `owner_hold` | the change request, when the product owner put its request on hold | none: the product owner resumes it on the site (`explain_cr`) |
| `gate_parked` | step, phase and its id, producer, gate label, cycle | `approve` overrides; `reject` redoes from the producer (`redo_preview`) |
| `step_failed` | step, phase, failed record, attempt | `retry_step` (`explain_cr`, `cr_logs`) |
| `session_capped` | step, phase, when it parked | `retry_step` (`explain_cr`, `cr_timing`) |
| `base_conflict` | step, phase, when it parked | `resolve_conflict` (`conflict_status`) |
| `quiet` | correlation id, activity type, when the quiet spell began (its last progress) | `explain_cr` (`cr_logs`, `cr_events`) |
| `not_picked_up` | step, phase, workflow run | `recover_cr` (`explain_cr`) |
| `cannot_replay` | step, phase, workflow run | `recover_cr` (`explain_cr`) |
| `paused_long` | step, phase, when it paused | `resume_cr` (a pause only; a park's own offers are `next_actions` / `act`) |
| `stepped_in` | the step-in, who stepped in, since when, its conversation (state `yours`) | none: the person who stepped in carries it on (`explain_cr`) |
| `stepped_in_long` | the step-in, who, for how long, its conversation (state `stuck`) | none: ask the person to carry it on, or redo or cancel it (`explain_cr`) |

`step_failed`'s `says` names the **innermost cause**: the last message of the failed record's
cause chain (`activity_records.error_detail`), unless the reason already says it — "CR-12 is
parked: a step failed … on attempt 2: <reason>. The cause: <message>." `factsOf` takes it as
`extra.innermostCause`.
Only `explain_cr` passes it (`extraOf`, `read-tools.ts`); `whats_waiting`, `list_crs` and the
signal watch do not read the chain, so their sentence stops at the reason. It is never part of the
key.

A cause's **key** is `<changeRequestId>:<kind>:<field>=<value>|…`, with the fields in name order
and `-` for null. Equal identities give equal keys. When any field moves (another ticket, the
next cycle, the next attempt, a new run, a new quiet spell), the key changes. Approvals use this
key as part of their fingerprint, and signals use it to deduplicate.

Two fields are not on the in-flight item: the workflow run of `not_picked_up` and
`cannot_replay`, and the phase id of `gate_parked`. `factsOf` stays pure and takes them as an
`extra`; `factsExtraOf` (`core/agent-interface/facts-extra.ts`) reads them, for those causes only:
the run from the workflow engine's `health`, the phase id from the active phase of the step's
number. Every caller that computes a key passes it: the signal watch (through the
`factsExtra` source `AgentSignals` is given), `whats_waiting`, `list_crs` and `explain_cr`. So one
cause has one key wherever it is read.

---

## 4. The tools

The tool table is `features/agent-interface/tools.ts` (`agentTools()`). Every act tool is built
with `actTool` (`act-tools.ts`), this interface's binding of the shared act mechanism
(`platform/features/agent-interface/act-tool.ts`: gather, policy, act alone or file the request,
the executor) to its tool names, its `policyOf` and an answer naming the `changeRequestId`. Every
shared act takes a `reason`, which goes into the approval request and the audit line.
`withdraw_request` uses the requester's own withdrawal path (§6.6).

### Read tools: change nothing, need no approval

| Tool | What it answers | Service |
|---|---|---|
| `whats_waiting` | Every change request in state `yours`, with its cause and next tool; one customer or all | `InFlightService` + `factsOf` |
| `list_crs` | Change requests in flight, filtered by state, cause and customer; `done` adds finished work over a period | `InFlightService` + `factsOf` |
| `find_cr` | The change requests a number names (`CR 4`), finished ones too, newest first, at most 20; `repository` (name or id) narrows; none → each repository's newest number. Matches outside the caller's customers are dropped (a person: the pinned customer, else `customersWith(sub, 'cr.view')`) | `CrTiming.listByNumber` / `newestPerRepository` + `OrgDirectory` |
| `explain_cr` | One change request put together: facts, what failed or parked it (with `problem.causeChain`), how the failed attempt's run ended (`attempt`), workflow status, the park triage's suggestion, the redo preview of the parked step, redo requests, PR; `freshness`: the projection's `(generation, seq)` beside the live workflow's `getState` (read under a 2 s timeout; `read`/`unreadable`/`none`), and `says` warns when the projection is behind, on another generation, or the live read failed | `CrSnapshotService`, `CrAttemptReader` + `attempt.ts`, `workflowStatus`, `freshnessOf`, `parkSuggestionOf`, `redoPreview`, `redoRequestsOf` |
| `cr_changes` | Files changed, merged or per phase; one file's diff | `changesOf`, `changeFileOf` (`features/changes.ts`) |
| `cr_documents` | Documents the steps committed, by step key; with `path`, that one document alone (no index), a page at a time (`offset`, `nextOffset`, `total`; nothing cut) | `stepFilesOf`, `fileOf` (`features/snapshot.ts`) |
| `cr_events` | Its events from `since`; with `turns: true`, the agent trace (reading it is audited) — written when a run ends, so a running attempt's turns are not there and the sentence points at `cr_transcript`. One event by `eventId` with `full: true`: its data whole, or over a page its size and preview with the page in `dataPage` (`offset` reads on) | `eventsOf`, `turnsOf` (`agent-trace/turns.ts`) |
| `cr_transcript` | A system step (its agent row `type: 'system'`: verify, commit, close, merge) answers `system` — its status, error and its own log lines at info so far (each `verification.command.started`). An agent step's own session read from the harness's transcript while it runs: each entry's time, text, tool calls with input, results with their error flag; when it last wrote; why it cannot be read (`no_attempt`, `no_session`, `harness_keeps_none`, `not_found`). Audited as the trace read is. `answer_cr_now` and `answer_cr_timing` print its `session` line and newest entries | `crTranscript` (`features/agent-interface/transcript-tool.ts`): the hosted session row's anchor — for a finished attempt whose row a later drive took over, the session its run recorded (`agent_sessions`) — then the harness runner's `readTranscript`. Claude Code, Codex (its rollout) and dsh (its session log) are read; Grok keeps none Rogo reads (`harness_keeps_none`) |
| `cr_logs` | Warn and error lines across api and worker, found by its id, its workflow id and its correlation ids; a parked change request's attempt adds its own lines at any level. `level` (`warn` by default; `info` the run's narrative, `debug` every line, `error`) and `narrative: true` (its audit lines merged in by time) read the run's story instead (`narrativeLines`, `_docs/observability-framework.md`, "Which tool finds what"). Every line read also comes back grouped (`groups`). Bounded — a result stops at a size budget — and says `unavailable` or `truncated`. `after` (a read's `next`, `"<ns>:<skip>"`) pages on in time order, no line lost or repeated; `activityRecordId` reads one attempt's own lines over its own window (`pageLines`) | `crDiagnostics` (`core/agent-interface/diagnostics.ts`) over the `CrLogSource` port |
| `cr_audit` | The run audit of its final record, or that it is pending or absent | `RunAuditService.auditOfChangeRequest` |
| `cr_timing` | Wall clock, tokens and cost per activity record, and its intake; each activity's cost split by each session's own route — `costEstimated` (a known estimate above 0 contributes) and `costEstimatedUsd` (API-equivalent, list price) beside `costUsd`; `text` is what `pnpm cr:timing` prints | `CrTiming` port (`core/timing/`), shared with the script |
| `dispatch_report` | The Dispatcher's report for one customer, with its suggestions | `DispatchService.report` |
| `dispatch_check` | Whether a change request is out of date against its base; `fresh` fetches first. Also its own `branch`: head here, on the remote, and a step's commit still waiting to be pushed | `DispatchService.check`, `crBranchOf` (`remote-tool.ts`) |
| `cr_remote` | Its branch here and on the remote (and a push pending), its newest pull request (state, mergeable, review decision, draft) and the check runs on its head; says when the remote or host could not be read | `crRemote` (`features/agent-interface/remote-tool.ts`): `GitService.remoteHead`, `IIntegratorResolver.pullRequestsFor` (GitHub on the App token; a `file://` repository answers none) |
| `list_permissions` | Allow-together permissions in force for a customer | `dispatch/features/permissions.ts` |
| `redo_preview` | What a redo from one step would replace, and earlier redo requests. Gives the `previewToken` that `redo_from_step` takes and the `runId` the redo would replace (the page's `expectedRunId`). Refused as the redo would be (`redoRefusalOf`, §8) | `redoPreview`, `redoRequestsOf` (`features/control.ts`) |
| `conflict_status` | Its open merge conflict, each item's proposal and decision, whether it is parked on it | `readBaseConflictView` |
| `intake_read` | One intake as the intake tools act on it: status, verdict, submitted and newest version, questions waiting | `IntakeActions.read` |
| `intake_behind` | How far each pinned repository's default branch has moved since the intake read it | `IntakeActions.behind` |
| `explain_intake` | One intake put together, the shape of `explain_cr`: status, mode, `run` (is a run live, how the last one ended), the verdict and its reasons, the owner's shape (`D-shape`), submitted vs latest version, the writes since the last submission, the questions waiting, and a next action naming a tool (a stuck headless intake names `intake_rerun`) | `IntakeActions` (_plans/intake-reruns-and-ask-about-intake.md, 5.1) |
| `intake_proposal` | The proposal whole, the submitted version or the `version` asked | `IntakeActions` |
| `intake_logs` | The intake's own log lines (every one carries its `intakeId`), with `cr_logs`' `level`, `narrative`, grouping and paging | `CrLogSource` read by `intakeId` |
| `intake_transcript` | The analyst's turns, read by the intake as their owner; while a run is live, the turns recorded so far (`limit`) | the owner-keyed transcript reader `cr_transcript` shares |
| `intake_list` | A work item's intakes, each with its status and verdict — the ids the other intake tools take | `IntakeActions` |
| `pending_approvals` | The caller's own approval requests, pending by default, newest first; a person sees their requests from every origin whose subjects they can still view (§6.8) | `ApprovalService.list` |
| `recent_signals` | Signals newest first from the outbox; a person names one customer, the operations System may omit it (§9.5) | `SignalOutbox.recent` |
| `cr_wait` | Waits on one change request until there is news — a new signal, or its cause, step or state moved — or the timeout (default 50 s, at most 290 s), and returns why it woke, the new signals, its facts and a `cursor` to pass back; the way to follow a change request from an agent (§9.5.1). A System and a person's own editor only (`editorOnly`): a conversation's model would hold its turn for the whole wait | `waitForCr` (`core/agent-interface/wait.ts`) over `SignalOutbox.recent`, the CR store version and the facts |

**`explain_cr`: the failed attempt** (`_plans/cr-diagnosis-finds-the-cause.md`, Phase 2). Both
fields are optional and nullable: an api from before them does not send them, and a reader
treats absent as null. `CrAttemptReader` (`core/agent-interface/CrAttemptReader.port.ts`,
adapter `PrismaCrAttemptReader`) reads the problem's record as stored; `attempt.ts` makes every
number and sentence. A read that fails is null, logged (`agent_interface.read_failed`,
`read: failed_attempt`); the answer never fails on it.

| Field | Means |
|---|---|
| `problem.causeChain` | The record's `error_detail`: `[{ name, message, code? }]`, outermost first, innermost (what actually failed) last. Null when none was written. An entry that does not parse is skipped |
| `attempt` | How the record's harness run ended. Null unless the problem names a record that is `failed` and has at least one `agent_sessions` row |
| `attempt.activityRecordId` | The record |
| `attempt.harness`, `attempt.model` | The latest session's harness, and the model that answered (else the one asked for) |
| `attempt.stopReason` | The latest session's `agent_sessions.stop_reason` (`end_turn`, `max_turns`, `budget`, …); null when the harness reported none |
| `attempt.turns` | `agent_sessions.num_turns`, summed over the record's sessions; null when none reported |
| `attempt.turnsRecorded` | The record's `agent_turns` rows; 0 when none were captured |
| `attempt.submits`, `attempt.rejectedSubmits` | Its submit calls and the refused ones, as `cr_timing` counts them: the executor's `submit_attempts` / `submit_rejections`, else the tool calls in `agent_turns` |
| `attempt.costUsd` | What its sessions cost, summed; null when none was priced |
| `attempt.failedAfterRun` | The run returned on its own and the record failed on an error thrown after it (a session save, a check after the run) |

`failedAfterRun` is true only when all four hold: a cause chain was written (a run that returned
failed, on a ceiling or with no submit, has none); the stop reason is one of a run that ended on
its own (`end_turn`, `max_turns`, `budget`, `rejected_submits`, `no_progress`, `stepped_in`); no
entry is a `HeadlessRunError` (the run died inside); and the innermost entry is no `AbortError` (a
cancel or a shutdown from outside).

`says` adds, after the problem sentence, " Its cause: <innermost message>." (unless the reason or
the facts' sentence before it — a `step_failed`'s "The cause: …" — already contains it) and the attempt sentence: "Its run (claude_code, sonnet) ended end_turn
after 61 turns, 1 submit, $3.70; the failure came after the run."

**`cr_logs`: the window, the attempt's lines and the groups** (Phase 3). When the change request
is parked (`problem.kind` `blocked`) and the park names a record that started, the default window
is that attempt: its `startedAt` minus a minute to the park plus a minute
(`DIAGNOSTICS_ATTEMPT_MARGIN_MS`). `sinceMinutes` overrides it; a failed (not parked) change
request, or an unreadable snapshot, gets the default window. The 24-hour and retention caps apply
either way. A snapshot that cannot be read is logged (`cr_logs.snapshot_unread`, warn) and the
lines still come back, over the default window.

In the anchored window the read is `CrLogSource.attemptLines`: the warn-and-worse query plus a
second query for the attempt's own lines at any level (its `activityRecordId` or its
`correlationId`), so `harness.run.end` and `executor.failed` come back. The two are merged oldest
first and de-duplicated by timestamp and line (`LokiRunLogSource.attemptLines`); each asks for at
least `DIAGNOSTICS_GROUP_READ_LINES` (2000). `attemptLines` is optional on the port: an adapter
without it reads the warn and error lines alone. `warnAndErrorLines`, the run record's read, is
unchanged.

| Field | Means |
|---|---|
| `lines` | As before: each line as the store holds it, oldest first, at most `limit`. When the attempt read has more, the attempt's own lines are kept first |
| `groups` | Every line read — not only the `lines` returned — grouped by service, level, message and the error's type and first line (`groupLogs`, `packages/api-schemas/src/change-requests/agent-interface/log-groups.ts`), newest group first, at most `DIAGNOSTICS_MAX_GROUPS` (50). Each: `service`, `level`, `message`, `errType`, `errMessage` (≤ 4000 characters), `detail` (the example's own `key=value` fields when it carries no error), `count`, `first`, `last`, `sample` (≤ 500 characters) |
| `groupsFolded` | SDK "Activity failed" lines left out of `groups`: our own `activity.attempt.failed` says the same attempt |
| `groupsOmitted` | The oldest groups past the cap |
| `attemptRecordId` | The record the window is anchored on; null when the window is the default or `sinceMinutes` |

`groups`, `groupsFolded`, `groupsOmitted` and `attemptRecordId` are optional: an older api sends
none, and a reader groups `lines` itself with the same `groupLogs`.

`withdraw_request` is an act through `ApprovalService.withdraw`: the caller takes back their
own pending request (§6.6). A person's editor asks first; it is not a read.

### Act-alone tools: alone when the policy allows, else approval

| Tool | What it does | Service | Alone only when |
|---|---|---|---|
| `reconcile_cr` | Ticket reconciliation: delivers every pending ticket whose deliverable is committed on its branch (synced from origin first). It does not recover a workflow; `recover_cr` does. | `reconcileChangeRequest` (the policy reads `committedDeliverables`) | the change request is in flight and at least one pending ticket has a committed deliverable not yet delivered |
| `retry_step` | Redoes the failed step, and only that step, on its failed attempt (`failedRecordId`) | `redoFromStep` | the cause is `step_failed`, the call is bound to the failed record the cause names, the record is the step's latest and failed, its failure class is `infrastructure`, a redo lands on that step alone (not a gate cycle, not the build), this attempt has not already been retried automatically, and the step is under `AUTO_RETRY_CAP` (2) automatic repeats |
| `resume_cr` | Unpauses a paused change request, and only that. On a parked change request it is refused at the call (`PARKED`), naming the park's offers and `act` — the environment park's resume is the park's `resume` offer (`_docs/features/next-actions.md`) | `DispatchService.resumeOne` (the policy reads `resumeCheck`) | the Dispatcher owns the pause (a person's pause never qualifies) and every condition is clear, including its switch |
| `act` | Sends one offer of a subject that waits (`next_actions` lists them: a park, a ticket, an ask, an intake, a finding) on the version it was offered on, through `NextActionsService.act`; a kind not offered now, or a moved version, is refused at the call | the subject's executor (a park's: `sendControlSignal`, `overrideReview`, `grantGateBudget`, the step-in carry-on, `redoFromStep`, `releaseChangeRequest`) | the `(subject, kind)` pair is in `ACT_POLICY_ROWS` and its old tool's condition holds; every other pair — the park's `resume` among them — asks a person |
| `start_ready_draft` | Starts a draft whose turn has come, as the Dispatcher would: fresh admission and overlap checks, the hourly cap, attributed to the caller | `DispatchService.startOne` (the policy reads `startCheck`) | the Dispatcher admits it and `dispatcher.acts` is on for the customer |
| `skip_step` | Drops one step of the accepted plan (`planPhaseId`, `stepId`, with the `reason` shown where the step is), whatever state it is in: the phase no longer owes it, a running developer of that phase is told, a park on that phase's review gate or closer runs again without it. Nothing is redone. Refused for a step done, a phase closed, a step skipped already or one the plan does not have | `skipStep` (`features/skip-step.ts`) → `recordSkip` (`core/pipeline/owed-steps/`), `noteToRun`, the park's resume | always: a skip is recorded and audited, redoes nothing and changes nothing delivered |

For a disputed finding or a dependency, read `next_actions` with subject
`{ type: "park", id: changeRequestId }`. The `decide_finding` offer describes the obligation,
acceptance condition, doer's response and reviewer's position. Send its versioned subject through
`act` (the page uses `POST /api/next-actions/act`), kind `decide_finding`, and args
`{ origin, deliveryRecordId, decision, reason }`. Copy the two IDs from the offer. Use
`require_fix` with the missing condition or the answer that unblocks the work, or
`accept_dispute` with counterevidence for a disputed finding. A person with `cr.approve`
must authorize it. The stored input and `cr.control_requested` bind that answer to the
generation, park, origin and delivery. A stale answer is refused; a repeated execution applies
once. This never overrides the gate, closes siblings, waives checks or grants more rounds.

The failure class is written by the activity executor at each failure point into
`activity_records.failure_class` (`{kind, source, detail}`, `core/domain/failure-class.ts`).
Provider errors in a failover or unavailable class, transient git pushes and similar failures are
`infrastructure`. A path that leaves it null counts as unclassified, so that failure needs
approval.

`retry_step` counts automatic repeats from durable records. An act alone files its redo under
the execution id `retry_step:<failed record id>` (a redo's `executionId` in the CR store document, unique by the `redoFiled` rule). Two
racing calls therefore file one redo, and the redo rows say which records were retried
automatically. The count uses redo requests for the step and phase in this run, not the discarded attempts. A person's redo or an approved one resets the count.

### Skipping one step vs a redo

To drop one step of the plan, `skip_step` — never a redo. A redo throws away the work of every step
from the one it names and runs them again; a skip changes what the phase owes and nothing else. The
skip is a fact of the change request (`doc.skips`, `stepSkipped` / `stepSkipWithdrawn` in the CR
store), written and read only by the one owner of "the steps this phase owes" (`owedSteps`,
`core/pipeline/owed-steps/`). Every reader that once read a phase's steps by itself reads them there,
each from the source it read before: the developer's submit check (`buildGateContext`, read again in
`prepareGate`, so a skip made during the run counts at the submit), its `phase_steps` read and the
phase plan document (which show the step skipped, with its reason), the closer's `finalSteps`, and the
plan-step completion of the phase review and the closer (the merge gate reads no saved proof). A report of a skipped step
— even one made before the skip, the step `blocked` — is not held against the phase.

A skip counts only while its step in the current accepted plan still has the declaration it was made
on (`stepDigest`: title, does, files, doneMeans, after, verifiedBy, verifies — never the developer's
status or note): a redo that keeps the plan keeps it; a re-plan drops it unless the same step comes
back unchanged, so a reused id never drops a different step. `skipStep` then makes it happen now: a
running developer of that phase is told, as Rogo (`noteToRun`; a refused note changes nothing, its
submit does not owe the step anyway); a park on that phase's review gate or closer runs again through
the park's own resume (the page's Resume) when the park offers it, and decides without the step. The
CR page's Skip on an open plan step sends the same act (`POST /api/change-requests/:id/skip-step`).
A review that started before the skip may still reject for the step; if it parks after the skip,
resume it (the page's Resume, or `act`). `withdrawSkip` takes one back; no tool or button does yet.

### Read-or-act tools: the read free, the act always approval

Two tools take a `mode` (`READ_OR_ACT_TOOL_NAMES` in `policy.ts`;
_plans/dispatcher-keeps-work-moving.md, Phase 4). Each is the one service the Dispatcher's pass, the
route and the page call too, so none of them can disagree. `mode: "read"` (the default) is `alone`:
it runs at once for any caller and answers `{ status: "read", policy, result }` with the service's
answer, sending nothing. `mode: "act"` is always `approval`: a System's call is filed as `run`
files it, a person through a model's as the catalog's `request` files it, and both answer
`needs_approval` with the link. Approved, the executor gathers the read again, compares the
fingerprint (STALE when it moved) and acts as the requester with the approving person on the audit
(`readOrActTool`, `act-tools.ts`). The catalog holds them as reads (`effect: 'read'`, no card), so a
conversation or an editor reads freely and an act is a request a person decides on its page. Both
are among an Ask's person tools (`assist`, below), as every person-offered row is. The Dispatcher's own call (`system:dispatcher`) never goes through the
tool: its pass calls the services directly, under its acting lock, and each service's own table
says what it may do alone.

| Tool | Read answers | Act does | Service | Fingerprint (`facts`) |
|---|---|---|---|---|
| `next_to_run { customerId, mode }` | every change request the Dispatcher holds, roots first: its state, what holds it, the act that moves it (start, release, resume, a design redo, follow its root, wait, escalate with what a person must do), whether that act needs a person's approval, why, and its history; the one it would choose and a summary (`nextToRunResultSchema`) | re-runs the read under the customer's acting lock and sends the chosen root's act; `acted` says what came of it, `heldBy` why nothing was sent (switched off, no new work, the lock busy). Nothing chosen is refused at the call (409 `NOTHING_TO_RUN`). With nothing that moves alone, it sends the root awaiting a person's approval (`awaitingApproval`, a redo once code is committed) with `approvedBy` the approving person — never without | `INextToRun.run` (`dispatch/core/ports/NextToRun.port.ts`); the wire `dispatch/features/next-to-run-wire.ts` | the chosen change request, its state, its act and a redo's key; its subject is the chosen change request |
| `unblock_cr { changeRequestId, mode }` | for a running change request that is stuck or failed (never a person's turn): whether it is `unblock_cr`'s at all (`mine`), the classification (class, source, cause, fingerprint, step, spell, a model's answer), the table row, the act chosen and why, whether it needs approval or may act alone, the budget, the evidence and its history (`unblockResultSchema`) | sends the read's act with `approvedBy` the approving person (an approval stands for the policy's conditions, never the safety checks); only `acted` took effect, `claimed` is another caller's same act, every other outcome sent nothing and fails the request with its reason (`UNBLOCK_<OUTCOME>`) | `IUnblock.unblock` (`change-requests/core/ports/Unblock.port.ts`); the wire `change-requests/features/unblock-wire.ts` | the action, row, class, error fingerprint, step key and spell |

Their routes: `POST /api/dispatch/next-to-run { customerId, mode }` and
`POST /api/change-requests/:id/unblock { mode }`. A person who sends the act from the page is its
approval. Beside them, `GET /api/change-requests/:id/pause` says who paused a paused change request:
the Dispatcher, in the words `explain_cr` says ("Paused by the Dispatcher: <reason>." with what
clears it, `dispatcherPauseWords`), or a person; nothing at its stop point. The CR page shows
`unblock_cr`'s read beside a stuck change request's banner (`UnblockPanel`) and who paused it
(`PausedByNote`); the Dashboard shows `next_to_run`'s read with its act (`NextToRunPanel`). Both
show the change request's history (`ActionHistory`).

### Gated tools: always approval

Each of these tools always files an approval request (`GATED_TOOL_NAMES` in `policy.ts`) and does
nothing until a person approves it. A call that cannot be done now is refused at once and files
no request. Examples: nothing to approve, a non-draft for a draft tool, `recover_cr` with no
cause, a gate or preview that has already moved.

**Tickets, gates and control** (`ticket-tools.ts`)

| Tool | What it does | Service |
|---|---|---|
| `approve` | On a pending review or task ticket: approves it. On the review gate the change request is parked on: overrides the review, with the expected gate checked beside the override | `decideTicket` (`core/human-loop/ticket-decision.ts`); `overrideReview` |
| `reject` | On a ticket: rejects it (`comments` required). On a parked gate: redoes from the gate's producer step, with the comments as instructions. It never sends an override. | `decideTicket`; `redoFromStep` |
| `answer_ticket` | Marks a task ticket done, with `comments` and, for a structured step, `payload`: the web's Done | `decideTicket` (`completed`) |
| `answer_ask` | Answers a run's question to the person (an `ask` ticket), one answer per item, as the CR page's form does; a call with wrong items is refused listing the ask's items. Only a person through a model may call it (a System is refused `PERSON_ONLY`); approved, the approver is the one who answered | `PersonAskService.answer` |
| `redo_from_step` | Redo from one step (`activityType`; `implementation` for the whole build; `test_determination` to have the change's tests decided again, the one way a wrong test decision is replaced; `phaseId` for a phase's step), bound to the `previewToken` from `redo_preview`: the one redo (§8) | `redoFromStep` → `CrRecovery.redoFrom` |
| `cancel_session` | Ends the hosted or editor session of a pending ticket; the ticket stays pending | `cancelTicketSession` |
| `design_review_verdict` | The structured verdict on a design review ticket, against the revision under review | `designReviewVerdict` |
| `pause_cr` | Pauses at the next gate; stops an unresponsive execution and records the pause when it cannot accept the control | `sendControlSignal` |
| `cancel_cr` | Cancels the change request even if its workflow execution is missing, closed or unresponsive; retains its worktree for the grace period (a draft is cancelled before it starts) | `sendControlSignal` |
| `restart_cr` | Redo from the first step on the latest target branch, on any started change request that is not completed (running, parked, failed or cancelled); one stranded on an older workflow version (no state record) goes back to a draft and starts again | `redoFromStep` → `CrRecovery.redoFrom`; `restartStrandedCr` |
| `note_to_run` | A note to the step running now, read at its next tool call — a correction instead of letting it fail and redoing it. The request names the running headless attempt (a panel's consolidator, never a member); approved after that step moved on it is STALE and nothing is sent. Refused at once when nothing runs; at the act, when a person has stepped into it (`STEPPED_IN`) or its harness takes no note (`NOTES_UNSUPPORTED`, `HarnessCapabilities.notes`). Audited `cr.stepped_in` `note_sent` with no step-in, `by` the caller (`run-note-tools.ts`) | `StepInService.noteToRun` (the copy's note's own push) |

What the agent does for each ticket kind:

| Kind | Agent's options |
|---|---|
| `ticket_review` | `approve` or `reject` |
| `ticket_task` | `answer_ticket`, `approve` or `reject` |
| `ticket_session` (`auto_session`) | hands the operator the session link, or `cancel_session` |
| `ticket_editor` (`user_session`) | hands the operator the editor link, or `cancel_session` |
| `ticket_ask` (`ask`, a run asked the person) | `answer_ask` with the person's answer, or hands them the CR page; the other ticket tools refuse it (`409 ASK_TICKET`) |
| design review | `design_review_verdict` |

**Workflow recovery** (`recovery-tools.ts`): `recover_cr`, covered in §8.

**Merge conflicts** (`conflict-tools.ts`)

| Tool | What it does | Service |
|---|---|---|
| `resolve_conflict` `decide` | Decides one item: `approved`, `edited` (with `text`), `left` or `right` | `decideConflict` (`features/base-conflict.ts`) |
| `resolve_conflict` `propose` | Asks Claude for a proposal again after its proposal failed | `proposeAgain` |
| `resolve_conflict` `merge` | Writes and pushes the merge from every decision, then resumes | `mergeBaseConflict` |

**Drafts and preview leases** (`draft-tools.ts`)

| Tool | What it does | Service |
|---|---|---|
| `edit_draft` | A draft's `title`, `requirements`, `assuranceLevelPin` | `updateDraftDetails` |
| `set_areas` | Corrects the functional areas at any point in the change request's life; reaches every step still to run | `updateCrAreas` |
| `delete_draft` | Deletes a draft: its row, worktree and preview. A started change request is refused (`CR_NOT_DRAFT`; use `cancel_cr`) | `deleteChangeRequest` |
| `start_cr` | Starts a draft now, like the Start button; `anyway: true` is Start anyway. Does not wait for the Dispatcher | `startCr` |
| `release_preview_lease` | Releases a stuck preview lease and wakes the change requests waiting for one. Nothing checks that the preview is gone; the approving person vouches for that | `releasePreviewLeaseOf` |

**Dispatch** (`dispatch-tools.ts`)

| Tool | What it does | Service |
|---|---|---|
| `allow_together` | Lets two overlapping change requests run together; `declared` refuses a grant if the later one's scope has changed | `DispatchService.grant` |
| `revoke_permission` | Revokes a permission in force | `DispatchService.revoke` |
| `dismiss` | Dismisses a Dispatcher report finding by its `key` until its facts change | `DispatchService.dismiss` |

**Intake** (`intake-tools.ts`, through intake's published port `IntakeActions`)

| Tool | Intake operation |
|---|---|
| `intake_create` | `start` (`purpose: rework` with `reworkReason` reworks an Epic's plan) |
| `intake_answer` | `answer` the waiting batch, or `changeAnswer` one earlier answer |
| `intake_comment` | `comment` on a part of the proposal (`anchor`) |
| `intake_message` | `message` to the intake's conversation |
| `intake_skip` | `skip` the waiting batch |
| `intake_approve` | `approve` the submitted proposal at `version`; creates its change requests, writes `owner.confirm` in the thread and starts no turn |
| `intake_continue_as_epic` | `continueAsEpic`: the person makes the work item an Epic. A `needs_epic` verdict only suggests it — the shape is the person's (`intake_decide_shape`), and an owner's `one` holds the analyst and the gate to one change request |
| `intake_close` | `close` a submitted intake |
| `intake_cancel` | `cancel` an open intake |
| `intake_resume` | `resume` the parked hosted session |
| `intake_rerun` | `rerun`: runs the analyst again on an intake left drafting, reading or failed with nothing running (`NOT_RERUNNABLE`, `RUN_LIVE` refuse) |
| `intake_decide_shape` | `decideShape` `{ shape: one \| epic }`: records the person's shape (`D-shape`, binding on the analyst and the gate) and runs the analyst again. The shape is the person's call; the analyst's verdict only suggests it. "Go on as an Epic" stays `intake_continue_as_epic` |
| `intake_restart` | `restart` `{ message? }`: cancels the intake and starts a new one on the same work item, carried decisions and the shape included, in one approval; stops the old run and fences its late submits |
| `draft_from_attachment` | `draftFromAttachment`: drafts a request's text from a work item's attachment. Stores nothing (the text is the approved request's output) but spends a model call |

An intake act's approval subject is its work item.

`intake_answer`, `intake_comment`, `intake_message` and `intake_skip` go through the base
conversation as the intake's routes do (_plans/mvp-rework/03-move-chats-onto-base.md, step 1): each
lands in the intake's thread, echoed with the System as its sender (`by: system:<id>`), before the
analyst hears it — held while a question batch waits, and told with its answers. On a headless
intake a comment or a message is kept and echoed, opens no session, and runs the analyst again with
the person's writes since its last submission (_plans/intake-reruns-and-ask-about-intake.md,
Phase 1).

---

## 5. The policy

`policy.ts` is pure: `policyOf(tool, facts) → { decision: 'alone' | 'approval', reason }`. The
act tools gather the facts and pass them in, and the same facts always give the same decision. A
tool acts alone only under the conditions in the table above. Every other case is `approval`,
including missing facts. Every tool in `GATED_TOOL_NAMES` is always `approval`. A tool in
`READ_OR_ACT_TOOL_NAMES` is `alone` for `mode: "read"` and `approval` for an act or no mode. The `reason`
comes back to the agent as `policy`.

### What an approval overrides

A person's approval is the authority for the **policy's conditions**. It is never the authority
for the **safety checks** that the services make right next to their mutation.

| Overridden by an approval (policy) | Never overridden (safety) |
|---|---|
| who paused it (a person's pause is resumed on approval) | a park through `resume_cr`: a park is released only by its own offer through `act`, on the version it was offered on |
| what it still waits for (an overlap) | a run that is closed, not at its pause gate, or cannot replay |
| a redo it waits for (`needsRedo`) | a definition the running workflow does not carry |
| "no new work may start"; the Dispatcher's switch | a change request no longer open |
| the failure class, the automatic-repeat cap, the gate a retry rewinds | the stored facts: a different run, record, step, target or cause than the request was made on is STALE, and nothing is done |
| a reconcile with nothing seen committed | |

An approved `resume_cr` that the Dispatcher refuses on its own rules resumes through the control
route's live checks instead (`ControlDispatcherControl.resume`). Those checks still refuse a run
that is parked, closed or not at its pause gate. A park — the environment park included — is
released by its own offer through `act` (`_plans/next-actions.md` 4.6): the park's `resume` is
delivered as canonical control input bound to the version it was offered on (generation,
lifecycle, position, park, paused), under a durable source of the execution
(`act-resume-<executionId>`). It requires an unpaused park that offers `resume`; a park that
allows no `resume`, an exhausted budget, and a paused park offer none. The same park keeps the
person's approval across Continue-As-New and sequence advances (neither moves its version).
Automatic Dispatcher resume still refuses every park. If a Dispatcher pause record is left open, it closes on the
Dispatcher's next pass once nothing holds it.

---

## 6. Approvals

Approvals are shared and live in `platform/`, with a subject (`change_request | work_item`).
The work tracking interface (§10) registers its own tools as executors
(`registerWorkActExecutors()`, beside `registerActExecutors()`); the two interfaces' tool names
never collide, since approvals keep one executor per tool name.
`platform/core/agent-approvals` imports no domain (`agent-approvals-imports-no-domain`).

| Part | Where |
|---|---|
| Service | `platform/core/agent-approvals/ApprovalService.ts` |
| Store port | `ApprovalRequests.port.ts` (+ `__fakes__`); Prisma adapter `platform/infrastructure/data/prisma/PrismaApprovalRequests.ts`; table `platform.agent_action_requests`, sweep lease `shared.sweep_leases` through `ISweepLeases` (release A also claims `platform.leases`) |
| Executors | `executors.ts`: `registerApprovalExecutor(tool, executor)` with `describe`, `run`, `effectOf`. The CR act tools register from the composition root (`registerActExecutors()` in `wireAgentApprovals`), never at import |
| Sweep | `sweep.ts`, started in `index.ts`, also run once at boot |
| Person routes | `platform/features/agent-approvals/approvals.routes.ts`, at `/api/agent-approvals` |
| Web page | `apps/web/app/(authed)/(change-requests)/approvals/[id]/page.tsx` |

A request row holds `subjectKind`, `subjectId`, `tool`, `args`, `facts`, `reason`,
`requestedBy`, `requestedBySub` (the decoded person, null for a System), `via`,
`status` (`pending | claimed | approved | rejected | withdrawn | expired |
failed`), `decidedBy`, `decidedAt`, `claimedAt`, `executionId`, `result`, `expiresAt`, and
a dedupe key.

### 6.1 Request and dedupe

When the policy says `approval`, the tool calls `ApprovalService.request` and answers:

```json
{ "status": "needs_approval", "requestId": "…", "summary": "<the call in words>",
  "approveUrl": "<WEB_ORIGIN>/approvals/<id>", "policy": "<why it needs approval>" }
```

The dedupe key is sha256 over the canonical JSON of requester, tool, subject, args and facts. A
second identical call while the first is still pending returns the **same** request. Any
difference, including a different `reason` (it is part of `args`) or moved facts, makes a new
request. Nothing is merged. A tool with no registered executor is refused and nothing is stored.

### 6.2 The fingerprint (`facts`) and STALE

`facts` is the state the request was made on, as each tool's `gather` reads it: the workflow run
(`runId` from `WorkflowHealth`), the ticket or gate target, the record and attempt, the step and
phase, the cause key, the redo preview, the conflict and its items, the draft's status and
`updatedAt`, the lease, the intake's versions, as the tool has them. A few tools choose their
fingerprint with care:

- `set_areas` uses the areas and the intake record, not `updatedAt`, because a running change
  request moves `updatedAt` at every step;
- `recover_cr` uses the cause and the run it holds in;
- texts are fingerprinted by their hash.

When a request is approved, the executor runs `gather` again and compares the stored facts with
the fresh ones (`assertFactsUnchanged`: every stored key, JSON equality, key order ignored). Any
difference throws `ApprovalStaleError`. The request ends `failed` with
`result: { code: 'stale', expected, actual }`, and nothing is done. A stale approve is a recorded
outcome (HTTP 200, `status: failed`), not a 409. A target that no longer exists ends `failed`, not
stale.

### 6.3 Approve: the atomic claim and the execution id

`POST /api/agent-approvals/:id/approve` takes an empty body and goes through these steps:

1. **Claim.** `pending → claimed` in one atomic store step, recording the person (`decidedBy`),
   `claimedAt` and a new uuid `executionId`. There is only one winner, so an approve racing
   another approve, a reject, a withdrawal or the expiry has exactly one outcome.
2. **Run.** The executor parses the stored args and restores the requester: the System, or the
   person through their conversation or editor with the stored `via`. It gathers again,
   compares the fingerprint and acts as that requester with `decision: 'approval'`. The policy
   is not asked again, because the person has decided. An editor's shared act uses this same
   executor immediately after filing the request (§6.8).
3. **Pass the execution id to the mutation**, so a repeat finds and reuses its outcome:
   - a redo is filed once per execution id (the redo's `executionId`, unique by the CR store's
     `redoFiled` rule; `findByExecutionId`);
   - a ticket decision keeps the id on the ticket's record (`outputData.ticketDecision`) and
     answers `reused` on a repeat;
   - the worker restart request carries it;
   - pause, resume and cancel are idempotent by nature and only record it.
4. **Record** the outcome:

| Status | `result.code` | Means |
|---|---|---|
| `approved` | `done` | the call ran; `output` is what it returned |
| `failed` | `stale` | the subject moved; nothing was done |
| `failed` | `failed` | the call did not complete; `effect` says what did, and is absent when nothing did; `refusal` is the service's code when it refused (`ApprovalExecutionError.code`, e.g. `ORDER_CYCLE`) |
| `claimed` | — | the outcome could not be told; recovery finishes it |

Approving or rejecting a request that is no longer pending changes nothing. It returns the request
as it stands with `changed: false`, so approving twice runs the call once. A pending request past
`expiresAt` is expired by whichever decision reaches it first.

### 6.4 Recovery of an interrupted execution (`effectOf`)

A claim older than `recoverAfterMs` (5 min; an execution normally takes seconds) is treated as
interrupted, for example by a crash between the side effect and the recorded result. The sweep
re-claims it by its `claimedAt` (one recoverer) and asks the executor's `effectOf` whether the
mutation already happened under that execution id:

| `effectOf` | Recorded |
|---|---|
| `done` | `approved`, `code: done`, `recovered: true` |
| `partial` | `failed`, with `effect` and the message, `recovered: true` |
| `not_done` | the call runs now, with the same execution id |

The same question is asked when a run throws something the executor did not classify. If
`effectOf` cannot answer either, the request stays `claimed` for the sweep. A tool with no
executor in this process is left claimed and logged (`agent_approvals.recover.no_executor`).

How each tool tells:

| Tool | Done when |
|---|---|
| `retry_step`, `redo_from_step`, `restart_cr`, a gate `reject` | a redo was filed under the execution id (`findByExecutionId`) |
| `approve`, `reject`, `answer_ticket` on a ticket; `design_review_verdict` | the ticket's record holds the decision under the execution id (`outputData.ticketDecision`) |
| `approve` on a parked gate (the override) | the run recorded a `cr.gate.overridden` for that gate since the request was made, or every last-cycle reviewer's `override.md` is committed **and** the run is no longer parked on that gate. Files committed while the run still waits there mean the run was cut off before its signal: `not_done`, so the call runs again, re-checks the gate and signals |
| `pause_cr`, `cancel_cr` | the change request's status is `paused` or `cancelled` |
| `resume_cr` | a `cr.state.changed` out of `paused` since the request was made, or the live run is no longer paused |
| `act` | the kind's executor says so: a park's `resume` has a durable accepted input under `act-resume-<executionId>` (a pending delivery retries that same envelope); a kind whose executor cannot say runs again, and the subject's version fence refuses it if the subject moved on |
| `recover_cr`, `not_picked_up` | the last worker restart request carries the execution id |
| `recover_cr`, `cannot_replay` + `restart` | the workflow's current run names the old run as `restartOf` |
| `recover_cr`, `cannot_replay` + `cancel` | the named run is terminated **and** the change request is `cancelled`. Terminated but not yet cancelled is `not_done`: running it again finds the run already terminated and finishes the cancel, each of whose steps is idempotent |
| `intake_create` | the work item's latest intake was started at or after the request was made |
| the draft and conflict tools | their own reads of the row, the lease or the conflict |

`cancel_session`, the dispatch tools and the intake tools other than `intake_create` define no
`effectOf`, so the default is `not_done`: recovery runs them again.

### 6.5 Rejection and expiry

`POST /api/agent-approvals/:id/reject` (empty body) works only while the request is pending;
otherwise it is the same no-op as above. Pending requests expire after
`agent-approvals.ttlMinutes` (default 1440, so 24 h). The sweep, every
`agent-approvals.sweepIntervalMs` (default 60 000; 0 turns it off), runs expiry and recovery once
per pass, one process at a time under the store's lease. Both settings are global and take effect
after a restart.

### 6.6 Withdrawal

Withdrawing is the requester's own act through `withdraw_request`. A System withdraws only its
exact `system:<id>` requests; another System gets `NOT_REQUESTER` (403). A person uses the editor
to withdraw their requests from any conversation, either editor client, or a direct person
origin. Ownership is the stored `requested_by_sub`, decoded with `parseViaActorId`, not a suffix
match; a person's Auth0 subject may contain colons. The service checks that decoded identity again and the
store's conditional update matches the permitted requester ids.

The person must still hold `cr.view` on the stored subject's customer; a pinned customer must
also match. Another person's, missing, or no-longer-visible request answers `NOT_FOUND` (404).
A request no longer pending returns `changed: false`. There is no separate HTTP withdraw route:
the editor tool handles it. Reject remains a separate approval-page action.

### 6.7 Person only, and the page

None of the approval routes declares `allowsSystems()`. The default deny therefore refuses a
System with `SYSTEM_NOT_ALLOWED` (403). A person acting through their editor may immediately
approve their own shared act through the internal mechanism (§6.8).

| Route | What |
|---|---|
| `GET /api/agent-approvals/:id` | The request as the page shows it: subject, `toolSays` (the call in words), args, facts, reason, status, outcome |
| `POST /api/agent-approvals/:id/approve` | §6.3 |
| `POST /api/agent-approvals/:id/reject` | §6.5 |

Errors: `NOT_FOUND` 404, `UNKNOWN_TOOL` 409 (retriable: nothing was claimed). People are not
scoped to customers yet, so any signed-in person may decide any request.

A request a person filed through a conversation (`requestedBy` `via:<conversationId>:<sub>`, §12) is
also its card in that conversation, decided there through the conversation's own routes:

| Route | What |
|---|---|
| `POST /api/conversations/:id/approvals/:requestId/approve` | the request must be this conversation's (else 404); the clicker must be able to make the call themselves — `ConversationAccess.canCallTool` with their own grants, read now (403 `FORBIDDEN` otherwise, the card stays open); then §6.3, `approvedBy` the clicker |
| `POST /api/conversations/:id/approvals/:requestId/reject` | the same checks, then §6.5 |

Whichever way a request is decided — the card, this page, expiry, recovery — the approval service's
terminal-status observer (`ApprovalService.onSettled`) tells the conversation once
(`approval.decided`, §12).

The link `approveUrl` (`<WEB_ORIGIN>/approvals/<id>`) opens the web page. It shows the subject,
the call in words, the args, the reason, and Approve and Reject buttons, laid out for phone width
first. A signed-out visit is sent to sign-in with `returnTo` set to the link, then comes back to
it. `apps/web/proxy.ts` does this for `/approvals/<id>` only (`signInReturn.ts`), because the
authed layout's own redirect has no way back.

### 6.8 The editor way in: a person's own Claude Code or Codex

The routes above are a System's (`rogo-cr`, `rogo-work`, `/api/mcp/ops`, the bots' toolset) or a
person's approval page. A **person** reaches every catalog tool from their own Claude Code or
Codex session through `POST /api/agent-tools/mcp`, subject to their current grants. Acts run as
that person after the editor asks them. Design and the operator's 2026-10-21 reversal of the
earlier pending-request behavior: `_plans/every-tool-in-my-editor.md`.

| | |
|---|---|
| URL | `POST /api/agent-tools/mcp` (`platform/features/agent-interface/editor.routes.ts`), mounted beside the other MCP routes in `features/index.ts` |
| Transport | the same stateless MCP server per POST (`statelessServer` / `serve`); server name `rogo-editor` |
| Caller | a signed-in **person** only. The route declares no `allowsSystems()`, so `guardSystems` refuses every System `SYSTEM_NOT_ALLOWED` (403) |
| Client | header `x-rogo-client`: `claude_code` or `codex` (`editorClientSchema`, from `harnessIdSchema`); missing or unknown → 400 `VALIDATION_FAILED` |
| Actor | `person via editor` `{ kind: 'person_via_model', way: 'editor', sub, client }`, id `via:editor:<client>:<sub>` — what a recorded read (the `cr_events` turns read) and a filed act's `requestedBy` name |
| Log | `editor_tools.call` `{ tool, personId, actor, ms, ok, code? }` at info per call; a 5xx under `agent_tools.failed` |

**What is offered.** Every catalog tool, reads and acts
(`platform/features/agent-interface/editor-tools.ts`, `editorCandidates`: `callers: 'any'` and
offerable in `TOOL_ACCESS`), through the tool
guard's editor form (`agent-execution/core/conversations/tool-guard.ts`):
`offeredTools` per POST from the person's grants, then `callGuarded` on every call (the
permission read again, the customer pinned by the tool's own argument or subject, every subject
held to the person's grants, the result through `redactForModel`). The same `TOOL_ACCESS` map
(`platform/core/agent-toolsets/tool-access.ts`) decides each tool's permission and scope. Until
`_plans/authorization` lands, grants are `EveryoneGrants` (any signed-in person holds every
permission, as on the web); a bypass stack can narrow people with `ROGO_DEV_GRANTS_FILE`.

- **A shared act runs immediately as the person.** After the editor's confirmation,
  `callGuarded` uses `CatalogAct.perform`: the shared preflight, a request with `requestedBy`
  `via:editor:<client>:<sub>` and `via: { editor: <client> }`, then `ApprovalService.approve` with
  that same person's subject. The executor runs with `decision: 'approval'` and `approvedBy`
  that person, whatever §5's System policy says. This preserves approval behavior such as an
  explicit `mark_done` on an item not ready to close. No later approval-page click is needed.
- **Acts without a card run directly as the person.** The `rogo` acts, proposals and
  `withdraw_request` have no shared act handle; their runners use the authenticated person and
  their services' checks. They are refused to conversations. No System identity is fabricated.
- **The editor asks before every act.** Claude Code's tracked `.claude/settings.json`
  `permissions.ask` names every act on `rogo-local`, `rogo-local-auth`, `rogo-develop` and
  `rogo-prod`; reads are absent from that list. Codex sets
  `default_tools_approval_mode = "prompt"` on each `rogo-*` server in
  `~/.codex/config.toml`, with `approval_mode = "approve"` overrides for each read so reads do
  not prompt. Bypass permission mode skips the editor's confirmation.
- **One name, one tool.** A name two toolsets both offer stops the boot (`checkEditorTools()` in
  the composition root). `work_item_propose` / `work_item_proposals` sit in two full toolsets but
  reach the person through `rogo` only; the `rogo-ops` copies stay System-only.
- **Cost notes.** `dispatch_check { fresh: true }` fetches the repository, and `similar_work` is
  a model call per use. The guard classifies both as reads, so they stay; a skill calls them only
  when the question needs them.

The change request and work tracking tools are listed in §4 and §10.3. The remaining catalog
tools and their editor behavior are:

| Tools | Person's behavior |
|---|---|
| `runs_recent`, `retro_feed`, `work_items_list` | Read one customer's records, retrospective changes or work items; name the customer when none is implied |
| `run_audit`, `run_answer`, `retro_read`, `work_item_read` | Read the named subject under its customer's grants; `work_item_read` derives its customer from the work item. `retro_read` also carries `rogoShas`: the Rogo builds its run ran on, distinct and oldest first, read through the Run Analysis Service (`git log <sha>..HEAD` says what changed since) |
| `work_item_create` | Create as the person; the guard's customer, else the named change request's customer, else `NO_CUSTOMER`. A Request needs exactly one project, supplied explicitly or derived from that change request |
| `run_ask` | Ask as `{ kind: 'person', sub, customerId }`, using the change request's customer; read the answer with `run_answer` |
| `retro_run` | Request as the person; completed CRs reuse their automatic retrospective when its type runs automatically, as for a System |
| `retro_follow_up` | Ask in the retrospective's shared conversation; its `analysisId` is readable through `run_answer` |
| `finding_propose`, `finding_decide` | Propose as the person; accept files the work through the existing person decision path, choose `not_now`, or say `fixed` with `fixedIn` (a commit SHA or a change request, `CR-23`; required with `fixed` and refused otherwise). `fixed` files nothing, is allowed once per finding, and is the one decision after an accept (`ALREADY_ACCEPTED` for any other, `DECIDED_FIXED` for a second fix); a model records it only on the person's word. A person supplying `approvedBy` or `workItemId` gets 422. A System still requires `approvedBy`, its own proposal and, for an accept, a filed work item, and is refused `fixed` (`PERSON_ONLY`). A proposal on a finding whose scope was marked fixed is refused (`DECIDED_FIXED`) unless its run started after the fix |
| `work_item_propose`, `work_item_proposals` | Propose and list as the person in one customer. Keys and lists are per person and customer. Accept and decline use the existing person HTTP routes or page; no proposal-accept MCP tool is added |
| `pending_approvals`, `withdraw_request` | Read or withdraw the person's own requests across all origins, restricted to subjects they can still view. Stored `requested_by_sub` defines ownership; `cr.view` and scope `own` protect each call |
| `recent_signals`, `recent_work_signals` | Read one customer's CR or work signal feed under `cr.view` or `work.view`; no unfiltered person feed |
| `cr_wait` | Wait on one named change request under `cr.view` (§9.5.1); editor-only among the person ways in, since a conversation's model would hold its turn for the whole wait |
| `assignments_effective` | Read one customer's repositories and effective assignments under `cr.view`, optionally narrowed by repository. A System keeps its configured proposals customer and cannot override that boundary |
| `providers_list`, `provider_models`, `provider_history` | Rogo administration reads under `rogo.admin`, with provider configuration removed from model output |
| `agent_settings`, `agent_update` | Rogo administrators can read an agent and available execution profiles, then patch its description, active state, type or effort. Supplying `configuration` replaces the profile settings, including the budget and fallback chains. An agent edit affects every assignment that uses it. |
| `assignments_list`, `assignment_set`, `assignment_remove` | Rogo administrators can compare exact rows with inherited choices at global, client, customer, repository or change request scope. Set replaces the entire row at one assurance level. Supply the ordered panel or an empty list for one agent. A null agent skips the activity. Removing a row restores inheritance where available. |
| `agents_list`, `assignments_global`, `deployed`, `deployment`, `subscriptions_list`, `run_costs` | Rogo-wide reads under `rogo.view`; subscriptions and costs reach across customers; `deployment` (the instance's image history, as `GET /api/deployment` returns it) is editor-only |
| `retro_findings` | Every retrospective finding in a window (the last 30 days by default), one short row each and no evidence bodies, across customers: its retrospective, type, CR and CR number, customer and repository, the run's `rogoShas`, target, severity, step, key, title, suggestion, evidence count, its decision and `fixedIn`, its scope's decision, `scopeFixedIn` / `scopeFixedAt` and work item, `seenInCrs`, and `raisedAfterFix` (its run started after its scope was marked fixed). `rogo.view` Rogo-wide, `rogo-x`: offered with no customer pinned, or in a full-access Ask, which reads its pinned customer's rows only (another `customerId` is `OUTSIDE_CUSTOMER`). Filters `customerId`, `target` (`rogo`, `target` or one target), `severityAtLeast`, `open` (default true: no decision on the finding and none in its scope, or a fix that did not hold), `limit` (200, at most 500) and `after` (the page's `next`). Read-only: decisions and recurrence stay per customer (`arch.run-retrospectives` #7). A System, the operations System on `/api/mcp/ops` included, is refused (`SYSTEMS_NOT_ALLOWED`); `retro_read` is the drill-down |
| `improvements_suggest`, `improvements_read`, `improvements_history` | The top things to improve, read across retrospectives (`arch.improvement-suggestions`). `improvements_suggest` starts one suggestion run (`n`, 3 by default, 1–10; `since` / `until`, the last 30 days by default; `target` as `retro_findings`; `customerId`) and answers its id at once: the open findings of the window grouped (`rogo_*` by key across customers, `target_*` per customer and repository), counted and ranked (distinct CRs × severity, then recency), the top max(3n, 20) handed to one `improvement_suggestions@1` analysis that weighs each against open work items (`open_work`), change requests in flight (`crs_in_flight`), commits since it was last seen (`commits_since`), past runs (`past_suggestions`) and Rogo's running source. One run at a time per scope: a start while one is going answers that one (`created: false`). `improvements_read` (the scope's latest, or `id`) answers its state, the top N — each with why, the suggested change, and the findings and CRs it covers — and what was left out: `covered_by_work_item`, `covered_by_cr` or `stopped_after_commit`, each naming the work item, CR or commit, every one checked by the kind's gate. `improvements_history` lists past runs, newest first (`limit`, `after`). `rogo.view` Rogo-wide, `rogo-x`: the reads are offered with no customer pinned (a run conversation with none) or in a full-access Ask, which reads its pinned customer's runs only (`OUTSIDE_CUSTOMER`); the start is an act with no card, so only a full-access Ask and an editor reach it, and an editor asks before it runs. A run across customers is an analysis no customer owns (`owner: 'none'`): no customer's people or Systems read it. Every System is refused (`SYSTEMS_NOT_ALLOWED`). It files nothing |
| `system_status` | Read the environment's readiness under `work.view` |
| `repo_git_read`, `repo_git_set` | A repository's git settings (`GET` / `PUT /api/repositories/:id/git`, the Organisation page's *Git settings*): the branch its change requests are cut from and land on, who Rogo's commits there are by (Rogo Bot when none), the folder its CR branches are cut under, and whether an approved change request lands on the target branch itself (`allowDirectMerge`; left out of a change, kept). Reading under `cr.view`, changing under `customer.admin`, both for the repository's customer; editor-only, and the change is an act the editor asks before. A value git cannot carry is refused naming the field (`VALIDATION_FAILED`, `details.fields`) |
| `org_list`, `client_create`, `customer_create`, `product_create`, `site_list`, `site_register`, `site_remove`, `site_people`, `site_person_invite`, `site_person_remove`, `site_person_email` | The operator's setup of a customer and its site in `rogo-ops`, all under `rogo.admin`, editor-only (and a full-access Ask's); the writes are acts the editor asks before. The creates answer the client, customer or product already named so under its parent (`created: false`), through `OrgSetup`, never the frozen org CRUD. The site writes go through `site-administration.ts`, the owner the `/api/sites` routes use: registration sets the customer's area sync depth to 0, an invite or removal also changes the site's Cloudflare Access policy, and each writes its audit record. `site_people` lists everyone with a grant on the site's customer, its products or their projects |
| `bench_start`, `bench_cancel`, `bench_status`, `bench_report`, `bench_compare` | The design bench's run API (`/api/dev/bench/runs`, `_plans/post-deploy-bench.md`) in `rogo-ops`: starting and cancelling under `rogo.admin`, the reads under `rogo.view`; production serves no bench, so every one answers NOT_FOUND there (`_docs/deploy.md`) |
| `file_upload`, `file_list`, `file_read`, `file_remove`, `file_download` | Files on requests (`arch.attachments`). `file_upload` takes a `path` (a file or a folder on the person's computer, a folder as a zip without `.git`, `node_modules`, build output, `.env*` and key files; the bridge reads it and sends the bytes itself, so they never pass through the model) or a `text` with its `filename`, and answers the id. `attachmentIds` on `work_item_create`, `edit_work_item`, `work_item_propose` and `product_work_create`, a plan's `Files:` line, or `attachment_add` puts it on a work item. `file_read` gives text in parts, a picture, a zip's list or one file inside it. `file_download` is the bridge's own and saves the original where the person approves. `file_remove` takes only a file attached to nothing |
| `cr_files_refresh` | A change request keeps the files its request had when it started. This records the request's files as they are now; the next step reads them |
| `work_item_proposal_read`, `_accept`, `_file`, `_decline`, `_reconsider` | The person's decision on a work item proposal, under `work.edit` |
| `step_ins_list`, `step_in_open`, `_note`, `_offer`, `_carry_on`, `_close`, `_delete` | Stepping into a run (`headless` and hosted), as on the change request page |
| `ticket_session_read`, `_start`, `_submit`, `ticket_workspace_open` | The hosted session of a ticket, and the person's own worktree for a `user_session` ticket |
| `dispatch_settings_set`, `dispatch_release`, `in_flight_areas`, `in_flight_history` | The dispatcher's controls and what is in flight |
| `customer_releases_read`, `customer_release_record` | What was released to a customer, and recording a release |
| `known_facts_list`, `known_fact_decide`, `known_fact_retire`, `intake_question_level` | Known facts (`_docs/features/known-facts.md`) and how much intake asks |
| `areas_suggest`, `area_sync_status`, `area_sync_retry`, `forwarded_question_send`, `forwarded_questions_read` | Product areas' suggestions and synchronization; a question forwarded to the customer |
| `cr_tool_calls`, `cr_step_files`, `cr_review_evidence`, `redo_history`, `run_baselines` | Run reads the web shows: a step's tool calls, the files it touched, what a reviewer decided on, earlier redos, and what runs usually cost |
| `setting_set`, `setting_clear`, `setting_history`, `settings_unresolved` | One setting at one scope, under `rogo.admin`; reading is `settings_read` |
| `agent_options`, `agent_create`, `agent_delete`, `assignments_apply_defaults` | What an agent can be made of, creating and deleting one, and filling the steps that have no global agent |
| `capabilities_list`, `capability_add`, `_change`, `_remove` | One functional area across a customer's repositories |
| `provider_kinds`, `provider_add`, `provider_change`, `model_entry_add`, `model_entry_change`, `model_uses_list`, `model_use_set`, `model_rates_list`, `model_rate_set`, `model_rate_remove` | The Providers and Model uses pages. No tool takes a key: it stays in the environment, and `keySet` says whether it is there. A provider's headers are not answered |
| `subscription_change`, `_clear_cooldown`, `_refresh_usage`, `_release_leases`, `subscription_figures` | The Subscriptions page and its month |
| `person_invite`, `person_grant`, `person_grant_remove`, `systems_list`, `system_add`, `system_change`, `hooks_list`, `hook_change`, `hook_remove`, `hook_test`, `hook_redeliver` | People and their roles, Systems and their hooks. A hook is added on the web only, because its secret is shown once |
| `repositories_list`, `repository_register`, `repository_edit`, `repository_delete`, `repository_area_map`, `org_edit`, `org_delete_preview`, `org_delete` | Repositories and the client, customer, product and project tree, through `OrgSetup`. A delete takes the name and the counts `org_delete_preview` answered, so the approval prompt shows what goes with it, and is refused `STALE` when either changed since |
| `notifications_list`, `notifications_mark_read` | The caller's own notifications |

A System is refused all of these but `cr_files_refresh`, which acts alone when the policy allows. **A person's session can do what the person can do on the web**,
and `route-tools.int.spec.ts` holds it: every route a person can reach names its tool or the reason
it has none (`test/_helpers/route-tools.ts`), and a tool that stands for a form has the form's
fields or a reason for each one left out (`form-fields.ts`). A new route or form field without
either fails the gate.

A proposal's proposer is `{ kind: 'system', id, name }` or `{ kind: 'person', sub }` on a person's
page; model output replaces a person's identity with `you` or `person N`. Accepting a person's
work proposal records the accepting person as author and the proposing person's subject as
reporter. Person proposals write no `work.signal.proposal_decided` hook signal; that signal
continues to carry a System uuid only.

Newly personal reads (`work_item_proposals`, `pending_approvals`, both signal feeds and
`assignments_effective`) are marked `editorOnly`: opening them here does not add them to any
conversation purpose. Conversations keep their existing mounted lists and approval cards.

**The client: `rogo-mcp`.** A stdio MCP server the person's harness runs
(`apps/api/src/platform/features/mcp/editor/`, an HTTP client of the api that imports none of it —
depcruise `editor-bridge-is-a-client`). It connects to `<api>/api/agent-tools/mcp`, re-serves the
api's tools under their own names and schemas, adds the seven `answer_*` tools, and serves
`file_upload` and `file_download` itself, since they read and write the person's computer.
Where the session is on another computer than the bridge (`rogo-mcp` on mac02 runs prod's bridge on
mac01 over ssh, on mac01's sign-in), `--files-host <computer>` has the bridge read and save the files
there, through `ssh <computer> rogo-mcp files` (`editor/files/files-elsewhere.ts`): the checks for
secrets and size run on that computer, and no sign-in is needed on it.

| Command | Does |
|---|---|
| `rogo-mcp serve --env <env> --client claude_code\|codex` | the stdio server a harness runs; JSON-RPC only on stdout |
| `rogo-mcp login` / `logout --env <env> --client …` | Auth0's device flow on a `device` profile; the refresh token in a private file per api URL, `~/.config/rogo-core-mcp/credentials/<hash>.json` (folder 0700, file 0600; `editor/file-store.ts`), updated under a lock beside the credential. A bridge that starts signed out reconnects after login and announces the refreshed tool list; `logout` deletes it and revokes the token |
| `rogo-mcp tools --env <env> --client …` | the tools this person is offered, then the `answer_*` tools |
| `rogo-mcp ask <skill> [n] [repository] --env <env> --client …` | one answer's block on stdout, as the skill's `answer_*` tool renders it |

`--env` selects `profiles.ts`'s URL and authentication-mode table: `local` (`:19301`) and `develop`
(`:19321`) on `AUTH_BYPASS` (no header; the caller is `dev-bypass-user`), `prod` and `local-auth`
(local on `AUTH_BYPASS=false`) on the device flow, `e2e` (`:19401`, the bridge's e2e spec). `--client`
has no default. Device profiles read `AUTH0_ISSUER` (or `AUTH0_DOMAIN`), `AUTH0_AUDIENCE` and
`ROGO_MCP_AUTH0_CLIENT_ID` from the editing checkout's `.env`, located from the module rather than
the current directory; process environment values override it. There is no embedded Native
client id. The configured issuer and audience must match the selected API.
`.env.example` uses audience `https://api.rogorails.com`.

The Native application must enable Device Code, Refresh Token and refresh-token rotation; its
API must allow offline access. Enable only connections with closed sign-up while
`EveryoneGrants` gives every signed-in person access to every customer. Verify real sign-in and
refresh on `local-auth` with `AUTH_BYPASS=false` before using the production profile. One login
serves both clients: the credential file and refresh lock are keyed by API URL, not client. The
credential is a file, not the macOS Keychain, because over SSH (VS Code Remote-SSH, where the
harnesses start `serve`) the login Keychain is locked — the same reason Claude Code and Codex keep
theirs in `~/.claude/.credentials.json` and `~/.codex/auth.json`. The Auth0 settings, and the error
each missing one gives, are in `_docs/deploy.md` ("First bring-up", the Auth0 rows).

To use `local-auth`: `AUTH_BYPASS=false docker compose up -d --no-deps api` (local's api alone;
`rogo-local` answers 401 meanwhile), `rogo-mcp login --env local-auth --client claude_code` once,
then reconnect `rogo-local-auth` in the harness (`/mcp` → Reconnect in Claude Code; a new Codex
session) — a server started before the login offers only the `answer_*` tools. Back to bypass:
`docker compose up -d --no-deps api`.

Who answers the editor's ask is the harness's own setting. Claude Code: `permissions.ask` prompts
in every mode but bypass. Codex: `default_tools_approval_mode = "prompt"` turns every act into an
approval request, but in Codex's **Auto-review** mode (`approvals_reviewer = auto_review`) its
guardian model answers it, not the person; switch the session's permissions off Auto-review to be
asked yourself.

The harness configs pass `--env` and `--client`: this repo's `.mcp.json` holds
`rogo-local`, `rogo-local-auth`, `rogo-develop`, `rogo-prod` with `--client claude_code` (checked by
`pnpm lint:skills`); Codex's `~/.codex/config.toml` the same four with `--client codex`. Both run
the box's `~/bin/rogo-mcp` (`_docs/deploy.md`, "Box state vs repo state"). A sign-in that is gone
answers `UNAUTHENTICATED` with the line `I need you to: rogo-mcp login --env <env> --client <client>`; an api down at
start leaves the `answer_*` tools served, each reporting the connection error.

**The `answer_*` tools and the question skills.** Each answer composes the api's reads
(`change-requests/core/agent-interface/answers/compose.ts`), parses every result with its schema in
`@rogo/api-schemas` and renders one fixed block (`answers/block.ts`, `cr.ts`, `env.ts` beside it):
absolute UTC times, never an age, so two reads of a still change request differ only in the
`read at` line. A tool the api does not offer, or a result that fails its schema, names the tool and
the api's commit (`/livez`). The assembly is transport-neutral (model-step-tools 10.1): the editor
bridge (`platform/features/mcp/editor/answers/compose.ts`) reads over HTTP and hands in its edit
clone's Git facts; the `rogo-cr` catalog rows of the same names (`features/agent-interface/
chat-read-tools.ts`) read the catalog's own rows in process for the caller, each read held to the
caller's grants (`agent-execution/core/conversations/catalog-reads.ts`), so Ask, step-in and run
copy print the same blocks — `answer_env` there says no edit clone is read. Beside them, `cr_checks`
(each local verification run's failures with whose they are — `attribution`: `candidate` the
change's, `baseline` the base's, `unknown` with the evidence that is missing — read from the run's
own recorded evidence, `onBase` beside it, and a check that failed once then passed as `flaky`; a
run recorded before that evidence is still read against the base's stored red,
`core/verification/cr-checks.ts`) and `rogo-ops`' `settings_read` (a setting by key or words, its value in force and
where it is changed, `platform/core/settings/settings-read.ts`).

A new Delivery Ask about a change request starts with a read-only diagnosis. Returning to an
existing thread keeps its history. Enter `/cr why` to refresh it or `/cr why 7` to look
one up in the current instance. If several repositories share the number, name the repository.
The read-only `cr_why` tool uses the same `cr.view` scope as `explain_cr`. It brings the
failure and its evidence together with the current wait, check summary and document index.
Ask follows those records through the available reads to explain the cause, give one example,
assess how Rogo handled it and suggest a fix. Asking for a diagnosis takes no recovery action.

| `answer_*` | Skill | Reads |
|---|---|---|
| `answer_cr_now` | `cr-now` | `find_cr` → `explain_cr`; `cr_logs` (5 lines) when the cause is `step_failed` or `quiet`. Under `says`, a `run` line from `explain_cr.attempt` (`end_turn · 61 turns · 1 submit · $3.70`, then `· failed after the run` when it did) and a `cause` line (the innermost `problem.causeChain` message, its `[code]` when it has one), each only when sent. The `errors` line names the newest 5 of `cr_logs`' `groups` and counts the rest, else groups the 5 `lines` |
| `answer_cr_reviews` | `cr-reviews` | `find_cr` → `explain_cr`, `cr_documents`, `cr_timing` |
| `answer_cr_timing` | `cr-timing` | `find_cr` → `cr_timing`, `cr_audit` (cost) |
| `answer_cr_changes` | `cr-changes` | `find_cr` → `cr_changes`, `explain_cr` (PR) |
| `answer_cr_errors` | `cr-errors` | `find_cr` → `cr_logs`: its `groups` (every line read, newest first, `groupsFolded` and `groupsOmitted` counted) when sent, else its `lines` grouped by the same `groupLogs` — by service, level, message and the error's type and first line, one example message per group; a failed attempt logged by both `activity.attempt.failed` and the SDK's "Activity failed" is shown once |
| `answer_env` | `env-now` | `deployed`, `deployment`, `system_status`, `subscriptions_list`; the deployed line as short SHA · build date · description when the image history has that SHA; the deployed commit against the edit clone's `origin/develop` / `origin/main` as last fetched |
| `answer_waiting` | `waiting-now` | `whats_waiting`, `list_crs` |

The skills are this repo's `.claude/skills/<name>/SKILL.md`, copied to `.agents/skills/` for Codex
by `pnpm skills:sync`; `pnpm lint:skills` holds the two equal and every `answer_*` a skill names
to the bridge's table. Each takes `<CR number> <local|develop|prod> [repository]` (`env-now`,
`waiting-now`: the environment). A missing environment gets one question and no tool call; the
block is printed first, verbatim, then at most three bullets, digging only with the same server's
read tools — never Docker, the database or Loki for a change request.

---

## 7. The action-audit context

Every act built on the shared mechanism carries an `ActionAuditContext`
(`shared/core/domain/action-audit.ts`):

| Field | Means |
|---|---|
| `tool` | the interface's tool |
| `decision` | `alone` (the policy let it act) or `approval` (a person approved) |
| `reason` | the agent's reason; scrubbed and capped on its way into the fact |
| `requestedBy` | the System, `system:<id>`; a person through a conversation, `via:<conversationId>:<sub>` (§12); an editor person, `via:editor:<client>:<sub>` (§6.8) |
| `approvedBy` | the approving person's subject; null when acting alone |
| `requestId` | the approval request; null when acting alone |
| `executionId` | the durable id the mutation ran under |
| `outcome` | `done`, `reused`, `refused` or `failed` |
| `via` | a person through a model: `{ conversationId, model }` (the session's model, stored on the request, so an approval after a restart still names it) or `{ editor }`; absent for a System |

The services take it as an optional last argument and write it as the `agent` field
(`@rogo/audit-events`' `AgentAction`; conversion in `platform/core/audit/action.ts`) on their own
audit line. A caller without one, such as a person's route, the Dispatcher or a timer, writes its
line exactly as before.

| Audit line | Written by |
|---|---|
| `cr.control_requested` | `sendControlSignal` (pause, cancel, resume) |
| `cr.redo_requested` | `CrRecovery.redoFrom` (`retry_step`, `redo_from_step`, `restart_cr`, a gate `reject`, the CR page's Redo and Restart), once when the redo is made |
| `cr.reconcile_requested` | the reconciler (`reconcile_cr`, and the ticket-decision service's reconcile) |
| `cr.recovery_requested` | `recover_cr`'s operation and the one redo, for every answer: done, reused or refused. Kind `redo` (cause `redo`) for a redo, `terminate_and_restart` for `recover_cr`'s restart; `restart_failed` (cause `failed`) is only in lines written before the one redo |
| `agent.action_taken` | the fallback: when the service wrote no line of its own (dispatch, intake, drafts, conflicts, sessions, …), the shared act mechanism writes this one, with the tool, the subject and the `agent` context. The work item services write it themselves (§10.5) |

Each shared act writes one line. Read them with `pnpm logs audit <changeRequestId>`.

The shared editor act records `decision: 'approval'`, with requester and approver identifying
the same person. Card-less editor acts call their existing person service paths and keep those
paths' own attribution; they do not manufacture a shared approval-audit context.

---

## 8. Workflow recovery: `recover_cr`

`recover_cr` is real workflow recovery for the two causes that nothing on the CR page clears. It
is always gated. The operation is `core/agent-interface/recovery.ts` (`getCrRecovery()`). It is
not `reconcile_cr`, which only reconciles tickets.

The call is refused at once, with no request filed, when neither cause holds (`NO_CAUSE`, 409) or
when `cannot_replay` has no `action` (`ACTION_REQUIRED`, 400). Its fingerprint is the cause and
the run it holds in.

When approved, the operation re-checks everything live:

- the change request is running;
- the workflow's current run is the one named (`expectedRunId`; otherwise `STALE`);
- the cause still holds, decided by the in-flight view's own rules on fresh facts and a fresh
  `health()`.

Other refusals are `TEMPORAL_UNREACHABLE`, `NOT_STARTED` (a draft), `TERMINAL`, `NO_DEFINITION`
and `RATE_LIMITED`. Every answer is one `cr.recovery_requested` line.

An interrupted recovery is finished, not repeated. If the named run is already terminated when
the call runs again (the earlier execution got that far), the operation skips the terminate and
goes straight to the cancel or the restart. If the run closed some other way before it could be
terminated, the answer is `STALE`. How recovery tells what already happened is in §6.4.

### `cannot_replay`

The run's workflow task fails on every replay, so a signal, including a cancel, never runs. The
run is **terminated** (`TemporalWorkflowEngine.terminate`, under
`shared/infrastructure/temporal/`). What happens next depends on `action`:

- **`cancel`**: the change request is cancelled the way the workflow's own cancel would do it.
  The row is set `cancelled` with its `cr.state.changed`, pending tickets are cancelled,
  `cr.workflow.cancelled` is published (the run record seals on it). The worktree and branch are kept for the failed grace
  (`CR_REAPER_FAILED_GRACE_DAYS`) so the change request can be redone; the leftover reaper in the
  worker removes them, and the rest, once it has passed.
- **`restart`**: the one redo below from the first step, once the cause is re-checked: its own
  terminate (with `recover_cr`'s reason), its wait for the running attempt, the old run's pending
  tickets cancelled, a redo request for the first step filed and prepared (`prepareRedo`: the
  branch reset, the phases superseded), and a **new run** under the same workflow id, on the
  definition and settings frozen at the change request's start. Refused as the redo is
  (`NO_WORKTREE`, `BUSY`, …) before anything is terminated where it can be. Its answer and audit
  keep the kind `terminate_and_restart`.

**Generations.** A change request has one workflow id for life, `cr-<id>`. Event ids
(`<workflowId>:<seq>`) and activity record ids (`<workflowId>/<activityId>`) derive from it, and
`event_log.event_id` is unique. A restarted run therefore carries its **generation**
(`core/domain/workflow-generation.ts`), passed in the start's memo and in each activity's first
argument. Its event ids are `cr-<id>~g<n>:<seq>`, and its record ids are
`uuid5('cr-<id>~g<n>/<activityId>')`, so neither collides with the old run's. A first run has no
generation and derives exactly what it did before, which leaves the replay corpus untouched. The
memo also names the replaced run (`restartOf`), so a repeat that finds such a run answers
`reused`.

### The one redo: `redoFrom`

Every way back to a step is one operation, `CrRecovery.redoFrom(crId, { stepKey, expectedRunId,
instructions, updateBase, previewToken, by, audit })` (`core/agent-interface/recovery.ts`): the CR
page's Redo and Restart, `redo_from_step`, `restart_cr`, a gate `reject`, `retry_step` and the
Dispatcher's design redo. The step is named by its state key, `cr/<stepId>` or
`phase:<phaseId>/<stepId>`. There is no signal redo any more: no redo is sent to a running
workflow.

1. **Repeat or stale.** An execution id that already filed a redo, with the run since replaced,
   answers `reused`; so does a current run whose `restartOf` is `expectedRunId`. Any other run in
   its place refuses `STALE`.
2. **Refusals before acting** — `redoRefusalOf` (`core/pipeline/redo/refusal.ts`), the decision the
   preview (`GET …/redo/preview`, `redo_preview`) and every tool's call-time check share, so a
   preview is never shown for a redo that would be refused: `NOT_STARTED` (no state record, or a
   draft), `COMPLETED` (its work has landed; a new change request redoes it), `NO_DEFINITION`,
   `NO_SUCH_STEP`, `PREDECESSOR_NOT_FINISHED` (a step before it is neither done nor skipped; the
   step the change request is on always passes) and `NO_WORKTREE` (gone after the failed grace).
   A `previewToken` that no longer matches throws `PREVIEW_CHANGED` before anything is terminated.
3. **Terminate and wait.** An open run is terminated (no cause is needed), and its running
   attempt is waited for — a terminate reaches an activity only at its next heartbeat, and the
   redo resets the branch — for at most the change request's heartbeat timeout; else `BUSY`, and
   asking again waits again.
4. **The next generation.** Pending tickets cancelled, the redo request filed (once per execution
   id) and prepared (the branch back to before the step; at or before the phases, the phases
   superseded; inside a phase, that phase and every later one reset), the state cleared from that
   step on (`clearFor`'s `recover_restart`) and reserved as the next generation's seed, and a new
   run started at that step with every step before it kept. A failed or cancelled change request
   comes back active this way. A redo interrupted between its reservation and its run's start is
   finished by the next call.

**What a redo deletes and what a restart keeps.**

- A redo from a later step carries on in the current run and deletes what it replaces: every
  attempt from that step on, with its transcripts, turns, documents and tickets, and the run
  steps and review rounds that held them. The step starts again at round 1. From a step inside a
  phase that is the rest of that phase, every later phase and the CR steps after the phases — the
  list `redo_preview` shows (`replayedSteps`). Example: design, plan review and implementation
  have run; redo plan review. Design keeps its attempts and turns; plan review and implementation
  have none until they run again.
- A redo from the first step — Restart, `restart_cr`, `recover_cr`'s restart — opens a new run and
  deletes nothing. The earlier run is closed and kept with its attempts and transcripts
  (`closeEarlierRuns`); the page shows only the current run and opens the earlier one as an
  earlier run. A restart whose update from the base conflicts opens no run, so it clears as a redo
  does.
- The steps of the next run are built from the definition it starts on (`clearFor`'s
  `recover_restart` with that definition's rows): a step id today's definition gives another kind
  starts as that kind, a step it no longer has is dropped. The dropped step's attempts go with
  it: the redo names the current run's steps its seed no longer holds (`droppedRunSteps`, read
  from the store), so a repeat after a crash between the seed and the redo stamp names them again.
- The store picks the attempts to delete inside the write that removes their rounds
  (`redoClearedAttemptIds`): those of a removed round, those with no round filed under a cleared
  step key, those of a superseded phase. An attempt start checks its run and round and inserts
  under the same lock, so a late retry of a deleted attempt is refused. An earlier run's attempts
  and the intake's are never among them.

**Restart** is Redo from the first CR step (`POST /:id/restart`, `restart_cr`), for any started
change request that is not completed. The route takes an optional `{ expectedRunId }` (the run
the page showed; absent, the current run); a refusal is `409 RESTART_REFUSED`. A change request
with no state record (stranded on an older workflow version) is the exception: it goes back to a
draft with its intake kept and starts again (`restartStrandedCr`), since the redo needs a state
record.
Either way it starts over on the latest target branch
(_plans/conversation-windows-and-detail-level.md, Phase 6): the branch is reset to
`origin/<targetBranch>`'s head with the brief and the intake documents carried onto it in one
commit, the base is recorded, and nothing is pushed until the run's first commit, which is forced
over the head origin had (the push lease, `refs/rogo/push-lease/<branch>`), so the open pull
request never gets a head already in its base.

A cancel — the workflow's own, or `recover_cr`'s — keeps the worktree and branch for the failed
grace, so a cancelled change request can be redone.

### `not_picked_up`

A step was scheduled and no worker started it. The api has no Docker socket, so it cannot restart
a container. Instead it records a **worker restart request** (`shared/core/ports/WorkerRestart.port.ts`;
Redis key `rogo:worker:restart:<task queue>`, `RedisWorkerRestart.ts`):

- The worker polls the key every 5 s (`watchWorkerRestart` in `worker.ts`). When it sees a request
  newer than its own boot, it shuts down the way SIGTERM does (drain, close, exit 0), and its
  compose restart policy brings it back.
- There is one key per task queue, so a `worker-prev` draining the old queue is not restarted.
  Each stack has its own Redis (develop uses database 1).
- At most one request per 10 minutes (`WORKER_RESTART_EVERY_MS`). A request under the last
  request's execution id is `reused`. Both are decided by compare-and-set, so two racing approvals
  restart the worker once.

**Per-stack caveat.** A worker exits on a restart request and comes back only if its compose
service has a restart policy.

| Stack | Worker `restart:` | After `recover_cr` on `not_picked_up` |
|---|---|---|
| prod (`docker-compose.prod.yml`) | `unless-stopped` | comes back by itself |
| develop (`worker-develop`) | `unless-stopped` | comes back by itself |
| local (`docker-compose.yml`) | none | **stays down**; start it again (`pnpm worker:restart`) |
| e2e (`docker-compose.e2e.yml`) | none | **stays down** |

---

## 9. Signals

### 9.1 The types

| Signal | Raised by |
|---|---|
| `cr.signal.needs_you` | `ticket_review`, `ticket_task`, `ticket_session`, `ticket_editor`, `ticket_ask`, `gate_parked`, `session_capped`, `base_conflict`; and `step_failed` that is **not** infrastructure |
| `cr.signal.stuck` | `quiet`, `paused_long`, `stepped_in_long` |
| `cr.signal.failed` | `step_failed` whose failure class is `infrastructure` (one that `retry_step` may retry alone) |
| `cr.signal.stranded` | `not_picked_up`, `cannot_replay` |
| `cr.signal.ready` | `draft_ready`, `after_ended` |
| `cr.signal.ended` | the workflow failed or was cancelled (`outcome`) |
| `cr.signal.finished` | the workflow completed (`prUrl` when there is a PR) |
| none | `owner_hold`: the product owner holds it on purpose; state `held`: the system status covers outages; `stepped_in`: the person who stepped in is there (a model's question is a ticket, never a step-in; `_plans/mvp-rework/04-join-any-session.md`) |

A `step_failed` of any other class, or of none, still waits on a person, because `retry_step`
needs approval for it. That is why it is `needs_you` and never silent. The map is
`core/agent-interface/watch.ts`; facts give each cause its signal kind (`signalCauseOf`).

### 9.2 The payload: `CrSignalData`

`change-requests/core/domain/workflow.ts`, `crSignalDataSchema` in `@rogo/api-schemas`. It
contains scalars only and never record content (`rule.bot-hooks-signed-and-scoped`):

| Field | |
|---|---|
| `signalId` | the outbox row; also the event's `eventId` |
| `changeRequestId`, `customerId` | |
| `state` | the in-flight state; `done` for an ending |
| `causeKind`, `causeKey` | null on `ended` and `finished` |
| `suggestedTool` | `nextAction.tool` from the facts |
| `approvalRequestId`, `approveUrl` | an approval request pending on the change request when the signal was written, and its web page; null without one |
| `outcome` | `failed` or `cancelled`; on `ended` only |
| `prUrl` | on `finished` only, when there is a PR |

### 9.3 Cause keys: one signal per cause

- A cause's signal is keyed by the cause key (§3). The watch writes nothing when the change
  request's newest signal already has that key. So a ticket's `cr.human.requested` and its
  `cr.changed` with reason `ticket.opened` are one cause, and one signal. Another ticket, the next
  gate round or the next failed attempt is a new key, and a new signal.
- A change request that `recover_cr` restarts into a new run and that strands again on the same
  step is a new key (its `workflowRunId`), and a new `cr.signal.stranded`. A step that goes quiet,
  makes progress and goes quiet again is a new key (its `quietSince`), and a new
  `cr.signal.stuck`.
- An ending is keyed `<cr>:<outcome>:after=<the change request's newest signal id before it, or ->`.
  The same ending seen by its event and by the sweep is one signal, and a change request redone and
  ended again is signalled again.

### 9.4 The outbox, the consumer and the sweep

- **Outbox.** `platform.agent_signal_outbox` (`platform/core/agent-signals/SignalOutbox.port.ts`,
  `platform/infrastructure/data/prisma/PrismaSignalOutbox.ts`), shared with the work tracking
  interface's `work.signal.*`: a row names its subject (change request, work item or proposal) and
  the change request it concerns, when one; this interface reads, relays and lists only its
  `cr.signal.*` rows (`cr-signal-rows.ts`). The row is written once under its unique cause key,
  before it is published, so a second source of the same cause writes nothing. The relay publishes
  unpublished rows to `rogo:events` with the row's id as the event id, which bot hooks deduplicate
  on. Failed tries are counted on the row (`attempts`, `lastError`). Only one process publishes at a
  time, under an advisory lock. Boot runs the relay once, so a crash between the write and the
  publish is published on the next start.
- **Consumer.** `rogo-agent-signals` (`infrastructure/events/AgentSignalConsumer.ts`) reads
  `cr.human.requested`, `cr.changed` with reason `ticket.opened`, `cr.blocked`,
  `cr.gate.max_cycles` and `cr.workflow.completed | failed | cancelled`. It ignores everything
  else, including its own `cr.signal.*`. Each event re-reads its change request (the in-flight item,
  or its ending) before the watch decides. The group is created at `$`, and a failure is logged and
  acked, never left pending.
- **Sweep.** Every `agent-interface.signalSweepIntervalMs` (default 60 000; 0 turns it off), the
  sweep runs the watch over every customer's work in flight. This catches the time-based causes
  (`quiet`, `not_picked_up`, `cannot_replay`, `paused_long`) that no event announces, and any cause
  whose event was read too early. It also runs over the change requests that ended since its last
  pass, so a missed terminal event is still signalled. Then it publishes what is unpublished.
  Nothing in the signal path throws to its caller; the sweep is the backstop.

### 9.5 `recent_signals`

A bot that missed a hook reads the outbox back, newest first. It can filter by change request,
type and `since` (limit up to 200), and the result says when older signals match too. Each row is
what its hook carried, plus `publishedAt`.

The editor offers this read with `customerId` under `cr.view`. The guard selects or checks one
customer and any named change request; a person with no selected customer gets `NO_CUSTOMER`,
and a foreign subject or customer is refused. The operations System may omit `customerId` to
keep its existing feed across customers, or name one to filter it.

### 9.5.1 `cr_wait`: waiting where no hook reaches

A hook needs an endpoint; an agent in an editor or a script has none. `cr_wait` is its pull: one
call that waits on one change request (`waitForCr`, `core/agent-interface/wait.ts`) and returns on
the first new `cr.signal.*`, a move of its cause key, step (activity type, phase, cycle) or state,
the timeout, or the call's abort (the MCP request's own signal, passed to the tool's `run`). Signals
cover parks, stuck, failed, ended and finished, not "the step moved on", so the wait also wakes on
the facts. It polls every 3 s: the outbox from the cursor, and the change request's CR store
version, re-reading the facts (`explain_cr`'s, so a cause keys alike everywhere) only when that
moved. The cursor is `{ at, seenIds }`: the outbox's `since` is inclusive, so a row at `at` whose id
was told is dropped and none is repeated or lost, two signals in one millisecond included. The
default wait (50 s) stays under the 60 s an MCP client gives a call; a longer one (at most 290 s,
under Node's 300 s request timeout) needs the client's tool timeout raised (Codex
`tool_timeout_sec`).

### 9.6 Delivery through bot hooks

The `cr.signal.*` types are in `HOOKED_EVENT_TYPES` (`run-insights/core/bot-hooks/domain.ts`) and
`hookedEventTypeSchema`. `BotHookConsumer` turns them into deliveries like any other hooked event:
signed with `X-Rogo-Signature`, retried, redeliverable, with `X-Rogo-Delivery` as the idempotency
key. A signal's body links `changeRequest` (`/api/change-requests/<id>`) and, when a request is
pending, `approvals` (`/api/agent-approvals/<id>`). `data.approveUrl` is the web page a person
opens.

**The operations System may hold a hook.** Until this feature, hooks refused it.

- A subscription's `customer_id` is nullable. `create` copies the System's customer, so the
  operations System's subscription has none. A built-in System (the Dispatcher) has no customer
  either but is not the operations System: `create` refuses it (`BUILT_IN`, 409).
- One scope function, `deliversTo(subscription, system, customerId)`, serves both live delivery
  and redelivery. The System must be active, and its customer must equal the subscription's. A
  null-customer subscription then receives **every** customer's events of its types, while a
  customer's System still receives only its own customer's. A null-customer subscription on a
  customer's System, or on a built-in System, receives nothing, and a redelivery to an inactive
  System queues nothing.
- `HookBody.customerId` is the event's customer. It is null only on a `ping` to the operations
  System's hook.
- `PrismaBotHookStore`, `InMemoryBotHookStore` and `BotHookStore.contract.ts` agree that
  `activeFor(customerId, type)` also returns the null-customer subscriptions.
- The Systems page shows the operations System and lists every hookable type from
  `hookedEventTypeSchema`.

### 9.7 The seeded hook on local and develop

`seed.ts` (`seedOperationsHook`, `prisma/seed-ops-hook.ts`) gives the operations System one
subscription per stack. It covers every `cr.signal.*` and every `work.signal.*` type
(`OPS_HOOK_EVENTS`) and posts to rogo-bots' hook receiver
at `http://host.docker.internal:18711/hooks/rogo` (the `bot-hooks` service, published on
127.0.0.1:18711).

| | |
|---|---|
| Where | `rogo-local` and `rogo-develop` only (`ROGO_STACK`). Never in production, never on e2e (`ROGO_SEED_SAMPLE_REPO=true`; e2e specs use a fake endpoint) |
| Identity | a fixed subscription id per stack (`…0311` local, `…0312` develop) |
| Secret | `ROGO_OPS_HOOK_SECRET` when the stack sets it; otherwise `rhs_` + base64url(HMAC-SHA256(the bot-hooks seal key, `"rogo-ops-hook:<stack>"`)). The seal key is `BOT_HOOKS_SECRET_KEY` or `bot-hooks:<HEALTH_TOKEN>` |
| Re-seeding | creates the hook once. It never rotates the secret and leaves the URL, events and `active` as they are, so a Systems-page edit survives. A missing signal type is logged, not added: a hook row made before `work.signal.*` existed gains those types on the Systems page |

`pnpm ops-hook:secret` prints the stack's secret for rogo-bots' `$SERVICE_DIR/.env`. Run it in
the stack's api container: `ROGO_CR_ENV=local pnpm ops-hook:secret` for local
(`ROGO_LOCAL_HOOK_SECRET`), and without the variable for develop (`ROGO_DEVELOP_HOOK_SECRET`). It
also opens the stored hook's secret and says whether the two agree.

rogo-bots identifies the stack by which secret verifies the signature (`stacks.yaml`). That
chooses the Hermes route (`cr-signal-local` or `cr-signal-develop`, profile `release`, delivered
to Telegram; each route takes both `cr.signal.*` and `work.signal.*`), the MCP servers (`rogo-cr` +
`rogo-work`, or `rogo-cr-develop` + `rogo-work-develop`) and the link origin. A `ping`
reaches Telegram through the `rogo-ping` route as a test message.

**Production** has no seeded hook. It gets one the way any prod System does: registered on the
Systems page against a reachable receiver, with the secret (shown once) kept in the bot's env, and
proved with the hook's Test button (`POST /api/systems/:id/hooks/:hookId/test`).

---

## 10. Work tracking: `rogo-work`

The work tracking counterpart of the change request interface: tools and signals that let the
operator's bot see, explain and act on work items, their order and readiness, and work-item
proposals. It acts on no change request's run (retry, recover, pause, cancel, a gate): a work
item's next action names the `rogo-cr` tool for that, and nothing here duplicates it. Starting a
draft whose turn has come is the Dispatcher's (or `start_ready_draft`), and a draft that is ready
or blocked by an ended predecessor is signalled by `cr.signal.ready`; only `start_anyway`, past an
ended predecessor, is here.

Design and history: `_plans/work-tracking-agent-interface.md`.

### 10.1 Connecting

| | |
|---|---|
| URL | `POST /api/work-items/agent-interface/mcp` (mounted before `/work-items`) |
| Transport | as §2: `statelessServer` / `serve` from `platform/features/mcp/stateless-server.ts` |
| Server name | `rogo-work` |
| Caller | the operations System only. A customer's System gets 403 `OPERATIONS_ONLY` (`allowsSystems({ operations: true })`), a person 403 `SYSTEMS_ONLY` (`operationsSystemOf`) |
| Dev bypass | `x-rogo-dev-system: rogo-ops-dev` on a bypass stack, as §2 |

Every tool names the `customerId` it reads or acts on (the caller has none); one Rogo does not
know is refused `NOT_FOUND`, 404 (`UnknownCustomerError`). A refusal is an MCP tool error with the
status and code the work item routes answer (`httpErrorOf`, `features/work-items/http-errors.ts`);
anything else is `INTERNAL`, logged as `work_agent_interface.failed`. Results are written for a
model as in §2: a `says` sentence, ids and display numbers (`B-17`, `CR-51`), and on every work
item and change request a `nextAction` (`tool`, `server: rogo-work | rogo-cr`, `changeRequestId`,
`also`, `says`; `link` is always null, since work tracking cannot import `WEB_ORIGIN`).

**rogo-bots.** The `release` profile has `rogo-work` (local, `:14500`) and `rogo-work-develop`
(develop, `:34500`) beside `rogo-cr` / `rogo-cr-develop`, with the same bypass header, on the same
surfaces: `cli` and `telegram` (both), `api_server` (`rogo-work` only), and the webhook run (its
stack's `rogo-cr*` and `rogo-work*` pair); never `cron`. Each lists its tools exactly (`tools.include`). The
approval tools `pending_approvals` and `withdraw_request` stay on `rogo-cr`: they list and withdraw
the System's own requests whatever their subject.

### 10.2 Facts

Every tool reads a work item the same way: `workFactsOf(customerId, ids?)` / `factsOf` in
`work-tracking/core/agent-interface/facts.ts`. It is one batched read per customer, a fixed number
of queries whatever the count: the work items whole (`findByIds`, for their "Done when" lines),
their links (`linksOf`), the chain (`chainFacts`, one read of the CR workflow's summaries), and
their Epics' plan versions (`plansOf`). A `WorkItemFacts` holds the status, cancel reason and
`updatedAt`; its change requests in wave order, each with status, in-flight state, `started`,
wave, `covers`, `after`, `readiness` (`readinessOf`), `predecessors` (`predecessorsOf`) and
`planMoved` (`movedFor`, started CRs only); dangling links; the "Done when" lines and the
`uncovered` ones (`uncoveredLines`); `readyToClose` (`isReadyToClose`: open, every CR closed, at
least one completed); the Epic's `planVersion`; and `lastMovement`, the newest `updatedAt` of its
CRs.

Nothing here decides readiness, ready to close or the uncovered lines: they are the work items
line's own rules, read (`rule.readiness-decided-once`). The read tools, the policy and the watch
all read these facts.

### 10.3 The tools

The table is `work-tracking/features/agent-interface/tools.ts` (`workAgentTools()`). Inputs and
results are Zod schemas in `packages/api-schemas/src/work-tracking/agent-interface/`. No tool
shares a name with a `rogo-cr` tool, so one bot holds both servers.

**Read tools: change nothing, need no approval** (`read-tools.ts`, `signal-tools.ts`; the store
reads they need are `core/agent-interface/reads.ts`)

| Tool | What it answers |
|---|---|
| `list_work_items` | One customer's work items, filtered by `kind`, `status` and `text` (a number like `B-17`, or title words), most recently updated first (`limit` 50, up to 200), each with its CRs counted by status and its next action |
| `explain_work_item` | One work item, by `id` or `number`: its own text in full (`sections`, what its form `settled`, its proposed approach as `guidance`, every "Done when" line), its CRs in wave order with status and readiness, what an ended predecessor is, the uncovered "Done when" lines, whether it is ready to close, whether its plan moved a started CR, the proposal it was filed from (`byWorkItem`) |
| `work_chain` | What it comes after and what comes after it (`orderOf`), each with status and CR counts, and its CRs in order with what each comes after and its readiness; plan moves only for a started CR |
| `whats_blocked` | The customer's drafts whose readiness is `ended` (a predecessor failed or was cancelled: a person starts it anyway or cancels it), and drafts that wait on a work item with no CR linked |
| `ready_to_close` | Open work items where `isReadyToClose` holds, each with its uncovered lines |
| `stale_work` | In Progress work items none of whose CRs moved in `days` (default 7), with the last that did; and In Progress ones with no CR |
| `similar_work` | The work item form's "Already in the list?" aid (`aids/similar-work.ts`), the client resolved from the customer. **Every call is a model call** and costs one; the answer is a suggestion |
| `recent_work_signals` | The `work.signal.*` sent, newest first, from the outbox (§10.8) |

**Act tools** (`act-tools.ts`). Each is built with the shared `actTool`, bound to this interface's
names, its policy (`workPolicyOf`) and an answer naming the `subject` (`{ kind: 'work_item', id }`);
each takes a `reason` and goes through the service its route calls, so the routes'
`allowsSystems` stay as they are.

| Tool | Decision | What it does | Service |
|---|---|---|---|
| `mark_done` | alone, or approval | Marks it Done | alone: `completeIfStillReady` (the guarded completion, §10.5); approved: `setWorkItemStatus` Done |
| `set_status` | always approval | To Do, In Progress, Done, or Canceled with a `cancelReason` its kind takes (`wont_do`, `duplicate` with `duplicateOfId`, a Bug's `cannot_reproduce`). The summary names the effect on successors: Done or Canceled on an item with no live CR makes them `ready` or `ended`, and the Dispatcher may then start or skip them | `setWorkItemStatus` |
| `edit_work_item` | always approval | Title, description, "Done when" (`acceptanceCriteria`), the kind's own text and its projects (`projectIds`, the full list; functional areas outside them are removed); only the fields named. At execute the full `WorkItemInput` is built from a fresh read with the fields applied and status, cancel reason and duplicate pinned, files kept, then `validateWorkItem` | `updateWorkItem` |
| `start_anyway` | always approval | Starts a linked draft past an ended predecessor and past an overlap warning, as the pane's Start anyway. Its subject is the draft's work item, which must be the customer's | `startLinked` with `anyway` |
| `order_after` | always approval | A comes-after edge (`edge.kind`: `change_request` → `changeRequestId` after `afterId`, the later a draft with a work item; or `work_item` → `workItemId` after `afterWorkItemId`), with an optional `note`. The subject is the later one's work item | `putChangeRequestOrder`, `putWorkItemOrder` |
| `remove_order` | always approval | Removes such an edge | `removeChangeRequestOrder`, `removeWorkItemOrder` |
| `link_change_request` | always approval | Links a CR by hand, with the lines it `covers` (`DW1`…) and, on an Epic, `after` | `linkByHand` |
| `unlink_change_request` | always approval | Unlinks a CR linked by hand | `unlinkByHand` |
| `convert_to_epic` | always approval | Makes a Request, Bug or Tech debt an Epic, adding `addProjectIds` | `convertToEpic` |
| `work_item_delete` | always approval | Deletes the work item, as the page's "Delete bug…" | `deleteWorkItem` |
| `work_item_duplicate` | always approval | A new work item from an existing one's text, "Done when" lines, projects and attachments, with optional `edits` — "re-create it" in one card | the work item service's create |

A call is refused at call time, with no request filed, only when its subject cannot be resolved
(an unknown work item, a CR with no work item or another customer's). Every other refusal of a
service surfaces when the request is approved (§10.6).

### 10.4 The policy

`work-tracking/features/agent-interface/policy.ts` is pure:
`workPolicyOf(tool, facts) → { decision: 'alone' | 'approval', reason }`. **Only `mark_done` can
act alone**, and only when all three hold:

1. the work item is ready to close (`isReadyToClose`);
2. every linked CR is `completed`: none failed or was cancelled;
3. no "Done when" line is uncovered.

Every other case of `mark_done`, and every case of every other tool, is `approval`. Done is the one
transition nothing else makes (linking already moves To Do to In Progress, the Dispatcher already
starts ready drafts), and these facts prove it.

**The replacement-CR choice.** A Request or Bug whose first CR failed and whose replacement
completed is ready to close under `isReadyToClose`, but the failed CR stays linked, so "every
linked CR completed" does not hold: closing it **always needs approval**. That is deliberate: a
person, not the agent, says the replacement delivered what the first one did not.

As in §5, an approval overrides these conditions only, never the checks the services make next to
their mutation (the version, the chain's cycle and customer checks, a link's repositories and
covers) nor the stored facts.

### 10.5 The guarded completion and the audit line

`mark_done` alone does not go through the plain status write. `completeIfStillReady`
(`core/work-items/complete-guarded.ts`) hands the store the facts the policy decided on
(`completionExpectationOf`, `core/work-items/completion.ts`): the work item's `updatedAt` and
status, its "Done when" lines, its links with what each covers, every linked CR's status, and the
dangling links. `completeIfStill` re-reads them in the transaction that writes Done (the work
item's row locked, its CRs' rows held for share) and writes only if they still match. The version
alone would not catch it: a link to an In Progress item does not move `updatedAt`, and a CR
restarted is not the work item's write. It also refuses facts that are no work item ready to
close (`closableOn`), however the expectation was built.

When something moved (`version`, `status`, `done_when`, `links`, `change_requests`), nothing is
written, and the act mechanism gathers and decides again, once (`again: true`). That second
decision stands: it closes alone on the new facts, files an approval request, or answers
`refused` with what moved. An approved `mark_done` writes through `setWorkItemStatus` with the
version just read: the person decided.

**Audit.** The work item services take the `ActionAuditContext` (§7) as an optional last argument
(`startLinked`: `options.audit`) and, given one, write the act's one line after the write took
effect: `agent.action_taken`, with the tool, the subject (`work_item` or `change_request`) and the
`agent` context, outcome `done` (`core/work-items/agent-act.ts`). The act then answers
`audited: true` and the mechanism writes no second line. A write that touched a CR (a link, an
order, a start) names it in the line's subject, so `pnpm logs audit <changeRequestId>` shows it; a
refused or failed act writes no service line, and the mechanism records it. A person's call
through the routes writes nothing new. A work-item act publishes no event of its own: its writes
signal `rogo:work-signals` as every work-item write does.

### 10.6 Staleness and refusals

Each request stores `fingerprintOf(tool, facts, target)` (`facts.ts`): always the work item's id,
customer, `displayNumber`, `title`, status and `updatedAt` (the approval page shows the first three
for a `work_item` subject, linking through `/work-items/open/<id>`, which switches to the item's
customer), its link set with each CR's status, the tool's target, and what the tool rests on:

| Tool | Also fingerprinted |
|---|---|
| `mark_done` | `readyToClose`, the "Done when" lines, the uncovered lines |
| `edit_work_item`, `convert_to_epic` | the "Done when" lines |
| `start_anyway` | the draft's readiness (kind and whom it names, never its times) |
| `order_after`, `remove_order` | the later CR's readiness, the plan version |
| `link_change_request` | the "Done when" lines, the plan version |
| `unlink_change_request` | the plan version |
| `set_status` | nothing more |

At approve the executor reads the facts again and compares (`assertFactsUnchanged`): any
difference is STALE (`result.code: 'stale'`, §6.2) and nothing is done. Otherwise it acts with the
`updatedAt` just read as `expectedUpdatedAt`.

A service's refusal becomes a `failed` request, nothing done, with the code in `result.refusal`
(the act's `refusal`, carried by `ApprovalExecutionError.code`): the domain's own code where it
names one, else the route's. The codes: `ORDER_CYCLE`, `NO_SUCH_ORDER`, `NOT_A_DRAFT`,
`NOT_LINKED`, `ALREADY_STARTED`, `OUTSIDE_CUSTOMER`, `OUTSIDE_ITS_REPOSITORIES`,
`ALREADY_HAS_A_CHANGE_REQUEST`, `AFTER_CYCLE`, `VALIDATION_FAILED`, and `STALE` (409) when the
service's own version check finds the work item written between the compare and the write. A 5xx,
or an error the routes do not map, is not a refusal: it is thrown, and recovery asks `effectOf`
(§6.4). Only `start_anyway` defines one (done when the draft is claimed); the rest default to
`not_done`.

### 10.7 Signals: `work.signal.*`

| Signal | When | `changeRequestId` | Suggested tool |
|---|---|---|---|
| `work.signal.ready_to_close` | An open work item is ready to close (`readyToClose`) | the CR whose end made it true; null when a link, an unlink or a reopen did | `mark_done` |
| `work.signal.plan_moved` | An Epic's newer plan version moves a started CR that has not completed or been cancelled | the moved CR | `dispatch_check` (`rogo-cr`) |
| `work.signal.stale` | An In Progress work item, not ready to close, quiet for `staleDays` | none | `explain_work_item` |
| `work.signal.proposal_decided` | A person accepted or declined a System's work item proposal, or an accept's filing finished | none | — |
| `work.signal.proposal_created` | A System proposed work (ticket triage, review follow-ups); `accept: auto` accepts on it | none | — |

None for a draft that is ready or blocked: `cr.signal.ready` (`draft_ready`, `after_ended`) owns
those causes, so the operator never gets the same message twice.

**Cause keys** (`core/agent-interface/watch.ts`, `proposals.ts`). A signal is written when its cause
key is not yet in the outbox; the outbox's unique key decides, not a comparison of facts before
and after.

| Signal | Cause key |
|---|---|
| `ready_to_close` | `ready_to_close:<workItemId>:<crId>:<crStatus>:<crTerminalMs>:<linkSet>:<reopenedMs>`: the CR that ended last (its `completedAt`, or its `updatedAt` for a failure or cancel; a restart ends again at a new time), a 16-hex digest of the link set with each CR's status, and when the item last left Done or Canceled (`work_tracking.items.reopened_at`, set by a trigger on the status write; 0 if never). A completion, a link, an unlink and a reopen are each a new cause; an edit of an item that stays ready is not |
| `plan_moved` | `plan_moved:<crId>:<version>`, the Dispatcher's key (`dispatch/core/rules/out-of-date.ts`): one per plan version that moves the CR |
| `stale` | `stale:<workItemId>:<quietSinceMs>`: the start of the quiet spell (its CRs' last movement, or with none its own last write). Movement starts a new spell, which signals again once it too is quiet that long |
| `proposal_decided` | `proposal_decided:<proposalId>:declined`, `…:accepted`, and `…:accepted:<workItemId>` for the filing. A filing finished twice (`fileIt`) signals once; a proposal reconsidered and declined again does not signal a second time |
| `proposal_created` | `proposal_created:<proposalId>`, written with the proposal in one transaction; a person's own proposal writes none |

**Payload** (`packages/api-schemas/src/work-tracking/agent-interface/signals.ts`,
`WORK_SIGNAL_DATA_SCHEMAS`). Scalars only: ids, display numbers, the state, counts; never a title,
description or "Done when" line (`rule.bot-hooks-signed-and-scoped`).

| Field | On |
|---|---|
| `signalId`, `customerId`, `causeKey` | every type. `customerId` is always present: a CR-less signal has no other way to find its hook's scope |
| `workItemId`, `workItemNumber`, `state` (the work item's status), `approvalRequestId`, `approveUrl` | `ready_to_close`, `plan_moved`, `stale`. The approval is the newest one pending on the work item when the row was written, else null |
| `changeRequestId`, `suggestedTool`, `changeRequestCount`, `uncoveredCount` | `ready_to_close` |
| `changeRequestId`, `changeRequestNumber`, `planVersion`, `suggestedTool` | `plan_moved` |
| `quietSince`, `days`, `changeRequestCount`, `suggestedTool` | `stale` |
| `proposalId`, `proposalKey`, `decision` (`accepted \| declined`), `workItemId`, `workItemNumber` (null on a decline or before the filing), `systemId` (the proposing System) | `proposal_decided` |
| `proposalId`, `proposalKey`, `fileInProjectId` (null when none is named), `systemId` | `proposal_created` |

The published event is a `WorkflowEvent` on `rogo:events` with `eventId`
`work-signal:<causeKey>`, `correlationId` `signal:<row id>`, the data as written, and
`changeRequestId` the subject CR or `''` (bot hooks read `''` as none; the event log stores null).

### 10.8 The watch, the sweep and the outbox

| Part | What |
|---|---|
| Consumer `rogo-work-signal-watch` | On `rogo:work-signals`, which every work-item write already signals (`signalWorkItem`: a link, an unlink, a status move, an edit, and `recordPlan`, so a plan rework is heard). A second group beside the Dashboard's and the Dispatcher's. A work item subject is read directly; a change request subject through its work item |
| Consumer `rogo-work-signal-events` | On `rogo:events`, for `cr.workflow.completed \| failed \| cancelled` and `cr.state.changed`, through the CR's work item |
| Sweep | Every `work-agent-interface.signalSweepIntervalMs` (default 300 000; 0 turns it off), recomputes every open work item of every customer: stale work no event announces, and any cause whose event was read early or never. Then it relays. One pass at a time across processes under a lease: the key `work_tracking.leases:work_signal_sweep` of `shared.sweep_leases` (`PrismaWorkSignalSweepLease` delegates to `ISweepLeases`, 10 min, taken when free, lapsed or its own; release A also claims the legacy row) |
| Stale window | `work-agent-interface.staleDays` (default 7; 0 sends no stale signal) |

Both settings are global and take effect after a restart
(`platform/core/domain/settings/work-agent-interface.ts`). Both groups are created at `$`: what
happened before they existed is the sweep's. `WorkSignalWatchConsumer` never throws: a failure is
logged (`work_signals.*`) and the message acked, and the sweep is the backstop.

For each touched work item (`core/agent-interface/signals.ts`, `WorkSignals`) the watch reads its
facts, hands `watchWorkItem` the facts, when each CR was linked and when its newest
`ready_to_close` was written, and writes one outbox row per cause key not yet there. Only an open
(To Do or In Progress) work item has signals.

**The outbox is shared** with the change request interface (§9.4):
`platform.agent_signal_outbox` through `platform/core/agent-signals/SignalOutbox.port.ts`.
A row names its `subject` (`work_item` or `work_item_proposal` here) and a nullable
`changeRequestId`. The work relay publishes only `work.signal.*` rows (`typePrefix`), on its own
lane (`exclusively(relay, 'work')`), so it never waits on the CR relay. It runs at boot, at the end
of every sweep pass, and after a touched work item wrote a signal. A failed publish is counted on
the row and retried by the next relay.

`proposal_decided` is not the watch's: `WorkItemProposals` builds the row and the store writes it
in the decision's transaction (`PrismaSignalOutbox.writeIn(tx, …)`), and the filing writes its own.
It is published by the next relay.

**`recent_work_signals`** reads the outbox back, newest first: filter by `customerId`,
`workItemId` (the work-item signals; a `proposal_decided` is found by customer or type), `types`
and `since`, `limit` up to 200 (default 50), and `truncated` when older ones match. Each row is
what its hook carried, with its cause key, `subject`, `publishedAt` and a sentence.

### 10.9 Delivery

The four types are in `HOOKED_EVENT_TYPES` and `hookedEventTypeSchema`, so the Systems page lists
them and `BotHookConsumer` delivers them as §9.6 describes. A CR-less signal's customer is the
`customerId` in its data. A customer System's hook receives its own customer's (a proposing
System hears its `proposal_decided`); the operations System's receives every customer's. The body
links `workItem` (`/api/work-items/<id>`, with `?customerId=` for a customer's hook), the
`changeRequest` when the signal names one, and `approvals` while a request is pending. The seeded
operations hook on local and develop takes the `work.signal.*` types (§9.7); the production hook
gains them on the Systems page after the release.

### 10.10 Plans in Rogo's work units: the `product` toolset's plan tools

Native plans declare `Rogo format: 2`. Product area definitions are independent of work items;
each standalone Request, Bug or Tech debt item names its complete `Product areas` set. The grid
is `Phase | Work item | Functional area | Depends on | Override`. Repository functional areas
remain code placement, separate from product-area links and the explicit execution project.
Use the plan-create skill's `templates/rogo-plan.md`. `parsePlanGrid` is the sole parser: callers
send whole plan text and path. The `product` toolset offers the tools below in the editor and Ask.
Reads require `work.view`; filing requires `work.edit` and its approval card. All repository,
product-area, work, dependency and check ids are customer scoped.

| Tool | Kind | Behavior and owner |
|---|---|---|
| `plan_context` | read | `PlanContextReader` returns product/execution scope, nested area ids/paths/content/open work, selected repositories, enforced depth, mappings and published code-map revisions, with a versioned digest. |
| `plan_grid_check` | read | Rules check scope, hierarchy, shared alignment policy, consecutive phases per item, kinds/criteria/guidance and acyclic explained dependencies. The fit judge evaluates new-area reuse and work cohesion/deliverability. Returns format version, check id, plan/context digests, errors/warnings and fit. Identical text/context reuse a kept check; `not_checked` is not kept. A new check's fit judgment is a model call. |
| `plan_file` | act | `PlanFiler` consumes its stored clean check, resolves new areas in parent order through `AreaService`, writes descriptions, creates each item once with its complete area set through `ProductWorkService.createAndLink` — or, for an item with an `Existing:` line, replaces that work item's text and areas through `updateAndLink` — and records dependency edges through `WorkItemOrders`. Starts no intake. Returns its original result on replay and emits `plan.filed` once. |
| `plan_history` | read | Returns retained checks/filings for repository/path with explicit format versions, including raw legacy history. History does not execute old commands. |

A work item section may carry `Existing: RQ-17` (a number or an id): the plan is filed into that
work item instead of a new one. The check refuses it (`existing_item`) unless the item is open, of
the same kind, in the plan's project, named by one section only, and without a change request that
is neither cancelled nor failed; a clean check warns what will be replaced (`updates_existing`), and
the approval card names the item. Filing replaces the title, description, "Done when", proposed
approach, functional areas, product areas and the kind's fields the plan writes. Its status, files,
dependencies and every other field stay (its files too, a `Files:` line adding to them), and an open intake reads it again. A changed plan may
update the items it filed before by naming them.

A work item section may carry `Files: <id>, <id>`: uploaded files (`file_upload`) the work item gets
when the plan is filed, at most 20 in one plan. Each must be one the person may read. The check
keeps them for 30 days, renewed by each check, so a plan can wait. Filing into an existing work item
adds them and takes none off.

The fit judge uses Ask purpose `plan_fit_judge` (Settings → Model uses, `ask.plan_fit_judge`,
optional), behind `PlanFitJudge`/`AskPlanFitJudge`; instructions are
`_docs/prompts/plan_fit_judge.md`. It answers justified/duplicate for new areas and
right-size/split/merge for work items. Several links or phases alone never demand splitting.
Duplicate areas and required multi-PR splits block filing; other split/merge advice is a warning.
Explicit written overrides retain the finding and reason. Invalid/incomplete judgments retry once.

Native filing refuses `PLAN_NOT_CLEAN`, stale context and an earlier filing/open work for the
same path (`PLAN_CHANGED`). Checks freeze client/product/execution project; a partial retry uses
the reservation's original check and rejects moved organization scope. Operation identities include
repository/path/digest and normalized commands, preserving recoverability after a lost reply.
Dependencies allow intake/design first and hold implementation until earlier work is built, using
existing work readiness/CR semantics. Format-1 records remain raw history; finish any unfinished
legacy reservation with the retained old build before conversion or native filing. The new owner
never reinterprets a feature grid. Native Product operations require verified customer activation;
see [`../../_wip/product-area-cutover.md`](../../_wip/product-area-cutover.md).

### 10.11 Product work and nested areas

Create work from a product, explicitly choose its execution project, and confirm one or more
existing area ids (or an empty Uncategorized set). `product_work_area_options` returns stable ids,
full paths and descriptions for shared Ask suggestions. Proposals never create areas or silently
change links; manual selection works without AI. `product_work_create` uses the single recoverable
creation owner and starts intake once. On a site conversation the model names no project: the
tool asks the site's project chooser (`SiteWrites.chooseProjects`, the one the site's request form
uses) and files the first choice as the request and one part per further project.
`work_item_areas_set` atomically replaces the complete
versioned direct set with stale-safe Undo. Ancestor/product counts derive unique work membership.

Area lifecycle uses `area_create`, `area_rename`, `area_reparent`, `area_archive`, `area_delete`
and `area_align`. Choose participating repositories explicitly; through configured depth N
(default 1), select a published definition or provide a new definition's purpose. Below N, custom
areas remain valid and optional alignment is offered. Publication failures stay visibly pending
and `POST /products/:id/area-sync/retry` replays the original saved command.
`product_repositories_select` selects explicit scope; synchronization status/retry use the scoped Product HTTP API;
sync depth uses the settings registry's guarded writer. Content, idea conversion, files and shared
Ask use native product/project/area/idea subjects. Former feature ids survive offline conversion
and old URLs resolve to their area id. Feature-only CRUD/work tools are retired.

### 10.12 The product owner's controls and acts by policy

A product owner (`work.control`) starts, holds, resumes, cancels and releases a request and
decides proposed work on the site, or through the site conversation's cards
(`site_request_<act>`, `site_proposal_accept`, `site_proposal_decline`;
`_rogo/architecture/product.md` → "Product owner controls"). A product's work policy may set
accept, start or release to `auto`. `WorkByPolicy` then acts through the same owners a person
uses — `IntakeActions.approve`, the `integration_review` ticket's answer, `WorkItemProposals.accept`
— as the person who set the mode, recorded `byPolicy: true` in `ProductReceipts`
(`policy:<mode>:<key>`). It acts only while that person holds `work.control`, never on a request
the owner holds, and only on what arrived after the mode was turned on. An agent sees the result
as any person's act: the intake approved, the ticket answered, the proposal accepted
(`proposal_decided`). A held draft whose turn has come reads `owner_hold` (§3); nothing but the
owner's Resume moves it.

---

## 11. Where the code is

| What | Where |
|---|---|
| Route, tool table | `apps/api/src/change-requests/features/agent-interface/mcp.routes.ts`, `tools.ts` |
| Read tools | `read-tools.ts`, `intake-tools.ts` (`intake_read`, `intake_behind`), `approval-tools.ts`, `signal-tools.ts` |
| Act mechanism, policy | `act-tools.ts`, `policy.ts` |
| Act tools | `act-alone-tools.ts`, `ticket-tools.ts`, `recovery-tools.ts`, `conflict-tools.ts`, `draft-tools.ts`, `dispatch-tools.ts`, `intake-tools.ts` |
| Read-or-act tools | `unblock_cr` in `act-alone-tools.ts`, `next_to_run` in `dispatch-tools.ts`, built with `readOrActTool` (`act-tools.ts`); routes `change-requests/features/unblock.routes.ts` (also `GET /:id/pause`), `dispatch/features/dispatch.routes.ts`; schemas `packages/api-schemas/src/change-requests/unblock.ts`, `packages/api-schemas/src/dispatch/next-to-run.ts`; the page `apps/web/src/change-requests/components/cr-detail/{UnblockPanel,PausedByNote}.tsx`, `apps/web/src/dispatch/features/in-flight/NextToRunPanel.tsx`, `apps/web/src/dispatch/components/ActionHistory.tsx` |
| Facts, watch, signals, diagnostics, recovery | `apps/api/src/change-requests/core/agent-interface/` |
| The failed attempt (`explain_cr.attempt`, `causeChain`) | `change-requests/core/agent-interface/attempt.ts` (`attemptOf`, `causeChainOf`, `innermostCauseOf`, `attemptSentence`), port `CrAttemptReader.port.ts`, adapter `change-requests/infrastructure/data/prisma/PrismaCrAttemptReader.ts`; the chain is written by `agent-execution/core/domain/error-detail.ts` |
| `cr_logs` window, attempt lines, groups | `core/agent-interface/diagnostics.ts`, port `CrLogSource.port.ts` (`attemptLines`); adapter `run-insights/infrastructure/observability/run-record/LokiRunLogSource.ts` (`attemptLines`), wired in `infrastructure/wiring.ts`; `groupLogs` in `packages/api-schemas/src/change-requests/agent-interface/log-groups.ts`, shared with the editor bridge |
| Signal consumer, outbox (shared) | `change-requests/infrastructure/events/AgentSignalConsumer.ts`; `platform/core/agent-signals/`, `platform/infrastructure/data/prisma/PrismaSignalOutbox.ts` |
| Approvals | `apps/api/src/platform/core/agent-approvals/`, `platform/features/agent-approvals/` |
| Settings | `platform/core/domain/settings/agent-approvals.ts`, `agent-interface.ts` |
| Schemas | `packages/api-schemas/src/change-requests/agent-interface/`, `packages/api-schemas/src/platform/agent-approvals/` |
| Bot hooks | `apps/api/src/run-insights/core/bot-hooks/` |
| Dependency rules | `.dependency-cruiser.cjs`: `agent-interface-reaches-named-services`, `agent-interface-calls-services-only`, `agent-approvals-imports-no-domain`, `work-agent-interface-calls-services-only` |
| Shared mechanisms | `platform/features/mcp/stateless-server.ts` (MCP server, `operationsSystemOf`, `refusalOf`), `platform/features/agent-interface/act-tool.ts` (act mechanism), `platform/core/agent-signals/` (outbox) |
| Work tracking: route, tools, policy | `apps/api/src/work-tracking/features/agent-interface/`: `mcp.routes.ts`, `tools.ts`, `read-tools.ts`, `act-tools.ts`, `signal-tools.ts`, `policy.ts` |
| Work tracking: facts, reads, watch, signals | `apps/api/src/work-tracking/core/agent-interface/`; the guarded completion `core/work-items/complete-guarded.ts`, `completion.ts`; the audit line `core/work-items/agent-act.ts` |
| Work tracking: consumers, lease | `work-tracking/infrastructure/events/WorkSignalWatchConsumer.ts`; `work-tracking/infrastructure/data/prisma/agent-interface/PrismaWorkSignalSweepLease.ts` |
| Work tracking: settings, schemas | `platform/core/domain/settings/work-agent-interface.ts`; `packages/api-schemas/src/work-tracking/agent-interface/` |
| The editor way in (§6.8) | route `platform/features/agent-interface/editor.routes.ts`, allow-list `editor-tools.ts`; the guard's editor form `agent-execution/core/conversations/tool-guard.ts`; the bridge `platform/features/mcp/editor/` (`cli.ts`, `bridge.ts`, `profiles.ts`, `token.ts`, `answers/`); the skills `.claude/skills/{cr-now,cr-reviews,cr-timing,cr-changes,cr-errors,env-now,waiting-now}/`, `apps/api/scripts/skills-lint.ts`, `skills-sync.ts`; depcruise `editor-bridge-is-a-client` |
| Toolsets in conversations (§12) | catalog `platform/core/agent-toolsets/` (`Toolsets.port.ts`, `tool-access.ts`); mount `agent-execution/core/conversations/toolsets.ts`, port `core/ports/ConversationToolsets.port.ts`; guard `core/conversations/tool-guard.ts`; access `core/conversations/access.ts`, port `core/ports/ConversationAccess.port.ts`; callers `core/conversations/callers.ts`; what every conversation is offered `agent-execution/core/assist/person-tools.ts` |
| Toolsets on a headless step (§12) | port `agent-execution/core/ports/RogoTools.port.ts`; the listing and describing them `core/conversations/run-tools-guard.ts`, calling them the same guard; worker to api `agent-execution/infrastructure/events/RedisRogoTools.ts`; the two tools `change-requests/features/agent-tools/rogo.ts`, bound in `core/structured-contract/run-tools.ts` |
| Functional areas | `agent-interface` (parent `change-requests`), `agent-approvals` (parent `platform`), `work-agent-interface` (parent `work-tracking`) |

---

## 12. Toolsets in conversations

Design: `_plans/mvp-rework/11-rogo-toolsets.md` (R5), `_plans/mvp-rework/12-authorize-by-permissions.md`
(A2–A4, B1–B4). Rule: `rule.conversation-toolsets-one-guard`.

The toolsets (`rogo-cr`, `rogo-work`, `rogo`, `rogo-ops` and product's `product`) are one catalog
(`platform/core/agent-toolsets/`), read by every way in: the HTTP MCPs for Systems, the editor
route (§6.8) and a conversation's hosted session. At every open of a conversation's session (first
or resume) its open path asks `mountToolsets` (`agent-execution/core/conversations/toolsets.ts`,
through `ConversationToolsets.port.ts`) for the servers:

1. **Candidates**: the same for every purpose — every person tool (`personTools`,
   `agent-execution/core/assist/person-tools.ts`), each a catalog row a conversation may meet: `callers: 'any'`, not `editorOnly`, and a read or an act with a
   card. No purpose keeps a list of its own; a site Ask has its site tools, a full-access Ask every
   row. Opening a tool to the editor does not widen this list.
2. **Offered**: `ConversationAccess.offeredTools` for the person whose action opens the session
   (a ticket's start route; else the latest sender in the transcript; else the opener): their
   permissions (`TOOL_ACCESS`) ∩ the conversation's scope (a `rogo-x` tool only with no customer).
3. **Mounted**: one server per toolset, named by its id, so the wire names are the HTTP MCPs'
   (`mcp__rogo-cr__explain_cr`); the wire names join the session's `allowedTools`, one line naming
   them joins its system prompt. Each tool goes through the tool guard: the caller is the sender of
   the running turn (`ConversationCallers`, set as the harness takes up that person's message), the
   permission is read again, a `customerId` is removed from the model's shape and filled with the
   conversation's, every subject is held to that customer (out of scope and missing both answer
   "Not found."), the answer goes through `redactForModel`.

| Purpose | Offers |
|---|---|
| `cr_intake`, `target_chat`, `cr_step`, `headless_run` (stepped in), `run_copy`, `run_conversation` | Every person tool, reads and acts, each act a card; the facts across customers only where the conversation has no customer |
| `assist` (every Ask: plain "Ask" in the app header, its `ask` start; "Ask about this CR" on the CR page, `cr`; "Ask about this intake" on the intake page, `intake`; "Ask about RQ-22" in the work item pane, `work_item`) | `ask.access: full` (the default) offers every registered toolset row through an explicit person-via-model caller, with grant checks and immediate audited acts. `confined` offers the catalog’s shared reads and card acts, scoped to the conversation’s customer. Person-only actions always require the person’s card approval, including in full access. What each way in lists is checked in once, in `test/fixtures/tool-baseline.json` (`editor-tool-baseline.int.spec.ts`) |

`assist` is opened by `POST /api/assist { kind, subjectId?,
customerId?, firstAsk? }`, a Requester's; read by the kind's permission — a Viewer of CRs for a CR
Ask, of work items for an intake, a work item or a plain Ask. Each Ask kind is one entry of the Ask
registry (`agent-execution/core/assist/starts.ts`; the `cr` and `intake` starts are
`change-requests/core/assist-starts/{cr,intake}.ts`, the `work_item` start
`work-tracking/core/assist-starts/work-item.ts`, plain Ask's `agent-execution/core/assist/plain.ts`).
Plain Ask runs under a customer the person may open an Ask on, by their own grants: the one picked
(`customerId`, the header's tenant), else their only one; several with none picked answer 409
`PICK_CUSTOMER` with the customers (the opener's picker), none 422 `NO_CUSTOMER`. A conversation opened as the CR assistant
before keeps its `cr-assist:<id>` key, which the purpose resolves as a legacy prefix. The open
answers the person's open Ask on the start when there is one — its row's `state` open, at the
start's customer, `openedBy` them — and opens a new one only when there is none, or after End
(`ConversationStore.findOpen` / `createUnlessOpen`, one writer per match), so a second window, two
opens at once and another person each get the right conversation. A headless run mounts nothing
and reaches the same tools through its step's own ("Toolsets on a headless step"). A process that registers no mount (a spec, the worker) opens its
sessions with today's params.

**An act is a card** (`agent-execution/core/conversations/act-card.ts`). In a conversation every act
files a request, whatever §5's policy says (its word is on the card):

1. The shared preflight first (`ActToolDefinition.preflight`, the call-time refusals `run` makes:
   a ticket no longer pending, a change request that cannot be controlled): a call the HTTP
   interface would refuse files nothing and shows nothing.
2. The request: `requestedBy` `via:<conversationId>:<sub>` (the sender of the running turn), `via`
   `{ conversationId, model }` stored on it (`platform.agent_action_requests.via`, outside the
   dedupe key and the fingerprint). An identical call while it is pending is the same request.
3. The card: `approval.requested` in the transcript (the call in words, the args, the model's
   reason, the policy's word), and the session waits on it (`waitingOn` kind `approval`).
4. The wait: `ApprovalService.awaitDecision`, up to the first of 10 minutes, the request's expiry
   and the host's MCP client ceiling less 10 s (dsh's client gives up on a tool call after 60 s:
   `@deepseek-ai/dsh-mcp-client`'s default, which ACP's `session/new` cannot change; the launch
   profile's `mcpToolTimeoutMs`). Decided in time, the tool answers the outcome; past the cap it
   answers `needs_approval`, `pending: true`, and the card stays live.
5. The click (§6.7's card routes) runs the executor as the person through the conversation, with
   the stored `via`; the audit line's `agent` holds `requestedBy`, `approvedBy` and `via.model`.
6. The outcome reaches the transcript once (`approval.decided`, the service's observer) and the
   model once: in the tool's answer, or — decided after the cap, on the approval page, by expiry or
   recovery — as a line before the next turn's text, read from the approval store
   (`ConversationApprovalCards.outcomeLines`).

`GET /api/conversations/:id/access` says per act the purpose offers whether this person may click
its card (`tools: { "rogo-cr.cancel_cr": true, … }`) and who they are (`you`); a card whose tool is
false shows its buttons disabled.

Who may do what in a conversation is `ConversationAccess` (`agent-execution/core/ports/`,
core implementation `core/conversations/access.ts`), over each purpose's declared rules
(`PurposeAccess`: `open`, `read`, `write`, `join`) and the `Grants` port (`EveryoneGrants` until the
authorization work lands: today's answers). `GET /api/conversations/:id/access` tells the asking
person `{ read, write, stepIn, tools }`; the page shows "You can read this conversation." in place of
the composer when `write` is false. A socket's `permission` answer and `interrupt` are refused to a
reader.

### Toolsets on a headless step

A headless step mounts no toolset. Its own server carries two tools instead, on every contract,
so the whole catalog costs two definitions and works on every harness:

- `rogo_tools` lists Rogo's tools with one line each, narrows by a word (`find`), or answers the
  named ones in full with their input (`names`).
- `rogo_call` calls one. A long answer is paged from the answer already read; the tool never runs
  twice.

Who has them: every step run by `runContractActivity`, a headless intake, a merge conflict's
proposal, and run analysis (reads only, `rule.run-analysis-read-only`). A repository question does
not: it answers one person, who may see less than the customer. Judges and other small model calls
that run no contract, and the phase planner, do not either.

How a call runs:

- The step runs in the worker and the catalog is the api's. The worker puts the call on the stack's
  Redis (`RedisRogoToolsClient`), the api takes it once (`serveRogoTools`) and writes the answer. A
  call no api takes within 20 s is withdrawn and never runs. A run in the api calls the catalog
  directly.
- The api finds the customer from the run's change request (a feature's run names its own), and the
  tool guard (`callGuarded`) holds the call and every subject to it, as for a conversation. The
  answer is redacted the same way.
- The caller is a System, `system:run:<run id>`. Tools that need `rogo.admin` or `rogo.view`
  Rogo-wide are not offered: a step belongs to one customer.
- An act follows its policy: alone where the policy says so, otherwise an approval request, and the
  step goes on without waiting. On its own change request a step never acts alone.
- Approved, an act a System may not make itself (`personAct`) is made by the person who
  approved it, recorded as `via:run:<run id>:<sub>`.

### Hosted Ask access

`ask.access` is a global live setting, resolved once when an Ask hosted session opens or
reopens. Its default is `full`: the complete built-in preset, `SOURCE_ROOT` and `DATA_DIR` as
additional directories, and every registered Rogo tool the person's permissions allow. Editor
only and System proposal aliases use the explicit person-through-conversation caller; an Ask
never impersonates a System. Acts run immediately without a card, retain their subject and
permission checks, and carry `access: full` on their audit context and tool trace. The
next-actions `act` follows the same rule, including its subject/kind policy.
Actions whose catalog reserves them to a person still show their approval card under `full`.
In particular, `submission_check` / `waive_check` cannot be accepted by an unapproved model call.

`confined` restores the read-only built-ins and code mounts, the existing personal tool list
and approval cards. Other conversation purposes keep their existing access. Switching the
setting affects the next hosted open, including a reopened existing Ask; it does not move its
working directory or transcript.

`next_actions` on a `submission_check` subject (the activity record id) offers **Accept as it
stands** for a refused registered check. Its `waive_check` action takes a check id and reason,
and saves the person's decision as CR evidence. It applies once to that exact candidate,
checked facts and physical attempt. The recorded check says `waived` and retains its findings;
it never says `clear`. A changed candidate, changed facts or retry needs a new decision. A dry
run reads this decision without saving or consuming anything.

`run_audit { across: "customer", limit: 50 }` reads refusal counts by check and code, parks by
kind and cause, and cost per step across the caller's sealed, audited CR runs. Old refusals
without check attribution are explicitly `unattributed`. The views are
`run_insights.v_submission_refusal_stats`, `v_park_stats` and `v_step_cost_stats`; existing
cost numbers remain their source. `audit@14` also counts saved waived checks.

`cr_run_check` runs one named package script or one exact Vitest/Playwright spec in a disposable
look-only copy of the CR's current worktree; optional file edits try a candidate only in that
copy. The API sends the operation to a separate worker workflow. Its Docker container reuses
the worker's local image, has no network or Docker socket, a read-only root, no capabilities,
and only the disposable code as a writable mount. Dependencies are privately copied, reject
sockets/FIFOs, and are mounted read-only; only the repository's own env is prepared and masked
from output. Corepack may use a copy of its public executable cache with network disabled;
missing dependencies do not trigger an install outside confinement. The existing session lease
and process leash stop commands and descendants when the driver dies or loses its lease.
Cleanup proves the container gone before deleting the copy or releasing the lease. Develop and
production workers already have the host Docker socket; a worker without one reports the
operation unavailable. No socket is added to the API.

`cr_hotfix` edits, commits, pushes or opens a PR on an independent, owned `hotfix/*` worktree.
Each operation gets its own approval under confined access and binds to the worktree's exact
head and tree. An edit never reaches the running CR, and pushing/opening a PR refuses
uncommitted edits. The lane has no merge or deploy operation. The worktree stays for review.


### Inspecting a submit without changing it

`cr_record` takes a change request and an activity record id. It reads the whole record through
the delivery reader, its revise base and carried/dropped answers, delivered documents and the
last refusal's rule codes, check ids when recorded, reason and inputs. Credential patterns are
scrubbed before paging; `offset` reads on until `nextOffset` is null. A historical record whose
full gate facts cannot be rebuilt still returns its saved record and says what is unavailable.

`cr_try_submit` takes that record and a candidate whole payload or revise envelope. Live submit,
finalization and this reader share `evaluateSubmission`: merge, lossless shape repairs and parse,
candidate-dependent fact preparation, normalization, then the pure `judgeSubmission`. Contracts
that synthesize required fields retain their pre-parse normalization fallback. If normalization
changes citations or deferred specs, their facts are prepared again for the normalized candidate.
Inspection starts no session, writes no draft or delivery, executes no repository code, consumes
no check waiver and does not flag known facts for retirement. Current worktree facts can change;
the verdict is the check's answer at this read, not a saved submission.

Delivered document profiles are fixed per round, activity and seat in the attempt's existing
`documents_delivered.roundProfile`, through the CR store. A retry or a person-answer attempt
keeps the first profile even when functional areas change. A new round resolves again. A revise
cleans retired document rows in its carried base before both merge and scope checks; the saved
base and its digest stay immutable, and `carriedAnswers.droppedDocuments` names the retired rows.
