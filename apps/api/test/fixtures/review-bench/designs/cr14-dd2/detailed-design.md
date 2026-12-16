# Detailed design — CR-14 Cost baseline and API-equivalent rates for subscription requests

## Summary

- Subscription requests get estimated prices at override-or-snapshot model rates, through a new models port injected into RouteRequestPricer, after a first phase pins today's cost outputs on unchanged code.
- The baseline is one fixture change request in the api test kit, plus a new api spec and new cases in the existing facts.spec.ts and base-agent-request-pricing.spec.ts. Its commit is the pinned commit.
- rates-snapshot.json is an array of exact-model rows with decimal-string rates. A pure parser in models core validates it, and each process reads it once. pnpm prices:refresh rewrites it all-or-nothing, and no gate runs the refresh.
- Overrides live in models.model_rate_overrides, created by one additive migration, behind a core port and a Prisma adapter. GET, PUT and DELETE /api/providers/model-rates read, set and clear them, and attribute each edit through actorOf(req).
- The Providers page gains a Model rates section. Rates are entered in USD per 1M tokens and converted by an exact decimal shift, and a non-flow web smoke spec covers it.
- No cost reader, harness part, launch profile, environment variable, compose file or deploy step changes.

## Narrative

### Overview

This detail implements the approved high-level design's components P1–P9. It adds no component, decision, risk or derived requirement.

The two members agreed on the shape:
- the baseline lands first;
- a models core port supplies effective rates;
- overrides are read once per pricing call;
- an additive models-schema table holds the overrides;
- the routes sit on the Providers router;
- a new section sits on the Providers page.

Where they differed, this detail takes one way, recorded under "Where the members differed".

### Baseline (P1)

**Fixture.** `apps/api/test/fixtures/cost-baseline/mixed-cost-cr.ts` is one fixture change request with five sessions:
- an api_key session priced by its route, with both charged and estimated requests;
- a Claude Code subscription session with no requests and an SDK figure;
- a Codex subscription session with no extracted requests and a null cost;
- a resumed drive;
- a failed attempt with one unpriced request and a whole-run harness figure.

It also exports, separately, one subscription request on `gpt-6.1-sol` with 32 699 tokens in, 7 808 cached and 175 out.

**Api baseline spec.** `apps/api/test/unit/cost-baseline.spec.ts` pins these outputs as literal reviewed values on the fixture:
- the record and run-tree cost rollups;
- the cost totals and `costLine` wording;
- the run-numbers rows;
- `cost.unpriced@1`;
- the run-history `runBaselinesOf` averages;
- the whole-run fallback.

**Resume subtraction** is pinned by the existing cases in `acp-headless-runner-resume.spec.ts`, which the spec header names and which stay unchanged:
- "dsh-shaped: a resumed drive records only its own requests and usage; history is never priced";
- "three resumes in a row neither double nor drop".

**Web and finalizer specs.**
- `facts.spec.ts` gains cases pinning `fmtCost` and `overviewOf` wording for unknown, lower-bound and live costs.
- `base-agent-request-pricing.spec.ts` pins final filing.

**The pin (D1, D7).**
- The phase's own commit is the pinned commit.
- Every later expectation edit carries `// moved by <plan step id>: <why>`.
- The original fixture's outputs never move in CR-14. Only the separate subscription case moves, under the R4 step.

### Rate snapshot (P2)

**Format.** `apps/api/src/models/infrastructure/providers/rates-snapshot.json` is `{ "version": 1, "unit": "usd_per_token", "rows": [ { "model", "prompt", "completion", "cacheRead" | null, "source": "litellm" | "openrouter", "sourceModel", "asOf": "YYYY-MM-DD" } ] }`.
- Rates are canonical decimal strings with at most 12 fractional digits, between 0 and 1000.
- `rows` is an array, so a duplicate id is detectable and refused.
- The flat per-request rate is 0.
- The three rows are `gpt-6.1-sol`, `gpt-6-luna` and `grok-4.6`, with values from the refresh.

**Domain logic.** `models/core/domain/model-rates.ts` is pure:
- `parseRatesSnapshot(raw, today)` accepts the whole document or nothing.
- `neededRateModels(profiles, isUsdMetered)` takes both inputs by injection. The composition root and the script pass `allExecutionProfiles()` and `(p) => harnessCapabilities(p.harness).usdMetered`, so no harness id is named.
- `effectiveRates(snapshotRow, override)` returns the override, else the snapshot row, else none, together with its origin.

**Matching** is exact and case-sensitive.

**Loading.** `FileRatesSnapshot` implements the `RatesSnapshot` port.
- It walks up from its own module to find the JSON, and reads it once per process.
- An invalid file answers no rows and logs `models.rates_snapshot.invalid` once. Subscription requests then stay unpriced, never free.

Rates are standard base token rates (accepted R9).

### Refresh (P3)

`models/core/domain/rates-refresh.ts` holds `refreshRatesSnapshot(deps)`, with every dependency injected.

**Sources.** It fetches LiteLLM's catalogue, then OpenRouter's model list. Each fetch has a 15 s deadline and a 32 MiB cap, and there are no retries.

**Mapping.** An explicit refresh-only table maps each catalog id to its first-party LiteLLM key and its OpenRouter id. Only per-token fields are read.

**Choosing a source.**
- A valid first-party LiteLLM row wins.
- OpenRouter is used only when LiteLLM has no first-party row.
- A malformed matching row fails the run.
- A missing cache-read is null.

**Output.** It prints old → new values, disagreements and unsupported variants.

**Failure.** It exits 1 and writes nothing if:
- either fetch fails or does not parse;
- an id is duplicated;
- a needed model is priced by neither source (every such model is named).

**Writing.**
- It writes only after `parseRatesSnapshot` passes.
- It writes to a staging file named `rates-snapshot.json.<pid>.<random>.tmp` beside the target, then atomically renames it over the target.
- `apps/api/scripts/prices-refresh.ts` wires node `fetch` and `fs`.
- The root `package.json` gains `prices:refresh`. No gate, entrypoint or release step calls it.

### Override store (P4)

**Table.** `ModelRateOverride` in `schema.prisma` maps to `models.model_rate_overrides` (`@@schema("models")`):
- `model` VARCHAR(200), primary key;
- `prompt` and `completion` DECIMAL(16,12) NOT NULL;
- `cache_read` DECIMAL(16,12) NULL;
- `updated_by` VARCHAR(255) NOT NULL;
- `updated_at` TIMESTAMPTZ.

It has no relation to `Provider` or `Subscription`. The models domain's `infrastructure/data/` adapter writes it, so it lives in the models schema.

**Migration.** `20261104120000_model_rate_overrides` runs `CREATE TABLE "models"."model_rate_overrides"`, schema-qualified, with CHECK constraints keeping each rate between 0 and 1000. It is additive and has no down migration.

**Port.** `IModelRateOverrides` (`models/core/ports/ModelRateOverrides.port.ts`) offers:
- `read(models, { signal })`;
- `all()`;
- `set(model, rates, by)`, a complete upsert;
- `clear(model)`, an idempotent delete;
- `register/get/resetModelRateOverrides`.

**Adapter.** `PrismaModelRateOverrides` maps Decimal values to lossless strings. A row that does not decode makes `read` throw.

### Model-rates port (P5)

**Port.** `IModelRates` (`models/core/ports/ModelRates.port.ts`) offers:
- `ratesFor(models, { signal, timeoutMs })` → `{ ok: true, byModel }` or `{ ok: false, reason }`;
- `list()`, `set()` and `clear()`;
- `register/get/resetModelRates`.

**Service.** `ModelRatesService` (`models/core/model-rates/model-rates.ts`) composes `RatesSnapshot` and `IModelRateOverrides` by injection.
- It reads overrides once per call and answers one frozen map.
- A failure, timeout or abort answers `{ ok: false }`, and a late answer is discarded.
- There is no cache across calls (D5).
- `list()` returns the union of needed, snapshot and override ids.

### Routes and wire contract (P6)

**Wire schemas.** `packages/api-schemas/src/models/model-rates.ts`, re-exported from the barrel, defines:
- `modelRateIdSchema`: 1–200 characters, slashes allowed;
- `tokenRateSchema`;
- the strict `setModelRateOverrideBodySchema`;
- `modelRateRowSchema`, with `unit: 'usd_per_token'`.

**Routes,** on `providersRouter`, declared before the `/:id` routes:
- `GET /api/providers/model-rates` → 200 `{ data, unit, snapshotValid }`.
- `PUT /api/providers/model-rates` → 200 `{ data }`. A bad body gets 400 before any write.
- `DELETE /api/providers/model-rates?model=<encoded id>` → 200 `{ data }`. Clearing is idempotent.

**Errors.** 401 comes from the existing auth middleware, systems get the existing default deny, and a store failure answers 500.

**Access.** The routes use the existing Providers access (adopted QR1). The editor is `by(req)`, that is `actorId(actorOf(req))`. Nothing reads `req.auth`, and the body carries no editor or time.

### Providers page (P7)

- `page.tsx` also fetches `/api/providers/model-rates`. `ProvidersView` takes `modelRates` and renders `ModelRatesSection` below the provider list.
- Each row shows the effective rates and their origin, the snapshot source and date, the override with its editor and time, and the label "API-equivalent estimate at standard base rates".
- Rates are entered in USD per 1M tokens, with at most 6 decimals, and `ratePerMillion.ts` converts them by an exact six-place shift.
- A blank cache-read means null, and an entered 0 means zero.
- Save and Clear go through `modelRatesClient.ts`. Clear states the fallback.
- The section uses only the shared ui primitives and semantic tokens.

### Request pricer (P8)

`RouteRequestPricerOptions` gains an optional `modelRates`; without it, pricing is today's. For subscription calls, `price()` calls `ratesFor` once with `timeoutMs = min(requestTimeoutMs, deadline − now)` and keeps the answer on `Call`.

`priceOne()` then follows this order (D6):
1. `none` → `FREE`, before any rate is read.
2. `subscription` is priced with `priceAtRates` when four things hold: the read answered `ok`, the request has no error, its tokens are valid and positive, and rates exist for the exact model.
   - Cached input is priced separately.
   - A finite result within the stored range (0 to 9999.9999999999 USD, the `Decimal(14,10)` of `cost_usd` and `api_cost_usd`) is `estimated`.
   - Anything else logs `pricing.model_rates.out_of_range` with `reasonCode: 'request_over_range'` and stays `UNPRICED`.
3. Everything else takes the unchanged route path. That includes a failed read, which logs `pricing.model_rates.read_failed`.

**Aggregate guard.** Every request can be in range while their sum is not: two 6 000 USD estimates sum to 12 000, which `sumOfRequestCosts` would hand to the session row and `tracker.endSession` would fail to write, rethrowing in `BaseAgent`.
- After the per-request loop, `price()` sums every priced result of the call. When that sum exceeds 9999.9999999999 and the call holds any `estimated` result, every `estimated` result of the call becomes `UNPRICED`.
- It logs one `pricing.model_rates.out_of_range` with `reasonCode: 'aggregate_over_range'` and the count of demoted requests.
- With a request unpriced, `runCostOf` falls back to the harness's whole-run figure, else null, so a model-rate estimate never reaches the session write out of range.
- A call priced only by the route path is not touched: its overflow, if any, is today's behaviour and unchanged.
- `route-request-pricer.spec.ts` gains two cases: one request over range stays unpriced; two in-range estimates whose sum exceeds the range are both unpriced, with one warning.

An answered model never falls back to the requested one. `api_key` requests never reach step 2, and no budget is added.

R4-AC1: 24 891 × 0.000002 + 7 808 × 0.0000001 + 175 × 0.00001 = 0.0523128 USD, estimated.

### Wiring (P9)

In the shared api and worker path, `wiring.ts`:
1. registers `PrismaModelRateOverrides`;
2. builds `FileRatesSnapshot` and `ModelRatesService`, giving the service the needed set from `allExecutionProfiles()` and the `usdMetered` predicate;
3. registers the service;
4. passes `modelRates: getModelRates()` into `new RouteRequestPricer({...})`.

No harness id is named, and the harness registration loop is untouched.

### Readers and D4

No reader code changes (D7). C4 owns the charged/estimated split, coordinated with C2 and C3 (accepted R3).

### Where the members differed

- **Model id on the wire.** Taken: m2's body and query, not m1's path, because ids can contain slashes.
- **Rate values.** Taken: m2's decimal strings, not m1's numbers, because strings are lossless.
- **Snapshot shape.** Taken: m2's array of rows, not m1's object keyed by model, so duplicates are detectable.
- **Port structure.** Taken: m2's core service over snapshot and override ports, with m1's names and fakes.
- **Needed-model set.** Taken: m2's injection, so models core never imports agent-execution.
- **Refresh logic.** Taken: m1's split of the pure logic into models core.
- **Resume baseline.** Taken: m1's reuse of the existing resume cases. m2's new resume spec is dropped.
- **Facts wording.** Taken: m2's extension of `facts.spec.ts`.
- **Route tests.** Taken: m1's integration spec, with m2's cases folded in.
- **Page data.** Taken: m1's server fetch in `page.tsx`.
- **Dropped from m2:** the migration lock timeouts, and the separate `prices:refresh` artifact.

### Side effects

**Set override (PUT)**
1. What it writes and who reads it: one upserted `models.model_rate_overrides` row. `ModelRatesService.ratesFor` reads it at the next price call in the api or the worker, and `list()` reads it for the Providers page.
2. Retry: the `model` primary key makes the upsert idempotent, so the same body twice gives one row. It is not a Temporal activity.
3. Crash points: it is a single statement inside one transaction. A crash before commit leaves the old row and the client sees an error. After commit, the next GET shows the new row. No event or cache follows.
4. Deadline: 5 s, enforced in `PrismaModelRateOverrides.set` and nowhere else.
   - The write runs in one interactive `$transaction` with `maxWait: 2000` (waiting for a connection) and `timeout: 5000`.
   - Its first statement is `SET LOCAL lock_timeout = '2s'; SET LOCAL statement_timeout = '3s'`, so Postgres itself cancels an upsert blocked on a lock (SQLSTATE 55P03) or running long (57014).
   - On any of these the transaction is rolled back, nothing is written, the adapter throws, and the route answers 500 through the existing error handler. Prisma refuses to commit a transaction past its `timeout`, so no commit can land after the 500.
   - Late result: if the browser stops waiting before the handler answers (it navigates away, or its fetch is aborted), a commit that lands is applied. The page reconciles it with the GET it makes on its next load, and on a failed Save it shows the error and re-reads the row. Repeating Save is safe because the upsert is idempotent.
   - The integration spec gains a case: a row lock held by another transaction makes PUT answer 500 within the deadline, with the row unchanged.
5. Rollback with two versions running: the code is reverted first and the table is kept. Old binaries ignore it (accepted R4).
6. Cleanup: nothing is left half-done, because a cancelled or timed-out write rolls back. The table holds at most one row per model, and Clear removes it.

**Clear override (DELETE)**
1. What it writes and who reads it: it deletes one row. The readers are as for set.
2. Retry: deleting a missing row is a 200 no-op.
3. Crash points: it is a single statement in one transaction, so a retry clears the row.
4. Deadline: as for set, the same 5 s transaction with the same `lock_timeout` and `statement_timeout`, enforced in `PrismaModelRateOverrides.clear`. A blocked delete is cancelled, rolled back and answered 500. A commit after the client stopped waiting is applied and shown by the next GET.
5. Rollback with two versions running: as for set.
6. Cleanup: not applicable — removal is the cleanup, and a cancelled delete leaves the row as it was.

**prices:refresh (snapshot file)**
1. What it writes and who reads it: it replaces `rates-snapshot.json` in the working tree. The reviewer reads it in the diff, then `FileRatesSnapshot` at each deployed process's load.
2. Retry: a rerun recomputes the whole document and overwrites the same path. It is run by hand only.
3. Crash points: a crash before the rename leaves the target untouched, because the rename is atomic. The operator reruns.
4. Deadline: 15 s per fetch. A late reply is ignored, and the run exits 1 with the file untouched.
5. Rollback with two versions running: reverting the commit restores the previous snapshot. Both versions read `version: 1`.
6. Cleanup:
   - A run removes its own staging file in `finally`.
   - Before writing, every run deletes every `rates-snapshot.json.*.tmp` beside the target that is older than one hour. That includes files abandoned by earlier crashed runs.
   - The bound: no leftover staging file survives a run once it is more than one hour old, and the pattern is git-ignored.

**Migration**
1. What it writes and who reads it: the table `models.model_rate_overrides`, read by `PrismaModelRateOverrides`, and one `_prisma_migrations` row, read by every later `prisma migrate deploy`.
2. Retry: the `_prisma_migrations` row keyed by the migration name makes a successful apply happen once.
3. Crash points: the DDL is one `CREATE TABLE` with its CHECK constraints, which Postgres applies in one transaction, so a failure rolls the table back. But Prisma records the migration as failed in `_prisma_migrations`, and from then on every `prisma migrate deploy` refuses with P3009: the entrypoint exits, the api never listens, and a restart does not recover it (`_docs/deploy.md#A failed migration`).
   - Who notices: the operator running the deploy, because its health check fails and the deploy is refused (the deploy's `rogo: REFUSED` line), with P3009 in `pnpm logs api`.
   - What they check: the failed record (`select migration_name, started_at, logs from _prisma_migrations where finished_at is null and rolled_back_at is null`), the cause in the Postgres log around `started_at`, and whether the DDL committed (`\dt models.model_rate_overrides`).
   - If the table is absent: remove the cause, then `prisma migrate resolve --rolled-back 20261104120000_model_rate_overrides` (through `docker compose run --rm --no-deps --entrypoint "" api …` while the api is down), then `docker compose up -d --wait`, which applies it again.
   - If the table is present with every column and constraint the migration declares: `prisma migrate resolve --applied 20261104120000_model_rate_overrides`, then restart.
   - The alternative is a rollback to the previous release, whose binaries do not know this migration — but the failed record still blocks their `migrate deploy` too, so the record is resolved first in either case.
4. Deadline: 600 s. It runs in `docker-entrypoint.sh` before the api listens, inside the deploy's `docker compose up -d --wait --wait-timeout 600` (`_rogo/deploy.sh:739`). If the api is not healthy within 600 s, the deploy is refused. A `CREATE TABLE` that completes after that is applied and recorded, which is harmless: the next deploy finds the migration applied. On an empty new table, nothing holds a lock it waits on, so no `lock_timeout` is set.
5. Rollback with two versions running: it is additive. Old code ignores the table, and there is no down migration.
6. Cleanup: a failed attempt leaves no table, but it leaves its unfinished `_prisma_migrations` record, which blocks every start until it is resolved.
   - Its disposition: resolved `--rolled-back` (table absent) or `--applied` (table complete), never deleted by hand. Resolved, it stays as history.
   - Who: the operator running the deploy, by the procedure in item 3.
   - Trigger: the refused deploy and P3009 at api start.
   - Bound: one record, for this one migration name. Nothing grows, because no later start can run any migration until it is resolved.

**Final pricing writes (existing path, new values)**
1. What it writes and who reads it: `agent_execution.model_requests.cost_usd` and `cost_source`, and `agent_execution.agent_sessions.api_cost_usd`. They are read by `recordCostsOf` and the run-tree rollups, `costTotalsOf` and `costLine`, `runNumbers` and `cost.unpriced@1`, `runBaselinesOf`, and the web's `fmtCost` and `overviewOf`.
2. Retry: not retryable as the same write.
   - Pricing is an in-memory computation (`withPricedSession` / `pricedPartial` in `base-agent.ts`) that returns new values on the result. It writes nothing itself.
   - A Temporal retry of the step is a new attempt with its own `agent_sessions` row.
   - That is safe: each attempt's cost is that attempt's own record, readers already treat attempts separately, and nothing is repriced (accepted R8).
3. Crash points: this change adds none.
   - Pricing runs inside `priceRun`, before the executor's existing recording of the session and its requests.
   - A crash during pricing writes nothing.
   - A model-rate estimate never makes the recording fail: each estimate is within the `Decimal(14,10)` range, and the aggregate guard (Request pricer, P8) unprices every estimate of a call whose sum would exceed it, so `tracker.endSession` never receives an out-of-range session total built from estimates.
   - A crash during the existing recording behaves exactly as today: the activity fails, and Temporal retries it as a new attempt.
4. Deadline: the existing 20 s `budgetMs`, with the override read bounded inside it. A request not priced by then stays NULL. A late read answer is discarded.
5. Rollback with two versions running: old code reads `cost_source = 'estimated'` as it reads route estimates today. No column or workflow command changes.
6. Cleanup: not applicable — nothing is written beyond the existing recording.

### Observability

1. **Log lines.** Every line goes through `getLogger()`, or through the pricer's injected logger, which comes from `getLogger()`, so each carries the correlation id. No line carries a key, a token, an actor id or a body.
   - `pricing.model_rates.read_failed` (warn) `{ models: <count>, reasonCode, timeoutMs, durationMs }`
   - `pricing.model_rates.out_of_range` (warn) `{ requestIndex, reasonCode }`
   - `models.rates_snapshot.invalid` (warn, once per process) `{ issues: <count>, reasonCode }`
   - `models.rate_override.set` and `models.rate_override.cleared` (info) `{ existed, durationMs }`
2. **Events.** No new event name is added.
   - Start: headless runs start with the workflow's existing `step.entered` line. Hosted runs start with the existing `logSessionEvent` event `session.http.start`.
   - Outcome: the existing `agent.requests.priced`, with `route`, request count, the `charged`/`estimated`/`free`/`unpriced` counts, `costUsd` and `durationMs`. The attempt ends with the existing canonical `activity.completed` line, whose cost and token fields carry the new estimate.
   - Failure: the existing `agent.requests.pricing_failed`, plus the new warn lines.
   - Admin edits: the HTTP request's canonical line, plus `models.rate_override.*`.
   - `pnpm logs corr <id>` reads the story.
3. **Spans.** No new span. Pricing runs under the existing Temporal activity span and the routes under the existing HTTP request span. No attribute is set.
4. **Counting and timing.**
   - Cost and unpriced counts come from the existing app metrics the worker exposes and Prometheus scrapes: `rogo_activity_cost_usd_total` and `rogo_activity_unpriced_total`. The second falls as subscription estimates appear.
   - Per-run counts and pricing latency come from the `agent.requests.priced` fields `estimated`, `unpriced` and `durationMs`.
   - Route rate, errors and latency come from Tempo's RED metrics.
   - No new metric is added, so no cardinality is added.
5. **Audit:** no `@rogo/audit-events` change.
6. **Operator.**
   - Needs to see: whether overrides are being read, and each model's effective rate.
   - No existing panel or alert covers `pricing.model_rates.read_failed`; a Loki query finds it.
   - The Model rates section shows each model's origin and fallback.
   - Rising unpriced counts show in `rogo_activity_unpriced_total` and `cost.unpriced@1`.
   - Nothing here warrants waking anyone, so no panel or alert is added. A failure leaves costs unpriced, never wrong, and never fails a step.
7. **Failure signals:**
   - in production: `pricing.model_rates.read_failed`, `models.rates_snapshot.invalid`, `pricing.model_rates.out_of_range` and HTTP 5xx on the routes;
   - for the page: the smoke spec `apps/web/test/e2e/models/admin/model-rates.spec.ts`.
8. **Affordability.**
   - No new Loki label.
   - Normal pricing adds zero lines.
   - A failed read adds at most one warning per call, plus one per rejected result.
   - An edit adds one line.
   - Span volume does not change.
   - The lines live within Loki's 30-day (prod) and 72-hour (other stacks) retention. Nothing telemetry outlives it, and the overrides are configuration rows, not telemetry.

### Harness impact

**Session modes.** headless and auto_session runs that finalize extracted requests are priced through the same pricer. user_session is unchanged. Only the cost figure changes.

**Architecture constraints** (arch.code-harness):
- A1. A harness stays its five parts. This change adds none and edits none; its code sits in `agents/pricing/` and the composition root.
- A2. The id set stays written once in `harnessIdSchema`, with `HarnessId` inferred from it. There is no second set, and no package imports an app.
- A3. No harness id is compared, switched on or enumerated anywhere this change touches. `neededRateModels` receives a `usdMetered` predicate built from `harnessCapabilities` at the composition root.
- A4. Every spawned harness keeps the shared ACP driver. No session, runner or launch profile is added.
- A5. No harness configuration is written, tracked or mounted. The snapshot is models pricing data.
- A6. No provider route or key is read anywhere new, and no `ROGO_PROVIDER_*` variable is added. The route path keeps `providerKeyEnv`.
- A7. No harness keeps anything new.
- A8. `harness-runtimes/` is not reached. The snapshot's own file walk looks up a models data file, not a runtime.
- A9. No session tool, host, path or token is added. The admin routes are ordinary authenticated api routes.
- A10. `awaitOwnerAnswer` and the session hosts are untouched.
- A11. No tool handler or submit gate is edited, and no hook seam is introduced.
- A12. Registration stays the unconditional loop over `declaredHarnessIds()`.
- A13. Resume and its worktree binding are untouched.
- A14. No assignment, profile or mode moves.

**Checklist** (check.harness-change):
1. **Five parts:** none touched. `harnessIdSchema`, the capability declaration, the catalog entries, `harness-runtimes/` and every adapter under `harnesses/<id>/` stay as they are. The declaration is only read, for `usdMetered`.
2. **Id set:** unchanged. No id is enumerated anywhere new.
3. **Shared versus own folder:** nothing goes into `harnesses/acp/` or into any harness's own folder. Rate resolution sits in models core and `agents/pricing`, which every caller shares.
4. **Launch profile fields:** none needed. No `LaunchProfile` is added or edited.
5. **Configuration:** no environment variable or credential is added. No harness settings file is tracked, mounted or copied into an image. Each harness's per-run document is still built in its own launch profile's `files(run)`, under `run.tmpDir`, exactly as today; this change neither moves it nor adds to it.
6. **State:** this change makes no harness keep anything new. What each harness keeps today stays as it is, and each piece is there for resume:
   - dsh keeps its session store under `$DATA_DIR/harness/dsh/sessions`, which its `resume` reloads.
   - codex keeps its rollout files under `$DATA_DIR/harness/codex`, from which it reads a resumed session's history and usage.
   - grok keeps `GROK_HOME` under `$DATA_DIR/harness/grok`, from which it reads a resumed session's usage and directory.
   - Claude Code keeps its config dir under `$DATA_DIR/harness/claude_code`, where its SDK resumes a session.

   Everything else a harness writes stays in the container. The pricer writes only to Postgres. No mount, volume or host path is added.
7. **Box, compose, deploy:** nothing. The migration runs through the existing entrypoint. `_rogo/deploy.sh`, the compose files and the Dockerfiles are untouched.
8. **Modes:** no declaration changes. The declared modes stay:
   - `claude_code`: headless, auto_session and user_session;
   - `dsh`: headless, auto_session and user_session;
   - `codex`: headless and auto_session;
   - `grok`: headless and auto_session;
   - `none`: none.

   This change exercises final pricing in headless runs and in auto_session runs that extract requests. For user_session, the developer is told what they are told today: open their editor over VS Code Remote-SSH on the ticket's worktree, run the harness the profile names, and deliver with the `/rogo-verdict` skill.
9. **Cost:**
   - A covered subscription request reports an estimated USD figure.
   - Codex and Grok runs extract no requests today, so their `agent_sessions.api_cost_usd` stays NULL (not priced, which is not the same as zero) until C2 and C3, and `rogo_activity_unpriced_total` keeps counting them.
   - Claude Code keeps its SDK figure.
10. **Failed runs:**
    - Headless: a failure still logs one `harness.run.error` (`AcpHeadlessRunner.ts`, `ClaudeAgentSdkRunner.ts`) with `harness`, `provider`, `model`, `errorClass` and `reason`. The one Grafana rule on it, `docker/grafana/provisioning/alerting/harness.yaml`, matches only `rate_limited` / `exhausted` / 429.
    - Hosted (auto_session, user_session): no `harness.run.error` is emitted. `AcpSession.ts` logs `acp.session.boot_failed` (line 337) or `acp.session.prompt_failed` (line 441) at error. Both spread `logFields()` (line 695), so each carries `err`, `harness`, `model` and `sessionId` (null before the ACP session exists), plus `correlationId` and `ticketId` when the session has them. Neither carries `provider`, `errorClass` or `reason`.
    - No Grafana rule matches either hosted line.
    - This change's own failures land on none of these. They are the warn lines `pricing.model_rates.read_failed` and `pricing.model_rates.out_of_range`, emitted at final pricing in both modes. They are not run failures, and no alert matches them.
11. **Tests:**
    - The cases that land are in `route-request-pricer.spec.ts` (one per step of the order, the aggregate guard, plus the R3 and R4 acceptance criteria) and `base-agent-request-pricing.spec.ts` (estimated persistence).
    - No `AcpSession` spec case lands, because this change adds no shared session behaviour for the fake ACP agent to exercise.
    - `pnpm harness:smoke -- --harness <id>` should show no change and does not prove rate precedence.
    - Precedence on a real subscription run is visible only on the rig (`cr:test`), once C2 or C3 extract requests.
12. **Gates:**
    - The change sits under `agent-execution/infrastructure/agents/`, so `pnpm check:all` is necessary and `pnpm cr:test` is the release gate on develop, never a plan item.
    - The headless path changes only in its pricing values.
    - Rig seeds that assert subscription-run costs go stale once estimates appear, and are rebuilt at release.

### Functional area placement

**Primary**
- `providers`: the area this change is about. It holds the snapshot and its adapter, the domain and refresh logic, the three ports, the service, the Prisma store, the routes, the page section and its callers `page.tsx` and `ProvidersView.tsx`, the client and the converter.

**Touched — the shared type**
- `models`: holds the shared wire schema `packages/api-schemas/src/models/model-rates.ts`, because the models schemas folder maps there.
- `domain-kernel`: holds the barrel `packages/api-schemas/src/index.ts`, which publishes it.

**Touched — the callers**
- `harnesses`: `RouteRequestPricer.ts`, whose folder maps there; it gains the subscription step.
- `shared`: `wiring.ts`, the composition root that injects the port, and the root `package.json`, which gains `prices:refresh`.

**Touched — the tests**
- `cross-domain-specs`: `cost-baseline.spec.ts`, which pins readers across change-requests, run-insights and pricing.
- `api-test-kit`: the fixture `mixed-cost-cr.ts` and the fakes `FakeModelRateOverrides.ts` and `FakeModelRates.ts`, because the api's fixtures and port fakes live there.
- `cr-page`: `facts.spec.ts`, which pins the change request page's cost wording.
- `agents`: `base-agent-request-pricing.spec.ts`, which pins the finalizer.
- `models`: the models unit and e2e specs and the web e2e spec, which sit in models test folders.
- `suites`: `model-rates.int.spec.ts`, which sits in the integration suite beside `providers.int.spec.ts`.

**Touched — other**
- `database`: the schema.
- `migrations`: the migration.
- `api-scripts`: `prices-refresh.ts`.
- `acp`: listed with an unused reason. Its existing resume cases are pinned, and no file there is edited.

No new or amended functional area, no unmapped file, and no floor set or lowered.

### Rollout and rollback

The migration is additive. Overrides take effect once both the api and the worker run the new code. A rollback keeps the rows. Nothing is repriced.

A failed migration is not recovered by a restart: Prisma records it as failed and every start stops on P3009. The operator resolves it by the runbook in `_docs/deploy.md` (A failed migration), as Side effects → Migration spells out: check whether `models.model_rate_overrides` exists, resolve the record `--rolled-back` or `--applied` accordingly, then restart. A rollback to the previous release needs the same resolution first, because the failed record blocks every binary's `migrate deploy`.

## Files

### `api-test-kit`

- `apps/api/test/fixtures/cost-baseline/mixed-cost-cr.ts` (new) — P1 Cost baseline fixture and pinned specs
  - Adds the mixed cost fixture change request that every baseline spec reads.
  - Holds an api_key route-priced session, a Claude Code SDK-priced session, an unpriced Codex session, a resumed drive and a failed attempt.
  - Separately exports a subscription request on gpt-6.1-sol (32 699 in, 7 808 cached, 175 out) for the R4 move.
  - satisfies: R1, D1, D7
- `apps/api/src/shared/core/ports/__fakes__/FakeModelRateOverrides.ts` (new) — P4 Rate override store, P5 Model-rates port
  - Adds an in-memory override store that can be made to fail or hang.
- `apps/api/src/shared/core/ports/__fakes__/FakeModelRates.ts` (new) — P5 Model-rates port, P8 Request pricer subscription step
  - Adds a scripted IModelRates that counts its calls.

### `cross-domain-specs`

- `apps/api/test/unit/cost-baseline.spec.ts` (new) — P1 Cost baseline fixture and pinned specs
  - Pins today's literal cost outputs on the fixture, with the pricing code unchanged.
  - Covers the rollups, totals and their wording, run-numbers rows, cost.unpriced@1, runBaselinesOf and the whole-run fallback.
  - Its header records the pinned commit and names the existing resume cases.
  - The separate subscription case moves only under the R4 step, with a 'moved by' line.
  - satisfies: R1, D1, D7

### `cr-page`

- `apps/web/src/change-requests/components/cr-detail/overview/facts.spec.ts` (existing) — P1 Cost baseline fixture and pinned specs
  - Adds cases pinning the fmtCost and overviewOf wording for unknown, lower-bound and live costs.
  - facts.ts is not edited.
  - satisfies: R1, D7
  - `apps/web/src/change-requests/components/cr-detail/overview/facts.ts:622` `fmtCost` — Formats a cost rollup into the wording the spec pins.
  - `apps/web/src/change-requests/components/cr-detail/overview/facts.ts:514` `overviewOf` — Builds the overview facts, including cost.

### `agents`

- `apps/api/test/unit/agent-execution/base-agent-request-pricing.spec.ts` (existing) — P1 Cost baseline fixture and pinned specs, P8 Request pricer subscription step
  - Pins final filing on the fixture: the request sum, the fallback, and runs with no requests.
  - Adds a subscription case whose estimated costs are persisted.
  - satisfies: R1, R4
  - `apps/api/src/agent-execution/infrastructure/agents/pricing/price-run.ts:34` `priceRun` — Prices a drive's requests and derives the session total.

### `providers`

- `apps/api/src/models/infrastructure/providers/rates-snapshot.json` (new) — P2 Rate snapshot
  - Adds the reviewed version-1 snapshot: usd_per_token rows for gpt-6.1-sol, gpt-6-luna and grok-4.6.
  - Each row carries decimal-string rates, source, sourceModel and asOf, all filled by prices:refresh.
  - satisfies: R2, D2
- `apps/api/src/models/core/domain/model-rates.ts` (new) — P2 Rate snapshot, P4 Rate override store, P5 Model-rates port
  - Adds the pure rate domain: validation, parseRatesSnapshot and conversion to TokenRates.
  - Adds neededRateModels, whose inputs are injected so it names no harness id.
  - Adds effectiveRates: override over snapshot over none.
  - satisfies: R2, R3, D2
- `apps/api/src/models/core/ports/RatesSnapshot.port.ts` (new) — P2 Rate snapshot, P5 Model-rates port
  - Adds the read-only RatesSnapshot port.
- `apps/api/src/models/infrastructure/providers/FileRatesSnapshot.ts` (new) — P2 Rate snapshot
  - Implements RatesSnapshot over the JSON, found by walking up from the module and read once per process.
  - On an invalid file it logs models.rates_snapshot.invalid once and answers no rows.
  - satisfies: R2
- `apps/api/src/models/core/domain/rates-refresh.ts` (new) — P3 prices:refresh script
  - Adds refreshRatesSnapshot(deps), with every dependency injected.
  - Prefers first-party LiteLLM rows, falls back to OpenRouter, and prints the diffs and disagreements.
  - On any failure it exits 1, writes nothing and names every missing model.
  - Removes stale staging files older than one hour before it writes.
  - satisfies: R2, D3
- `apps/api/src/models/core/ports/ModelRateOverrides.port.ts` (new) — P4 Rate override store, P5 Model-rates port
  - Adds IModelRateOverrides: read, all, set (an upsert) and clear (an idempotent delete).
  - satisfies: R3, D4
- `apps/api/src/models/infrastructure/data/prisma/PrismaModelRateOverrides.ts` (new) — P4 Rate override store
  - Implements the override port with one bounded read per call and no cache.
  - Throws on any row it cannot decode.
  - satisfies: R3, D4
- `apps/api/src/models/core/ports/ModelRates.port.ts` (new) — P5 Model-rates port, P6 Model rates admin routes and wire schema
  - Adds IModelRates.ratesFor, which answers ok with a frozen map, or a failure.
  - Adds list, set and clear.
  - satisfies: R3, R4, D5
- `apps/api/src/models/core/model-rates/model-rates.ts` (new) — P5 Model-rates port, P6 Model rates admin routes and wire schema
  - Adds ModelRatesService, which composes the snapshot and override ports.
  - Reads overrides once per call, within a time bound, with no cache across calls.
  - A failed or late read is a failure, never absence.
  - satisfies: R3, R4, D5
- `apps/api/src/models/features/providers/providers.routes.ts` (existing) — P6 Model rates admin routes and wire schema
  - Adds GET, PUT and DELETE /model-rates on providersRouter, declared ahead of /:id.
  - Validates every request before any write.
  - Takes the editor from by(req), which is actorId(actorOf(req)).
  - Logs models.rate_override.set and models.rate_override.cleared.
  - satisfies: R3, D4
  - `apps/api/src/models/features/providers/providers.routes.ts:107` `providersRouter` — The router that gains the routes.
  - `apps/api/src/models/features/providers/providers.routes.ts:166` `actorOf` — by(req) returns actorId(actorOf(req)).
  - `apps/api/src/models/features/providers/providers.routes.ts:447` — The PATCH '/:id' route that the literal routes are declared ahead of.
- `apps/web/src/models/lib/modelRatesClient.ts` (new) — P7 Providers page Model rates section
  - Adds set and clear calls whose replies are parsed by the shared schemas.
  - satisfies: R3, D8
- `apps/web/src/models/lib/modelRatesClient.spec.ts` (new) — P7 Providers page Model rates section
  - Checks the request shape, encoding, parsing and errors.
  - satisfies: D8
- `apps/web/src/models/lib/ratePerMillion.ts` (new) — P7 Providers page Model rates section
  - Adds the exact six-place decimal-string shift; a blank field gives null.
  - satisfies: D8
- `apps/web/src/models/lib/ratePerMillion.spec.ts` (new) — P7 Providers page Model rates section
  - Checks exact round trips, blank versus 0, and refusal of values with too much precision.
  - satisfies: D8
- `apps/web/app/(authed)/(admin)/(models)/providers/ModelRatesSection.tsx` (new) — P7 Providers page Model rates section
  - Adds the Model rates section: effective rates and origin, snapshot provenance, override metadata and the API-equivalent label.
  - Rates are entered per 1M tokens; Save and Clear state the fallback.
  - Uses the shared primitives and tokens.
  - satisfies: R3, D8
- `apps/web/app/(authed)/(admin)/(models)/providers/ModelRatesSection.spec.tsx` (new) — P7 Providers page Model rates section
  - Checks a model with no provider entry, per-1M entry, a blank cache-read, the clear fallback and a failed save.
  - satisfies: D8
- `apps/web/app/(authed)/(admin)/(models)/providers/ProvidersView.tsx` (existing) — P7 Providers page Model rates section
  - Takes modelRates and renders ModelRatesSection.
  - satisfies: D8
  - `apps/web/app/(authed)/(admin)/(models)/providers/ProvidersView.tsx:39` `ProvidersViewProps` — The props that gain modelRates.
  - `apps/web/app/(authed)/(admin)/(models)/providers/ProvidersView.tsx:343` `ProvidersView` — The view that gains the section.
- `apps/web/app/(authed)/(admin)/(models)/providers/ProvidersView.spec.tsx` (existing) — P7 Providers page Model rates section
  - Passes modelRates and asserts the section heading, including with no providers.
  - satisfies: D8
  - `apps/web/app/(authed)/(admin)/(models)/providers/ProvidersView.tsx:39` `ProvidersViewProps` — The props the spec renders with.
- `apps/web/app/(authed)/(admin)/(models)/providers/page.tsx` (existing) — P7 Providers page Model rates section
  - Also fetches /api/providers/model-rates.
  - satisfies: D8
  - `apps/web/app/(authed)/(admin)/(models)/providers/page.tsx:14` `serverFetch` — The page's existing server-side fetches.

### `models`

- `apps/api/test/unit/models/rates-snapshot.spec.ts` (new) — P2 Rate snapshot
  - Is the gate spec: the committed snapshot parses, every row is valid, and every needed model is covered.
  - Checks the exclusion of metered harnesses, rejection of the whole document on one bad row, and exact matching.
  - satisfies: R2, D2
- `apps/api/test/unit/models/rates-refresh.spec.ts` (new) — P3 prices:refresh script
  - Covers source selection, the OpenRouter fallback and disagreement printing.
  - Covers R2-AC2, every failure mode leaving the file's bytes intact, and cleanup of stale staging files.
  - satisfies: R2, D3
- `apps/api/test/e2e/models/model-rate-overrides.contract.e2e.spec.ts` (new) — P4 Rate override store, P5 Model-rates port
  - Runs the port contract against Postgres: round trips, the CHECK constraint, upsert, a repeated clear, and next-call freshness.
  - satisfies: D4, D5
- `apps/api/test/unit/models/model-rates.spec.ts` (new) — P5 Model-rates port
  - Covers precedence, the fallback after a clear, one read per call, the frozen map, next-call freshness, and failed or late reads.
  - satisfies: R3, D5
- `packages/api-schemas/src/models/model-rates.ts` (new) — P6 Model rates admin routes and wire schema
  - Adds the schemas for the model id, rate, body, query and row, with unit usd_per_token.
  - satisfies: R3, D4
- `apps/api/test/unit/models/model-rates-wire.spec.ts` (new) — P6 Model rates admin routes and wire schema
  - Checks the wire bounds: bad rates, unknown fields and a caller-supplied editor are refused.
  - Zero and a null cache-read are accepted.
  - satisfies: D4
- `apps/web/test/e2e/models/admin/model-rates.spec.ts` (new) — P7 Providers page Model rates section, P6 Model rates admin routes and wire schema
  - Adds a non-flow smoke spec: set a gpt-6-luna override, reload, then clear it back to the snapshot.
  - Restores any prior override in finally.
  - satisfies: R3, D8

### `api-scripts`

- `apps/api/scripts/prices-refresh.ts` (new) — P3 prices:refresh script
  - Adds the I/O wrapper: bounded fetches and an atomic write of the snapshot.
  - Derives the needed set from the catalog and the usdMetered predicate.
  - satisfies: R2, D3

### `shared`

- `package.json` (existing) — P3 prices:refresh script
  - Adds the root script prices:refresh; no gate or lifecycle hook calls it.
  - satisfies: D3
  - `package.json:44` — The root scripts block, where check is defined; prices:refresh joins it but stays out of check.
- `apps/api/src/infrastructure/wiring.ts` (existing) — P9 Composition root wiring
  - Registers the override store, the snapshot and the service, and injects modelRates into RouteRequestPricer in both the api and the worker.
  - Builds the needed set from allExecutionProfiles() and a usdMetered predicate, naming no harness id.
  - satisfies: D5
  - `apps/api/src/infrastructure/wiring.ts:1810` `RouteRequestPricer` — Constructs the pricer.
  - `apps/api/src/infrastructure/wiring.ts:1327` `registerModelUses` — Where the models ports are registered.
  - `apps/api/src/agent-execution/core/domain/profile-catalog.ts:874` `allExecutionProfiles` — The catalog the needed set comes from.
  - `apps/api/src/agent-execution/core/domain/execution-profile.ts:190` `usdMetered` — The capability the predicate reads.

### `database`

- `apps/api/prisma/schema.prisma` (existing) — P4 Rate override store
  - Adds the ModelRateOverride model, mapped to models.model_rate_overrides.
  - It has no relation to Provider or Subscription, and no other model changes.
  - satisfies: R3, D4
  - `apps/api/prisma/schema.prisma:306` `ModelUse` — The existing global models-schema row the new model sits beside.
  - `apps/api/prisma/schema.prisma:1348` `ModelRequest` — The request row whose cost columns hold the new estimates, unchanged in shape.
  - `apps/api/prisma/schema.prisma` `ModelRateOverride` (proposed) — The new Prisma model.

### `migrations`

- `apps/api/prisma/migrations/20261104120000_model_rate_overrides/migration.sql` (new) — P4 Rate override store
  - Creates models.model_rate_overrides, schema-qualified, with CHECK constraints keeping each rate between 0 and 1000.
  - It is additive and transactional, and has no down migration.
  - satisfies: D4

### `domain-kernel`

- `packages/api-schemas/src/index.ts` (existing) — P6 Model rates admin routes and wire schema
  - Re-exports ./models/model-rates.js.
  - `packages/api-schemas/src/index.ts:68` — The block of models re-exports this line joins.

### `suites`

- `apps/api/test/integration/model-rates.int.spec.ts` (new) — P6 Model rates admin routes and wire schema
  - Drives the routes: a list with no provider row, set, a double clear, a 400 that writes nothing, slash-containing ids, a 500 on store failure, and attribution.
  - satisfies: R3, D4, D8

### `harnesses`

- `apps/api/src/agent-execution/infrastructure/agents/pricing/RouteRequestPricer.ts` (existing) — P8 Request pricer subscription step
  - Adds the estimated subscription step between FREE and the route lookup.
  - Reads model rates once per subscription call, within a bounded time.
  - A failed read logs a warning and falls through to the route path.
  - An out-of-range result logs a warning and stays unpriced.
  - api_key and none never ask the port.
  - satisfies: R4, D5, D6
  - `apps/api/src/agent-execution/infrastructure/agents/pricing/RouteRequestPricer.ts:69` `RouteRequestPricerOptions` — The options that gain modelRates.
  - `apps/api/src/agent-execution/infrastructure/agents/pricing/RouteRequestPricer.ts:245` `priceOne` — Per-request pricing, which gains the step.
  - `apps/api/src/agent-execution/infrastructure/agents/pricing/RouteRequestPricer.ts:105` `FREE` — The none result, which stays first.
  - `apps/api/src/agent-execution/infrastructure/agents/pricing/RouteRequestPricer.ts:52` `budgetMs` — The per-call deadline.
  - `apps/api/src/models/core/domain/request-cost.ts:38` `priceAtRates` — The token arithmetic.
- `apps/api/test/unit/agent-execution/route-request-pricer.spec.ts` (existing) — P8 Request pricer subscription step
  - Adds a case for each step of the order, plus the R3 and R4 acceptance criteria.
  - Covers answered-model preference, invalid usage, one read per call, a failed read, an out-of-range result, and api_key skipping the port.
  - satisfies: R3, R4, D2, D5, D6
  - `apps/api/src/agent-execution/infrastructure/agents/pricing/RouteRequestPricer.ts:187` `RouteRequestPricer` — The class under test.

## Other artifacts

- **migration 20261104120000_model_rate_overrides** — P4 Rate override store; area: `migrations`
  - Creates models.model_rate_overrides at container start and changes nothing else.
  - Old binaries ignore the table, and a rollback keeps its rows.

## Interface changes

- **GET /api/providers/model-rates** — Takes no body or query. Returns 200 {data, unit, snapshotValid} whatever provider rows exist. Errors: 401, the default deny for systems, 500.
  - `apps/api/src/models/features/providers/providers.routes.ts:107` `providersRouter` — The router that hosts the route.
- **PUT /api/providers/model-rates** — Strict body {model, prompt, completion, cacheRead|null}, applied as a complete upsert. Returns 200 {data}. Errors: 400 with nothing written, 401, 500. The editor comes from actorOf(req).
  - `apps/api/src/models/features/providers/providers.routes.ts:166` `actorOf` — The editor comes from the verified actor.
- **DELETE /api/providers/model-rates?model=<id>** — Strict query. An idempotent clear that returns 200 {data}. Errors: 400, 401, 500; never 404.
  - `apps/api/src/models/features/providers/providers.routes.ts:107` `providersRouter` — The router that hosts the route.
- **IModelRates port and RouteRequestPricerOptions.modelRates** — A new core port whose ratesFor answers a frozen map or a failure. The pricer options gain an optional modelRates.
  - `apps/api/src/agent-execution/infrastructure/agents/pricing/RouteRequestPricer.ts:69` `RouteRequestPricerOptions` — The options that gain the field.

## Data model changes

- **models.model_rate_overrides** — New table: model as primary key, rate decimals with CHECK constraints, updated_by and updated_at. The service reads it; only PUT and DELETE write it.
  - `apps/api/prisma/schema.prisma:306` `ModelUse` — The existing global models-schema pattern.
  - `apps/api/prisma/schema.prisma` `ModelRateOverride` (proposed) — The new model.
- **rates-snapshot.json** — New versioned file of decimal-string rows. Each process reads it once; only prices:refresh writes it.
  - `apps/api/src/models/core/domain/request-cost.ts:19` `TokenRates` — The shape each row becomes.
- **model_requests and agent_sessions cost values** — No column change. Subscription estimates are stored with cost_source 'estimated', and unknown costs stay null.
  - `apps/api/prisma/schema.prisma:1241` `apiCostUsd` — The column whose range bounds the guard.

## Analyses

### Threat model (STRIDE)

Not demanded.

### Failure matrix

| Dependency | Mode | Behaviour | Resolution |
| --- | --- | --- | --- |
| Override store read during pricing | timeout | The read is bounded by the call's deadline. On expiry it fails and a late answer is discarded. The requests take the route path, and one warning is logged. (cites `apps/api/src/agent-execution/infrastructure/agents/pricing/RouteRequestPricer.ts:50` `requestTimeoutMs`) | accepted risk — R7 |
| Override store read during pricing | error | A thrown read answers {ok:false}. A warning is logged, and no request in that call is priced by model rates. | derived requirement — D5 |
| Override store read during pricing | partial_failure | A row that cannot be decoded fails the whole read; no partial map is used. | mitigation — The adapter throws on such a row, and the service fails the whole batch. CHECK constraints keep stored rows in range. |
| Rate snapshot file | timeout | A local file read once per process, with no network involved. | mitigation — Read once from the image. Pricing never fetches rates over the network. |
| Rate snapshot file | error | A missing or invalid file answers no rows and logs one warning. Requests stay unpriced. | mitigation — The gate spec parses the committed file in pnpm check. |
| Rate snapshot file | partial_failure | One bad row rejects the whole document. | derived requirement — D2 |
| LiteLLM catalogue (prices:refresh) | timeout | After 15 s the run exits 1 and the file is untouched. | derived requirement — D3 |
| LiteLLM catalogue (prices:refresh) | error | A bad reply exits 1 and leaves the file untouched. | derived requirement — D3 |
| LiteLLM catalogue (prices:refresh) | partial_failure | A missing model falls back to OpenRouter. If neither source prices it, the run names it and exits non-zero. | accepted risk — R5 |
| OpenRouter model list (prices:refresh) | timeout | After 15 s the run exits 1 and the file is untouched. | derived requirement — D3 |
| OpenRouter model list (prices:refresh) | error | A bad reply exits 1 and leaves the file untouched. | derived requirement — D3 |
| OpenRouter model list (prices:refresh) | partial_failure | A missing fallback model is named and nothing is written; an override covers it in the meantime. | accepted risk — R5 |
| Override store write (PUT/DELETE) | timeout | The HTTP request times out. A late commit is still applied, and the UI re-reads. | mitigation — Each write is a single statement keyed on the model, and the UI reconciles with a GET. |
| Override store write (PUT/DELETE) | error | The route answers 500 and nothing is written. | derived requirement — D4 |
| Override store write (PUT/DELETE) | partial_failure | During a mixed rollout, an old binary ignores the override. | accepted risk — R4 |

### Capacity math

Not demanded.

## Verification

| Requirement | Method | AC shape | Strategy | Specs |
| --- | --- | --- | --- | --- |
| R1 | test | invariant | The baseline specs pass on the pinned commit, with the pricing code unchanged. | `apps/api/test/unit/cost-baseline.spec.ts`, `apps/web/src/change-requests/components/cr-detail/overview/facts.spec.ts`, `apps/api/test/unit/agent-execution/base-agent-request-pricing.spec.ts` |
| R2 | test | example | The gate spec validates the rows and their coverage, and the refresh spec covers R2-AC2. | `apps/api/test/unit/models/rates-snapshot.spec.ts`, `apps/api/test/unit/models/rates-refresh.spec.ts` |
| R3 | test | lifecycle | An override applies and a clear restores the snapshot. The routes, store, page and smoke spec cover a model that has no provider row. | `apps/api/test/unit/agent-execution/route-request-pricer.spec.ts`, `apps/api/test/unit/models/model-rates.spec.ts`, `apps/api/test/integration/model-rates.int.spec.ts`, `apps/api/test/e2e/models/model-rate-overrides.contract.e2e.spec.ts`, `apps/web/app/(authed)/(admin)/(models)/providers/ModelRatesSection.spec.tsx`, `apps/web/test/e2e/models/admin/model-rates.spec.ts` |
| R4 | test | example | R4-AC1 gives 0.0523128 estimated, AC2 gives null and AC3 gives 0, and the result is persisted. | `apps/api/test/unit/agent-execution/route-request-pricer.spec.ts`, `apps/api/test/unit/agent-execution/base-agent-request-pricing.spec.ts` |
| D1 | inspection | protocol | The spec header records the pinned commit, and review checks for 'moved by' lines. | `apps/api/test/unit/cost-baseline.spec.ts` |
| D2 | test | invariant | The needed set comes from usdMetered, each needed model has a row, and lookup is exact. | `apps/api/test/unit/models/rates-snapshot.spec.ts`, `apps/api/test/unit/agent-execution/route-request-pricer.spec.ts` |
| D3 | test | protocol | Every failure exits 1 with the file's bytes intact, and review confirms no gate calls the script. | `apps/api/test/unit/models/rates-refresh.spec.ts` |
| D4 | test | invariant | The specs cover the rate bounds, idempotence, a 400 that writes nothing, and attribution. | `apps/api/test/e2e/models/model-rate-overrides.contract.e2e.spec.ts`, `apps/api/test/unit/models/model-rates-wire.spec.ts`, `apps/api/test/integration/model-rates.int.spec.ts` |
| D5 | test | protocol | One read per call with a frozen result, a failed read, and freshness on the next call. | `apps/api/test/unit/models/model-rates.spec.ts`, `apps/api/test/unit/agent-execution/route-request-pricer.spec.ts`, `apps/api/test/e2e/models/model-rate-overrides.contract.e2e.spec.ts` |
| D6 | test | example | One case per step of the order. | `apps/api/test/unit/agent-execution/route-request-pricer.spec.ts` |
| D7 | test | invariant | The original fixture's outputs stay exactly as pinned, and no reader changes. | `apps/api/test/unit/cost-baseline.spec.ts`, `apps/web/src/change-requests/components/cr-detail/overview/facts.spec.ts` |
| D8 | test | lifecycle | Edits a model with no provider entry, converts exactly and shows the fallback; the smoke spec guards it. | `apps/web/app/(authed)/(admin)/(models)/providers/ModelRatesSection.spec.tsx`, `apps/web/src/models/lib/ratePerMillion.spec.ts`, `apps/web/src/models/lib/modelRatesClient.spec.ts`, `apps/web/app/(authed)/(admin)/(models)/providers/ProvidersView.spec.tsx`, `apps/web/test/e2e/models/admin/model-rates.spec.ts` |

## Diagrams

None.

## Open questions

None — the detail settled everything it raised.

## Functional areas

- `providers` — existing, primary: The snapshot, domain, refresh, ports, service, store, routes, page section and its callers land here.
- `harnesses` — existing, touched: The caller RouteRequestPricer gains the subscription step; no harness part changes.
- `database` — existing, touched: schema.prisma gains ModelRateOverride.
- `migrations` — existing, touched: One additive migration.
- `shared` — existing, touched: The caller wiring.ts injects the port; the root package.json gains the script.
- `models` — existing, touched: The shared wire type and the models tests live here.
- `domain-kernel` — existing, touched: The barrel publishes the shared wire type.
- `api-scripts` — existing, touched: prices-refresh.ts is new.
- `cross-domain-specs` — existing, touched: Test: cost-baseline.spec.ts pins readers across domains.
- `api-test-kit` — existing, touched: Test: the fixture and port fakes.
- `cr-page` — existing, touched: Test: facts.spec.ts pins the cost wording.
- `agents` — existing, touched: Test: base-agent-request-pricing.spec.ts pins final filing.
- `suites` — existing, touched: Test: the integration spec sits beside providers.int.spec.ts.
- `acp` — existing, touched: Its existing resume cases are pinned.
  - no file lands in it: Only the existing resume cases are named; no file is edited.
