## Your previous work (fix on top of it)

This run revises your previous delivery — record `cr14-detailed-design-c1`, the checkpoint the last review round judged — which that round sent back on the entries under "Failed list". It is your work: fix every failed entry on top of it. Do not redesign — what the failed list does not name stands as it is.

Its documents are on this branch, as you delivered them:
- `_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md`

Failed entry ids, in the list's order: `reviewer:detailed_design:check.harness-change#10`, `reviewer:detailed_design:check.side-effects#3`, `reviewer:detailed_design:check.side-effects#4`, `reviewer:detailed_design:check.side-effects#6`.

Submit the revise as `mcp__rogo_detailed_design__submit_detailed_design` with:
- `base`: `{"recordId":"cr14-detailed-design-c1","digest":"615dd9c742b2b00d"}` — exactly this; a stale base is refused.
- `edits`: each part you change, by its name below — `replace` (its whole new value), `insert` (a new part, `after` an existing one), `delete`, or `order` (a list’s parts in their new order). A value has the shape that part has in the full payload schema.
- `fixes`: one row for EVERY part you change, in bounds or not — `{ part, entries: [<failed entry ids>], reason }`: the failed entries that change fixes and why. A change with no row naming a failed entry is refused.
- your answers: only the rows you change; every other answer carries over from your previous work.
Every submit in this run carries every edit you make: each one is merged onto this same base, never onto your last submit.

Parts the failed entries name (in bounds): `narrative overview`, `narrative baseline-p1`, `narrative rate-snapshot-p2`, `narrative refresh-p3`, `narrative override-store-p4`, `narrative model-rates-port-p5`, `narrative routes-and-wire-contract-p6`, `narrative providers-page-p7`, `narrative request-pricer-p8`, `narrative wiring-p9`, `narrative readers-and-d4`, `narrative where-the-members-differed`, `narrative side-effects`, `narrative observability`, `narrative harness-impact`, `narrative functional-area-placement`, `narrative rollout-and-rollback`. A part outside them changes only when a fix needs it, and its `fixes` row says why — it is then marked changed and shown to your reviewer, who reviews it, and the obligations citing it are owed again.

Parts of your previous work: `summary`, `diagrams`, `functionalAreas`, `droppedFunctionalAreas`, `interfaceChanges`, `dataModelChanges`, `verification`, `openQuestions`, `depth`, `analyses`, `narrative overview`, `narrative baseline-p1`, `narrative rate-snapshot-p2`, `narrative refresh-p3`, `narrative override-store-p4`, `narrative model-rates-port-p5`, `narrative routes-and-wire-contract-p6`, `narrative providers-page-p7`, `narrative request-pricer-p8`, `narrative wiring-p9`, `narrative readers-and-d4`, `narrative where-the-members-differed`, `narrative side-effects`, `narrative observability`, `narrative harness-impact`, `narrative functional-area-placement`, `narrative rollout-and-rollback`, `file apps/api/test/fixtures/cost-baseline/mixed-cost-cr.ts`, `file apps/api/test/unit/cost-baseline.spec.ts`, `file apps/web/src/change-requests/components/cr-detail/overview/facts.spec.ts`, `file apps/api/test/unit/agent-execution/base-agent-request-pricing.spec.ts`, `file apps/api/src/models/infrastructure/providers/rates-snapshot.json`, `file apps/api/src/models/core/domain/model-rates.ts`, `file apps/api/src/models/core/ports/RatesSnapshot.port.ts`, `file apps/api/src/models/infrastructure/providers/FileRatesSnapshot.ts`, `file apps/api/test/unit/models/rates-snapshot.spec.ts`, `file apps/api/src/models/core/domain/rates-refresh.ts`, `file apps/api/test/unit/models/rates-refresh.spec.ts`, `file apps/api/scripts/prices-refresh.ts`, `file package.json`, `file apps/api/prisma/schema.prisma`, `file apps/api/prisma/migrations/20261104120000_model_rate_overrides/migration.sql`, `file apps/api/src/models/core/ports/ModelRateOverrides.port.ts`, `file apps/api/src/models/infrastructure/data/prisma/PrismaModelRateOverrides.ts`, `file apps/api/test/e2e/models/model-rate-overrides.contract.e2e.spec.ts`, `file apps/api/src/shared/core/ports/__fakes__/FakeModelRateOverrides.ts`, `file apps/api/src/models/core/ports/ModelRates.port.ts`, `file apps/api/src/models/core/model-rates/model-rates.ts`, `file apps/api/test/unit/models/model-rates.spec.ts`, `file apps/api/src/shared/core/ports/__fakes__/FakeModelRates.ts`, `file packages/api-schemas/src/models/model-rates.ts`, `file packages/api-schemas/src/index.ts`, `file apps/api/test/unit/models/model-rates-wire.spec.ts`, `file apps/api/src/models/features/providers/providers.routes.ts`, `file apps/api/test/integration/model-rates.int.spec.ts`, `file apps/web/src/models/lib/modelRatesClient.ts`, `file apps/web/src/models/lib/modelRatesClient.spec.ts`, `file apps/web/src/models/lib/ratePerMillion.ts`, `file apps/web/src/models/lib/ratePerMillion.spec.ts`, `file apps/web/app/(authed)/(admin)/(models)/providers/ModelRatesSection.tsx`, `file apps/web/app/(authed)/(admin)/(models)/providers/ModelRatesSection.spec.tsx`, `file apps/web/app/(authed)/(admin)/(models)/providers/ProvidersView.tsx`, `file apps/web/app/(authed)/(admin)/(models)/providers/ProvidersView.spec.tsx`, `file apps/web/app/(authed)/(admin)/(models)/providers/page.tsx`, `file apps/web/test/e2e/models/admin/model-rates.spec.ts`, `file apps/api/src/agent-execution/infrastructure/agents/pricing/RouteRequestPricer.ts`, `file apps/api/test/unit/agent-execution/route-request-pricer.spec.ts`, `file apps/api/src/infrastructure/wiring.ts`, `artifact migration:20261104120000_model_rate_overrides`.

### The parts in bounds, as they are now

`narrative overview`:

````markdown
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

````

`narrative baseline-p1`:

````markdown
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

````

`narrative rate-snapshot-p2`:

````markdown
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

````

`narrative refresh-p3`:

````markdown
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

````

`narrative override-store-p4`:

````markdown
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

````

`narrative model-rates-port-p5`:

````markdown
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

````

`narrative routes-and-wire-contract-p6`:

````markdown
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

````

`narrative providers-page-p7`:

````markdown
### Providers page (P7)

- `page.tsx` also fetches `/api/providers/model-rates`. `ProvidersView` takes `modelRates` and renders `ModelRatesSection` below the provider list.
- Each row shows the effective rates and their origin, the snapshot source and date, the override with its editor and time, and the label "API-equivalent estimate at standard base rates".
- Rates are entered in USD per 1M tokens, with at most 6 decimals, and `ratePerMillion.ts` converts them by an exact six-place shift.
- A blank cache-read means null, and an entered 0 means zero.
- Save and Clear go through `modelRatesClient.ts`. Clear states the fallback.
- The section uses only the shared ui primitives and semantic tokens.

````

`narrative request-pricer-p8`:

````markdown
### Request pricer (P8)

`RouteRequestPricerOptions` gains an optional `modelRates`; without it, pricing is today's. For subscription calls, `price()` calls `ratesFor` once with `timeoutMs = min(requestTimeoutMs, deadline − now)` and keeps the answer on `Call`.

`priceOne()` then follows this order (D6):
1. `none` → `FREE`, before any rate is read.
2. `subscription` is priced with `priceAtRates` when four things hold: the read answered `ok`, the request has no error, its tokens are valid and positive, and rates exist for the exact model.
   - Cached input is priced separately.
   - A finite, in-range result is `estimated`.
   - Anything else logs `pricing.model_rates.out_of_range` and stays `UNPRICED`.
3. Everything else takes the unchanged route path. That includes a failed read, which logs `pricing.model_rates.read_failed`.

An answered model never falls back to the requested one. `api_key` requests never reach step 2, and no budget is added.

R4-AC1: 24 891 × 0.000002 + 7 808 × 0.0000001 + 175 × 0.00001 = 0.0523128 USD, estimated.

````

`narrative wiring-p9`:

````markdown
### Wiring (P9)

In the shared api and worker path, `wiring.ts`:
1. registers `PrismaModelRateOverrides`;
2. builds `FileRatesSnapshot` and `ModelRatesService`, giving the service the needed set from `allExecutionProfiles()` and the `usdMetered` predicate;
3. registers the service;
4. passes `modelRates: getModelRates()` into `new RouteRequestPricer({...})`.

No harness id is named, and the harness registration loop is untouched.

````

`narrative readers-and-d4`:

````markdown
### Readers and D4

No reader code changes (D7). C4 owns the charged/estimated split, coordinated with C2 and C3 (accepted R3).

````

`narrative where-the-members-differed`:

````markdown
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

````

`narrative side-effects`:

````markdown
### Side effects

**Set override (PUT)**
1. What it writes and who reads it: one upserted `models.model_rate_overrides` row. `ModelRatesService.ratesFor` reads it at the next price call in the api or the worker, and `list()` reads it for the Providers page.
2. Retry: the `model` primary key makes the upsert idempotent, so the same body twice gives one row. It is not a Temporal activity.
3. Crash points: it is a single statement. A crash before commit leaves the old row and the client sees an error. After commit, the next GET shows the new row. No event or cache follows.
4. Deadline: the HTTP request timeout. A late commit is applied and reconciled by the next GET.
5. Rollback with two versions running: the code is reverted first and the table is kept. Old binaries ignore it (accepted R4).
6. Cleanup: nothing is left half-done. The table holds at most one row per model, and Clear removes it.

**Clear override (DELETE)**
1. What it writes and who reads it: it deletes one row. The readers are as for set.
2. Retry: deleting a missing row is a 200 no-op.
3. Crash points: it is a single statement, so a retry clears the row.
4. Deadline: as for set. A late commit is applied.
5. Rollback with two versions running: as for set.
6. Cleanup: not applicable — removal is the cleanup.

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
1. What it writes and who reads it: the table `models.model_rate_overrides`, read by `PrismaModelRateOverrides`, and one `_prisma_migrations` row, read by the next `prisma migrate deploy`.
2. Retry: the `_prisma_migrations` row keyed by the migration name makes it apply once.
3. Crash points: the DDL is transactional. A crash rolls it back, and the next container start runs it again.
4. Deadline: it runs in `docker-entrypoint.sh` before the api listens, bounded by the deploy's health check. If the health check gives up, the deploy is refused. A `CREATE TABLE` that completes later is applied and recorded, which is harmless.
5. Rollback with two versions running: it is additive. Old code ignores the table, and there is no down migration.
6. Cleanup: not applicable — a failed transactional DDL leaves nothing.

**Final pricing writes (existing path, new values)**
1. What it writes and who reads it: `agent_execution.model_requests.cost_usd` and `cost_source`, and `agent_execution.agent_sessions.api_cost_usd`. They are read by `recordCostsOf` and the run-tree rollups, `costTotalsOf` and `costLine`, `runNumbers` and `cost.unpriced@1`, `runBaselinesOf`, and the web's `fmtCost` and `overviewOf`.
2. Retry: not retryable as the same write.
   - Pricing is an in-memory computation (`withPricedSession` / `pricedPartial` in `base-agent.ts`) that returns new values on the result. It writes nothing itself.
   - A Temporal retry of the step is a new attempt with its own `agent_sessions` row.
   - That is safe: each attempt's cost is that attempt's own record, readers already treat attempts separately, and nothing is repriced (accepted R8).
3. Crash points: this change adds none.
   - Pricing runs inside `priceRun`, before the executor's existing recording of the session and its requests.
   - A crash during pricing writes nothing.
   - A crash during the existing recording behaves exactly as today: the activity fails, and Temporal retries it as a new attempt.
4. Deadline: the existing 20 s `budgetMs`, with the override read bounded inside it. A request not priced by then stays NULL. A late read answer is discarded.
5. Rollback with two versions running: old code reads `cost_source = 'estimated'` as it reads route estimates today. No column or workflow command changes.
6. Cleanup: not applicable — nothing is written beyond the existing recording.

````

`narrative observability`:

````markdown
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

````

`narrative harness-impact`: not shown here (too long) — read it in the documents above.

`narrative functional-area-placement`:

````markdown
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

````

`narrative rollout-and-rollback`:

````markdown
### Rollout and rollback

The migration is additive. Overrides take effect once both the api and the worker run the new code. A rollback keeps the rows. Nothing is repriced.
````

