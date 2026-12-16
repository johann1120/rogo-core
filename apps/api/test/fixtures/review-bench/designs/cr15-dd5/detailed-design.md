# Detailed design — CR-15 Codex: one priced model request per rollout token_usage_record

## Summary

- Codex's recorded session returns one null-start model request per complete rollout token_usage_record, and a nullable request start is carried through the core type, the table, the trace store, the run record's source query and the timing report.
- The parser `requestsOfRollout` lives in the Codex adapter's existing rollout.ts and is wired into the existing `recordedSession`; no shared ACP code, pricer, rate or harness declaration changes.
- One additive migration drops NOT NULL on model_requests.started_at and rewrites no row; the trace store, its fake and the shared port contract round-trip a null start and order requests by session and request index.
- Timing gives a null-start request no interval (`intervalOf`, `spanOf`, `routeBusyBetween`, `evictionOf`), keeps its counts, tokens and cost, and the agent loop falls back to turns through the existing `agentSpan`.
- Storage and readers are one group of files and the producer is the two Codex adapter files, so the planner can ship readers first (D3); a release note fixes the rollback boundary.
- A read-only check of a real 0.159.3 rollout found eleven distinct records whose sums equal the last cumulative total, which supports the chosen per-record policy (R3).

## Narrative

### Consolidation choices

Both panel members described the same design. Where they differed, this detail takes one way:

- **Parser spec.** The parser cases go into the existing `codex-harness.spec.ts` (m1), not a new `codex-rollout-requests.spec.ts` (m2). That keeps every Codex parser case in a file the `codex` functional area already maps. All of m2's case list is merged into it: invalid counts (strings, negatives, fractions, non-finite, cached above input), unzoned timestamps, multiple models, records with no turn id, and safe diagnostics.
- **Fixture.** One clean, scrubbed fixture from the pinned runtime at `apps/api/test/fixtures/codex/rollout-0.159.3.jsonl` (m2's content, under m1's `codex/` folder). Edge cases are mutated copies built inside the spec, so the clean fixture's conservation check (sum of requests equals the last cumulative total) is never polluted by hand-added lines.
- **Trace-store contract.** The trace repository's contract lives in `test/port-contracts/AgentTraceRepository.contract.ts` and is run by both the fake and the Prisma e2e spec, so the null-start case goes into the shared contract (m2). Running it against the fake means `FakeAgentTraceRepository.listRequestsByOwner` must return the same session/index order as Prisma. Today it returns insertion order.
- **Timing database case.** It is a case in the existing `cr-timing.prisma.e2e.spec.ts` (m2), not a new spec file (m1).
- **Recording paths and pricing.** m2's `record-agent-trace*.spec.ts` (both recording paths, D1) and `base-agent-request-pricing.spec.ts` (the real pricer and finalizer: estimated provenance, stored-scale sums, missing rates, partial failure, D8) are kept. m1 placed those proofs in the Codex run spec only.
- **Diagnostic content.** `tokenCountOf` stops passing the raw `JSON.parse` error to `lineSkipped` (m2). V8's SyntaxError message can quote a fragment of the line, and the same malformed line is now read by a second scan.
- **Dropped.** m2's `cost-baseline.spec.ts` edit is dropped. That spec's Codex session is a stored session row with no model requests, so no pinned output moves, and CR-14's accepted decision keeps the original fixture's outputs fixed. The post-change pricing proof is in `base-agent-request-pricing.spec.ts` and `codex-acp-runs.spec.ts` instead.
- **Merged.** m2's separate `migration` artifact is merged into the migration file. Its compatibility notice is merged into the one release-note doc.

### Rollout parsing (P1)

A new exported `requestsOfRollout(text: string): ModelRequest[]` in `harnesses/codex/rollout.ts`. It sits beside `usageOfRollout` and `planUsageOfRollout` and reads the same `{type, payload}` envelope.

Which lines it reads:

- Only newline-complete lines. The segment after the last `\n` is dropped even when it is valid JSON.
- Blank complete lines are ignored.
- Only a line whose top-level type is `token_usage_record` yields a request. A nested `token_count` never does.

State kept for one scan:

- `Map<turnId, model|null>` from valid `turn_context` lines. A newer context of the same turn overwrites the entry, including with null when its model is absent, so a stale known model is never reused. The map therefore always holds the most recent context *preceding* the current line.
- `Map<turnId, promptIndex>`, filled by first sight across valid context and usage lines. A usage record with no turn id gets a slot of its own.
- `Set<responseId>` of accepted ids. An id is registered only after its record validates, so a bad occurrence never suppresses a later good one. A missing response id is kept as null and never deduplicates another record.

Validation of a usage record:

- `input_tokens`, `cached_input_tokens` and `output_tokens` must be finite, non-negative integers, with cached ≤ input.
- There is no string coercion, no clamping, and an absent count is not read as zero.
- The timestamp must parse to a finite instant with an explicit zone (`Z` or `±hh:mm`). It is kept as a normalised ISO string.

What an accepted record emits:

- index: the next 1-based request index.
- prompt index: from the prompt map above.
- provider: null, because Codex has no route.
- model: the exact model id from the preceding same-turn context, else null. It is never normalised and never taken from `run.model`.
- answeredModel and stopReason: null.
- responseId: from the record.
- tokens: uncached = input − cached; cached = cached; output = output. Reasoning is already inside output and is never added again.
- toolCalls: `[]`; retries: 0.
- startedAt and firstTokenAt: null.
- endedAt: the record's timestamp.
- error: null.

Duplicates and rejects:

- A repeated accepted response id takes no request index and no new prompt slot.
- An invalid record takes no index and no slot.

Skips go through the existing `lineSkipped('codex.rollout', line, reason)` with a fixed `Error` naming the reason: `invalid_json`, `invalid_counts`, `bad_timestamp` or `repeated_response_id`. Never the raw parse error, never content. `tokenCountOf` gets the same fixed `invalid_json` reason. `usageOfRollout`'s totals and `planUsageOfRollout` are otherwise unchanged.

Fixture evidence (R3, R5):

- A read-only inspection of a real CLI 0.159.3 rollout found eleven top-level records with eleven distinct response ids.
- Their sums equal the last cumulative total: input 1,062,624, cached 862,720, output 1,811 (reasoning 42 inside it).
- The scrubbed fixture keeps only the context, token_count and token_usage_record subsequence, with ids replaced consistently, dates rebased and no prompt, tool, path or account content.
- The first fixture case is R3's check. If the sum ever differs under the chosen policy, the work stops and A4 goes back to design.

### Recorded session and pricing (P2)

`createCodexLaunchProfile`'s `recordedSession` returns `{ usage: usageOfRollout(text), requests: requestsOfRollout(text) }` from its single `readRollout`. An absent rollout still returns null. No other profile field changes.

What the shared code already does, unchanged:

- The headless runner's `sinceBaseline` and the hosted session's `readBaseline` / `recordedRequests` drop indices at or below the earlier maximum.
- Usage subtraction stays a separate step.
- Existing finalization prices what remains.

How pricing comes out:

- A subscription request with tokens and an exactly matched model reads `estimated`.
- A null or unknown model, a missing rate or a failed rate read stays unpriced. Any unpriced retained request leaves the session to the existing whole-run fallback, which is null for Codex (R7).
- When every retained request is priced, the session cost is the sum of the persisted request amounts at the stored ten-decimal scale.

Successful, cancelled and failed drives all collect whatever complete records have flushed by the existing final read.

### Null starts end to end (P3, P4)

- `ModelRequest.startedAt: string | null` in `core/domain/agent.ts`. Captured-turn and session starts stay required.
- `schema.prisma`: `ModelRequest.startedAt DateTime?`. The mapping, type and `(provider, started_at)` index are unchanged.
- Migration `20261104120000_model_request_start_nullable`: one `ALTER TABLE agent_execution.model_requests ALTER COLUMN started_at DROP NOT NULL`. No row is rewritten, there is no back-fill and no down migration. The developer moves the timestamp later if a newer migration has landed by then.
- `PrismaAgentTraceRepository`:
  - `recordRequests` writes null as NULL.
  - `requestOf` reads NULL as null, never `toISOString()` on null.
  - `listRequestsByOwner` orders by `agentSessionId, requestIndex` instead of `startedAt`.
- `FakeAgentTraceRepository.listRequestsByOwner` returns the same order. Its spread already keeps a null start verbatim.
- `PrismaRunSources` orders an attempt's `modelRequest.findMany` by `agentSessionId, requestIndex`, the same as its turns query. Rows stay generic JSON through `jsonRow`, so there is no record version change and no resealing.

The reader sweep for R2 was done with a grep for request-start reads across `apps/api/src`. The only reads of a request's start are:

- the trace repository's mappings;
- the timing report (`intervalOf`, `routeBusyBetween`, `evictionOf`, `spanOf`, `requestStats`, `afterFirstSubmit`);
- `PrismaCrTiming` (`loadRequests`, `loadRouteRequests`);
- the run record's source ordering.

Checked and left alone:

- The run audit's `sessionFacts` / `finalSession` and the analysis view builder sort sessions and attempts, not requests, and already accept null.
- `PrismaRunBaselineSource` and `PrismaCrSnapshotService` read cost and token columns.
- The seed run-history reads activity records.
- No `@rogo/api-schemas` schema types the request start.
- No HTTP route serialises it.

### Timing rules (P5)

- `RouteRequest.startedAt: Date | null`, inherited by `RequestRow`.
- `intervalOf` returns null without a start, so overlap and the cross-CR comparison skip the request. Neither an end nor a first-token stamp makes an interval.
- `spanOf` spans only timed requests and returns null when none has a start. `requestWindowOf` then yields no window, and the existing `agentSpan` falls back to the turns' span, or to unknown with no turns (R9).
- `routeBusyBetween` returns false when either end of the window is unknown.
- `evictionOf` keeps token-based detection, but reads its wait and same-stack overlap as unknown when either adjacent request has no start. It never bridges over an untimed predecessor.
- `requestStats` and `afterFirstSubmit` add 0 ms through `msBetween` and keep counts, tokens, failures, tool calls, retries and cost. Tests pin this.
- Submit association is never inferred from timestamps.
- `PrismaCrTiming.loadRouteRequests` filters `startedAt: { not: null, lte: … }`, so another CR's null-start row never enters a window. `loadRequests` passes null through.

### Functional area coverage

Every file and the one artifact land in an entry of the list, placed where the code map puts them.

| Entry | Role | What lands there |
|---|---|---|
| `codex` | primary | rollout.ts, launch-profile.ts and their two specs |
| `api-test-kit` | touched | the fixture and the fake trace repository |
| `agents` | touched | the core type and the finalizer pricing spec |
| `traces` | touched | the trace store, its e2e contract run and the two recording-path specs |
| `database` | touched | the schema |
| `migrations` | touched | the migration and the release note |
| `run-record` | touched | the run record's source query |
| `run-insights` | touched | the new `run-sources-null-start.prisma.e2e.spec.ts`: no run-record test policy names it, so it inherits `apps/api/test/e2e/run-insights/`'s area |
| `agent-interface` | touched | the timing report, timing store and their specs |
| `acp` | touched | `acp-session.spec.ts`, the hosted resume case |
| `agent-execution` | touched | `acp-headless-runner-resume.spec.ts`: the acp entry does not list it, so it inherits `apps/api/test/unit/agent-execution/`'s area |
| `suites` | touched | the shared port contract and its fake runner under `test/port-contracts/` |

The two inherited placements are recorded as they stand; no policy file is changed to move them. `cross-domain-specs` stays on the list with an `unusedReason`, because no cost-baseline output moves. No entry is new or amended, so no floor is set or lowered. Nothing is unmapped.

### Harness impact

1. **Five parts.** Only the adapter is touched: `harnesses/codex/rollout.ts` gains `requestsOfRollout`, and `harnesses/codex/launch-profile.ts`'s `recordedSession` returns it. Left alone: the id in `harnessIdSchema`, the `HarnessCapabilities` entry, the catalog entries and `harness-runtimes/codex/`. The nullable request start is a shared domain contract, not a sixth part.
2. **Id set.** It does not change. Nothing new enumerates ids, and no package imports an app.
3. **Shared vs own folder.** Nothing is added to `harnesses/acp/`. Codex parsing is Codex-only, so it stays in `harnesses/codex/`. The null-start handling in the trace store, run record and timing report is harness-neutral and reads no harness id. The shared fake-ACP specs use generic request callbacks.
4. **Launch profile fields.** Codex's fields, all unchanged by this change except `recordedSession`:
   - `command`: `assertHarnessInstalled('codex', 'codex-acp')`.
   - `args`: `[]`.
   - `env`: `codexBaseEnv(parent, stateDir)` plus `CODEX_PATH` (the pinned CLI), `NO_BROWSER` and `CODEX_CONFIG` (the run's config as JSON).
   - `files`: `[]`.
   - `configOptions`: `mode`, `model`, and `reasoning_effort` when the run has an effort.
   - `toolNames`: `CODEX_TOOL_NAMES`.
   - `resume`: `'resume'`; `close`: `true`.
   - `stateDir`: `<dataDir>/harness/codex`.
   - provider: none (null).
   - `recordedSession`: now returns the parsed requests beside the usage.
   - Nothing needs a new contract field.
5. **Configuration.** No environment variable or credential is added. No harness settings file is tracked, mounted or copied into an image. Codex's per-run document stays `CODEX_CONFIG` built in `env(run, parent)`, and its `files(run)` stays empty, untouched by this change.
6. **State.** Nothing new is kept. The rollout already lives under `$DATA_DIR/harness/codex/sessions/…` because resume needs it, and this change only reads it. Parse maps and sets live in memory for one call. No mount, volume or host path.
7. **Box, compose, deploy.** Nothing for the box, compose, Dockerfiles or `_rogo/deploy.sh`. The migration is applied by the entrypoint's `prisma migrate deploy` like every migration.
8. **Session modes.** Codex declares `headless` and `auto_session` (step-in only). Headless drives gain priced requests through `AcpHeadlessRunner.recordedSessionFor`. A hosted Codex session gains them through `AcpSession.recordedRequests`, which only `FeatureRunRecorder` reads; `HostedSessions.recorderFor` builds a recorder only for a feature-owned session, so any other hosted session writes no `model_requests` rows, before and after this change. `user_session` is not declared or changed.
9. **Cost.** Codex runs on a known model with rates now report an estimated USD figure. A null or unknown model or a missing rate leaves `agent_sessions.api_cost_usd` NULL, which is not zero, through the whole-run fallback. `rogo_activity_unpriced_total` still rises for those runs and falls for priced ones.
10. **Failure lines, as the current emitters write them.** The checklist's examples describe older shapes; the fields below are read from today's code.
    - **Headless.** `AcpHeadlessRunner.logRunError` writes one `harness.run.error` (error) carrying the run's `runLogFields` (`model`, `attempt`, and `purpose` / `activityType` when set), `err` (the error itself, whose message holds the provider's `<status>: <body>` text), `provider` (the route's id; null for Codex, which has no route, unless a `ProviderUnavailableError` names one), `model`, `errorClass` and `sessionId`. There is no top-level `reason` field: the reason travels inside `err`.
    - **Its alert.** The one Grafana rule (`docker/grafana/provisioning/alerting/harness.yaml`) counts `harness.run.error` lines matching `"errorClass":"(rate_limited|exhausted)"` or a bare `429`, unchanged. A Codex headless failure lands on this line and this rule, as today.
    - **Hosted.** A hosted session emits no `harness.run.error`. `AcpSession` logs `acp.session.boot_failed` or `acp.session.prompt_failed` (error), each with `err` plus `logFields()`: `harness`, `model`, `sessionId`, and `correlationId` / `ticketId` when set. Neither carries `provider`, `errorClass` or a reason, and no Grafana rule matches either line.
    - **This change's own failures** are not run failures and land on neither line: `harness.state.line_skipped` (debug), `harness.state.unreadable` (warn), `acp.headless.recorded_session.unreadable`, `acp.session.recorded_session.unreadable`, `acp.session.baseline.unreadable` (warn), and `agent_trace.requests.persist.failed` (error) if the insert fails. None is alerted.
11. **Tests.**
    - Parser cases: `codex-harness.spec.ts` against the fixture.
    - Headless Codex runs through the fake ACP agent: `codex-acp-runs.spec.ts`.
    - Headless resume subtraction: `acp-headless-runner-resume.spec.ts`.
    - Hosted step-in baseline and tail: a case in `acp-session.spec.ts` against `FakeAcpAgent`.
    - Pricing and finalisation: `base-agent-request-pricing.spec.ts`.
    - **Smoke:** `pnpm harness:smoke -- --harness codex --model gpt-6-luna --auth subscription`. `--model` is required, since `harness-smoke.ts` defaults a model only for dsh, and `--auth subscription` matches the `headless-codex-gpt-6-luna` profile. The smoke runs one no-tool PONG prompt straight through `runner.run` (`harness-turn.ts`): no CR, no `BaseAgent`, no pricing and no trace persistence, so it submits nothing and writes no `model_requests` row. Expected: it prints `PASS`, and its JSON shows the run's `usage` from the rollout and `totalCostUsd` as the runner reports it (null for Codex, since the estimate is priced later by `BaseAgent`). It proves the runtime launches and the extended `recordedSession` reads the rollout without throwing.
    - **Persisted evidence:** one scratch CR run on `headless-codex-gpt-6-luna`, whose `model_requests` rows each carry a model, a null start and an end, read `estimated`, and sum to the session's `api_cost_usd`. This is the local evidence for null-start rows and session-sum equality, not the smoke.
    - Only the rig can show a real resumed Codex drive priced on a live subscription.
12. **Gates and seeds.** The change sits under `agent-execution/infrastructure/agents/`. `pnpm check` is the developer gate, `pnpm check:all` is necessary for the finished change, and `cr:test` on develop is the release gate, never a plan item. The headless path's accounting output changes for Codex, so cr:test seeds holding Codex sessions captured before this change are stale as cost evidence and are rebuilt or run without `--from`. Seeds with no Codex step stay fresh.
13. **Surfaces left as they are.** No file on this change's list is in any of the places below, so each keeps its current code and guarantees:
    - **Session-tool host.** `SessionToolHttpHost` is not edited: its one loopback listener, its per-session token compared with `timingSafeEqual`, and its 404 for anything else.
    - **Owner questions.** `awaitOwnerAnswer` is not edited, nor how any host resolves a parked ask.
    - **Submit gates.** No submit handler or tool handler is added or edited.
    - **Registration.** The composition root is not edited, so no harness registration changes.
    - **Resume scoping.** How and where a session resumes is not edited; it still resumes only within its change request and on its worktree.
    - **Provider routes.** No provider route is added, no `ROGO_PROVIDER_*` variable is read, and no child environment is built or changed; Codex's provider stays null.
    - **Headless on Claude Code.** No execution profile, catalog entry, mode declaration or assignment changes, so headless still never runs on Claude Code.

`std.harness-runtimes-and-launch-profiles` item 7 is not followed literally: the parser extends the existing `rollout.ts` helper beside `launch-profile.ts`, as Codex already does for usage, rather than growing the profile file.

### Side effects

1. **What it writes, and who reads it.**
   - The migration relaxes `model_requests.started_at`.
   - The existing `recordRequests` batch (`PrismaAgentTraceRepository.recordRequests`, one `createMany`) now inserts Codex rows, some with `started_at` NULL.
   - The session row's `api_cost_usd` is filed by the existing finaliser from the same priced list.
   - New run-record captures carry the rows in session/index order.
   - Readers: `listRequestsByOwner`, the CR timing store (`loadRequests`, `loadRouteRequests`), the run record's source query, and the snapshot and baseline cost reads (cost columns only).
   - The change also adds one decision record, `_rogo/decisions/dm-15-trace-persistence-best-effort.md`, read by every later design as decision memory.
   - No new event, queue, branch, external call or runtime file write.
2. **What makes a retry the same write.**
   - The request insert is not retried in place: nothing re-sends a batch once `createMany` has run or failed.
   - A failed agent-step activity is re-run only as a new attempt: by Temporal when `workflow.agentStep.maximumAttempts` allows more than one (its default is 1), otherwise by a person resuming the parked step. Either way the re-run opens a new `agentSessionId`, so its rows belong to a different session. A resumed Codex drive's baseline (the highest earlier request index) drops every request an earlier drive recorded, so no call is written twice under the new session. The pair (`agentSessionId`, request index) identifies a row, without a database constraint.
   - The parser is a pure function of the rollout prefix, so a re-read yields the same indices and values.
   - The migration's key is its name in Prisma's `_prisma_migrations` ledger, so a restart never applies it twice.
3. **Crash points, and their recovery.**
   - **Recovery of the trace's own partial states is waived by an accepted decision.** The person answered on 2026-11-04 (ask `0558a88e-8deb-49dc-a8eb-4a5875ae94c6`) to accept a waiver for best-effort trace persistence. This change records it as `_rogo/decisions/dm-15-trace-persistence-best-effort.md` (status `accepted`, CR 15, areas `traces`, `agents`): per-request trace rows and turns are best-effort and harness-neutral; a session whose cost is filed without its request rows, request rows without turns, and hosted request rows under a session left `active` are kept as they are, not repaired. The pipeline is recovered; the half-filed trace is not. The waiver covers the states listed below and nothing else.
   - **Why waiving is safe here.** Every state below already exists today for every harness; CR-15 only adds Codex rows to the same batch. In every state the session-level cost, which the snapshot and baseline read, is either correct or NULL (unpriced, never a guessed figure); only per-request detail for that one session is missing.
   - **`recordAgentTrace` itself** (both paths) writes the requests first (`recordRequests`, recordAgentTrace.ts:94) and the turns after (`recordTurns`, :107). Each write catches its own error and logs it (`agent_trace.requests.persist.failed` at :232, `agent_trace.persist.failed` at :119) and never rethrows.
   - **Headless (a CR step).** `BaseAgent.execute` prices the requests (`withPricedSession`, base-agent.ts:130), files the session row with its cost (`tracker.endSession`, base-agent.ts:137) and returns; later `ActivityExecutor.persistAgentTrace` (activity-executor.ts:1596) calls `recordAgentTrace`. A thrown run files its session as failed (base-agent.ts:96) and writes its partial through `recordFailedRun` (base-agent.ts:113), in the same requests-then-turns order.
     - Crash before `endSession`: who notices — the agent-step heartbeat timeout fails the attempt. What re-runs — the step parks (default `maximumAttempts` 1) and a person's resume, or a further Temporal attempt, re-runs it as a new session. What it finds — a resumed Codex thread's baseline excludes the dead drive's requests, so nothing is priced twice; the old session row stays `active` with no cost (waived state).
     - Crash between `endSession` and `createMany`: same detection and re-run; the old session keeps its correct cost without request rows (waived state).
     - Insert failure (not a crash): `agent_trace.requests.persist.failed` (error) names it; the turns are still written and the step goes on (waived state).
     - Crash between `createMany` and `recordTurns`: request rows complete, turns missing; accounting is whole (waived state).
     - Inside `createMany`: one statement, all or nothing — no partial batch to recover.
   - **Hosted (feature-owned session).** `FeatureRunRecorder.finish` reads `recordedRequests`, prices them (`priceRun`), calls `recordAgentTrace`, then files the session (`endSession`, feature-run-recorder.ts:99).
     - Insert failure: logged as `agent_trace.requests.persist.failed`; `endSession` still runs, so the session has its cost without request rows (waived state).
     - Crash after the insert and before `endSession`: request rows under a session left `active` with a null cost (waived state).
     - A throw that escapes (`priceRun`, the entry lookup, `endSession`) logs `agent_session.feature_run.record_failed`. The recorder runs once (`finished` flag); nothing re-runs it, per the waiver. Hosted sessions not owned by a feature have no recorder and write no request rows.
   - **Migration.** Postgres DDL is transactional: who notices — container start fails; what re-runs — the next container start re-applies it from the `_prisma_migrations` ledger; what it finds — either the column already relaxed (no-op) or the original NOT NULL.
   - **No new crash point.** The parser keeps no state between reads, so a crash during a parse leaves nothing; the next read re-derives the same requests from the rollout prefix.
4. **Deadline and late completion.**
   - **Headless.** The final read and the insert run inside the agent-step activity attempt, bounded by `workflow.agentStep.startToCloseTimeoutMs` (default 7 200 000 ms = 2 h, range 30 min–24 h) and `workflow.agentStep.heartbeatTimeoutMs` (default 90 000 ms), both frozen when the change request starts (v9-workflow.ts:92–93). No new timeout is added. If an attempt finishes its writes after Temporal gave up on it, the late rows still land under that attempt's own `agentSessionId`; any re-run writes a separate session, so late rows never mix into its sum. Temporal discards the late attempt's result; its rows stay as that session's facts, neither applied to the re-run nor reconciled.
   - **Hosted.** There is no deadline. `HostedSessions` launches `recorder.finish` fire-and-forget (`void entry.recorder?.finish(...)`) after `close()` or `onClosed()`, outside any activity, and nothing awaits it. Its writes land whenever they complete, once; an unfinished one is a waived state of item 3.
   - **Rates.** A failed or slow rate read leaves the request unpriced, as CR-14 decided; this change adds no rate deadline.
   - **Late rollout lines: not reconciled.** A record is priced only if it is complete at some drive's final read *and* above that drive's baseline. Both final reads run after the session is closed, and the close is what flushes the record (`AcpHeadlessRunner.resultOf`; the hosted recorder runs after close), so a late record is one the runtime writes after its own close.
     - **Completes before the next drive's baseline read:** inside that baseline, filtered out, priced by no drive, not logged.
     - **Completes after that baseline read:** priced once by the next drive.
     - **No further drive:** absent from every session.
     - No reconciliation exists; registering the loss as a risk is raised as an open question for the high-level design. It shows only offline, as the rollout's last cumulative total above the sum of its drives' stored request tokens.
     - Both orderings are pinned in `acp-headless-runner-resume.spec.ts` and `acp-session.spec.ts`.
5. **Rollback while two versions run.**
   - Order: revert the producer (the two Codex files) first. Revert the readers only if no null row exists. The decision record is never reverted.
   - A null row read by old code: old `requestOf` and the timing store would throw on `null.toISOString()` / `getTime()`. That is why readers ship before the producer and NOT NULL is never reinstated (D3, R1).
   - Old producers alongside new readers are safe: they write non-null values, which the relaxed column accepts.
   - No workflow, activity signature or history shape changes, so no replay marker or version bump.
   - No column is unknown to either version; only its nullability differs.
6. **Half-done work and its bound.**
   - **Retention of the item-3 partial states is waived by the same accepted decision** (`dm-15-trace-persistence-best-effort`): they are kept until their parent is deleted, and no age-based finaliser or sweeper is added. Their lifecycle is the existing one: `model_requests` rows go only by foreign-key cascade from their `agent_sessions` or `activity_records` row (`onDelete: Cascade`, schema.prisma:1412–1413).
   - **What does bound them is a count.** Each drive leaves at most one session row and one request batch, and drives per step are bounded by `workflow.agentStep.maximumAttempts` plus person-initiated resumes; a partial state never grows after its drive ends.
   - **Turns** are bounded by age: the trace retention sweep (`sweepAgentTraces` → `deleteOlderThan`, PrismaAgentTraceRepository.ts:216) removes `agent_turns` past retention.
   - **Nothing else is left behind:** no file, cursor, lease or retry queue. Parse state is bounded by the complete prefix and released after the read.
   - Diagnostic lines are bounded by Loki retention (30 days on prod, 72 h elsewhere).

### Observability

1. **Log lines.** No new event name and no new logger. Rejected usage records and repeated response ids reuse `harness.state.line_skipped` (debug; `reader: 'codex.rollout'`, `bytes`, `err` with a fixed reason) through `getLogger()` in `state-read.ts`, so each line carries the correlation id. No line carries content, ids, tokens or personal data. `tokenCountOf`'s skip moves to the same fixed `invalid_json` reason. `requestsOfRollout` ignores an unterminated tail silently; `tokenCountOf` still logs it once per usage scan, as today.
2. **Key moments, by path.**
   - **Headless start:** `harness.run.start` (info; `model`, `attempt`, `purpose`, `activityType`, `effort`, `authMode`, prompt bytes, caps, `resume`), after `agent.session.start` from `BaseAgent`.
   - **Headless success, in order:**
     - `harness.run.end` (info), the runner's terminal wide event, written in `AcpHeadlessRunner.run`'s `finally` (AcpHeadlessRunner.ts:602–609) before the runner returns (`runEndFields`: `stopReason`, `prompts`, `toolCalls`, `submits`, `costUsd`, `inputTokens`, `outputTokens`, `cachedInputTokens`, `requests`, `provider`, `durationMs`). Its `costUsd` is the runner's own `totalCostUsd`, the harness-reported figure (null for Codex), not the API-equivalent estimate; its `requests` is the count the recorded session returned.
     - `agent.requests.priced` (info), from `priceRun` inside `BaseAgent`'s `withPricedSession` after the runner returned (`route`, `requests`, `charged`, `estimated`, `free`, `unpriced`, `costUsd`, `durationMs`). This line, and the session row's `api_cost_usd` that `endSession` files next, are the post-pricing cost evidence. A pricing throw logs `agent.requests.pricing_failed` (warn, `route`, `err`) instead.
     - `agent.session.end` (info; `sessionId`, `durationMs`, `status`, `reason` when the result failed), on `BaseAgent`'s return path only.
     - The request rows are inserted afterwards by `ActivityExecutor.persistAgentTrace`; a failed insert logs `agent_trace.requests.persist.failed`.
   - **Headless thrown failure, in order:** `harness.run.error` (error; Harness impact item 10), then `harness.run.end` with `stopReason: 'error'` from the same `finally`, then `agent.session.end.failed` (error; `sessionId`, `durationMs`, `err`, `failure`, base-agent.ts:83). The partial is then priced (`agent.requests.priced` or `agent.requests.pricing_failed`), the session filed as failed and the partial's rows written by `recordFailedRun`. A thrown run never writes `agent.session.end`. A cancelled drive writes `harness.run.cancelled` instead of `harness.run.error`.
   - **Hosted:** the feature recorder writes `agent.requests.priced` (or `agent.requests.pricing_failed`) when it prices, and only failure lines otherwise (`agent_session.feature_run.start_failed`, `agent_session.feature_run.record_failed`, `agent_trace.requests.persist.failed`); `agent_session.terminated` marks the drop. No hosted start or end wide event exists, and this change adds none: its outcome on that path is the stored rows and the session's `api_cost_usd`, read with `pnpm cr:timing` or the session row.
   - The story is read with `pnpm logs corr <id>` and `pnpm logs cr <id>`.
3. **Spans.**
   - **Headless:** the rollout parse and the insert run inside the Temporal activity span that `OpenTelemetryActivityInboundInterceptor` opens for the agent-step activity (`platform/infrastructure/otel/temporalInterceptors.ts`). No child span and no new attribute.
   - **Hosted:** there is no enclosing span. `AcpSession` opens none, and `FeatureRunRecorder.finish` runs fire-and-forget after close, so at best it inherits the context of whatever closed the session (an HTTP close request's span) and on an idle reclaim or a terminal it has none. This change deliberately adds no span there: the work is one local file read and one insert, best-effort, its failures are logged, and nothing reads a span of it. This is a named deviation from `std.telemetry-conventions` item 4 for the hosted path.
4. **What is counted.** Requests, tokens, estimated cost and unpriced count per Codex activity come from `model_requests`, `agent.requests.priced` and the existing unpriced counter. Codex model time reads 0 by design. No new metric.
5. **Audit facts.** No fact, field or subject id in `@rogo/audit-events` changes, so no fixture line and no version bump. Captured request JSON may now hold `startedAt: null` as data, not a new field.
6. **What an operator sees.** Codex estimates appear on the existing CR page cost, cr:timing and the Run audit cost panels. No new panel or alert.
7. **A failure can be seen.**
   - A Codex session on a known model whose cost stays NULL raises the unpriced counter and reads unpriced in cr:timing.
   - Parse rejects show as `harness.state.line_skipped`.
   - An unreadable rollout shows as `harness.state.unreadable` or the `*.recorded_session.unreadable` warns.
   - A failed insert shows as `agent_trace.requests.persist.failed`.
   - A missed null reader shows as the step's activity failure or a timing route 500 carrying its correlation id.
   - The listed specs fail on index drift or manufactured timing.
   - Not seen at runtime: a record the runtime writes after a drive's final read and before the next drive's baseline (Side effects item 4) is lost with no log line. It shows only offline, as the rollout's last cumulative total above the sum of its drives' stored request tokens; this gap is raised as an open question rather than claimed covered.
8. **Volume.** The two scans each log a rejected line on their own:
   - **Per `recordedSession` call:** one `readRollout`, then `usageOfRollout` and `requestsOfRollout` each scan it. A complete non-JSON line logs twice (once per scan); an invalid-count, bad-timestamp or repeated-response-id usage record logs once (only the request scan rejects it); a torn tail logs once (usage scan only).
   - **Per headless drive:** up to two `recordedSession` calls (the resume baseline, only on a resumed drive, and the final read) plus one `planUsage` scan (`tokenCountOf` again), so at most five debug lines per malformed complete line and two per invalid usage record.
   - **Per hosted session:** the resume baseline (`readBaseline`) and the finish read, so at most four and two.
   - Typically none, since the pinned runtime writes valid lines. A case in `codex-harness.spec.ts` spies on `lineSkipped` and asserts these per-call counts for one malformed line and one invalid record.
   - No span is added and no Loki label. Nothing outlives retention except the rows and the sealed record.

### Rollout and rollback

- Expand, then enable. The readers and storage group (agent.ts, schema, migration, trace store and fake, run sources, timing report and store) lands and deploys in api and worker before the producer group (`codex/rollout.ts`, `codex/launch-profile.ts`).
- Old timestamped rows read unchanged throughout.
- After the first null row: revert only the producer. Never reverse the migration, reinstate NOT NULL or back-fill starts; roll forward instead. The release note says so.

### Docker objects

This design creates no Docker object, script or compose service.

## Files

### `codex`

- `apps/api/src/agent-execution/infrastructure/agents/harnesses/codex/rollout.ts` (existing) — P1 Codex rollout request reader
  - Adds `requestsOfRollout(text)`, turning each complete valid top-level token_usage_record into one ModelRequest with a null start.
  - Reads only newline-complete lines, so an unterminated tail is ignored even when it is valid JSON.
  - Model comes from the most recent preceding turn_context with the same turn_id, else null; it is kept exact and never taken from the run's model.
  - Uncached input is input − cached, and output includes reasoning once; counts must be finite non-negative integers with cached ≤ input, and the timestamp needs an explicit zone.
  - Request index is the 1-based order of accepted records, and a repeated accepted response id takes none; prompt index is first-seen turn_id order, and a record without one takes its own slot.
  - Skips and repeated ids go through `lineSkipped('codex.rollout', …)` with a fixed reason, never content; `tokenCountOf` passes the same fixed reason instead of the raw parse error.
  - `usageOfRollout` and `planUsageOfRollout` keep their results.
  - satisfies: R1, D4, D5, D6
  - `apps/api/src/agent-execution/infrastructure/agents/harnesses/codex/rollout.ts:58` `tokenCountOf` — Parses one rollout line and passes the raw JSON.parse error to lineSkipped on failure.
  - `apps/api/src/agent-execution/infrastructure/agents/harnesses/codex/rollout.ts:106` `usageOfRollout` — Returns the run's cumulative tokens from the last token_count; it stays the session total beside the new requests.
  - `apps/api/src/agent-execution/infrastructure/agents/harnesses/codex/rollout.ts:22` `lineSkipped` — The existing scrubbed line-skip helper the new parser reuses for diagnostics.
  - `apps/api/src/agent-execution/infrastructure/agents/harnesses/codex/rollout.ts` `requestsOfRollout` (proposed) — The new per-record request parser this change adds.
- `apps/api/src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.ts` (existing) — P2 Codex launch profile recorded session
  - `recordedSession` returns `requests: requestsOfRollout(text)` instead of `[]`, beside the unchanged `usage: usageOfRollout(text)` from the same single read.
  - An absent rollout still returns null.
  - Command, env, files, configOptions, toolNames, resume, close and stateDir are unchanged.
  - satisfies: R1, D7
  - `apps/api/src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.ts:179` `recordedSession` — Reads the thread's rollout and returns its usage with an empty request list today.
  - `apps/api/src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.ts:150` `stateDir` — The harness state folder under $DATA_DIR/harness/codex where the rollout lives; unchanged.
- `apps/api/test/unit/agent-execution/codex-harness.spec.ts` (existing) — P1 Codex rollout request reader, P2 Codex launch profile recorded session
  - Adds a `requestsOfRollout` describe that checks R3 first: on the fixture, eleven requests sum to the last token_count total (input 1,062,624, cached 862,720, output 1,811).
  - Asserts per-record uncached, cached and output, that reasoning is not added again, and the exact attributed model.
  - Asserts null model on a missing, later or other-turn context, and that a newer null context overrides an older known one.
  - Covers invalid JSON, missing, string, negative, fractional and non-finite counts, cached above input, and unzoned or invalid timestamps, each skipped with a fixed reason and no raw content.
  - Asserts prefix stability: appending lines and completing a tail never changes earlier indices, prompt slots or values; a repeated response id takes no index.
  - Asserts the profile's `recordedSession` returns these requests beside the unchanged usage from an on-disk rollout, and null for an absent one.
  - satisfies: R1, D4, D5, D6, D7
  - `apps/api/test/unit/agent-execution/codex-harness.spec.ts` — The Codex adapter's existing unit spec, which covers its launch profile and rollout readers.
- `apps/api/test/unit/agent-execution/codex-acp-runs.spec.ts` (existing) — P1 Codex rollout request reader, P2 Codex launch profile recorded session
  - Adds headless Codex runs through `AcpHeadlessRunner` against the fake ACP agent, with a temporary rollout on disk and the real profile callback.
  - Asserts the requests reach finalization with a null start.
  - Successful, cancelled and failed drives collect complete flushed records and ignore an unfinished tail.
  - satisfies: R1, D7, D8
  - `apps/api/test/unit/agent-execution/codex-acp-runs.spec.ts` — The existing spec running the Codex launch profile through the shared ACP runner.

### `api-test-kit`

- `apps/api/test/fixtures/codex/rollout-0.159.3.jsonl` (new) — P1 Codex rollout request reader
  - Adds a scrubbed rollout from the pinned 0.159.3 runtime: its turn contexts, eleven token_usage_records and its last cumulative token_count.
  - Thread, turn and response ids are replaced consistently and dates are rebased; counters, file order and relative gaps are kept.
  - No prompts, assistant text, tool inputs, paths, credentials or account data.
  - Edge cases are not in this file: the spec builds them as mutated copies, so the conservation check stays clean.
  - satisfies: R1, D6
- `apps/api/src/shared/core/ports/__fakes__/FakeAgentTraceRepository.ts` (existing) — P3 Model request record with an optional start
  - `listRequestsByOwner` returns owned requests in agentSessionId, requestIndex order, the same as the Prisma adapter.
  - Null starts are already kept verbatim by the existing spread; the shared contract now proves it.
  - satisfies: D1
  - `apps/api/src/shared/core/ports/__fakes__/FakeAgentTraceRepository.ts:136` `listRequestsByOwner` — Returns a feature owner's requests in insertion order today.

### `agent-execution`

- `apps/api/test/unit/agent-execution/acp-headless-runner-resume.spec.ts` (existing) — P2 Codex launch profile recorded session
  - Adds resume cases with generic indexed null-start requests: a resumed drive drops indices ≤ baseline and keeps a record that was half-written at baseline time and completed since.
  - Adds the late-record case: a record appended after drive 1's final read but before drive 2's baseline read is excluded from drive 2 (priced by no drive), and one appended after drive 2's baseline is priced once by drive 2.
  - Covers three appends and a repeated response id.
  - An empty baseline keeps every request, and an unreadable baseline over-counts but never drops (R6).
  - Keeps usage subtraction asserted separately from index subtraction.
  - satisfies: D4, D8
  - `apps/api/src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.ts:1539` `sinceBaseline` — Filters recorded requests to those above the pre-drive baseline index; exercised, not changed.
  - `apps/api/src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.ts:715` `baselineOf` — Reads a resumed drive's baseline from the current record when the drive opens; exercised, not changed.

### `acp`

- `apps/api/test/unit/agent-execution/acp-session.spec.ts` (existing) — P2 Codex launch profile recorded session
  - Adds a hosted step-in case: a resumed `AcpSession` whose record gains a newly completed tail returns it once from `recordedRequests`, and excludes the earlier drive's requests.
  - Adds the hosted late-record case: a record completed before `readBaseline` runs is excluded by the baseline, and one completed after it is returned once.
  - Adds empty and unreadable baseline variants, against `FakeAcpAgent` and the real loopback tool host.
  - satisfies: D4, D7
  - `apps/api/src/agent-execution/infrastructure/agents/harnesses/acp/AcpSession.ts:523` `recordedRequests` — Returns the hosted session's requests above its resume baseline; exercised, not changed.
  - `apps/api/src/agent-execution/infrastructure/agents/harnesses/acp/AcpSession.ts:551` `readBaseline` — Reads the pre-drive request baseline on resume from the current record, warning when unreadable.

### `agents`

- `apps/api/test/unit/agent-execution/base-agent-request-pricing.spec.ts` (existing) — P2 Codex launch profile recorded session, P3 Model request record with an optional start
  - Adds subscription null-start requests through the real model-rate pricer and existing finalizer, asserting estimated provenance and that the session cost equals the stored-scale sum of request amounts.
  - Covers an exact model match, an unknown or null model, a missing cache rate, a failed rate read, ten-decimal rounding, a resumed subset and a partial failed run.
  - Asserts one unpriced retained request leaves the whole session unpriced (whole-run fallback, null for Codex).
  - satisfies: R1, D8
  - `apps/api/test/unit/agent-execution/base-agent-request-pricing.spec.ts` — CR-14's spec of per-request pricing and session finalization.
- `apps/api/src/agent-execution/core/domain/agent.ts` (existing) — P3 Model request record with an optional start
  - `ModelRequest.startedAt` becomes `string | null`, null when the harness recorded no real start and never an epoch.
  - The comment says request index is the order when a start is missing.
  - Captured-turn and session starts stay required.
  - satisfies: R2, D1
  - `apps/api/src/agent-execution/core/domain/agent.ts:450` `ModelRequest` — The core request type every recorded session returns and the trace port stores.
  - `apps/api/src/agent-execution/core/domain/agent.ts:482` `startedAt` — The request start, a required string today.

### `database`

- `apps/api/prisma/schema.prisma` (existing) — P3 Model request record with an optional start
  - `ModelRequest.startedAt` becomes `DateTime?` on started_at; the mapping, timestamptz type and (provider, started_at) index are unchanged.
  - satisfies: R2, D1
  - `apps/api/prisma/schema.prisma:1368` `ModelRequest` — The model_requests table model.
  - `apps/api/prisma/schema.prisma:1396` `startedAt` — started_at, a required timestamptz today.

### `migrations`

- `apps/api/prisma/migrations/20261104120000_model_request_start_nullable/migration.sql` (new) — P3 Model request record with an optional start
  - One `ALTER TABLE agent_execution.model_requests ALTER COLUMN started_at DROP NOT NULL`.
  - No row is rewritten, nothing is back-filled, and there is no down migration.
  - Applied on container start through the existing migration ledger; its timestamp moves later if a newer migration has landed.
  - satisfies: D1, D3

### `traces`

- `apps/api/src/agent-execution/infrastructure/data/prisma/PrismaAgentTraceRepository.ts` (existing) — P3 Model request record with an optional start
  - `recordRequests` writes a null start as NULL instead of `new Date(r.startedAt)`.
  - `requestOf` reads NULL back as null instead of calling `toISOString()` on it.
  - `listRequestsByOwner` orders by agentSessionId then requestIndex instead of startedAt, so null-start rows keep their place.
  - Historical timestamps and owner, token and price fields are serialised as before.
  - satisfies: R2, D1
  - `apps/api/src/agent-execution/infrastructure/data/prisma/PrismaAgentTraceRepository.ts:123` `recordRequests` — Inserts a session's model requests, converting startedAt with new Date.
  - `apps/api/src/agent-execution/infrastructure/data/prisma/PrismaAgentTraceRepository.ts:239` `requestOf` — Maps a stored row back to the core request, calling toISOString on startedAt.
  - `apps/api/src/agent-execution/infrastructure/data/prisma/PrismaAgentTraceRepository.ts:203` `listRequestsByOwner` — Reads a feature owner's requests ordered by startedAt then requestIndex.
- `apps/api/test/e2e/agent-execution/agent-trace-repository.contract.e2e.spec.ts` (existing) — P3 Model request record with an optional start
  - Supplies the contract's activity-request assertion with a direct database read that checks SQL NULL, historical dates and stored decimal costs.
  - Runs the mixed-start case against the migrated e2e database, which also proves the migration's DROP NOT NULL.
  - satisfies: R2, D1, D3
  - `apps/api/test/e2e/agent-execution/agent-trace-repository.contract.e2e.spec.ts:39` `PrismaAgentTraceRepository` — Runs the shared contract against the real Prisma adapter.
- `apps/api/test/unit/agent-execution/record-agent-trace.spec.ts` (existing) — P3 Model request record with an optional start
  - Adds an activity-owned null-start request case through the capture seam, asserting the null start and every cost field reach the fake unchanged.
  - satisfies: D1
  - `apps/api/test/unit/agent-execution/record-agent-trace.spec.ts` — Spec of the activity-owned trace recording path.
- `apps/api/test/unit/agent-execution/record-agent-trace-owner.spec.ts` (existing) — P3 Model request record with an optional start
  - Adds a feature-owned null-start request case through the shared capture seam, keeping its owner and estimated cost.
  - satisfies: D1
  - `apps/api/test/unit/agent-execution/record-agent-trace-owner.spec.ts` — Spec of the feature-owned trace recording path.

### `suites`

- `apps/api/test/port-contracts/AgentTraceRepository.contract.ts` (existing) — P3 Model request record with an optional start
  - Adds a shared contract case recording mixed null-start and historical timestamped requests under both an activity owner and a feature owner.
  - Owner reads return a null start verbatim, never an epoch, in session/index order.
  - An activity-request assertion hook lets each runner check the stored rows.
  - satisfies: R2, D1
  - `apps/api/test/port-contracts/AgentTraceRepository.contract.ts` — The shared IAgentTraceRepository contract run against both the fake and Prisma.
- `apps/api/test/port-contracts/AgentTraceRepository.fake.spec.ts` (existing) — P3 Model request record with an optional start
  - Supplies the contract's activity-request assertion from the fake's stored requests and runs the mixed-start case.
  - satisfies: D1
  - `apps/api/test/port-contracts/AgentTraceRepository.fake.spec.ts` — Runs the trace repository contract against the in-memory fake.

### `run-record`

- `apps/api/src/run-insights/infrastructure/data/prisma/run-record/PrismaRunSources.ts` (existing) — P4 Run record request capture
  - The attempt's model-request query orders by agentSessionId then requestIndex instead of startedAt, the same order its turns query uses.
  - Rows stay generic JSON through `jsonRow`, so a null start is carried as null, no record version changes, and sealed records keep their bytes.
  - satisfies: D2
  - `apps/api/src/run-insights/infrastructure/data/prisma/run-record/PrismaRunSources.ts:163` `modelRequest` — The attempt's model-request findMany, ordered by startedAt today.
  - `apps/api/src/run-insights/infrastructure/data/prisma/run-record/PrismaRunSources.ts:42` `jsonRow` — Converts a row to generic JSON, keeping null as null.

### `run-insights`

- `apps/api/test/e2e/run-insights/run-sources-null-start.prisma.e2e.spec.ts` (new) — P4 Run record request capture
  - Seeds an attempt with historical timestamped and null-start requests in two sessions, with request indices out of time order.
  - Asserts the source query returns them by session and request index, with null starts serialised as null.
  - Asserts a capture finalised before null-start rows existed keeps its bytes and digest.
  - satisfies: D2, D3

### `agent-interface`

- `apps/api/src/change-requests/core/timing/timing-report.ts` (existing) — P5 Timing report null-start rules
  - `RouteRequest.startedAt` becomes `Date | null`, which `RequestRow` inherits.
  - `intervalOf` returns null without a start, so overlap and the cross-CR comparison skip the request.
  - `spanOf` spans timed requests only and returns null when none has one, so `requestWindowOf` yields no window and `agentSpan` falls back to turns.
  - `routeBusyBetween` returns false when a window end is unknown, and `evictionOf` reads wait and same-stack overlap as unknown when either adjacent request has no start.
  - `requestStats` and `afterFirstSubmit` keep counts, tokens, failures, tool calls and cost and already add 0 ms through `msBetween`; tests pin this.
  - satisfies: R2, D9, D10
  - `apps/api/src/change-requests/core/timing/timing-report.ts:407` `RouteRequest` — The timing report's request shape with a required Date start.
  - `apps/api/src/change-requests/core/timing/timing-report.ts:801` `intervalOf` — Builds a request's interval from startedAt.getTime().
  - `apps/api/src/change-requests/core/timing/timing-report.ts:888` `routeBusyBetween` — Builds the busy window between two requests, falling back to startedAt.
  - `apps/api/src/change-requests/core/timing/timing-report.ts:904` `evictionOf` — Computes an eviction's wait and overlap from request starts.
  - `apps/api/src/change-requests/core/timing/timing-report.ts:985` `spanOf` — Spans a request set with Math.min over startedAt.
  - `apps/api/src/change-requests/core/timing/timing-report.ts:1300` `requestWindowOf` — Turns the own requests' span into the cross-CR query window.
  - `apps/api/src/change-requests/core/timing/timing-report.ts:1383` `agentSpan` — An activity's agent-loop span, from requests or else the captured turns.
  - `apps/api/src/change-requests/core/timing/timing-report.ts:1105` `requestStats` — Sums model time, waits and totals per request set.
  - `apps/api/src/change-requests/core/timing/timing-report.ts:1084` `afterFirstSubmit` — Counts requests, output and model time after the first submit.
- `apps/api/src/change-requests/infrastructure/data/prisma/PrismaCrTiming.ts` (existing) — P5 Timing report null-start rules
  - `loadRouteRequests` filters `startedAt: { not: null, lte: … }`, so another CR's null-start row never enters this CR's window.
  - `loadRequests` passes the nullable start through unchanged.
  - satisfies: D10
  - `apps/api/src/change-requests/infrastructure/data/prisma/PrismaCrTiming.ts:382` `loadRouteRequests` — Selects other CRs' requests on the same providers whose start falls in the window.
  - `apps/api/src/change-requests/infrastructure/data/prisma/PrismaCrTiming.ts:346` `loadRequests` — Loads this CR's model_requests, including startedAt.
- `apps/api/test/unit/change-requests/agent-interface/cr-timing.spec.ts` (existing) — P5 Timing report null-start rules
  - Adds the R2 example: a ten-minute tool gap between two null-start calls adds 0 ms of model, generation and wait time and no overlap.
  - Mixed timed and untimed requests keep every count, token and cost total, and time comes from the timed ones only.
  - Null-start requests produce no route window, overlap or eviction timing, while eviction is still detected from tokens.
  - After-submit request and output counts survive with 0 ms.
  - An all-null activity takes its agent loop from turns, and reads unknown with no turns.
  - satisfies: R2, D9, D10
  - `apps/api/test/unit/change-requests/agent-interface/cr-timing.spec.ts` — The timing report's unit spec.
- `apps/api/test/e2e/change-requests/cr-timing.prisma.e2e.spec.ts` (existing) — P3 Model request record with an optional start, P5 Timing report null-start rules
  - Seeds mixed-start requests in two CRs on a shared provider and verifies own totals keep null-start rows while route overlap excludes them.
  - Verifies an all-null-start CR creates no cross-CR request window and takes its agent loop from captured turns.
  - satisfies: R2, D9, D10
  - `apps/api/test/e2e/change-requests/cr-timing.prisma.e2e.spec.ts` — The timing store's Prisma e2e spec.

### `decisions`

- `_rogo/decisions/dm-15-trace-persistence-best-effort.md` (new) — P3 Model request record with an optional start
  - Records the person's accepted waiver (2026-11-04): trace persistence of request rows and turns is best-effort, so its partial states are kept, not repaired.
  - Frontmatter: id dm-15-trace-persistence-best-effort, crNumber 15, status accepted, reversibility two_way, areas [traces, agents], tags [side-effects, waiver], date 2026-11-04, in the same shape as the other dm-15 records.
  - Context: a crash or failed insert can leave a session with cost but no request rows, request rows without turns, or hosted request rows under a session left active; this predates CR-15 and is harness-neutral.
  - Decision: these states are kept until their parent session or activity row is deleted; no reconciliation, finaliser or age-based sweeper is added; failures stay visible as agent_trace.requests.persist.failed.
  - Consequences: check.side-effects items 3 and 6 are waived for exactly these states; the session cost stays correct or NULL, never guessed; durable trace finalization is a separate change.

## Other artifacts

- **doc Release note: CR-15 rollback boundary** — P3 Model request record with an optional start; area: `migrations`
  - Once a null request start exists, only the Codex producer is reverted; the relaxed column and null-safe readers stay.
  - It names the minimum null-safe reader build for api and worker before the producer is enabled.
  - NOT NULL is never reinstated and starts are never back-filled; going further back rolls forward with a fix (R1, D3).

## Interface changes

- **ModelRequest.startedAt nullable** — ModelRequest.startedAt: string → string | null. Writers that know a start keep setting it; recorded-session and trace ports inherit the type. No HTTP route, body or status changes.
  - `apps/api/src/agent-execution/core/domain/agent.ts:450` `ModelRequest` — The core request type every recorded session returns.
- **Codex recordedSession returns requests** — The Codex LaunchProfile.recordedSession returns parsed requests instead of []; the RecordedSession shape and LaunchProfile fields are unchanged.
  - `apps/api/src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.ts:179` `recordedSession` — The Codex profile's recorded-session callback, returning an empty request list today.
- **Timing RouteRequest.startedAt nullable** — RouteRequest.startedAt (and so RequestRow's): Date → Date | null. A null start has no interval, span or window.
  - `apps/api/src/change-requests/core/timing/timing-report.ts:407` `RouteRequest` — The timing report's request shape.

## Data model changes

- **agent_execution.model_requests.started_at nullable** — Additive DROP NOT NULL, no row rewritten, index unchanged. Read by the trace store (null-safe mapping, session/index order), the CR timing store (cross-CR query excludes NULL) and run capture; snapshot and baseline cost reads select no start.
  - `apps/api/prisma/schema.prisma:1396` `startedAt` — started_at on ModelRequest, a required timestamptz today.
  - `apps/api/src/agent-execution/infrastructure/data/prisma/PrismaAgentTraceRepository.ts:239` `requestOf` — Maps stored rows to the core request shape.
- **Captured attempt modelRequests order** — New captures may hold startedAt: null in unchanged generic request JSON, ordered by agentSessionId and requestIndex. Existing captures, the record version and sealed digests are unchanged.
  - `apps/api/src/run-insights/infrastructure/data/prisma/run-record/PrismaRunSources.ts:163` `modelRequest` — The attempt's request query, ordered by startedAt today.

## Analyses

### Threat model (STRIDE)

Not demanded.

### Failure matrix

| Dependency | Mode | Behaviour | Resolution |
| --- | --- | --- | --- |
| Codex rollout file read | timeout | The read is a local file read inside the existing finalization, with no timeout of its own; a hung read is bounded by the activity's existing timeout, which fails the attempt as today. (cites `apps/api/src/agent-execution/infrastructure/agents/harnesses/codex/rollout.ts:128` `readRollout`) | mitigation — No new deadline; the existing activity timeout and failed-attempt path apply, and no partial request list is persisted from an unfinished read. |
| Codex rollout file read | error | An absent rollout returns null as today; any other read error logs harness.state.unreadable and yields no requests, so the session falls to the existing whole-run fallback. (cites `apps/api/src/agent-execution/infrastructure/agents/harnesses/state-read.ts:12` `absentOrWarn`) | mitigation — absentOrWarn keeps today's behaviour: no guessed requests, the session reads unpriced, and the warn line names the reader and path. |
| Codex rollout file read | partial_failure | Malformed, invalid-count or bad-timestamp records are skipped and diagnosed; an unterminated tail is ignored until complete; a repeated response id takes no index. The retained subset may price below the session total. (cites `apps/api/src/agent-execution/infrastructure/agents/harnesses/state-read.ts:29` `lineSkipped`) | derived requirement — D6 |
| Resume baseline read (headless and hosted) | timeout | The baseline is read from the same local rollout under the existing activity or session timeout; nothing new waits. | mitigation — No new deadline; a timed-out attempt fails through the existing path and the next drive reads the baseline again. |
| Resume baseline read (headless and hosted) | error | An unreadable baseline is treated as zero with a warning, so earlier requests are included again — an over-count, never a drop. (cites `apps/api/src/agent-execution/infrastructure/agents/harnesses/acp/AcpSession.ts:551` `readBaseline`) | accepted risk — R6 |
| Resume baseline read (headless and hosted) | partial_failure | Both baselines re-read the current rollout when the drive opens. A record still half-written at that read takes no index then and is priced once by this drive when complete. A record that completed after the previous drive's final read but before this baseline is inside the baseline's maximum, so it is filtered out and priced by no drive; that loss is not recovered. (cites `apps/api/src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.ts:1539` `sinceBaseline`, `apps/api/src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.ts:715` `baselineOf`) | mitigation — Final reads run after close, which flushes the record, so only records written after close are exposed. Both orderings are pinned in the resume specs; reconciliation or a registered risk is raised as an open question. |
| CR-14 rates and pricer | timeout | A late rate read is rejected by the existing pricer's own budget; that call prices nothing by model rates and the session stays unpriced. | derived requirement — D8 |
| CR-14 rates and pricer | error | A failed rate read, a missing rate or a null or unknown model leaves the request unpriced (NULL, not zero), and the session goes to the whole-run fallback. | derived requirement — D8 |
| CR-14 rates and pricer | partial_failure | Some requests priced and one not: the session total is never the partial sum and goes to the whole-run fallback, which is null for Codex. | derived requirement — D8 |
| Postgres model_requests (insert and migration) | timeout | The insert runs under the existing finalization and activity timeouts; a late write can only land on its own session id. | mitigation — No new timeout; the existing failed-attempt path resumes the pipeline, and a later drive's baseline prevents double-pricing. |
| Postgres model_requests (insert and migration) | error | A failed migration stops container start, so the producer never runs against a NOT NULL column. A failed insert is logged by the existing trace persistence failure line and leaves trace metadata absent. (cites `apps/api/src/agent-execution/infrastructure/data/prisma/PrismaAgentTraceRepository.ts:123` `recordRequests`) | derived requirement — D3 |
| Postgres model_requests (insert and migration) | partial_failure | A rollback past the readers once null rows exist would crash old mappings on null.toISOString(); createMany itself is all-or-nothing. | derived requirement — D3 |
| Cross-CR route-window query | timeout | Runs inside the existing timing read; a slow query delays only that report, as today. | mitigation — No new query; the not-null filter narrows rows on the existing (provider, started_at) index. |
| Cross-CR route-window query | error | A failed query fails that timing read with its correlation id, as today; no stored data changes. | mitigation — Existing route error handling; the report is read-only and can be retried. |
| Cross-CR route-window query | partial_failure | When all of a CR's own requests lack a start there is no window, so no other CR's rows are read and the agent loop falls back to turns (Codex loop time reads differently from dsh's). (cites `apps/api/src/change-requests/infrastructure/data/prisma/PrismaCrTiming.ts:382` `loadRouteRequests`) | accepted risk — R9 |
| Pinned Codex runtime record format | timeout | A record the runtime writes after a drive's final read is absent from that drive. If it completes before the next resumed drive's baseline read it is inside that baseline and priced by no drive; if after, the next drive prices it once; with no further drive it is absent. No reconciliation exists. | mitigation — Final reads run after close, which flushes records. No catch-up is promised; both orderings are pinned in acp-headless-runner-resume.spec.ts and acp-session.spec.ts, and the residual loss is raised as an open question. |
| Pinned Codex runtime record format | error | A record the runtime writes in a shape the parser rejects (missing counts, unzoned time) is skipped with a fixed-reason diagnostic, never guessed. | derived requirement — D6 |
| Pinned Codex runtime record format | partial_failure | A future runtime that renumbers, rewrites or splits rollout records would break prefix-stable indices; the fixture and parser specs are recaptured on a bump. | accepted risk — R4 |

### Capacity math

Not demanded.

## Verification

| Requirement | Method | AC shape | Strategy | Specs |
| --- | --- | --- | --- | --- |
| R1 | test | example | Fixture conservation (eleven records sum to the last total) with per-record tokens and model; the profile's recordedSession carries them; a headless Codex run and the real pricer give estimated rows whose stored-scale sum is the session cost. Local scratch run on headless-codex-gpt-6-luna as demonstration. | `apps/api/test/unit/agent-execution/codex-harness.spec.ts`, `apps/api/test/unit/agent-execution/codex-acp-runs.spec.ts`, `apps/api/test/unit/agent-execution/base-agent-request-pricing.spec.ts` |
| R2 | test | invariant | Null starts round-trip the trace store as null, and every timing path adds 0 ms and builds no interval for them, including across a ten-minute tool gap, while keeping totals. | `apps/api/test/e2e/agent-execution/agent-trace-repository.contract.e2e.spec.ts`, `apps/api/test/unit/change-requests/agent-interface/cr-timing.spec.ts`, `apps/api/test/e2e/change-requests/cr-timing.prisma.e2e.spec.ts` |
| D1 | test | protocol | Shared contract case, run against the fake and Prisma, with both owner kinds: SQL NULL written, null read back beside historical stamps, never an epoch. Both capture paths keep the null start. | `apps/api/test/port-contracts/AgentTraceRepository.fake.spec.ts`, `apps/api/test/e2e/agent-execution/agent-trace-repository.contract.e2e.spec.ts`, `apps/api/test/unit/agent-execution/record-agent-trace.spec.ts`, `apps/api/test/unit/agent-execution/record-agent-trace-owner.spec.ts` |
| D2 | test | lifecycle | Capture of mixed historical and null-start rows in session/index order; a capture finalised earlier keeps its bytes and digest. | `apps/api/test/e2e/run-insights/run-sources-null-start.prisma.e2e.spec.ts` |
| D3 | inspection | lifecycle | Plan review checks that the migration and every null-safe reader sit in a phase before the Codex rollout.ts/launch-profile.ts phase, that the migration holds only DROP NOT NULL, and that the release note forbids reverting past the readers. The mixed-reader database specs run on the reader phase. | `apps/api/test/e2e/agent-execution/agent-trace-repository.contract.e2e.spec.ts`, `apps/api/test/e2e/run-insights/run-sources-null-start.prisma.e2e.spec.ts` |
| D4 | test | invariant | For each complete fixture prefix, appending records or completing a tail keeps earlier indices and prompt slots identical; repeated response ids take no index; headless and hosted resumes exclude earlier drives and keep newly completed records. | `apps/api/test/unit/agent-execution/codex-harness.spec.ts`, `apps/api/test/unit/agent-execution/acp-headless-runner-resume.spec.ts`, `apps/api/test/unit/agent-execution/acp-session.spec.ts` |
| D5 | test | example | A preceding same-turn context gives the model; a newer null context overrides it; a missing, later or other-turn context gives null, never the configured model. | `apps/api/test/unit/agent-execution/codex-harness.spec.ts` |
| D6 | test | example | Uncached = input − cached and reasoning not added again; malformed JSON, invalid counts and bad or unzoned timestamps are skipped with fixed-reason diagnostics; an unterminated tail is ignored until complete. | `apps/api/test/unit/agent-execution/codex-harness.spec.ts` |
| D7 | test | protocol | The real profile callback reads the rollout once and returns usage plus requests, and both shared ACP accounting paths receive them; diff inspection shows no harnesses/acp/ source change. | `apps/api/test/unit/agent-execution/codex-harness.spec.ts`, `apps/api/test/unit/agent-execution/codex-acp-runs.spec.ts`, `apps/api/test/unit/agent-execution/acp-session.spec.ts` |
| D8 | test | invariant | All requests priced: the session cost equals their ten-decimal stored sum. One unpriced: the whole-run fallback. Resumed drives and partial failures sum only their own retained requests. | `apps/api/test/unit/agent-execution/base-agent-request-pricing.spec.ts`, `apps/api/test/unit/agent-execution/codex-acp-runs.spec.ts`, `apps/api/test/unit/agent-execution/acp-headless-runner-resume.spec.ts` |
| D9 | test | invariant | Null-start requests keep counts, tokens, cost, failures and after-submit counts while forming no model-time, wait, overlap, route-window, eviction or span interval. | `apps/api/test/unit/change-requests/agent-interface/cr-timing.spec.ts`, `apps/api/test/e2e/change-requests/cr-timing.prisma.e2e.spec.ts` |
| D10 | test | example | An all-null activity falls back to captured-turn endpoints, else reads unknown; another CR's null-start row never enters this CR's route window query. | `apps/api/test/unit/change-requests/agent-interface/cr-timing.spec.ts`, `apps/api/test/e2e/change-requests/cr-timing.prisma.e2e.spec.ts` |

## Diagrams

None.

## Open questions

- A Codex record written after a drive's final read but before the next drive's baseline is priced by no drive and not logged. Should the high-level design register this as a risk or add reconciliation?
  - owner: design

## Functional areas

- `codex` — existing, primary: The rollout request parser, the launch profile's recorded session and their two specs are the Codex adapter's own.
- `agent-interface` — existing, touched: The timing report, the CR timing store and their specs handle null-start requests.
- `agents` — existing, touched: The core ModelRequest type carries the nullable start, and the finalizer pricing spec proves estimated sums.
- `traces` — existing, touched: The trace store round-trips a null start; its e2e contract run and both recording-path specs prove it.
- `database` — existing, touched: The Prisma schema's request start becomes optional.
- `migrations` — existing, touched: One additive migration drops NOT NULL on started_at; the release note on its rollback boundary sits with it.
- `run-record` — existing, touched: The run record's source query in run-insights/infrastructure orders requests by session and request index.
- `run-insights` — existing, touched: The new run-sources-null-start.prisma.e2e.spec.ts sits under apps/api/test/e2e/run-insights/, which the code map gives to run-insights; no run-record entry names it.
- `api-test-kit` — existing, touched: The scrubbed rollout fixture and the fake trace repository's ordering land here.
- `acp` — existing, touched: The hosted-session resume case lands in acp-session.spec.ts; no shared ACP source changes.
- `agent-execution` — existing, touched: acp-headless-runner-resume.spec.ts is not listed by the acp entry, so it inherits apps/api/test/unit/agent-execution/'s area; it gains the headless resume cases.
- `suites` — existing, touched: The trace repository's shared port contract and its fake runner live under test/port-contracts/ and gain the mixed-start case.
- `decisions` — existing, touched: The person's accepted waiver for best-effort trace persistence is recorded under _rogo/decisions/, which the code map gives to decisions.
- `cross-domain-specs` — existing, touched: The CR-14 cost baseline constrains accounting deltas to the Codex session.
  - no file lands in it: cost-baseline.spec.ts's Codex session is a stored session row without requests, so no pinned output moves and no file lands here.
