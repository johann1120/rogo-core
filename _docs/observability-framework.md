# Observability framework

What Rogo runs to see itself, and the run record and its audit that prove what it did.
Ports and stacks: `_docs/environments.md`. Diagnosis tooling in depth:
`_docs/mvp_troubleshooting_observability.md`. This page explains; the rules a change is held to
are `arch.observability-framework` (`_rogo/architecture/observability-framework.md`; an item is
cited by its obligation id, `arch.observability-framework#<n>`), with `rule.log-through-getlogger` and `std.telemetry-conventions` for how a line is
written. The run record and the audit have their own rules: `arch.run-record-and-analysis`,
`arch.run-audit`.

![Observability framework](./observability-framework.png)

## Two things, one stack

1. **The observability stack** — Grafana's LGTM stack with Alloy as the collector. Logs,
   traces and metrics from every container, correlated by one id, read in Grafana or through
   `pnpm logs`. It tells an operator what the system is doing. Everything here is reused,
   nothing is Rogo-specific except the labels.
2. **The run record and the run audit** — every change request's run leaves one immutable run
   record (the Run Recorder, schema `run_insights`), the single source of truth for what the run
   did. The Run Audit Service runs the standard rule checks over every sealed record and keeps
   the results (schema `run_insights`); the same Grafana reads them and alerts on them. It tells an
   auditor what the system did. Observability shows; the record proves.

## Components

| Component | Role | Where it runs | Talks to |
|---|---|---|---|
| **Alloy** (`grafana/alloy`) | collector: scrapes the stdout of its own compose project's containers, lifts `level`, `correlationId`, `kind` into labels | one per stack but e2e, `docker/alloy/base.alloy` and `box.alloy` (the box's `rogo-box` project) (+ `develop.alloy` on local, for develop) | Loki |
| **Loki** | log store; retention per stack, enforced by the compactor (below) | every stack but e2e | Grafana, `pnpm logs` |
| **Tempo** | trace store, retention per stack (below); metrics-generator | every stack but e2e | Prometheus (remote-write), Grafana |
| **Prometheus** | metrics: RED span metrics + service graph written by Tempo, plus API/worker runtime snapshots and worker activity spend counters | every stack but e2e | Grafana |
| **Grafana** | Explore, dashboards, alerting; provisioned from `docker/grafana/provisioning/` | dev and prod (not e2e) | Loki, Tempo, Prometheus, and the stack's Postgres as `grafana_rogo_ro` (the run audit's views in `run_insights` only) |
| **Run Recorder**, **Run Audit Service** | the run record and its audit | in the api; schema `run_insights` in the stack's own Postgres | read by Grafana through the run audit's views in `run_insights` |

The web, api and worker are the sources. Postgres, Redis and Temporal are scraped like
everything else. Grafana reads Rogo's database only through the run audit's views
(`arch.observability-framework#5`, `rule.grafana-reads-run-audit-only`) and is configured only
from provisioned files (`arch.observability-framework#7`); the app exports its own traces, with no
collector between it and Tempo (`arch.observability-framework#6`).

### Retention, per stack

| | prod | local and develop | e2e |
|---|---|---|---|
| Loki (`LOKI_RETENTION_PERIOD`) | 30 days | 72 h | not run |
| Tempo (`TEMPO_BLOCK_RETENTION`) | 30 days | 72 h | not run |
| Prometheus (`PROMETHEUS_RETENTION_TIME` / `_SIZE`) | 15 days / 500 MB | 15 days / 500 MB | not run |
| Run-record log window (`RUN_RECORD_LOG_RETENTION_HOURS`) | 720 h | 72 h | 72 h |

Keeping Loki and Tempo equal on every stack is `arch.observability-framework#8`. The defaults — `docker-compose.yml`'s and the run-record setting's — are prod's. Local's clone `.env` sets 72 h (`.env.example`
is its template); develop has no Loki or Tempo of its own — it uses local's — so local's value is
develop's too, and `docker-compose.develop.yml` sets develop's run-record window to match;
`docker-compose.e2e.yml` sets e2e's run-record window. The e2e stack runs no Loki, Alloy, Tempo,
Prometheus or Grafana (their `e2e-off` profile is never enabled; `OTEL_ENABLED=false`, no
`LOKI_URL`, so its run record's log source reads `available: false`): a failed e2e spec's lines are
read with `docker logs rogo-e2e-1-api-1` / `rogo-e2e-1-worker-1`. Prometheus keeps whichever limit it reaches first. The run
record's log window (`run-record.logRetentionHours`) follows Loki on each stack, so a sealed
record marks lines older than the window as an expected `retention` gap instead of asking Loki
for them.

Loki and Tempo move together, because the `traceId` join needs both sides alive: a log line's
trace link resolves exactly as long as the line exists. On local and develop that is three
days: an older trace is gone with its lines, a `traceId` kept anywhere else (an audit fact in the
run record, say) no longer opens in Tempo, and the run record is what still holds the facts. Why
72 h there: `_docs/environments.md`, "Disk on the box".

## The spine: one correlation id

The browser mints `x-correlation-id`, one per user action (`apps/web/src/shared/lib/correlation.ts`:
the person's last click, submit or Enter starts an action, every `fetch` it causes within 15 s —
through `correlatedFetch` / `browserFetch` — carries its id, a request past that carries the page
load's id; the beacons to `/api/client-events`, an error boundary's `client.render.error` included,
carry the same id); a server render's `apiFetch` calls share one id per request. The api keeps it in
AsyncLocalStorage; it rides through
Socket.IO, the Temporal workflow, the agent session and every pino line. Alloy lifts it to a
Loki label; the Loki datasource derives a Tempo link from it; every audit fact carries it
alongside `traceId` and `spanId`. `pnpm logs corr <id>` and Grafana Explore both start there.

## The four flows

- **Logs** — pino JSON on stdout → Alloy (`stage.json`) → Loki. Labels: `stack`, `service`,
  `container`, `project`, `level`, `correlationId`, `kind` — a fixed set the tools select on
  (`arch.observability-framework#4`). `changeRequestId` is deliberately not a label. Each discovery block selects one compose
  project — `base.alloy` its own (`COMPOSE_PROJECT`), `box.alloy` the box's `rogo-box`,
  `develop.alloy` develop's on local's Alloy — so a dev Alloy never ingests prod's containers on
  the same box (`arch.observability-framework#9`). The Next server writes JSON too (`apps/web/instrumentation.ts` → `serverLog.ts`:
  `level`, `time`, `service: "rogo-web"`, `msg`, `err`; a failed render is `web.request.failed`),
  so `pnpm logs errors` sees web server errors; only Next's startup banner stays plain text.
- **Traces** — api and worker export OTLP/HTTP spans (HTTP, Temporal interceptors, GenAI agent
  turns) straight to Tempo, gated by `OTEL_ENABLED`, sampled by `OTEL_SAMPLE_RATIO` (declared in
  the settings registry as `observability.otelSampleRatio` for the page only: tracing reads it
  before the database, so env alone decides it).
  Two kinds of database span are never recorded (`TraceNoiseSampler`): Prisma's bookkeeping
  (serialize, start and commit transaction) everywhere, and every query a sweep runs. A sweep keeps
  its own `sweep.<name>` span and its other children, and its failures are on the log.
- **Metrics** — Tempo's metrics-generator remote-writes RED span metrics and the service graph
  (split by customer) into Prometheus, with exemplars. API/worker snapshot scrape jobs include the worker's
  activity spend counters (`worker:4501/metrics`).

  **Prometheus answers the RATE, never the record.** Labels stop at `activity_type`,
  `harness`, `provider`, `model`, `status` — a change-request id is unbounded cardinality, and a
  metric label is always a bounded value (`arch.observability-framework#11`).
  "What are we burning per hour" lives here; "what did CR-19 cost" lives in `agent_sessions`.
  The counters reset when the worker restarts, so query them with `rate()` / `increase()`
  over a window, never as raw values across a restart.
- **Audit** — the api and worker emit one JSON line per fact with `kind: "audit"`
  (`@rogo/audit-events`), through the one emitter (`arch.observability-framework#2`, below). Alloy ships it to Loki like any line. `pnpm logs audit <crId>` reads
  it, `pnpm logs cr <crId>` merges it with the CR's other lines; every other `pnpm logs` command
  hides it. These lines are structured logs, kept as long as the stack's Loki
  keeps logs (30 days on prod, 72 h on local and develop); the record of a run is its run record.
  A panel's runs — the design panel (`solution_architect` and `detailed_design`, where
  `ROGO_SEED_SUBSCRIPTION_ASSIGNMENTS` seeds it: `subscription-chain-policy.ts`), and past CRs'
  review panels — emit every fact a single run does, each carrying `subject.panel = {role, key}` — `member` with its key
  (`m1`, `m2`, …), or `consolidator` with none — and `pnpm logs audit` prints `[m1]` or
  `[consolidate]` beside each line. A line with no `panel` is a single agent's, or older. A
  person's step-in is `cr.stepped_in`, one fact per
  thing that happened to it (`requested`, `stopped` with its stop wait, `too_late`, `withdrawn`,
  `carried_on`, `superseded`, `copy_opened`, `note_sent`); the carried-on attempt starts with
  `step.attempt_started` trigger `carry_on`.

### The audit facts

`packages/audit-events` (`@rogo/audit-events`, 0.19.0) declares 32 fact types, one schema file
each under `src/events/` and one member of `auditEventSchema` in `src/index.ts` (the list is
`AUDIT_EVENT_TYPES`):

- the step: `activity.started`, `activity.finished`, `step.attempt_started`, `agent.trace`,
  `harness.error`, `run.failed_over`, `session.resumed` (with `trigger: 'next_round'` and `fromCycle` when a review pair's role carries its session into the next round), `session.interrupted`;
- the person: `ticket.opened`, `ticket.resolved`, `ticket.cancelled`, `ask.judged`,
  `cr.stepped_in`;
- the gates: `documents.delivered`, `gate.decided`, `submit.rejected`, `review.decided`,
  `ready_check.completed`, `obligation.judged`;
- the change request: `cr.status_changed`, `cr.control_requested`, `cr.redo_requested`,
  `cr.reconcile_requested`, `cr.recovery_requested`, `cr.release_requested`,
  `cr.merge_resolved`, `phase.committed`, `git.delivered`;
- an agent's or a person's act: `agent.action_taken`, `next_action.acted`,
  `next_action.refused`;
- product: `plan.filed` (native format-2 product areas, work items and dependencies, including every
  fit-judge override; retained format-1 feature payloads remain readable without reinterpretation).

Every fact is one envelope (`src/envelope.ts`): `schemaVersion`, `eventId`, `type`,
`occurredAt`, `subject` (change request, activity record, activity type, phase, ticket,
document and its digest, the owning feature and its id, panel), an optional `traceId`, `spanId` and
`correlationId`, `source` (service, process, deploy sha, stack) and the type's `payload`. A new
type is one schema file, one union member, one fixture line under `test/fixtures/v1/` and a
version bump; an existing fixture line is never edited (`arch.observability-framework#3`, `rule.audit-fixture-append-only`).
Facts are emitted through `emitAudit()` or `getAuditEmitter()`
(`platform/core/ports/AuditEmitter.port.ts`), synchronously, and a failure to write one is logged
`audit.emit.failed` and never fails the step (`arch.observability-framework#2`).

## What a step used — tokens, time and money

Per-step usage lives in **Postgres**, not in Loki and not in Prometheus, and it is permanent:

| number | where | read it with |
|---|---|---|
| tokens in / out, and the cached share of input | `agent_sessions.tokens_input` / `tokens_output`, `agent_turns.*` | `/cr-timing`, SQL |
| wall clock | `activity_records.started_at` / `completed_at`, `agent_sessions.started_at` / `ended_at` | `/cr-timing` |
| model asked for, and the model that ANSWERED | `agent_sessions.model` / `answered_model` | SQL |
| **USD** | `agent_sessions.api_cost_usd`; per request `model_requests.cost_usd` / `cost_source` | `/cr-timing`, SQL |

### What a step DID — the tool trace, and what it keeps

`agent_turns.tool_calls` is the per-turn record of every tool the agent called. Each entry
keeps `name`, `toolUseId`, `isError`, an `input` reduced to field names and sizes, and a
`resultSummary`. It is what `cr:timing` counts its `submits` column from — the column that
says the model and a contract's schema disagree. A call counts as a submit by the executor's own
matcher (`isSubmitCall`, `change-requests/core/domain/submit-evidence.ts`): the bare tool, or a
`__` or `.` separator followed by the exact tool name — `mcp__<server>__<tool>` from claude-code
and dsh, `mcp.<server>.<tool>` from Codex.

**It is redacted by default, and the redaction is deliberate** (`agent-execution/core/domain/agent-trace-redaction.ts`):
without `CAPTURE_AGENT_CONTENT`, inputs become metadata and `resultSummary` becomes
`[N bytes]`. A tool result is usually the repository's content and does not belong in a
permanent trace. The settings registry declares it (`traces.captureContent`) for the page
only: it is a privacy gate, so env alone turns it on and a database override is refused.

An ERROR result is the exception: a refused submit's `resultSummary` is Rogo's own schema
message and carries no repository content, so it survives the content gate, secret-scrubbed and
bounded to 1 KiB. Diagnosing a rejected submit therefore needs no `CAPTURE_AGENT_CONTENT` and no
re-run: the reason is in that `resultSummary`, in `activity_records.last_rejection`, in the
`submit.rejected` audit event, and in `cr:timing`'s output (shipped in commit `93c3d37a`).

`api_cost_usd` and `model_requests.cost_usd` hold **three** facts and they must not be
flattened into two:

- **a number** — what the run, or the request, cost.
- **`0`** — genuinely free. An unauthenticated route (Ollama on ml01, `authMode: 'none'`)
  bills nobody.
- **`NULL`** — **not priced**: the run cost money and the amount is not known.

**How the number is found.** Claude Code prices itself: the SDK reports the run's cost. dsh
does not — its model library ignores OpenRouter's inline `usage.cost`, and nothing crosses ACP
(the old bridge that read it was deleted when dsh moved to ACP). So a run that recorded its
model requests (`model_requests`, one row per request) is priced **after the run**, request by
request, by the ROUTE it went through — never by harness (`models/core/ports/ModelRequestPricer.port.ts`,
adapter `agent-execution/infrastructure/agents/pricing/RouteRequestPricer.ts`, called from `BaseAgent` before the
session row is filed):

0. **`0`** — a route with `authMode: 'none'`, or whose key is unset or empty on this box: nobody
   is there to bill. A subscription route (`authMode: 'subscription'`) is priced first at the
   model's API-equivalent rates (an operator's override, else the reviewed snapshot's,
   `IModelRates`) as **`estimated`**; a request it cannot price that way takes the steps below.
1. **`cost_source = charged`** — the provider's own record of the charge:
   `GET <route>/generation?id=<gen-…>` with the route's key. `total_cost` is what the account
   was charged, cache discount applied (plus `upstream_inference_cost` under bring-your-own-key).
2. **`cost_source = estimated`** — only where no such record exists: the tokens at the rates the
   route publishes for the model that answered (`GET <route>/models`), cache reads at the
   **cached** rate. A request that read from the cache on a model with no published cached rate
   stays `NULL` — the full input rate would be wrong by the factor caching saves.
3. **`NULL`** — anything else, including a request that died with no response on a billed route
   (no id, no token counts).

A session's `api_cost_usd` is the **sum of its requests when every one is priced**. One unpriced
request makes it the harness's own whole-run figure if it reported one, else `NULL` — never a
partial sum, which would read as the whole bill. Pricing is best-effort and bounded (about 20 s);
it never fails a step. `pnpm cr:timing` shows cost per activity and in total, with how much of it
is estimated and how many requests are unpriced.

**Budget — reported, not enforced.** `activity.completed` carries a `budget` object: the tokens a
budget should count (uncached input + output — **never cache reads**) against `taskBudgetTokens`,
and dollars against `maxBudgetUsd` — both the agent row's own, which the seed never resets on a
seeded row once created. Nothing stops a run on it until real runs have calibrated the
caps; today `taskBudgetTokens` reaches only the Claude runner (as the SDK's task budget, which
counts cache reads), never dsh.

### The same numbers, four places, four questions

| where | question it answers | kept |
|---|---|---|
| `agent_sessions` / `agent_turns` (Postgres) | what did THIS step use, and which model did it | forever |
| `run_insights.v_numbers` (the run audit) | the same, read from the sealed run record — Grafana's *Run audit* has one CR's cost and time by step, model and subscription, *Runs* the same across runs (tokens per step and model, USD charged, estimated and unsplit apart, each run's pricing state) | as long as the record; rebuilt with it |
| `run_insights.v_plan_month` (a plan's month) | what did each plan deliver against its price, and which model gives most per dollar — every session stamped with the subscription its link ran on, in the month it started; *Runs* has "Plan value" and "$ per 1M tokens by model", the Subscriptions page the same plus cache savings at current rates | as long as the sessions |
| `activity.completed` log line (Loki) | why did this one run behave like that | the stack's Loki retention: 30 days on prod, 72 h on local and develop |
| `rogo_activity_*` counters (Prometheus, scraped from the worker) | what are we burning per hour; alert when it jumps | 15 days or 500 MB, rate only |

`rogo_activity_cost_usd_total` counts only what a provider actually priced.
`rogo_activity_unpriced_total` counts the finished attempts that were billed and reported
nothing — watch it, because a rise there makes the cost line understate spend rather than
the spend having fallen.

One alert rule reads Loki instead of the run audit's views: **A hosted model rate-limited a
harness, or a subscription ran out** (`docker/grafana/provisioning/alerting/harness.yaml`, Grafana
folder *Agents*) fires when a `harness.run.error` line from the api or a worker, whose
`errorClass` is `rate_limited` or `exhausted` (or which carries a bare `429`), landed in the last
15 minutes — every harness adapter logs that line, with `harness` naming which. A run out of plan
moved to the agent's next subscription if it has one; without a fallback the step failed and the
CR is `blocked`. `pnpm logs grep harness.run.error` names the harness, the provider and the
model.

A second reads Loki: **A change request's workflow cannot replay**
(`docker/grafana/provisioning/alerting/workflows.yaml`, folder *Agents*, `severity: critical`,
`component: workflow`) counts `workflow.task.failing` lines from the api or the worker over the
last 3 minutes, evaluated every minute. With the monitor's 60 s sweep it fires within two sweeps
and resolves three minutes after the line stops. `pnpm logs grep workflow.task.failing` names the
change request; the in-flight card's Redo (from the step it is at) clears it.

## The run record and the run audit

| Layer | What it does | Where | Never |
|---|---|---|---|
| Record | The Run Recorder captures each attempt once it is capture-ready and seals one final record when the CR ends: CR parts, rows, transcripts scrubbed of secrets, code bundles, workflow history, Loki excerpts, and a manifest of digested parts with its expected and unexpected gaps | `run-insights/core/run-record`, schema `run_insights`; consumer `rogo-run-recorder` and a leased sweeper | changed or truncated — the schema refuses it; purged only through its function |
| Questions | The Run Analysis Service, the only reader of records: pure rule checks and model analyses, each stored with its answer and findings | `run-insights/core/run-analysis`, schema `run_insights` | writes to a record |
| Audit | The Run Audit Service runs the current check set, `audit@15` (`CURRENT_AUDIT_SET`, `check-sets.ts`), on every sealed record — claim first, so two triggers make one audit — and keeps the checks' results, the run's numbers, its obligations × attempts (documents × attempts to `audit@3`), its coverage facts, its review threads (from `audit@5`), its attestation quality, its doers' claims and what caught them in session (from `audit@6`), its review cycle's numbers per gate and round (from `audit@10`), each design's pages and claims (from `audit@13`), the checks a person accepted (from `audit@14`), obligation proof and revision links (from `audit@15`) and its attempts | `run-insights/core/run-audit`, schema `run_insights`; consumer `rogo-run-audit` and a sweeper every 2 minutes | a second record beside the run record: an audit is derived, and `pnpm run-audit:rebuild` writes it again under a new set |
| Serving | Grafana's Audit folder (*Run audit* for one CR, *Runs* and *Coverage* across runs), four alert rules, and the CR page's audit panel (`GET /api/change-requests/:id/run-audit`) | `docker/grafana/provisioning/`; role `grafana_rogo_ro`, which reads the run audit's views in `run_insights` and nothing else | edits — dashboards are provisioned read-only |

The checks of `audit@1`: the documents — `unanswered`, `missing`, `not_checked`, `truncated`,
`fresh_fallback`, `disputed`, `unattested` — then gates failed and bypassed, submits refused,
steps failed and overrun, tickets that waited on a person, unpriced API-key sessions,
subscription failovers and unexpected record gaps, beside three that never fail and carry rows:
the run's numbers, its document ledger and its attempts. The document checks, the failed gates
and an incomplete audit are blocking; the rest are advisory. A new or changed check is a new set
version (`run-insights/core/run-audit/check-sets.ts`).

`audit@2` is `audit@1` with
`documents.disputed@2`, `documents.unattested@2` and `run.document_ledger@2`, which leave panel
members out of the document ledger — a member's run is neither a producer, a reviewer nor a
claimant there, its own delivery rows unchanged — plus `panels.one_family@1`, an advisory finding
per consolidator whose members and itself all ran on one model family (a subscription fallback
can collapse a panel configured across families; metrics `panels`, `oneFamily`).

`audit@3` is `audit@2`
with `steps.overran@2` in place of `@1`. Its overrun window is 75 % of the step timeout the CR
froze (`workflow.agentStep.startToCloseTimeoutMs`; 90 minutes at the 2-hour default), not a fixed
45 minutes. `audit@1` and `audit@2` are unchanged and their audits stay beside the new ones; `pnpm
run-audit:rebuild`, whose default set is the current one, writes the sealed records' audits again
under the current set.

`audit@4` is `audit@3` with
the document ledger at obligation granularity. `documents.disputed@2`, `documents.unattested@2`
and `run.document_ledger@2` give way to `obligations.unanswered@1` (a doer left a `must` or
`explain` item of its stamped list unanswered), `obligations.unattested@1` (a review attested the
record and none attested the item; `@2`, in `audit@7`, leaves out a confirm a review carried),
`obligations.disputed@1` (an item still disputed when the run sealed — one a later cycle confirmed
is a resolution, not a finding), `obligations.ledger_mismatch@1` (a review attested a list under a digest its producer did not stamp — must never happen; it has
an alert of its own) and `findings.off_list@1` (a stored blocking finding naming no obligation
the review disputed; a person's verdict is not judged), all blocking; and two row checks that
never fail: `run.obligation_ledger@1`, every obligation × step × attempt (a doer's answer, each
review's attestation and the digest it attested, and on the final record of each producer chain
where the item stood, its disputes and whether they were resolved; a record from before the ledger
is read as one obligation per answered document), and `run.coverage@1`, the coverage gauge — the
areas and files a change touched with the `must`/`explain` obligations of documents scoped to
each (from the scopes each delivery keeps, `documents_delivered.scopes`; unknown, never
uncovered, on a record from before), and the review findings no obligation covers, with the
submits refused for one (`blocking_finding_off_list`, `blocking_finding_not_disputed`). Stored
in `run_insights.obligation_ledger` and `run_insights.coverage`; Grafana reads `v_obligation_ledger`,
`v_obligation_stats` (per obligation across runs: given, not applicable, disputes, resolved,
disputed at seal) and `v_coverage`. `pnpm documents:coverage` prints the gauge across runs —
uncovered code, off-list findings by area and concern (a recurring group is a candidate rule),
dead obligations and level drift — and the `rogo-documents` skill reads it on refresh to propose
documents. `pnpm cr:timing` prints each review's attestations and disputes per step.

`audit@5` is `audit@4` with the
review protocol's checks, all advisory. `threads.unanswered@1` (a review thread still owed the
doer's reply at seal — `open` or `still_open`; a finding per thread, on the gate's producer),
`threads.escalated@1` (a thread that went to a person after two `disagree` replies; a finding per
thread, on its reviewer), `review.ready_check@1` (the ready-for-review turn's `changed` items
against later disputes) and a row check that never fails, `run.review_threads@1`: every thread
(its gate, obligation or none, state at seal, reviewers, duplicates merged into it, the rounds it
was spoken in, disagreements, the round it escalated in, replies, closes, a deferred thread's
follow-up decision), every question a reviewer asked before its verdict and whether the answer run
answered it, and every review follow-up no thread stands for, with its decision; its metrics count
threads per state, unanswered, off the list, merged, escalations, the most cycles a thread took,
questions, answered questions, Q&A rounds and follow-ups per decision. The threads and follow-ups
reach the record as its `review-threads` part (`review_threads` and the Review follow-ups System's
proposals, as they stood at seal); a record made before the part leaves the thread checks not
applicable and `recorded: 0`. Stored in `run_insights.review_threads`, read through
`v_review_threads` and `v_review_thread_stats` (per run: threads per state, owed a reply,
escalated, merged, most and mean cycles, off the list, questions, answered, Q&A rounds,
follow-ups). The Grafana panels that showed them — the *Run audit* dashboard's Threads panels and
its questions before a verdict, the *Runs* dashboard's thread trends and escalated threads — were
removed with the old review flow;
the table and both views stay, so past CRs' threads and questions remain queryable in the
run audit's views in `run_insights` (Explore, as `grafana_rogo_ro`). The CR page's thread view and its route
(`GET /api/change-requests/:id/review-threads`) went with them; the run record reads
`review_threads` on its own (`PrismaRunSources.ts`).

`audit@6` is `audit@5` with
`attestation.quality@1`, advisory. It reads every reviewer's attestations off the attempt records,
panel members included — not off `run.obligation_ledger@1`, which leaves members out and is
unchanged — and keeps two kinds of row. A `reviewer` row per reviewer record and producer: who it
is (its activity type, a member's key after it, `design_review_l3~m2` — a member is a reviewer of
its own), its role (`reviewer`, `consolidator`, `panel_member`), the panel instance it ran in (its
consolidator's record, which names its members in `inputData.panel.memberRecordIds`), its gate step
and cycle, and the obligations it attested, confirmed, confirmed with no reason and disputed, with
its confirm rate. A `divergence` row per panel instance, producer and obligation a member disputed
and its consolidator confirmed — the disputing members, the consolidator's reason if it gave one
and the first member's — and an advisory finding for each (category `panel_divergence`, on the
consolidator's step, keyed by producer and obligation). A reviewer's verdict given before its
questions were answered is counted too and marked `superseded` (its re-run names it,
`supersedesRecordId`); a run with no panel has no divergence. Its metrics count reviewers,
verdicts, attestations, confirms, confirms with no reason, disputes, panel instances and
divergences (and those on a superseded verdict). Stored in `run_insights.attestation_quality`; Grafana
reads `v_attestation_quality` and `v_attestation_reviewer_stats` (per run and reviewer: verdicts and
superseded ones, attested, confirmed, confirmed with no reason, disputed, confirm rate, the share of
confirms with no reason, and a consolidator's divergences). The panels that listed only the
divergence rows — *Run audit*'s member disputes a consolidator confirmed and *Runs*' runs where a
consolidator confirmed a member's dispute — were removed with the review panels; past CRs'
divergences stay
queryable in `v_attestation_quality` (`kind = 'divergence'`). The attestation panels kept still
show a past run's provisional verdicts and member disputes in their columns; a run after the old
review flow has none.

`audit@6` also carries the doer's side, both advisory.
`doer.claims@1` reads the obligation ledger's producer records (a panel member's run is never one)
and keeps a `claim` row per record and obligation it answered, with what backed it, each on its
own: **code-checked** — the gate stamped the answer `verified: checked` (the item's own stamp, its
row's on an item stored before items were stamped); **judged** — the independent judge made a
call (`supports`, `contradicts`, `unsupported`) on the delivered answer, read off the delivery's
summary (`outputData.validation`, matched to the answer by its work digest; a call a follow-up bound
dropped counts, `not_checked` never does); **reviewer-attested** — a review that landed on the
record (a consolidator standing for its panel) confirmed or disputed it with a reason, and a confirm
of a `holds` gave its own locator; **claim-only** — none of these, the doer's word alone. Its class
is the strongest of them in that order. When the doer was told of a call against an answer, the
row says what became of it: `fixed` (the delivered answer is judged `supports`), `answered` (kept,
with a reply), `not_rejudged` (the delivered answer carries no call — changed, or a cap stopped the
judge) or `unresolved`. A `judge` row per record that carries the judge counts its rounds and calls,
every result over every round by kind (from the full record the draft kept,
`outputData.validationRecord`), and those outcomes. An advisory finding per obligation the sealed
record delivered with a `contradicts` or `unsupported` still standing and no reply (category
`judge_call_unresolved`, on the producer's step). Its metrics split the sealed records' claims and
sum the judge's over every record. A record from before the judge has no judge row.

`review.ready_check@2` replaces `@1` in `audit@6` (`@1` stays registered for `audit@5`, unchanged)
and still never fails: `@1`'s items split by which of the doer's in-session checks caught each, in
the order they run — the **gate** (a refused submit named the obligation:
`submitRejections[].obligationIds`; a `gate` refusal stored without them leaves the run's gate
catches unknown, `caughtByGate: null`, and the metrics count those runs, `gateUnknownRuns` — never
guessed), the **ready check** (the ready-for-review turn answered it `changed`) and the **judge** (a
`contradicts` or `unsupported` the doer was told of, in any round; a call a bound dropped is kept
apart, `judgeDropped`). The obligations only the gate or the judge caught are added after the
ready turn's items; on a thread the gate and judge flags are null. `caughtBy` names the first check
that caught it (`gate`, `ready_check`, `judge`), `none`, or `unknown` for an obligation whose gate
catches are unknown; `disputedLater` / `disputedBy` are `@1`'s. Its metrics count each check's
catches, the first catchers, what held and what a reviewer disputed anyway, and what none caught
and a reviewer did. Stored in `run_insights.doer_claims` and `run_insights.ready_check_items` (migration
`20261016120000_run_audit_doer_claims`); Grafana reads `v_doer_claims`, `v_doer_claim_stats` (per
run, producer and document over the sealed records: claims, `must`s, code-checked, judged,
reviewer-attested, claim-only, the classes, the judge's calls called out, fixed, answered, not
re-judged, unresolved, the claim-only share), `v_ready_check_items` and `v_ready_check_stats` (per
run and activity type: items, each check's catches, the first catchers, gate unknown, caught and
held, caught and disputed anyway, caught by none and disputed). The *Run audit* dashboard shows the
attestation panels, the claims (per document, per answer, the judge's runs) and the in-session
catches; the *Runs* dashboard their trends — confirms with no reason (and, for past runs,
overruled member disputes), reviewers across runs, claims by their strongest backing, the judge's outcomes, claim-only
claims per document, catches per check and what held. The CR page's audit panel shows the same
(`GET /api/change-requests/:id/run-audit`: `attestations`, `panelDivergences`, `doerClaims`,
`judgeRuns`, `readyChecks`).

`audit@7` is `audit@6` with `obligations.unattested@2` in place of `@1`. Under
`review-and-ship.recheckScope: failed` (the default) an agent
reviewer does not attest again what it confirmed earlier in its gate run on an unchanged answer and
unchanged cited parts and files — it carries the confirm
and stamps it on its output, `carriedConfirms: [{ producer, obligationId, fromRecordId, round }]`
(`_docs/features/document-driven-governance.md`, "What a reviewer re-checks"). `@1` would read
such an obligation as attested by no review; `@2` lands each carried confirm as the review's rows
land — on the latest record of its producer's type that had started when the review decided — and
does not fire on it. A carried confirm is still the reviewer's own word from an earlier round, not
a new one: `run.obligation_ledger@1` and `attestation.quality@1` read only the rows a review
wrote, so a carried confirm shows there on the round that made it. Under `all`, nothing is carried and `@2` finds what `@1` found. Check sets are never changed (`check-sets.ts`),
so `@1` stays registered, unchanged, for `audit@4` to `audit@6`, and the audits already written
under them stay beside the new ones.

The old review flow's checks are in `audit@7` too, for past records: the lenses, panels, questions
round, review threads and L3 refuter they read are removed, but a check set never changes.
`panels.one_family@1`, `threads.unanswered@1`, `threads.escalated@1` and `run.review_threads@1`
stay registered and run on every sealed record, as do `attestation.quality@1`'s divergence and
superseded-verdict rows and `gates.bypassed@1`'s `gate_lens_skipped` findings. On a run after the
old review flow they find nothing — no thread, no panel, no question, no left-out lens — and a
rebuild of a past CR's audit reads its records as they were.

The current set is `audit@15`. Its obligation checks use the delivery named in the saved review
input. A review with an invalid, missing or ambiguous reference in `reviewedDeliveries` remains
unlinked. Only records without that field use the historical time-based lookup. Earlier audit sets
keep their original lookup and results.

In `run_insights.v_obligation_ledger`, select a run by `change_request_id` or a time window by
`sealed_at`. For a reviewer row, join `audit_id`, `producer_attempt_id` and `obligation_id` to
the doer row's `audit_id`, `attempt_id` and `obligation_id` to inspect the reviewed answer, citation
and verification result. The reviewer row gives the assessment, reason and reviewer's citation.
A carried confirmation names its original review record in `carried_from`. Count new assessments
on linked reviewer rows with `carried_from IS NULL`. Independent findings outside the list stay
in coverage. In review and fix (`doer-review-and-do`) they do not trigger an off-list contract
violation.

The optional independent check of a detailed design review is its own session on the review
attempt: `agent_sessions.metadata.purpose = review_evidence` (with `effort`), priced and counted
once in the attempt's cost. The attempt's `input_data.reviewEvidence` holds its state (`observed`,
`unavailable`, `interrupted`, `stale`, `timeout`), the source revision tested, the number of
experiments and a summary bounded to 1 KiB; the experiment bodies are evidence entries of the CR
store, not log lines. The CR snapshot serves both as the record's `reviewTurn`
(`snapshot-review-turn.ts`).

The `v_obligation_stats` view groups final deliveries by repository, producer, document, obligation,
saved obligation digest and flow. Compare `answered` with `answer_owed`, `evidence_supplied` with
`evidence_owed`, and `confirmed` with `review_owed`. Missing citations and missing reviews have
separate counts. A citation records the presence of evidence. Verification and the reviewer's
judgement remain separate. A dispute needs a confirmation to count as resolved. A later dispute
after resolution counts as reopened for that obligation version. Older records can have unknown
flow, digest or coverage data. Their missing metadata stays null.

`audit@14` extends `audit@13` with `run.check_waivers@1`
(`checks/check-waivers.ts`), advisory and never failing — it counts, per run and per step, the
checks a person accepted on a doer's delivery (a check with a `waiver` whose items include a
`waived` outcome), as numbers in `run_insights.numbers`: scope `run` (key `run`) and scope `step`
(key the activity type), metric `checks_waived`. It re-runs no check and reports none of the
waived check's findings as a pass or a new failure.

`audit@13` is `audit@12` with `designs.size@1`, information only — it never fails and files no finding. Each
design delivery measures itself when it is accepted and keeps the measure on its output, `size: {
pages, characters, claims }` (`change-requests/core/domain/delivery-size.ts`, the one definition):
a page is 3000 characters of the delivery's rendered design markdown — the `## ` section sequence
of each design document it keeps under `renderedDocuments`, the title block left out — rounded to
one decimal, and `claims` is its `claims` list's length. The solution architect's and the detailed
designer's outputs carry it, so the run record holds it in the attempt's `activity_records` row
with no part of its own; the check reads it off every accepted delivery but a panel member's draft
and lands it in `run_insights.numbers` — scope `delivery`, key `<activityType>@<activityRecordId>`,
metrics `pages`, `characters`, `claims` — no new table, column or view (Grafana reads `v_numbers`).
A delivery from before carries no size and is not counted. The prompts' size guides (the
architect about 2 pages and ~10 claims, the detailed design about 3 pages and ~25) are guides,
never gates: nothing refuses a design for its size, and these numbers are how a guide is checked
against what designs do. `audit@12` (CR-17) is `audit@11` with `run.numbers@2` in place of `@1`
(charged apart from estimated), and `audit@11` is `audit@10` with `findings.escaped@2` in place of
`@1` (a gate's own recorded escapes counted too).

`audit@10` is `audit@9` with the review cycle's live metrics, five advisory checks named clear of
`doer.claims@1` (which means obligation answers). A **gate** is a step id a review delivered under
(`<gateStepId>--<type>/cycle-<n>`, never a panel member's run); its producer is the doer its
reviews attest that revised under it, else the attested type that delivered last before its first
review (a phase producer named `developer@phase-1` is read as `developer`); it is keyed
`<producer>@<gateStepId>`. Its rounds are counted as the review protocol counts them — a doer
delivery opens the next, a verdict belongs to the open one — keeping only the rounds a review
delivered in, so a verify-only round folds into the next.

- `gates.rounds@1` — review rounds, reviews and revises per gate. Never fails.
- `gates.rounds@2` (`audit@15`, in place of `@1`) — the same rows, and per gate what review and fix
  tells apart: `reviewerRevisions` (a revise the reviewer published itself), `sendBacks` (a revise
  the doer made after a send-back; `revises` is the sum of the two), `approvedRounds` (rounds every
  review approved) and `retries` (attempts after the first of a delivery). A handoff gate has no
  reviewer revisions, so its send-backs equal its revises. The detailed design's and the
  developer's gates both run review and fix; at the developer's, a red check after a published fix
  counts as a send-back. A gate whose reviews attest no obligation takes its producer from the
  review's turn. Never fails. Sets sealed with `@1` keep their rows.
- `findings.origin@1` — each blocking finding of round 2 on: `repeat` (the round before disputed
  its obligation, by attestation or blocking finding), else `fix_introduced` (its anchor names a
  part the revise before it changed), else `missed`; `unknown` where the contracts cannot say.
  Round 1's are `initial`. Never fails.
- `fixes.bad@1` — fix-introduced findings per revise edit, an edit being one part the revise
  changed. Never fails.
- `verdicts.flipped@1` — a confirm turned dispute (or back) in another round or gate on an
  unchanged answer (same record, or same status, locator and further locators — what
  `answerDigest` hashes) and unchanged cited files: known only where both rows carry the
  attest-time `citedFiles` stamp; a flip without both stamps is counted with its files unchecked.
  An advisory finding per flip.
- `findings.escaped@1` — a later gate disputed an obligation an earlier gate's latest word had
  confirmed; counted on the earlier gate (its quality number) and as caught on the later one.
  An advisory finding per escape.

Which parts a revise changed and which an anchor names come from the delivery's own contract (its
review-protocol adapter's `whatChanged`, `partsAt` and `findingsOf`), which the run audit may not
import: the composition root hands `registerAuditChecks` a reader over the registered contracts
(`change-requests/core/structured-contract/review-protocol-reads.ts`, port
`run-audit/ports/ReviewProtocolReads.port.ts`). Their numbers land in `run_insights.numbers`
beside `run.numbers@1`'s — scope `gate` (key `<producer>@<step>`: `rounds`, `reviews`, `revises`,
`escaped`, `escapes_caught`, `flips`, `flips_files_checked`, `edits`, `bad_fixes`, `bad_fix_rate`)
and scope `gate_round` (key `<producer>@<step>#<round>`: `blocking_findings`, `initial`, `repeat`,
`fix_introduced`, `missed`, `origin_unknown`, `edits`, `bad_fixes`, `bad_fix_rate`) — no new
table or view; Grafana reads them from `v_numbers` (*Run audit*: the CR's gates and rounds; *Runs*:
per producer across runs).

`audit@9` is `audit@8` with `run.coverage@2` in place of `@1`. Its coverage rows add the change request's
functional area list (the record's `functional_area_list` part, from the CR store document's
`areaListRevisions`, which `change_requests.functional_area_list_revisions` held before the CR
store): `fa_added` and `fa_dropped` per revision — the id,
and the stage or person that revised it in `activity_type` — and `fa_off_list` for each functional
area a developer's change landed in that the last list does not name: which stage missed functional
areas. Advisory, like `@1`; same table, `run_insights.coverage`.

`audit@8` is `audit@7` with `steps.stepped_in@1`, information only — it never fails and files no
finding. One row per step-in on the CR, from the record's `step_ins` part (the CR's
step-ins, the CR store document's `stepIns`; `change_requests.step_ins` before the CR store): the run and its activity, `steer` or `copy`, who, how it ended,
the stop wait, the talk with the stopped run before the carry-on (`chat_ms`), whether it was
carried on and whether the carried-on run resumed the session or started fresh. Stored in
`run_insights.step_ins` — created in `run_insights` directly, 13's map (migration
`20261019055000_run_audit_step_ins`); Grafana reads `run_insights.v_step_ins` and
`run_insights.v_step_in_stats` (per week and activity: step-ins, steers, copies, the median stop
wait, the carried-on share, resumed and started fresh), granted to `grafana_rogo_ro` by name with
`USAGE` on the schema. The CR page's audit panel gets them as `stepIns`. `steps.overran` is
unchanged: the attempt ends at the stop, and the talk lies between attempts.

Alerts (folder *Audit*, local's on `rogo-postgres`, develop's on `rogo-develop-postgres` in local's
Grafana): a run sealed in the last 15 minutes with a blocking failure; an audit overdue (a claim
pending 15 minutes, or a final record sealed 15 minutes ago with none); a record sealed in the last
hour with an unexpected gap; a run sealed in the last 15 minutes whose review attested another
obligation list than its producer stamped (`obligations.ledger_mismatch@1`). Rebuilt audits never fire them.

Only a finished run is audited. Work in flight — a step running now, a ticket open now — is not
watched here.

### The run services' bots

A customer's bot — a Hermes bot registered as a System of that customer, such as the improvement
bot in rogo-analyst — hears of runs and acts on them in two ways (`arch.bot-integration`):

| Way | What | Where | Never |
|---|---|---|---|
| Hooks, out | `cr.run_record.sealed`, `cr.run_audit.audited`, `cr.retrospective.finished` / `answered`, `cr.finding.decided`, `run_analysis.answered` for a question the System asked, the change request signals `cr.signal.needs_you` / `stuck` / `failed` / `stranded` / `ready` / `ended` / `finished`, and the work item signals `work.signal.ready_to_close` / `plan_moved` / `stale` / `proposal_decided`: one delivery per subscription of the event's customer, and per subscription of the operations System, posted with `X-Rogo-Signature: sha256=<HMAC>` and retried at 30 s, 2 min, 10 min, then hourly for 24 h | `run-insights/core/bot-hooks`, schema `run_insights`; consumer `rogo-bot-hooks` and a dispatcher every `BOT_HOOK_DISPATCH_MS` (5 s; settings registry `bot-hooks.botHookDispatchMs`, a global override wins after a restart) under a lease; hooks are made on the Systems page, which shows each hook's last delivery and failures | record content in a hook (ids, states and API links only); a delivery to another customer's subscription (`deliversTo` is the one scope check, for live delivery and redelivery alike) |
| Toolset, in | One MCP server at `/api/mcp` (streamable HTTP, stateless): runs, the audit, run questions, retrospectives, work items, proposals, and a person's decision the bot was told — each tool the service its route calls, behind the same customer guard | `run-insights/features/bot-tools` | a tool for a person; a decision without `approvedBy` (`rule.bot-files-only-on-approval`) |

The one read across customers is the operator's, never a bot's: `retro_findings` in `rogo-ops`
(`_docs/features/agent-interface.md`, the editor's tool table) lists every retrospective finding
in a window, one short row each, with the Rogo builds each run ran on and the decisions —
`fixed` among them, a person's word that a finding was fixed in a named commit or change request,
and `raisedAfterFix` when a run that started after the fix raised it again. It is read-only and
offered only to a person holding `rogo.view` Rogo-wide, with no customer pinned or in a
full-access Ask (`rogo-x`); its runner refuses every System, the operations System included, and
decisions and recurrence stay per customer (`arch.run-retrospectives` #7).

The improvement suggestions (`improvements_suggest`, `improvements_read`, `improvements_history`,
`arch.improvement-suggestions`) are the operator's too, and group and rank those findings: the
Improvement Suggestion Service (`run-insights/core/improvement-suggestions`) reads every page of
open findings through the Run Retrospective Service, groups them — `rogo_*` by key across
customers, Rogo's own code; `target_*` per customer and repository — ranks them, and asks one
`improvement_suggestions@1` analysis for the top N. Across customers that analysis has no owner
(`RunAnalysisService.ask(..., { owner: 'none' })`): no customer and no change request, so it is
readable by no customer's people or Systems, its run is logged under no CR, and it runs on the
global `run_analysis` agent. It reads Rogo's running source (no target checkout) and, through its
context tools, open work, change requests in flight, a clone's commits since a finding was last
seen (`RepositoryLog`) and past runs; it cites the record only, and its gate refuses an exclusion
whose work item, CR or commit does not hold. Its history table,
`run_insights.improvement_suggestions`, keeps who asked, with what, and the candidates it gave the
model — never a state, answer or cost, which are the analysis's. One start per scope at a time,
under a shared sweep lease (`run_insights.improvement_suggestions:<scope>`). It files nothing.

A bot that missed a hook reads the retrospectives feed (`retro_feed`), or a person re-sends the last
day's events from the Systems page (`POST /api/systems/:id/hooks/:hookId/redeliver`, read back from
`event_log`, so events from before the hook was made go too).

The operations System (Rogo-wide, no customer) may also hold a hook. Its subscription has no
customer and receives every customer's events of its types. A customer's System still receives only
its own customer's. A `ping` to it carries `customerId: null`. This is how the operator's bot
(rogo-bots' `release` profile) hears the `cr.signal.*` and `work.signal.*` signals. Both are written
to one signal outbox (`platform.agent_signal_outbox`, `platform/core/agent-signals/`,
`delivery_kind = signal`) and published through durable event history and the same table's
generic `event` delivery lane to `rogo:events`, each interface selecting its own signal prefix: `cr.signal.*` by the
`rogo-agent-signals` consumer and a once-a-minute sweep; `work.signal.*` by the
`rogo-work-signal-watch` (`rogo:work-signals`) and `rogo-work-signal-events` (`rogo:events`)
consumers, a five-minute sweep under a lease, and the proposal decisions. A signal's body links
`changeRequest` when it names one, `workItem` for a work item signal, and, while an approval request
is pending, `approvals`. A `work.signal.*` often names no change request: its customer is the
`customerId` in its data, and a `work.signal.proposal_decided` also reaches the proposing customer's
own System. On local and develop, `seed.ts` gives the operations System one hook per stack to
rogo-bots' receiver (`host.docker.internal:18711`) for every `cr.signal.*` and `work.signal.*` type
(`OPS_HOOK_EVENTS`; a hook row seeded before the work types existed is kept and gains them on the
Systems page), and `pnpm ops-hook:secret` prints its secret. It is never seeded on e2e or in
production; production's is made on the Systems page. A bot that missed a signal reads
`recent_signals` or `recent_work_signals`.

Workflow-event history is appended through `IEventLog` / `PrismaEventLog` before transport;
`IEventLogRepository` / `PrismaEventLogRepository` keep redelivery and batched reader queries.
The durable store is `shared.event_log`, with ordered stream counters in
`shared.event_log_streams`: `cr/<id>` or
`platform/<entity-type-or-workflow>/<entity-id-or-global>`. Transactional writers append with
the owner mutation and retry the whole transaction on serialization/deadlock failure. A CR-less
event stores null `change_request_id`, never `''`; a work signal's entity is its work item or
proposal, as resolved by `shared/core/domain/workflow-event-log.ts`.

The existing outbox's `delivery_kind = event` rows store original Redis fields as TEXT envelopes.
`EventDeliveryRelay` retries pending deliveries at boot and every second under its advisory lock,
using raw Redis transport rather than recursively publishing another durable event. Redis Lua
appends before setting a delivery-id marker with a 30-day TTL, so lost acknowledgements can retry
without changing wire fields. Signal queries always filter `delivery_kind = signal`, even when
a generic delivery's event type begins with `cr.signal.`.

Consumer-group readiness runs before delivery, including raw signals whose CR was deleted, and
repeats after reconnect. The old `rogo-archiver` group is only a migration source:
`retireEventArchiver.ts` imports pending/unread messages without republishing, ACKs after commit,
and destroys the group only under an atomic no-pending/no-unread guard. Passes are bounded to
1,000 messages or 20 seconds; malformed or trimmed pending messages block retirement explicitly.
Migration `20261025090000_durable_event_log` supplies streams/counters and the outbox discriminator.

`cr.changed` bypasses durable history. An event for a known deleted CR keeps its original wire
transport without a new history row; transport failure remains visible to its source signal's
retry path. Audit facts still use synchronous, nonthrowing `IAuditEmitter` delivery — a log line on
stdout, which Alloy ships to Loki — with no outbox. Session event logs and immutable run records are unchanged.

`_docs/features/agent-interface.md` covers the signals, their cause keys, their payload and the
tools the bot calls back with (§9 for change requests, §10 for work tracking).

## Logging a run and its failures

The logs tell the whole story of a run — every step and meaningful function, its decisions and
outcomes, with the run's ids on every line — and no failure is swallowed or reduced to a bare code
without its evidence. Two questions are answerable from the logs alone, for any change request:
*what did this run do?* and *why did it fail?*

**The contract — how every new line is written.** What a change is held to is stated once, in
`arch.observability-framework` (items 1 and 10–12) and `rule.log-through-getlogger`; the parts
`pnpm lint` already refuses are listed in that document's "Enforced by the gate". This section
says how it works.

- **Name**: `<area>.<thing>.<event>` in snake case (`ask_judge.reply.invalid`,
  `harness.run.tool`, `step.entered`); never prose as the message. An existing line keeps its name
  unless its readers change with it (alerts, `scripts/logs.sh`, the run record, the run audit,
  the skills).
- **Ids come from the frame, never by hand.** `logger.ts`'s pino `mixin` writes the current
  correlation frame's ids on every line, when the line is written — so a logger taken at wiring,
  outside any frame, carries the frame of its caller. A key the writing logger bound itself (a
  `crLogger`) or a field on the line wins; no key is written twice. The audit logger is left
  alone. The ids (`RunIds`): `correlationId`, `changeRequestId`; inside a step `activityRecordId`,
  `stepActivityType`, `stepAttempt` (the step and its attempt, `activity_records`), `stepKey`,
  `phaseId`; inside a harness run `sessionId`, `harness`; `workItemId`, `ticketId`, `intakeId`,
  `customerId`, `actor`; in a sweep `sweep`, `sweepRunId` (`RunIds`, `logger.ts`). Three
  counters, three names: `activityType` / `attempt` are Temporal's (the activity function and its
  retry), `stepActivityType` / `stepAttempt` the step's, and the ask judge counts its own tries as
  `tries` (`ask_judge.try_failed`).
- **Frames** (`run-context.ts`): `withRunContext(ids, fn)` enters a frame *copied* from the current
  one with `ids` over it — never a mutation, so a sweep or a panel handling several change requests
  keeps each one's ids apart. Where each frame opens:

  | Entry | Where | Ids it sets |
  |---|---|---|
  | Activity interceptor | `shared/infrastructure/temporal/failureLogInterceptor.ts` | correlation, CR (from the input, else the `cr-<id>` workflow id), record, step type; no frame when it has neither a correlation nor a CR |
  | Activity body | `withCorrelation` / `withActivity` (`temporal/activities/_correlation.ts`, `execute-activity.ts`) | correlation |
  | Executor | `activity-executor.ts`, on entry and again once the record exists | `changeRequestId`, `activityRecordId`, `stepActivityType`, `stepAttempt` |
  | Stream event | `StreamConsumerLoop.ts` | the event's correlation and its identity's CR |
  | HTTP | `correlationId.ts` (the request, before auth); `platform/features/middleware/run-frame.ts` (the actor after auth; `/change-requests/:id`, `/work-items/:id` and the ticket paths by their owner, a uuid only) | correlation, `actor`, `changeRequestId` / `workItemId` / `ticketId` |
  | MCP tool call | `platform/features/mcp/stateless-server.ts` | the ids the call's arguments name |
  | Session tool host | `SessionToolHttpHost.serve` (always), the Claude SDK tool host (`sdk-tool-host.ts`) | the run's ids |
  | Sockets, ticket routes | `SocketIOAgentSessionTransport.ts`, `interactive-sessions.routes.ts` | `ticketId` |
  | Judges | ask (`SubscriptionAskJudge.ts`), the claim verifier (`SubscriptionClaimVerifier.ts`), design-currency (`dispatch/core/design-currency/judge.ts`) | the CR's ids; the plan-adherence judge runs inside its step's frame, the seed-quality judge carries none |
  | Harness run | each runner's `run()` through `runFrameOf` (`harnesses/run-lines.ts`): `RunParams.identity`, else the decision context; the prompt loop adds `sessionId`. The ACP client, lease holder, run event log, `TurnTap` and hosted sessions keep the frame they were made in and re-enter it per line (`sessions/frame-bound.ts`), so stderr, exit and timer lines carry it | `harness`, `changeRequestId`, `activityRecordId`, `stepActivityType`, `stepAttempt`, `sessionId` |
  | CR creation | `startChangeRequest` (`change-request-gateway.ts`), `IntakeService.createAndLink` / `createWithIntake`, the dev create route — once the row exists | `changeRequestId` |
  | Intake | `cr-intake/run.ts`, `headless-run.ts` | `intakeId`; correlation `cr-intake:<id>` when none is inherited |
  | Conversation | `ConversationService`, when the conversation's `ref` names a CR (run thread, run copy, CR assist); a ticket's hosted step chat carries its `ticketId` from the socket or route frame | `changeRequestId` |
  | Work item | the `WorkItemLog` port (`work-tracking/core/work-items/log.ts`) | `workItemId` |
  | Timer | `withSweep(name, fn)` on every `setInterval` and the dispatch wake; the reconcile, reaper and dispatch sweeps open a frame per change request inside the tick (reconcile adds the record) | `sweep`, `sweepRunId`, then the item's ids |

  A timer that runs inside a run (heartbeat, lease renewals, the approvals poll, the intervention
  watch) keeps the run's frame, not a sweep's.
- **Sweeps and timers** run in `withSweep(name, fn)`: `correlationId` is `sweep:<name>`, stable,
  because `correlationId` is a Loki label and a new one per tick is a new stream; the tick's own id
  is `sweepRunId`. A thrown tick is logged `sweep.tick.failed` (error, `err`;
  `shared/infrastructure/sweeps/SweepExecution.ts`) and swallowed.
- **Levels**: `debug` — the detail of how (each tool call, git command, publish and consume, a
  settings read used for a decision); `info` — the narrative, one line per meaningful outcome (a
  step, park, gate round, model call, commit, push, merge, verdict, dispatch act): reading only
  info tells the run's story; `warn` — refused for what the caller or the model sent, a retry, a
  fallback taken, a give-up the run survives; `error` — ours failed.
- **Evidence**: a failure decided on output (a model's reply, a subprocess's output, an HTTP body)
  carries it as `evidence` through `failureEvidence()` (`shared/core/domain/failure-evidence.ts`):
  at most 4096 characters (`FAILURE_EVIDENCE_MAX_CHARS`), secret-scrubbed, the middle cut and
  marked. Failure evidence is logged and stored whatever `CAPTURE_AGENT_CONTENT` says (`arch.observability-framework#12`) —
  that setting governs content kept from runs that succeed. A model's JSON answer is read with `readJsonReply(text, schema)`
  (`shared/core/domain/model-reply.ts`): the value, or `empty | no_json | not_json | schema` with a
  `detail` and a bounded `excerpt`.
- **Scrubbing**: one scrubber, `shared/core/domain/secret-scrub.ts` (vendor keys, JWTs, bearer
  tokens, private keys, a URL's user-info). The `err` / `error` / `cause` serializers pass the
  message and stack of the error and of each cause through it.
- **Request lines** carry the method, the scrubbed URL, the status and a short list of harmless
  headers (`platform/features/middleware/request-log.ts`), never `authorization`, a cookie or a
  machine secret: a header is logged only when it is on that list.
- **Expected absence** (a file that may not exist) goes through `absentOn(error, ['ENOENT'])`
  (`shared/core/domain/absent-on.ts`): absent on those codes, rethrown otherwise. Git keeps
  `classifyGitError` / `gitFallback`. A bare `catch {}` or `.catch(() => null)` fails `pnpm lint`
  (`rogo/no-silent-catch`, `eslint-rules/no-silent-catch.js`): a handler logs, rethrows, carries
  the error on or calls `absentOn`, or opts out with `// silent-catch-ok: <reason>`.
- **Converting a catch keeps its outcome**: a silent catch becomes *log at warn with `err`, then the
  same fallback*. It changes behaviour only where the old outcome was itself a defect.
- **Repeats**: a line that can repeat on every tick during an outage logs on state change, with a
  count.

**The failure rules:**

- **The error goes under `err`.** `logger.ts` serializes `err`, `error` and `cause` with
  `pino.stdSerializers.errWithCause` — message, type, stack and the cause chain — so an `{ error }`
  line no longer prints `{}`; new code still writes `err`. `error: e.message` or
  `error: String(e)` throws the stack and the cause away, and lint refuses it — a
  `no-restricted-syntax` guard in `eslint.config.js` rejects a logger call whose `err`, `error`,
  `reason` or `detail` is `x.message`, `x?.message`, `String(x)` or
  `x instanceof Error ? x.message : …`, on a pino method or a `log<Level>` wrapper. Under
  `temporal/workflows/` the same shapes are refused with a different answer: pass
  `...describeTemporalFailure(error)`, since an Error loses its fields crossing the `wf.log` sink.
  The frozen folders are exempt.
- **A line about a change request runs in its frame** (`withRunContext({ changeRequestId })`); a
  caller that holds a logger for one CR may keep `crLogger(changeRequestId, extra?)`, whose own id
  wins over a frame's. The id is added by hand only where no frame can carry it (`arch.observability-framework#10`), and then
  as `changeRequestId` — a logged `crId` fails `pnpm lint` (`no-restricted-syntax`).
- **Describe before you carry.** `describeFailure(error, { stack? })`
  (`shared/core/domain/describe-failure.ts`, portable) gives the innermost message, its type, a
  bounded cause chain (≤ 5 links, ≤ 1 KB each) and an `activityRecordId` met on the chain.
  `describeTemporalFailure(error)` (`shared/infrastructure/temporal/describe-temporal-failure.ts`,
  safe in the workflow bundle) adds `failureKind` (`application | timeout | server | cancelled |
  terminated | unknown`), `timeoutType`, `nonRetryable`, `applicationType` and the failed
  `activityType`. What rides in a workflow payload, an event or evidence is a description, never
  an Error and never a stack — the stack stays in the activity-side log line.
- **Workflow code logs through `wf.log`** (`workflowLog()` outside a workflow context): the SDK's
  built-in sink carries it to the worker's pino-backed Temporal runtime logger
  (`temporal-runtime-logger.ts`: `installTemporalRuntimeLogger()`, called in `worker.ts` before
  the first connection), which
  also forwards the core's own warnings and derives `changeRequestId` from a `cr-<uuid>`
  workflow id. An Error loses its fields crossing the sink, so a workflow line passes
  `describeTemporalFailure(...)`, not `err`.
- **No catch turns a failure into "absent" without a line.** Expected absence (a git path or
  revision that does not exist, a closed workflow on a health read) is silent or at debug;
  anything else is at warn. `git-failure.ts` is the git classifier (`classifyGitError`,
  `noteGitFailure`, `gitFallback`).
- **Levels.** A request refused for what the caller sent is warn (HTTP 4xx, a refused submit —
  `ToolCallRefusedError` — or a tool guard); a failure of ours is error (HTTP 5xx, a tool handler
  that threw, a crashed harness). A process that hits an uncaught exception or an unhandled
  rejection logs `process.uncaught_exception` / `process.unhandled_rejection` at fatal and exits
  (`installCrashHandlers`).

The lines a failure leaves, by where it happens:

| Where | Line | Carries |
|---|---|---|
| Activity attempt | `activity.attempt.failed` (warn) | the Temporal description, `err`, `activityType` (the Temporal function), `stepActivityType`, `attempt`, `changeRequestId`, `activityRecordId`, inside the activity's correlation (`failureLogInterceptor.ts`); the SDK's own "Activity failed" line beside it |
| Activity payload | `activity.payload.size` | debug always; warn above 512 KB, error above 1.5 MB (Temporal refuses 2 MB), naming the direction and the largest top-level fields |
| Workflow | `workflow.failed`, `step.call.failed`, `panel.member.rethrown` | the description; the terminal evidence and `cr.workflow.failed` data carry it too |
| Audit | `activity.finished` with `failed` | `failureType`, `nonRetryable`, `failureMessage` capped at 200 characters; the full text only in the logs |
| Harness | `harness.run.start` / `harness.run.end` / `harness.run.error`, `harness.run.cap_reached`, `harness.process.exited` | harness, model, attempt, the activity and CR; the exit line has code, signal and the stderr tail (`StderrTail`) |
| Tool host | `session_tools.handler.refused` (warn) / `.failed` (error), `session_tools.http.refused` | tool, call, CR, record; never a token |
| Stream consumer | `consumer.process.failed`, `consumer.parse.failed` | type, eventId, changeRequestId, group, `pending: true`, inside the event's correlation — a reader names an event's identity with `StreamReader.identify` (`identifyWorkflowEvent` for the workflow-event stream) |
| HTTP | `request failed` | 4xx warn, 5xx error; status, method, route, `changeRequestId`; `HttpError` keeps its `cause` |
| Executor | `executor.failed` (error); `executor.session_save_failed` (warn) | the thrown error under `err`, the record; the second is a delivered step whose session save failed after its submit (below) |
| Session save | `session.anchor_write_retry` (warn), `session.continuation_write_failed` (warn), `session.run_failed_before_save` (warn), `session.end_write_failed` / `session.write_fenced` (warn) | key, `endReason`, `epoch`, `err`; a retry adds `retry` and `delayMs`; the continuation line adds `activityRecordId` and `submitted` |

**A failure keeps its cause.** Logs age out; these do not:

- **`activity_records.error_detail`** (JSONB): the thrown error's cause chain,
  `[{ name, message, code? }]`, outermost first, innermost last, at most 10 links, cycle-safe. Each
  message is secret-scrubbed and bounded like a refused call's result (`boundedErrorText`,
  `agent-trace-redaction.ts`); `code` is the error's own (`P2010`, `ECONNRESET`). Built by
  `errorDetailOf` (`agent-execution/core/domain/error-detail.ts`). The executor's catch writes it
  on a failed record; a delivered record whose save failed carries it too; a retry of the
  attempt clears it. `explain_cr` reads it as `problem.causeChain`.
- **A wrap passes `{ cause }`.** `SessionLeaseLostError` takes `ErrorOptions`, so the error it wraps
  stays on the chain.
- **`SessionAnchorWriteError`** (`agent-execution/core/ports/SessionLease.port.ts`, a
  `SessionLeaseLostError`): the `budget_continuation` anchor a drive must write once its run
  returned could not be written — the store threw on every try. Its `cause` is the store's error.
  Recovery classifies it as a lost lease (the workflow-facing cause stays `lease_lost`), but the
  park message says what happened: `Interrupted: the run's session could not be saved after it
  ran: <innermost message>` (`anchorWriteInterruptionMessage`, `cancellation.ts`; recognised by
  name, `ANCHOR_WRITE_ERROR_NAME`).
- **The run's numbers survive a later throw.** Once the harness run returned, an error after it
  carries the result (`withRunPartial`), so `agent_turns`, tokens and cost are written.
- **`agent_sessions.stop_reason`** (`end_turn`, `max_turns`, `budget`, …) and **`num_turns`**:
  how the harness run ended, written at the session's end on the success and the failure path.
  Null on a run that reported none and on rows from before.
- **`session.interrupted`'s `reason`** (audit, optional): the interrupting error's message chain,
  outermost first, joined ` <- ` and bounded (`messageChainOf`). Absent on older lines.

**A failed save never fails finished work.** The session's anchor is bookkeeping; the
lease fences it only so a stalled worker cannot overwrite a newer drive's resume point
(`HeadlessSessionDriver.ts`):

- An anchor write the store **throws** on is tried again while the lease is still ours: 250 ms,
  1 s, 3 s, each logged `session.anchor_write_retry` with `err`. A lease lost between tries is a
  `SessionLeaseLostError` with the store's error as its cause.
- A write the fence **refuses** (no live lease of this epoch) is never retried: that is a real
  takeover, a lost lease, logged `session.write_fenced`.
- A `budget_continuation` write that still fails is a `SessionAnchorWriteError`, logged
  `session.continuation_write_failed`. With **no accepted submit** the step parks `interrupted`
  on it and the Dispatcher resumes it. With an **accepted submit** the step delivers anyway: the
  end is written as an ordinary `interrupted` (resumable from the transcript); if that write
  fails too, the next drive starts fresh (`session.resume_skipped`, `unwritten: true`) and never
  resumes from an end that was never written. The executor then writes the failure to the
  record's `error_detail` and logs `executor.session_save_failed`
  (`agent-execution/core/ports/session-save-failures.ts` carries it from driver to executor,
  in-process).
- A run that threw **and** whose save then failed logs its own error as
  `session.run_failed_before_save` and parks `interrupted` on the save's failure.
- The `hosted_sessions_end_reason_known` CHECK lists every `SessionEndReason`, `budget_continuation`
  included (migration `20261027120100_…`); `hosted-sessions-end-reason-check.spec.ts` (on fakes) fails when the two differ.

**The invariant monitor reports once** (`platform/features/invariants/invariantMonitor.ts`). Each
sweep replays a change request's whole log, so a historic violation is found every tick. It logs
`invariant.violation: …` once per change request, invariant and edge (from, to, `occurredAt` —
never its index); again only when the set changes, or when a key comes back after it went. The
sweep summary is `invariant.monitor.violations` (error) only when a new one was logged, else
`known_violations` or `clean` at debug. The latch is in memory: one report per process start. A
failed change request restarted into any step (`recover_restart`) is a legal edge, and continuity
is not compared across a generation.

**The same sweep asks every in-flight workflow whether it replays**
(`platform/features/invariants/workflowTaskSweep.ts`). While one cannot (the in-flight rule
`cannotReplay`'s condition: a pending workflow task past its first attempt) it logs
`workflow.task.failing` (error; `changeRequestId`, `crNumber`, `attempt`, `reason`, `runId`) on
**every** sweep — not latched, so the alert below sees it repeat — and `workflow.task.recovered`
(info) once when it clears: it replays again, or the change request is no longer in flight. No page,
pipeline view or status read is needed. The last sweep is the system status's `workflows.replay`
check (`_docs/environments.md`).

An oversized activity result is the one failure the worker never sees: the Temporal server
accepts the completion and records the attempt failed ("Complete result exceeds size limit.",
`ServerFailure`, non-retryable). Its traces are the worker's `activity.payload.size` error line,
the server's own warn "Blob data size exceeds the warning limit." (service `temporal`,
`wf-id=cr-<id>`), and the step's park reason.

**Log level per stack.** Local and prod run at `info` (the default, `.env.example`); develop and
e2e set `LOG_LEVEL=debug` in their compose file, never in `_<env>/.env`. Debug on develop adds
Loki volume on a box whose disk is managed (`_docs/environments.md`, "Disk on the box"); its 72 h
retention bounds it.

### The lines a run writes, by area

The lines that tell a run's story or name its failure, by area of the code. Each carries the
frame's ids (above) on top of what the table lists, so "carries" names only the line's own fields.
Reading the info lines alone, oldest first, is the run's story; the warn and error lines are where
it went wrong. Detail lines that only count or time a step are left out; the code is the full list.
A rename keeps its readers: alerts, `scripts/logs.sh`, the run record, the run audit and the
skills read lines by name.

**The CR workflow** (`change-requests/infrastructure/temporal/workflows/`, through `workflowLog`
— replay-safe, no new commands):

| Line | Level | Carries | Where |
|---|---|---|---|
| `step.entered` / `step.finished` | info | step key, kind, `stepActivityType`, phase, cycle; finished adds `status`, `activityRecordIds`, `recordCount` | `v9-workflow.ts` |
| `cr.parked` / `cr.park.released` | info | `parkId`, `parkKind`, `causeKind`, `causeCode`, step key, cycle | `state-runtime.ts` |
| `cr.input.accepted` / `cr.input.refused` / `cr.input.discarded` | info / warn / info | the input's kind and id, the refusal's reason | `state-updates.ts`, `v9-workflow.ts` |
| `cr.redo` / `cr.pause` / `cr.cancel` | info | the control input that drove it | `v9-workflow.ts` |
| `phase.synthesized` / `phase.started` / `phase.completed` | info | `phaseId` | `v9-workflow.ts` |
| `gate.round.decided` | info | `phaseId`, step, producer, `cycle`, `outcome`, `mustFix`, `failedCount` | `shared-steps.ts` |
| `gate.round.verdicts` | debug | each reviewer's verdict (kept off `gate.round.decided`) | `shared-steps.ts` |
| `gate.exhausted` | warn | the gate's rounds ran out | `shared-steps.ts` |
| `workflow.continue_as_new`, `workflow.finished` | info | `finalStatus`, `generation`, `phasesCompleted` | `state-runtime.ts`, `v9-workflow.ts` |
| `workflow.failed`, `step.call.failed`, `panel.member.rethrown` | error / warn / warn | `describeTemporalFailure` | `v9-workflow.ts`, `shared-steps.ts` |
| `temporal.workflow.started` | info | `workflowId`, `changeRequestId` | `TemporalWorkflowEngine.ts` |
| `temporal.workflow.signalled` / `.updated` / `.queried` / `.cancel_requested` | debug | the workflow and the signal, update or query; each `*_failed` twin at warn with `err` | `TemporalWorkflowEngine.ts` |
| `cr.state.projected` | debug | the checkpoint's `checkpointReason` | `temporal/activities/cr-progress.ts` |

**The activity executor, context and prompt** (`change-requests/infrastructure/agents/execution/`):

| Line | Level | Carries | Where |
|---|---|---|---|
| `executor.agent.resolved` | info | `agentId`, `profile`, `mode`, `harness`, `model`, `effort`, `family`, `caps`, `maxBudgetUsd`, `panelRole`, `panelKey` | `activity-executor.ts` |
| `assignment.resolved` | info | `activityType`, agent, harness, model, mode, effort, scope, assurance level, panel | `agent-execution/core/assignments/panel-run.ts` |
| `assignment.panel_unresolved` | warn | why the panel could not be resolved | `resolve-panels.ts` |
| `agent.prompt.resolved` | info | the prompt's fingerprint and sections | `prompt-resolver.ts` |
| `executor.delivered`, `executor.pushed` | info | the record's delivery; the pushed branch and sha | `activity-executor.ts` |
| `executor.failed`, `executor.setup.failed` | error | `err`, `durationMs` | `activity-executor.ts` |
| `executor.session_save_failed`, `executor.step_in.settle_failed` | warn | `err` | `activity-executor.ts` |
| `context.plan_phase_unreadable`, `context.stage_docs_unreadable`, `gate_history.unavailable` | warn | `err`; the step goes on without that context | `context-gatherer.ts`, `gate-history-builder.ts` |
| `step_in.note_expired` | warn | `stepKey`, `noteId`, `at`; a note left over 24 h ago is taken without reaching the run (the notes are in the CR store document, `doc.interventions`) | `cr-store-run-interventions.ts` |

**Harness runs and sessions** (`agent-execution/infrastructure/agents/harnesses/`, `sessions/`):

| Line | Level | Carries | Where |
|---|---|---|---|
| `harness.run.start` | info | harness, model, purpose, `promptBytes` | `AcpHeadlessRunner.ts`, `ClaudeAgentSdkRunner.ts` |
| `harness.run.session_opened` | info | `sessionId`, `resumed`, `forked`, `provider`, `servedModel` | `AcpHeadlessRunner.ts` |
| `harness.run.prompt` | debug | kind, bytes | `AcpHeadlessRunner.ts` |
| `harness.run.tool` | debug | `tool`, `toolUseId`, `inputBytes`, `outcome`, `durationMs`, `resultBytes` | `harnesses/run-lines.ts` |
| `harness.run.submit` | info accepted / warn refused | `submitTool`, `accepted`, `rejectedStreak`, `submits`; a refusal adds `refusal` (bounded) | `harnesses/run-lines.ts` |
| `harness.run.end` | info | stop reason, turns, tokens, requests, cost, `finalTextBytes`, `durationMs` | both runners |
| `harness.run.error` | error (ACP) / warn (Claude Code) | `errorClass`, `reason`, `err`, the stderr tail; read by the harness alert | both runners |
| `harness.run.cancelled`, `harness.run.cap_reached`, `harness.run.budget_stop` | info / warn / warn | what the run had done when it stopped | `AcpHeadlessRunner.ts` |
| `harness.run.budget_read_failed` / `harness.run.budget_unenforceable` | warn / error | `err`; the second stops a limited run whose spend stays unreadable | `AcpHeadlessRunner.ts` |
| `harness.run.tool_guard_failed` | warn | the guard's error | `AcpHeadlessRunner.ts` |
| `harness.process.exited` | info / warn when unexpected | code, signal, stderr tail | `AcpSession.ts` |
| `claude.run.error`, `claude.stderr` | warn / debug | the result's error text; a stderr line in the run's frame | `ClaudeAgentSdkRunner.ts` |
| `harness.state.unreadable`, `claude.saved_cost_unreadable` | warn | path, `err` (a missing file is absent, not a warn) | `state-read.ts`, `cost-state.ts` |
| `subscription.lease.acquired` / `subscription.lease.released` | info / debug | harness, model, `leaseKind`, `holder`, `leaseId`, `waitedMs`, `skipped`; `heldMs` | `SubscriptionGate.ts`, `slots.ts` |
| `pricing.lookup_failed`, `agent_trace.persist.failed` | warn / error | `err` | `RouteRequestPricer.ts`, `recordAgentTrace.ts` |
| `session.anchor_write_retry`, `session.write_fenced`, `session.continuation_write_failed`, `session.run_failed_before_save` | warn | see "A failed save never fails finished work" below | `HeadlessSessionDriver.ts` |
| `session_tools.handler.refused` / `.failed`, `session_tools.http.refused` | warn / error / warn | tool, call; never a token | `SessionToolHttpHost.ts`, `sdk-tool-host.ts` |

**Model calls and judges** — every call logs one outcome line; an unusable reply logs warn with
`kind` (`empty | no_json | not_json | schema`), `detail` and `evidence`:

| Line | Level | Carries | Where |
|---|---|---|---|
| `obligation_judge.answers_unread_for_report` | warn | `err`; a delivery or audit read of a record the retired obligation judge left goes on without them | `validation-record.ts` |
| `ask_judge.asked`, `ask_judge.reply.invalid`, `ask_judge.try_failed`, `ask_judge.not_checked` | info / warn | `kind`, `detail`, `evidence`, `err` | `SubscriptionAskJudge.ts` |
| `ask.answered` / `ask.failed` / `ask.no_model` | info / warn / info | `askId`, `purpose`, `model`, `provider`, `outcome`, `repairs`, tokens, `durationMs`, `costUsd`; failed adds `schemaErrors`, `evidence` | `models/core/ask/ask.ts` |
| `ask.record.failed` | warn | `err`; the `model_asks` row was not written | `ask.ts` |
| `text_completion.done` | info | `purpose`, `model`, `credential`, `outcome`, `durationMs`, `replyBytes`, tokens, `costUsd` | `ClaudeTextCompletion.ts` |
| `decide.attempt` / `decide.outcome` | info (warn on a failed attempt) / info | `purpose`, `model`, `outcome`, `durationMs`, tokens, `costUsd` | `change-requests/core/decide/decide.ts` |
| `consistency_oracle.judged` / `.reply_unparsed` / `.llm.failed` | info / warn / warn | `status` (`off`, `judged` or `failed`), `detail`, `evidence` | `plan-adherence-judge.ts` |
| `seed_quality.judged` / `.reply.invalid` / `.judge_failed` | info / warn / warn | `detail`, `evidence` | `seeds/quality.ts` |
| `system_one.decided` / `system_one.reply.invalid` | info / warn | `detail`, `durationMs` | `SystemOneDecisionModel.ts` |
| `intake.draft_from_attachment.drafted` / `.failed` | info / warn | `attachmentId`, `err`; the upload is kept | `draft-from-attachment.ts` |

The design-currency judge has no line of its own: it is `ask.answered|failed` with its purpose and
CR id.

**Structured contract, completion checks and gates** (`change-requests/core/structured-contract/`):

| Line | Level | Carries | Where |
|---|---|---|---|
| `contract.submit.decided` | info accepted / warn refused | `contract`, `stage` (`submit` per round, `delivery` per delivery), `decided`, the rule and reason | `build-config.ts` |
| `completion.check.ran` | debug pure / info I/O | `check`, `kind`, `trigger`, `verdict`, `durationMs` | `completion/verifier.ts` |
| `document_script.ran` | info | `documentId`, `script`, `outcome`, exit code, `durationMs`, the failing output tail as evidence | `document-script-check.ts` |
| `developer.repo_checks.ran` | info | each check's `command`, `exitCode`, `ok`, `durationMs`; the failing tail as evidence | `activities/developer/completion-checks.ts` |
| `validation_record.persist_failed` | warn | `err` — whatever the harness passes | `validation-record.ts` |
| `submit_gate.*` (`prepare_failed`, `evidence_unread`, `file_unread`, `listing_failed`, `worktree_unresolved`) | warn | path, `err`; the gate reads on without it | `build-config.ts`, `worktree-read.ts` |
| `contract_submit.advertised_shape.unrepresentable`, `revise_scope.context_unread` | warn | `err`; a fallback that changes what is checked | `advertised-shape.ts`, `revise-scope-rule.ts` |
| `review_protocol.adapter_failed` / `review_protocol.ports_unwired` | debug / warn once per process | contract, part, `err` | `cycle-brief.ts`, `engine-ports.ts` |
| `deliverable.committed` | info | sha, paths, step key | `deliverables/produce.ts` |

**System steps — commit, verify, close, preview** (`change-requests/infrastructure/agents/system/`,
`infrastructure/git/`):

| Line | Level | Carries | Where |
|---|---|---|---|
| `phase_committer.committed` | info | `phaseNumber`, `committed`, `sha`, `branch`, `pushMs` | `commit.ts` |
| `phase_committer.diff_failed`, `.functional_area_check.failed`, `.scope_verdict.unavailable`, `.refused` | warn | `err` | `commit.ts`, `core/scope/functional-area-check.ts` |
| `agent.phase.consistency`, `agent.phase.functional_area_check`, `agent.phase.scope_verdict` | info | the verdict | `commit.ts`, `core/scope/functional-area-check.ts` |
| `verification.command` | info | `name`, `command`, `exitCode`, `durationMs`, timeout, `outputTail` | `ChildProcessVerificationRunner.ts` |
| `verification.decided` | info / warn when the checks could not run (the environment broke one, or none ran and no skip says why — the step parks) | status, the checks, `skipped`, the interpretation | `verify.ts` |
| `verification.package_json.unreadable` | warn | `err`; refused (an absent file is `skipped: no package.json`) | `ChildProcessVerificationRunner.ts` |
| `verification.lease.acquired` / `.released` / `.reconciled` | info | the docker lease | `DockerVerificationRunLease.ts` |
| `verification.required.started` / `.finished` / `.failed` | info / info / warn | the required script (`browser-smoke`) | `ChildProcessVerificationRunner.ts` |
| `cr_closer.decided` | info | feature and target branch, `merge`, `autoMerge`, `allowDirectMerge`, `integrator` | `close-cr.ts` |
| `cr_closer.integrated` / `.not_integrated` / `.refused` / `.integration_failed` | info / info / warn / error | `merged`, `prUrl`, `mergeSha`, `durationMs`; `err` | `close-cr.ts` |
| `integrator.github.pr_opened` / `.merged` / `.merge_attempt_failed` / `.pr_left_open` | info / info / warn / warn | PR number, attempt, the GitHub status and bounded body | `GitHubIntegrator.ts` |
| `phase_closer.decided` / `phase_closer.statuses_unreadable` | info / warn | which of the six causes (`why`), the zod issues (`detail`) | `close-phase.ts` |
| `preview.deploy.deployed` / `.skipped` / `.no_url` | info / info / warn | `command`, `exitCode`, `previewUrl`, `durationMs` | `preview-deploy.ts` |
| `preview.deploy_file.unreadable` / `.invalid` | warn | path, `err` | `preview-deploy.ts`, `stop-preview.ts` |
| `verification.browser_report.unreadable` / `.pattern_invalid` | warn | path, `err` | `browser-report.ts` |

**CR lifecycle and destructive operations** (`change-requests/core/`, `change-requests/infrastructure/data/prisma/`):

| Line | Level | Carries | Where |
|---|---|---|---|
| `cr.start.branch_cut`, `cr.start.workflow_started` / `cr.start.refused` / `cr.start.failed` | info / info / info / warn | branch and sha; `workflowId`, `definitionHash`, `by` | `pipeline/start-change-request.ts` |
| `cr.worktree.provisioned` | info | `branch`, `path`, `base` | `PrismaChangeRequestService.ts` |
| `redo.reset`, `redo.force_pushed`, `redo.merged_from_base`, `redo.prepared` / `redo.push_refused` | info / warn | `before`, `after`, `branch`, `head`, `forceWithLease`, `redoNumber` | `redo/prepare-redo.ts` |
| `cr.restart_stranded.reset` / `.branch_reset` / `.push_deferred` / `.terminated` / `.run_ended` | info | before and after sha on the branch reset; the deferred push's lease; the ended run's number | `restart-stranded.ts` |
| `base_conflict.applied`, `base_conflict.merged`, `cr.intake.documents_committed` | info | shas | `base-conflict/apply.ts`, `base-conflict.ts`, `intake-result-writer.ts` |
| `cr.input.delivered` / `cr.input.redeliver_failed` | info / warn | `inputId`, `kind`, `accepted`, `generation`, `seq`, `durationMs`; `err`, `pendingSince` on every failed retry | `state/control-inputs.ts` |
| `park_triage.auto_resume` | info / warn with `err` | the resume's outcome | `decide/act/park-resume.ts` |
| `park_triage.concluded` | info | `state`, `questions` | `ParkTriage.ts` |
| `cr.reaper.pass` / `cr.reaper.eligible` / `cr.reaper.not_eligible` / `cr.reaper.cr_failed` | info / info / debug / warn | `eligible`, `removed`, `wouldRemove`, `kept`, `failed`, `unknownCrIds`; why one is kept | `cleanup/leftover-reaper.ts` |
| `base_conflict.propose.pass` | info | the pass's outcome | `propose-loop.ts` |
| `recover_cr.terminated` / `recover_cr.restarted` | info | `workflowId`, `runId`, reason; `oldRunId`, `newRunId`, `generation`, `reused` | `agent-interface/recovery.ts` |
| `cr_logs.snapshot_unread` | warn | `err`; `cr_logs` still answers, with the default window | `agent-interface/diagnostics.ts` |
| `reconcile.evaluated` / `reconcile.step_done` / `reconcile.ticket_failed` | debug / info / warn | the ticket in its CR and record frame | `reconcile/reconcile-ticket.ts`, `reconciler.ts` |
| `step_in.requested`, `step_in.stopped`, `step_in.carried_on`, `step_in.note_sent` / `step_in.harness_unknown` | info / debug | the CR's step-in | `step-in/` |
| `<store>.write_raced` (`change_request_service`, `decision_log`) | debug | a unique or serialization retry | `infrastructure/data/prisma/` |
| `cleanup.workflow_state_unknown` | debug | `err` | `PrismaCrCleanupReader.ts` |
| `seed.captured` / `seed.instantiated` / `seed.fingerprint.fallback` | info / info / debug | the seed, its base sha | `SeedService.ts`, `SourceFingerprints.ts` |
| `design_review.output_unreadable` | warn | `err` | `design-review.routes.ts` |

**Intake and the human loop** (`change-requests/core/cr-intake/`, `human-loop/`):

| Line | Level | Carries | Where |
|---|---|---|---|
| `cr_intake.run.submitted` / `.not_delivered` / `.failed` | info / warn / error | `err` on a failed model run, in the `intakeId` frame | `cr-intake/headless-run.ts` |
| `human_ticket.created` / `.reused` / `.answered` | info / debug / info | slot, record, kind | `human-loop.ts`, `ticket-decision.ts` |
| `human_verdict.delivered`, `design_review.verdict.submitted` | info | the verdict | `deliver-verdict.ts`, `ticket-decision.ts` |
| `person_ask.created` / `.opened` / `.answered` | info | the ask | `asks/tool.ts`, `PersonAskService.ts` |
| `ticket_decision.read_failed` / `.record_failed`, `ticket_deep_link.profile_unresolved` / `.launcher_failed` | warn | `err`; the fallback taken | `ticket-decision.ts`, `ticket-deep-link.ts` |
| `conversation.toolsets.mount_failed`, `conversation.workspace.failed` | warn | `err`, when the caller passes no `onError` | `ConversationToolsets.port.ts`, `ConversationWorkspaces.port.ts` |
| `intake_assessment.fs.unread` | debug | path, errno | `intake/assessment/facts.ts` |

**Git and worktrees** (`shared/infrastructure/git/`):

| Line | Level | Carries | Where |
|---|---|---|---|
| `git.push.done` / `git.push.retry` | info / warn | `repoId`, `branch`, `sha`, `ms`; the retry's policy | `SimpleGitService.ts`, `transientPushError.ts` |
| `git.merge.done` / `git.merge.conflicted` | info | source branch, sha | `SimpleGitService.ts` |
| `git.fetch.done` | debug | ref | `SimpleGitService.ts` |
| `git.worktree.created` / `.removed` / `.reset` / `.restored` | info | path, branch | `SimpleGitService.ts` |
| `git.worktree.removal_refused` / `git.worktree.foreign_lock_kept` | warn | why; a failed `git worktree list` refuses the removal | `ReadOnlyWorktrees.ts` |
| `git.failed` / `fs.op.failed` / `fs.path.absent` | warn / warn / debug | `classifyGitError`'s class, `err` without `cmd`/`stdout`/`stderr` (`gitErrorForLog`); path, errno | `git-failure.ts` |
| `github.token.fetch_failed` | warn | `installationId`, status, bounded scrubbed body, `err` | `GitHubAppAuthProvider.ts` |

**Dispatch** (`dispatch/core/`):

| Line | Level | Carries | Where |
|---|---|---|---|
| `dispatch.evaluated` | info | customer, `candidates`, `mergesSeen`, `impactQueued`, `mergeOrdersRecorded`, `acts`, `held`, `lockBusy`, `decisions` | `DispatchService.ts` |
| `dispatch.act` | info | `kind`, `outcome` (incl. `refused`), `reason`, in the CR's frame | `act.ts`, `DispatchService.ts` |
| `dispatch.act.failed`, `dispatch.evaluate.failed`, `dispatch.action.settle_failed` | error | `err`, logged before the row is written | `act.ts`, `DispatchService.ts`, `NextToRunService.ts` |

**Run insights and work tracking** (`run-insights/`, `work-tracking/`):

| Line | Level | Carries | Where |
|---|---|---|---|
| `run_record.assembler.failed` / `run_record.assembler.gap`, `run_record.sealed` | warn / info | role, kind, reason, `err` | `RunRecorder.ts`, `assembler.ts` |
| `run_analysis.failed`, `run_audit.check.threw` | warn | `err` | `model-analyst.ts`, `rule-check.ts` |
| `bot_hooks.attempt` / `bot_hooks.attempt.failed` / `bot_hooks.given_up` | debug / warn / warn | status; a refusal's body (to 8 KiB) as evidence | `bot-hooks/Dispatcher.ts` |
| `loki.read.failed` | warn | `status`, `queryLength`, `reason`, the body | `LokiRunLogSource.ts` |
| `work_item.created` / `.edited` / `.status_changed` / `.deleted` / `.linked` / `.unlinked` / `.start_linked` | info | in the `workItemId` frame | `work-items/work-item-service.ts`, `work-item-change-requests.ts`, `start-linked.ts` |
| `work_item.proposal.proposed` / `.accepted` / `.declined` / `.reconsidered` / `.filed` | info | the proposal | `work-items/proposals.ts` |

**Platform, events and process** (`platform/`, `shared/infrastructure/`, `index.ts`, `worker.ts`):

| Line | Level | Carries | Where |
|---|---|---|---|
| `mcp.tool.called` / `mcp.tool.refused` | debug / warn | `server`, `tool`, `actor`, `ms`, the refusal | `platform/features/mcp/stateless-server.ts` |
| `agent_interface.failed`, `work_agent_interface.failed`, `bot_tools.failed`, `agent_tools.failed` | error | a tool handler that threw: `code`, `err` | the server's own `failedEvent` |
| `readiness.check.failing` / `readiness.check.recovered` | warn / info, once per transition | `id`, `title`, `blocking`, `failingMs`, `err` | `platform/core/health/report.ts` |
| `agent_approvals.poll.failed` / `.poll.recovered` | warn / info | `err` | `ApprovalService.ts` |
| `settings.override.set` / `settings.override.reset` | info | the key and scope | `SettingsService.ts` |
| `system.added` / `system.changed` | info | the system identity | `organization/core/identity/systems.ts` |
| `audit.emit.failed` / `audit.emit.recovered` | warn / info | `err` | `AuditEmitter.port.ts` |
| `redis.ready` / `redis.reconnecting` / `redis.error` | info / warn / warn, once per state change | the client's name, a count | `attachRedisLogging.ts` |
| `consumer.read.failed` / `consumer.read.recovered`, `consumer.processed`, `event.published` | warn / info / debug / debug | stream, group, count | `StreamConsumerLoop.ts`, `DurableEventPublisher.ts` |
| `events.delivery.relay_failed` / `events.delivery.recovered` | warn / info | the first failed pass; `failedPasses` | `EventDeliveryRelay.ts` |
| `agent_session.join.denied` / `.join.failed` / `.inbound.refused` / `.inbound.failed` | warn / warn / warn / error | `ticketId`, `socketId`, reason, `err` | `SocketIOAgentSessionTransport.ts` |
| `prisma.warn` / `prisma.error` | warn / debug | Prisma's own event (an error is thrown to the caller too) | `infrastructure/wiring.ts` |
| `app.started` / `worker.started` | info | `sha`, `version`, `logLevel`, `taskQueue`, `otel`, `captureAgentContent`, `loops` (on, with intervals), `loopsOff` | `index.ts`, `worker.ts` (`boot-line.ts`) |
| `sweep.tick.failed` | error | `sweep`, `sweepRunId`, `err` | `SweepExecution.ts`, through `withSweep` (`run-context.ts`) |
| `client.render.error`, `client.window.error`, … | as the browser sent it | bounded, scrubbed, `changeRequestId`, `source: web` | `platform/features/client-events/` |
| `web.request.failed` | error | path, route, `err` (the Next server, JSON with a level) | `apps/web/instrumentation.ts` |

**Governance** (`governance/core/`, through the `GovernanceLog` port — silent until wired):

| Line | Level | Carries | Where |
|---|---|---|---|
| `documents.resolved` | info | `activityType`, `mode`, profile, the documents and why each was delivered, `changedPaths`, `compileWarnings` | `document-driven-governance/resolve.ts` |
| `documents.compile.warning`, `documents.activity.unknown`, `documents.pinned.fallback`, `documents.path_scope.fallback` | warn | the warning or the fallback taken | `resolve.ts` |
| `documents.source.unreadable`, `documents.dir.unreadable`, `decisions.source.unreadable`, `decisions.dir.unreadable`, `code_map.dir.unreadable` | debug absent / warn otherwise | path, `err`; the file is skipped as before | `compile.ts`, `area-map.ts` |
| `code_map.tooling.config_unparsable`, `code_map.promotion.unparsable` | debug / warn | the parse error | `tooling-exclusion.ts`, `promote-map.ts` |
| `functional_areas.compile_warnings` | warn | what compiled | `InMemoryFunctionalAreaStore.ts` |

### Behaviour the run logging changed

Most of the run-logging work only adds lines and keeps each outcome. These changed what happens:
a failure that used to pass silently is now refused or kept.

- **Verification**: a `package.json` that exists but cannot be read or parsed (or whose `scripts` is
  not an object) refuses the step, never `{}`; zero checks pass only by a named skip — with none
  ran and no skip, the step parks as an environment failure (`verification.decided` at warn),
  never approved.
- **Worktree removal**: a failed `git worktree list` refuses the removal (`git.worktree.removal_refused`);
  it never reads as "not registered".
- **Text completion**: a failed result throws `TextCompletionFailedError` with its text as evidence;
  it never returns the error text as the answer.
- **Obligation judge**: retired. A record it left is still read for reports; an unreadable read of
  its judged answers is logged `obligation_judge.answers_unread_for_report` and reads as none.
- **Takeover proof**: an unreadable transcript is `unreadable`, never settled (`transcript-settle.ts`).
- **dsh budget**: a limited run whose spend stays unreadable (3 failed reads, or 60 s with none
  good) is cancelled as `budget` (`harness.run.budget_unenforceable`); an unreadable Claude saved
  cost is null on a headless resume, not 0.
- **Prompt**: a blank interpolated activity template is an `EmptyPromptError`.
- **Person's note**: a step-in note is a fact of the CR store document (`doc.interventions`), parsed by its change on the way in, so none is ever unreadable; one past its 24 h is taken and logged (`step_in.note_expired`), never dropped in silence.
- **Preview deploy**: a deploy file that exists but cannot be read fails the step (`absentOn`);
  `stop-preview` still reads it as absent, with a warn.
- **Seed store**: the seed store and source roots read through `absentOn(['ENOENT','ENOTDIR'])`; any
  other read error throws to a caller that turns it into an outcome.
- **Dispatch**: a rejected `evaluate()` is logged (`dispatch.evaluate.failed`); it no longer reaches
  the crash handler.
- **`ask()`**: a `converse` that throws keeps the replies and schema errors it had on the
  `model_asks` row (`schema_errors`, `change_request_id`), whatever `CAPTURE_AGENT_CONTENT` says.
  Evidence questions also retain `tool_calls` and `parts_read` (unique part names, no bodies),
  including failed tool calls and the shape repair; both are SQL NULL for questions without evidence.

### Which tool finds what

A failed or stuck change request is diagnosed from Rogo's read tools alone — no shell on the box,
no raw Loki, no code. Start with `answer_cr_now`; each row is the next question and the tool that
answers it.

| Question | Tool, field | What it reads |
|---|---|---|
| Where is it, and what does it wait on? | `answer_cr_now`, `explain_cr.facts` | state, cause, `says`, next tool (`_docs/features/agent-interface.md` §3) |
| What failed or parked it? | `explain_cr.problem` | `reason` (the park's message), `activityType`, `activityRecordId`, `failureKind`, `failureType`, `timeoutType`, from the terminal or park evidence |
| Why did it stop — what actually failed? | `explain_cr.problem.causeChain`; `answer_cr_now`'s `cause` line | the record's `error_detail`, innermost last; `says` names the innermost message. Null: the cause was not recorded (a failure from before the column, or one that returned rather than threw) |
| How did the run itself end? | `explain_cr.attempt`; `answer_cr_now`'s `run` line | `stopReason`, `turns`, `turnsRecorded`, `submits`, `rejectedSubmits`, `costUsd`, `harness`, `model`, from `agent_sessions` and `agent_turns` |
| Did the run finish and something after it fail? | `explain_cr.attempt.failedAfterRun` | true when the run ended on its own and a thrown error came after it (a session save, a check) |
| Is an activity retrying now, and why? | `explain_cr.workflow.pendingActivity.lastFailure`; `answer_cr_now`'s `retrying` line | the engine's pending activity |
| What did the failed attempt log? | `cr_logs` (parked: `attemptRecordId` set) | the attempt's window, its own lines at any level (`harness.run.end`, `executor.failed`) and every warn+ line about the CR |
| Which errors, how often? | `answer_cr_errors`, `cr_logs.groups` | every line read, grouped by service, level, message and error; `count`, `first`, `last`; newest first |
| Where did time, turns and money go? | `cr_timing`, `answer_cr_timing` | per activity record: wall clock, turns, tokens, cost, `submits` |
| What did the agent do, call by call? | `cr_events` with `turns: true` | the agent trace (audited), written when the run ends |
| What is a running step doing right now? | `cr_transcript` | the harness's own transcript, read live (audited) |
| What happened, step by step? | `pnpm logs audit <crId>` | the audit facts: `activity.finished` with its capped failure message and type, `session.interrupted` with its `reason` |
| What is the run's whole story? | `cr_logs` with `level: "info"` (or `"debug"`) and `narrative: true`; on the box `pnpm logs cr <crId>` | every line about the CR at that level and worse, its audit lines merged in by time, oldest first; `pnpm logs cr` reads every level over the CR's lifetime, paged |
| What did one sweep or timer do? | `pnpm logs corr sweep:<name>` | every tick of that sweep (its `correlationId` is stable); one tick by its `sweepRunId`, a failed one as `sweep.tick.failed`; a sweep's per-CR lines are also the CR's |
| What happened to one work item? | Grafana: `{stack="rogo"} \| workItemId="<id>"` | the `work_item.*` lines and every line in its frame |

Notes on the fields:

- `explain_cr` reads the problem from the terminal or park evidence; the workflow's
  `pendingActivity` with its `lastFailure` names an activity in retries. A change request that
  failed before these fields existed reads as it did, with nulls; `causeChain` and `attempt` are
  absent from an older api.
- `cr_logs` matches every line about the change request: one LogQL line filter over
  `{stack="rogo", level=~"warn|error|fatal|…"}` matching the CR id, its workflow id (`cr-<id>`,
  which the Temporal server's and the SDK's lines carry) or any of its correlation ids, so a CR
  with no correlation ids still has logs and the level filter runs before Loki's limit. When it is
  parked, the default window is the attempt the park is about, a minute either side, and a second
  query reads that attempt's own lines at any level. `groups` covers every line read, not only the
  `limit` returned; `groupsFolded` counts SDK "Activity failed" lines our own
  `activity.attempt.failed` already says, `groupsOmitted` the oldest groups past 50. The run
  record takes the same wider match (warn and worse only); when its 2000 lines are cut, a second
  read keeps every error-and-worse line first, so repeated warns never hide a late error.
- `cr_logs` takes `level` (`warn` by default; `info` the narrative, `debug` every line including
  plain text, `error` errors alone) and `narrative` (`false` by default; `true` merges the audit
  channel, `kind="audit"`, in by time). Either one off its default reads through
  `LokiRunLogSource.narrativeLines` over the same window and ids — a parked attempt's window too,
  without its separate attempt read; the defaults are the read described above. At most 500 lines
  are returned (`truncated` says when more matched), and `groups` covers up to 2000 read.
- Every one of these reads is held to its own stack: on a stack that knows its compose project
  (`ROGO_STACK`) the query keeps `project="<it>"` lines plus the shared Temporal server's
  (`service="temporal"`, whatever its project — develop's Temporal is local's), which only a line
  naming the CR's id or workflow id gets past. A develop CR's lines are not read by local's api.
- Alloy writes `changeRequestId`, `activityRecordId` and `workItemId` as Loki **structured
  metadata** (`docker/alloy/base.alloy`) — not labels. `changeRequestId` is one key whatever wrote
  the line: the frame's field, an audit line's `subject.changeRequestId`, or a `cr-<uuid>` workflow
  id (the server's `wf-id`, the SDK's `workflowId`, an `activity.started` audit line's
  `payload.temporal.workflowId`). In Grafana: `{stack="rogo"} | changeRequestId="<id>"`. The
  tools above still match the ids as text: every metadata value is copied from the line's own
  text, so that match finds the same lines and also the ones shipped before the metadata existed.
- `cr_events` caps each event's `data` in the read tool, applies a `types` filter before paging,
  returns event ids, and `full: true` with one event id reads it uncapped.
- When the tools show a generic message and no `causeChain`, the honest answer is "the cause is
  not recorded", naming what is missing — never the generic message restated.

## Where the code is

The platform domain owns the stack's code, run-insights the run record and its audit; the logger
and tracing are composition-root files.

| Concern | Path |
|---|---|
| Logger, correlation store, audit child logger, `crLogger` | `apps/api/src/logger.ts` |
| Run frames, `withRunContext`, `withSweep` | `apps/api/src/run-context.ts` |
| OpenTelemetry setup and exporters | `apps/api/src/tracing.ts` |
| Span helpers: HTTP, Temporal interceptors, GenAI agent turns, customer context | `apps/api/src/platform/infrastructure/otel/` |
| The audit emitter port and `emitAudit()` | `apps/api/src/platform/core/ports/AuditEmitter.port.ts` |
| The audit emitter, flight recorder, CR capsule, boot line | `apps/api/src/platform/infrastructure/observability/` |
| Audit emission points | every `emitAudit(` and `getAuditEmitter()` call in `apps/api/src` (the activity interceptor `shared/infrastructure/temporal/auditInterceptor.ts`, tickets, intake, sessions, document delivery, the structured contract, among others) |
| The audit contract | `packages/audit-events/` (fixtures under `test/fixtures/v1/`) |
| Metrics | the worker's activity counters `change-requests/core/ports/ActivityMetrics.port.ts`, subscriptions `models/core/ports/SubscriptionMetrics.port.ts`, runtime `platform/features/runtime-diagnostics/metrics.ts` |
| Alloy | `docker/alloy/base.alloy` and `box.alloy` (every stack but e2e), `docker/alloy/develop.alloy` + `docker-compose.develop-logs.yml` (local, for develop) |
| Loki, Tempo, Prometheus configs | `docker/loki/`, `docker/tempo/`, `docker/prometheus/` |
| Grafana datasources, dashboards, alerts | `docker/grafana/provisioning/{datasources,dashboards,alerting}/`; develop's overlays `docker/grafana/develop/` |
| Terminal access | `scripts/logs.sh` (`pnpm logs`) |
| The run record, its analysis and its audit | `apps/api/src/run-insights/core/run-record/`, `run-insights/core/run-analysis/`, `run-insights/core/run-audit/` |
| The logging lints | `eslint.config.js` (`no-restricted-syntax`, `no-console`), `eslint-rules/no-silent-catch.js` |

## Using it

```bash
pnpm logs errors --since=1h        # every service, errors, interleaved by time
pnpm logs corr <correlationId>     # one request end-to-end
pnpm logs audit <changeRequestId>  # the CR's facts, in order (hidden everywhere but `cr`)
pnpm logs cr <changeRequestId>     # the CR's whole story: every level, audit lines merged, its lifetime, paged
pnpm logs cr <changeRequestId> --level=info   # the narrative alone (warn, error: the failures)
```

- Grafana → Explore → Loki for ad-hoc LogQL; the `View trace` link jumps to Tempo; the service
  graph and RED panels read Prometheus.
- Grafana → **Audit** folder → *Run audit* (pick a stack and a change request: its checks,
  findings, cost, time per step, documents × attempts, obligations at seal and × attempts, its
  coverage facts, every attempt), *Runs* (failed checks over time, runs with a blocking failure,
  cost and time per step and model, unpriced runs, records with unexpected gaps, disputes and
  resolutions per obligation and document, list digest mismatches) and *Coverage* (uncovered areas and files, off-list findings by area and concern, dead obligations,
  level drift).
- The CR page shows the same audit once the CR has ended, with each obligation where it stood at
  seal and the coverage facts.
- `pnpm documents:coverage [-- --repository <name> --since <date> --catalog <path> --json]` prints
  the coverage gauge across runs (develop by default, `ROGO_CR_ENV=local` for local).
- `pnpm run-audit:rebuild [-- --since <date>] [--set audit@N]` audits every final record again
  under a set (develop by default, `ROGO_CR_ENV=local` for local).

## Per stack

| | dev | prod | e2e |
|---|---|---|---|
| Alloy config | `base.alloy` (+ `develop.alloy` with `docker-compose.develop-logs.yml`) | `base.alloy` | none (no Alloy, Loki, Tempo or Prometheus) |
| Run audit | in the api, schema `run_insights` | same | same (no Grafana) |
| Grafana | 13505, with develop's datasource and alerts through `docker-compose.develop-logs.yml` | 3505 | none |
| Env | `GRAFANA_ROGO_RO_PASSWORD` (the role is cluster-wide: local's sets it for develop too) | `GRAFANA_ROGO_RO_PASSWORD`, required | — |

## Limits, stated

- **Not tamper-evident by cryptography.** A record's parts are digested in its manifest, and the
  schema refuses changes, but that is a trigger and a grant, not a hash chain; a superuser could
  alter a row undetected. Signing and chaining are the known next step.
- **Only ended runs.** A CR that never ends is never sealed, so it is never audited; a CR that
  ended before the recording cutoff has no record (`not_recorded` on its page).
- **Steps without a conformance gate** (`design_triage`, `planning_triage` — on a CR frozen on a
  table from before the planner sliced — `phase_planner`,
  `developer`) file no conformance rows, so `documents.missing` never judges them; a blocking
  document delivered to one whose last attempt never got an allow is still `unanswered`.
- **Grafana OSS roles only.** Who may read the audit is answered by `grafana_rogo_ro`'s grants and
  the Grafana login, not by folder permissions.
- **Logs are dev-grade** until redaction and endpoint auth land.

### Ask evidence execution

`ask.answered` and `ask.failed` include `executionAudit` for evidence questions, with the same
metadata stored in `models.model_asks.execution_audit`: policy, effective limits/provenance,
current required/completed coverage, cumulative response bytes and manifest IDs. No evidence
bodies are added to telemetry. Existing prompt/reply retention and failure privacy still apply.

`evidence_unsupported` identifies a finite preparation/context/turn/reply support refusal;
`evidence_budget` identifies aggregate runtime exhaustion. The stored audit retains the precise
preflight reason such as `context_limit` or `turn_limit`. `evidence_unread` still rejects an
otherwise shaped answer without complete current-attempt coverage. Failed reads and refused
repair reads remain in cumulative call counts; a fresh substantive fallback resets coverage,
not the question's byte/call budget or deadline. No-evidence questions retain their old recording
and late-abort accounting.

### Git operation observations

The Git executor publishes into runtime diagnostics' `RuntimeOperationObserver` contract and
bounded `RuntimeOperations` sink (`platform/core/runtime-diagnostics/operations.ts`). It owns no
second sampler. The current sink retains 256 completed/rejected observations per process:
operation ID/name, outcome, queue/run duration, process count and synchronous spawn duration.
Command arguments, repository paths and output bodies are excluded. Diagnostic sink failures
never alter Git outcomes. Raw transport measures the synchronous `spawn` call itself; the
public SimpleGit API exposes process starts but not that duration, so its `spawnMs` is explicitly
`null`, never zero or an inferred queue/runtime value. Runtime sampling and sweep aggregation
remain the companion freeze plan's work; this foundation does not claim those are implemented.

### Background assessment observations

`dispatch.evaluated` reports `impactQueued`; the count means metadata submitted, not model
completions. Overlap is scored in sync by the decision, from facts, with no job and no stored
score; the `overlap_scoring` loop only prepares the sources the change-impact jobs read
(`dispatch.score.source_prepare_failed` when one cannot be). `dispatch.impact.completed`
reports job/customer identity, claim epoch, resulting state, attempts, queue age and run duration.
They contain no evidence bodies. Attempt receipts expose failures, Ask ids, lease recovery and
budget day independently of process lifetime. Ask's existing execution audit supplies the actual
model duration, evidence-tool calls, parts/coverage, bytes and effective budget.

The poll loops keep their existing sweep frames; impact runs add the CR run context.
Availability, completion, shadow and wake failures log through the existing logger. A missed wake
recovers through polling; an unpersisted completion recovers through lease expiry. API reports
show pending, budget/reset, retry and unsupported states using private-safe reason text. Git's
bounded runtime-operation sink remains the source for process count and queue/run/spawn timing.

## Process runtime diagnostics and sweeps

`platform/core/runtime-diagnostics` owns one bounded observation sink and sampler per process.
The Node adapter owns event-loop delay, memory, GC and active-resource sampling. Independent
operation intervals identify concurrent HTTP requests, sweeps, stages, Git and other child
processes. A delayed sample lists overlap; it does not identify a causal operation from its
AsyncLocalStorage frame. Operation and pass IDs stay in bounded logs, never Prometheus labels.
The shared sweep runner owns timers, explicit overlap and stop/drain. Domain callbacks retain
leases, retry decisions and debounce keys. `withSweep` delegates to its root-span executor;
`noteSweepFailure` preserves failed outcomes when a domain catches an exception. Each completed
pass has one terminal observation and a bounded child-operation aggregate. A drain timeout
reports still-running work and refuses new ticks; it never claims cancellation completed.

DatabaseRuntime owns the application pool and a separate one-connection diagnostics pool with
one-second acquire/query/statement limits and distinct process/boot application names. The
transaction watch is a shared-runner registration; it aggregates only this process's application
identity, excluding its diagnostic session. It returns counts/ages, never SQL. Failures attach
current pool state and the last observation; an exhausted application pool never triggers a new
diagnostic read from its error path. Missing, stale, disabled and unavailable are explicit.

API snapshot metrics use a separate bare listener, `API_METRICS_PORT`4502, never published to
the host or mounted on public Express routes. Prometheus scrapes `api:4502/metrics`. Worker
runtime metrics accompany existing spend metrics at `worker:4501/metrics`. Runtime metric labels
are fixed source/pool roles; target identity distinguishes the processes. Readiness registers
`runtime.node` and `runtime.transactions` as nonblocking snapshot readers. Scrapes/readiness do
not start sampling or SQL; existing worker subscription-spend collection remains separate.
Shutdown stops business sweep starts and drains before pools close; diagnostics then stops its
watch and native observers. Script consumers inherit diagnostic teardown from runtime closure.

[Bounded PostgreSQL logging proof and its limits](testing/runtime-postgres-logging.md) describes
the separate operator configuration follow-up. No production logging was enabled here.

Develop shares local's Prometheus as well as its observability network. The local
`docker-compose.develop-logs.yml` overlay mounts a file-discovery target list for
`api-develop:4502` and `worker-develop:4501`, labelled by their process and stack. Base/prod/copy
stacks have no attached target file, so the optional discovery job stays empty there. No host
metrics port is published, and no second sampler is introduced.

## Activity replay evidence

The [activity bench](features/activity-replay-bench.md) stores private per-trial records
and a batch report beside the cases. The CLI reports elapsed milliseconds, case and Core
identity, missing inputs and available request fingerprints. Dry preparations and refusals
do not contribute to model completion rates. Token counts and charges that have no provider
evidence remain null. A live attempt records each harness drive separately so the
terminal fallback error cannot hide an earlier failure. Read `drives` for the observed
model, effort, usage and error class. Network counters describe loopback tunnel
connections. A connection alone does not establish that a provider answered.
The shared development database records slot leases. The disposable database
receives trial cooldowns and usage updates. A capture failure emits `executor.replay.capture_gap` with the
attempt identity. Keep prompts, session files and customer content out of operational logs.

## Repository questions and ticket history

Run `pnpm logs ticket 13875738020` or `pnpm logs question <id>` on Core.
On a box use `rogo-deploy logs shyfox/rogo-core ticket <id>`. Substitute
`board <id>` or `connection <id>` to find poll and provider errors before
a ticket was observed. A shared board and overlapping times do not establish
which ticket caused a failure. A board lookup includes both sides of a connection.

Set `ROGO_API_TOKEN` for a signed-in stack. The operator needs customer-wide
`work.view`. The command checks access against the selected stack's API before
displaying a customer's events. With a project override, point `API_URL` at that
project's API too. Add `--json` for structured output or `--expand` for retained
session calls. A detail read checks each trace's owner customer and logs the access.
Tool input follows the existing capture policy. A basename or byte count means
the full input was redacted. Missing detail can also mean access was revoked,
the provider did not report calls, or the trace expired.

The lookup pages forward through the requested window, defaulting to 720 hours.
Use `--since=24h` for a shorter one. Compare the reported UTC bounds with the
stack's retention. An unobserved ID cannot distinguish missing access, expired
logs or work that never ran. A missing terminal event can indicate work in progress
or an interruption. Check the elapsed time, session and next scheduled sweep.
Use the attempt ID to separate retries and the call ID to match starts and ends
within each session. Sequence numbers belong to one stream. These fields are
structured data in `repository.history` at info level, never Loki labels.
