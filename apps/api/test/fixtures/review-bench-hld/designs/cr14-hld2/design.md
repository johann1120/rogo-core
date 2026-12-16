# Design — CR-14 Cost baseline and API-equivalent rates for subscription requests

## High-level design

**Profile:** feature · large

Subscription requests get API-equivalent estimated prices from a reviewed rate snapshot with admin overrides, after today's cost outputs are pinned.

### Where rates come from and who reads them

The pricer reaches rates only through the new port; snapshot and overrides both sit behind it.

```mermaid
flowchart LR
  subgraph a1["harnesses"]
    P8["Request pricer subscription step (changed)"]
  end
  subgraph a2["providers"]
    P5["Model-rates port (new)"]
    P2["Rate snapshot (new)"]
    P4["Rate override store (new)"]
    P6["Model rates admin routes and wire schema (new)"]
    P7["Providers page Model rates section (new)"]
  end
  subgraph a3["api-scripts"]
    P3["prices#58;refresh script (new)"]
  end
  P8 ==>|"effective rates, once per call (new)"| P5
  P5 ==>|"snapshot rows (new)"| P2
  P5 ==>|"overrides (new)"| P4
  P3 ==>|"rewrites when complete (new)"| P2
  P7 ==>|"read, set, clear (new)"| P6
  P6 ==>|"upsert, delete (new)"| P4
  P6 ==>|"effective rates listing (new)"| P5
```

### Pricing one subscription request at run end

Shows the order: free first, then model rates, then the unchanged route path.

```mermaid
sequenceDiagram
  autonumber
  participant x1 as Final pricing
  participant P8 as Request pricer subscription step
  participant P5 as Model-rates port
  participant P4 as Rate override store
  x1->>P8: recorded requests, route and authMode
  P8->>P5: effective rates for the call's models (new)
  P5->>P4: read overrides once (new)
  P5->>P8: per model#58; override, else snapshot, else none (new)
  P8->>x1: none → 0#59; priced subscription → estimated#59; else route path (changed)
```

### Providers page gains Model rates

Rates are edited by model, so subscription models with no provider entry are reachable.

Surface: Providers admin page

**Before**

| Region | Item | Type | Change | Note |
| --- | --- | --- | --- | --- |
| **Providers** (column) | — | — | unchanged | — |
|  | Providers | heading | unchanged | — |
|  | Provider entries | list | unchanged | — |

**After**

| Region | Item | Type | Change | Note |
| --- | --- | --- | --- | --- |
| **Providers** (column) | — | — | unchanged | — |
|  | Providers | heading | unchanged | — |
|  | Provider entries | list | unchanged | — |
| **Model rates** (column) | — | — | added | — |
|  | Model rates | heading | added | — |
|  | Model | text | added | Catalog, snapshot or overridden model id |
|  | Source · as-of date · effective from | meta | added | — |
|  | Prompt / output / cache-read, USD per 1M | input | added | — |
|  | Save override | button | added | — |
|  | Clear override | button | added | Falls back to snapshot or unavailable |
|  | API-equivalent estimate at base rates | text | added | — |

## Context

- Subscription requests on Codex and Grok carry no API-equivalent cost today: the pricer returns unpriced unless a provider row with a URL and key exists for the route.
- The request pricer already receives authMode and each request's answered and requested model, and the models domain already supplies token rates and the arithmetic that prices a request at them.
- Rates must come from a reviewed snapshot in the repository with a global admin override per model, never from a live fetch at pricing time.
- The pricer is agent-execution infrastructure and may reach a models adapter only through a core port; the composition root wires both.
- Pricing is best-effort: it never throws, never fails a step, and an unknown cost is null, never zero; authMode none is always free.
- Subscription profiles carry no USD budget, so the ACP live budget watcher is never armed for them; only final pricing at run end writes their request and session costs.
- The api and the worker are separate processes and both price runs, so an override edit must reach both without an invalidation channel.
- Cost readers (run-history baselines, totals, timing, run numbers, web facts) sum record cost today; splitting estimated from charged in them is owed by successor change request C4.
- Today's cost outputs must be pinned on a fixture before any pricing code changes.

## Goals

- Pin today's cost outputs on a mixed fixture before pricing changes, with every later baseline move attributed to a plan step.
- Carry a reviewed USD-per-token rate snapshot for gpt-6.1-sol, gpt-6-luna and grok-4.6 with source and date, rewritten only by an explicit refresh script.
- Let an admin read, set and clear a global per-model rate override from the Providers page, including models with no provider entry.
- Price subscription requests with tokens at override-or-snapshot rates, marked estimated, leaving free, API-key and unknown behaviour unchanged.

## Non-goals

- Per-call Codex rollout or Grok usage extraction, and preserving Grok-reported request prices (C2, C3).
- Carrying estimated cost apart from charged in readers, MCP tools, the run audit, web surfaces or Grafana (C4, C5).
- Plan prices, plan-value reporting and subscription links on sessions (C6).
- A new role system for rate edits.
- Pricing Claude models from the snapshot.
- Repricing historical requests, sessions or sealed records.
- Long-context, batch, priority, tool-call or cache-write pricing variants.

## Approach

- A models core port answers each model's effective rates (override over snapshot), and the request pricer uses it for subscription requests before its unchanged route path.
- The first phase pins today's cost outputs on a mixed fixture on unchanged code; its commit is the pinned commit and later baseline diffs name their plan step.
- The snapshot is a reviewed JSON file in models infrastructure, rewritten all-or-nothing by pnpm prices:refresh, which never runs in a gate.
- Overrides live in a new additive models-schema table keyed by exact model id, with read, set and clear routes and a Model rates section on the Providers page.
- Overrides are read once per pricing call with no cross-call cache, so api and worker see an edit at their next call and one batch sees one rate version.
- No cost reader changes here; the charged/estimated split in run-history baselines is owed by C4.
- No harness part, launch profile, configuration, state, compose or deploy step changes.

### Baseline first

Phase 1 lands alone, on the unchanged pricing code. It adds a fixture change request to the api test kit mixing an api_key session priced by its route, a Claude Code subscription session that reports its own figure, an unpriced Codex session with no extracted requests, a resumed drive and a failed attempt. A separate case adds one subscription request on a snapshot model whose price today is null, so the R4 movement is a named, visible diff rather than a silent one.

Specs pin, on that fixture: the record cost rollups, the cost totals and their wording, the run-numbers rows, cost.unpriced@1, the run-history baselines, ACP resume subtraction, the whole-run fallback when one request is unpriced, and the change request page's facts wording for unknown, lower-bound and live. The phase's commit is the pinned commit, and the baseline spec header records it (the design's starting basis is 1f8c49b7; the pinned commit is the phase commit, not asserted to exist yet).

Every later change to a pinned expectation carries, beside it, the plan step id that moved it and why (D1). The original mixed fixture's outputs do not move in CR-14; the only movement this CR intends is the added subscription-on-snapshot-model case becoming estimated, under the R4 step's name (D7).

### Rate snapshot and model identity

The snapshot is one versioned JSON document in models infrastructure, declaring its unit (USD per token) and mapping each exact model id to prompt, completion and nullable cache-read rates, a source (litellm or openrouter), the source's own model id and a UTC as-of date. The flat per-request rate is zero for every row.

The set of models that need a row is derived from the profile catalog: profiles on subscription auth whose harness declaration is not usdMetered. That excludes Claude by declaration and never names or branches on a harness id (D2). Today it yields gpt-6.1-sol, gpt-6-luna and grok-4.6.

Matching is exact: no alias folding, prefix, latest-version or case-folding. The pricer uses the answered model when the request carries one, else the requested model; an answered model that is present but unknown does not fall back to the requested one. A gate spec validates every row: source in the allowed set, a valid date not in the future, finite non-negative rates within the decimal bounds, unique keys, and every needed model covered. At runtime a snapshot that fails to parse answers no rates for any model and logs once: requests stay unpriced, never free.

Rates are base token rates. Long-context uplifts, batch, priority, tool-call and cache-write charges are not folded in; the editor labels the amounts API-equivalent estimates at standard base rates (risk R9). A missing cache-read rate stays null, never zero and never the prompt rate.

### Refresh

`pnpm prices:refresh` reads the needed set, fetches LiteLLM's catalogue and the OpenRouter model list with bounded timeouts, and parses their per-token fields (per-million display values never enter the calculation). A valid first-party LiteLLM row wins; OpenRouter is used only when LiteLLM has no first-party row; a malformed matching row fails rather than silently changing source. It prints old and new rates with provenance, every field where OpenRouter disagrees, and any long-context variant the snapshot does not carry.

It writes the snapshot only when both fetches parsed and every needed model is priced, by atomic replacement. A model neither source prices exits non-zero naming every such model; a network error, non-success reply, malformed body or duplicate id exits non-zero with its cause. In every failing case the reviewed file is untouched (D3). It never runs in check, check:all, startup, a CR gate or a release gate. Whether the three first-party entries exist is answered by running it in the snapshot phase; one member's source read on 2026-11-03 found all three in LiteLLM, and the rates are re-read and reviewed in that phase, never invented.

### Overrides and administration

A new table in the models schema holds one row per exact model id (bounded length): prompt and completion required, cache-read nullable, all USD per token as decimals with scale 12 and an inclusive 0–1000 range, plus updatedBy and updatedAt maintained by the server. It has no foreign key to a provider or subscription. One additive, schema-qualified migration creates it; nothing else in the schema changes (D4).

Routes on the models feature: read the rate list, set one model's override, clear it. Set is a complete-row upsert validated before any write (finite, non-negative, within scale and range, no unknown fields, no caller-supplied actor or timestamp); zero is a saved value, not a clear. Clear deletes the row, is idempotent, and returns the model to its snapshot rate or to unavailable. Last committed writer wins; set and clear answer with the refreshed effective view. Validation errors use the existing bad-request reply; a persistence failure is reported as such, never as success.

They use the Providers page's existing signed-in access (adopted QR1). Who edited comes from the verified actor through actorOf(req), never from req.auth or the body.

The read returns the union of needed catalog models, snapshot rows and saved overrides, each with snapshot rates, source and date, the override and its metadata, the effective rates and whether they came from override, snapshot or neither. It is independent of provider rows, so a subscription model with no provider entry is editable.

The Providers page gains a Model rates section beside its provider list (D8). Each row shows effective source, snapshot source and date, and the override; editing takes USD per 1M tokens and converts exactly (a decimal shift) to the per-token contract, showing both. A blank cache-read means unknown; an entered 0 means zero. Save and Clear refresh the row; Clear states the fallback, including when there is none. Controls use the shared UI primitives and semantic tokens.

### Model-rates port and freshness

A models core port answers effective rates for a set of model ids, each with its origin or none, and distinguishes "no override" from "override read failed". Its implementation combines the snapshot reader, held in memory from the deployed file, with the override store reached through its own core port. The composition root builds it and hands it to the request pricer, beside the provider registry the pricer already gets, and to the admin routes, in both api and worker (D5). Neither the pricer nor the snapshot adapter imports another infrastructure layer.

Each price call collects its distinct models and reads their overrides once, in one bounded query capped by the call's existing pricing deadline, before the per-request loop; every request in the call uses that one immutable answer, misses included. There is no cross-call override cache, so a committed edit is seen by the next price call in either process with no invalidation channel. A failed or timed-out read is not treated as absence: that call prices no request by model rates, logs a warning, and its requests continue to the unchanged route path. A snapshot changes only when a process loads a new deployed file, so during a rollout two binaries may briefly use different snapshots.

### Pricing order

Per request (D6):
1. authMode none → 0 with no cost source, before any rate is read (R4-AC3).
2. authMode subscription, no request error, valid token counts with a positive total, a model (answered, else requested), and effective rates that price it → that price, cost source estimated. Uncached input, cached input and output are priced separately; cached tokens are never charged twice. Cached tokens with no cache-read rate do not price here.
3. Everything else → today's route path, unchanged: provider row and key, the provider's charge record, the route's published rates, else null.

A model with no override and no snapshot row, an errored request, a request with no or zero tokens and a failed override read all fall to step 3, which leaves a subscription request with no provider row unpriced, as today (R4-AC2). api_key requests never touch step 2, so their charging, missing-key handling, retries and route rate cache are unchanged. A nonfinite result or one outside the stored USD range stays unpriced with a warning rather than clamped.

R4-AC1: 32 699 in with 7 808 cached is 24 891 uncached × 2e-6 + 7 808 × 1e-7 + 175 × 1e-5 = 0.049782 + 0.0007808 + 0.00175 = 0.0523128 USD, estimated. R3-AC1/AC2: with an override of prompt 3e-6 on gpt-6-luna the uncached input is priced at 3e-6; after clear, at the snapshot's rate again.

No subscription budget is added: subscription profiles carry no maxBudgetUsd, so an estimate never caps or stops a run.

### Live, final and resumed pricing

The ACP live budget watcher is armed only when the run has a USD ceiling and is not authMode none; subscription runs have no ceiling, so CR-14 adds no live subscription pricing, and API-key live pricing is unchanged. If any existing caller prices subscription requests through the shared pricer, it gets the same estimated result and the same per-call consistency.

At completion or interruption the existing final pricing prices only the drive's recorded requests and writes request costs and the session sum from that one call. A resumed run still excludes its history requests and subtracts prior usage, so nothing is repriced or counted twice. The session total is the request sum only when every request is priced; one unpriced request keeps the whole-run fallback to the harness's own figure, else null. Runs without extracted requests (today's Codex and Grok, and Claude Code's SDK-priced sessions) keep their current totals. Completed records are never repriced: an override edit takes effect from the next price call.

### Readers and D4

No reader code changes in this CR (D7). Today API-key route estimates already sum into the run-history averages; a subscription estimate will do the same until C4 carries charged and estimated apart there, as accepted intake D4 requires, coordinated with C2 and C3 before their per-call estimates arrive. The interim effect is bounded: Claude is excluded, and Codex and Grok emit no per-call requests until C2 and C3, so the pinned mixed fixture keeps its outputs exactly.

### Failure modes

The failure-modes analysis the triage demands is the detailed design's; its outcomes are bounded here:
- Snapshot missing or malformed at runtime: no model-rate prices; subscription requests unpriced; logged once. The gate spec catches it before merge.
- Override read fails or times out: that call's subscription requests skip model rates and continue to the route path; warning logged; the next call reads again.
- Model answered under an alias: unpriced until a row or override names that exact id.
- Refresh incomplete or failing: non-zero exit, file untouched.
- Pricing throws anywhere: that request unpriced, never free, step never failed (existing contract).
- Resume: history never repriced; no double count.
- Override edit during a run: the final price call's view is what the record keeps.

### Harness impact

Session modes: headless and auto_session runs that finalize extracted requests are priced through the same port; user_session launch and delivery are unchanged; no mode's behaviour changes beyond the cost figure.

1. Five parts: none touched. The harness id set, capability declarations, catalog entries, runtime folders and adapters stay as they are. The request pricer under the agents pricing folder changes, and the composition root wires one more port into it.
2. Id set: unchanged and still written once in the shared schemas package.
3. Ids named: none. No harness id is compared, switched on or enumerated anywhere in this change, the composition root included; the needed-model set reads the declaration's usdMetered.
4. Shared ACP driver: unchanged; nothing under the harnesses folder (acp, record-replay, scripted or any harness's own folder) is edited, and no launch profile is added or edited.
5. Configuration: no harness settings file and no environment variable; the snapshot is pricing data in models infrastructure, not harness configuration, and nothing is tracked, mounted or written per run for a harness.
6. Provider routes: no ROGO_PROVIDER_* variable is added and none is parsed anywhere new; the model-rates step reads no route or key, and the unchanged route path keeps today's key handling.
7. State: none kept; nothing new under the harness data folder; overrides are models database state, not harness state.
8. Runtimes: no runtime folder or install changes.
9. Session tool host: unchanged; no session tool, host or token is added.
10. Owner question: unchanged.
11. Submit gates: unchanged; no tool handler is edited.
12. Registration: unchanged and unconditional.
13. Resume: unchanged; a session still resumes only within its change request and worktree.
14. Headless on Claude Code: unchanged; no assignment or profile moves.

Cost and signals: subscription runs whose requests the snapshot or an override covers report an estimated USD figure; others stay null. Pricing failures log at warning under the pricer's existing pricing lines; no run failure line and no alert is added. Tests: pricer specs for each step of the order and R3/R4 acceptance criteria, port specs for precedence, clear and failed reads, and the baseline specs; harness smoke runs are unchanged and do not prove rate precedence. Gates: the change sits under an agents folder, so check:all is necessary and cr:test is the release gate on develop, never a plan item; cr:test seeds captured with cost assertions are stale once estimates appear and are refreshed at release.

### Rollout and rollback

The migration is additive and runs on container start. Old binaries ignore the table, so api and worker on mixed versions coexist, but only new binaries honour overrides; edits are meaningful once both are replaced. Rollback reverts code and leaves the table and its rows; re-deploying picks them up again. Prices already written stay as written; nothing is repriced in either direction, and no down migration is provided.

### Area placement

Primary: providers (snapshot, port, override store, routes, the Providers page section). Touched: harnesses (the request pricer), database (schema), migrations (the migration), shared (composition root), models (the new wire schema file in the models schemas folder), api-scripts (prices:refresh), cross-domain-specs and api-test-kit (baseline specs and fixture), cr-page (the facts wording spec). acp and agents are listed for the resume-subtraction and final-persistence baseline coverage only. No new or amended functional area: providers already names request pricing and the Providers page.

## Components

- **Cost baseline fixture and pinned specs** (new)
  - Pins today's cost outputs on a mixed fixture, on unchanged code, before any pricing change.
  - The fixture holds api_key, Claude Code subscription, unpriced Codex, resumed and failed sessions, plus a separate subscription request on a snapshot model.
  - Covers rollups, totals and wording, run-numbers rows, cost.unpriced@1, run-history baselines, resume subtraction, whole-run fallback and facts wording.
  - Records the pinned commit; every later expectation change names the plan step that moved it.
  - satisfies: R1, D1, D7
  - area: `cross-domain-specs`, `api-test-kit`, `cr-page`
- **Rate snapshot** (new)
  - Holds reviewed USD-per-token prompt, completion and nullable cache-read rates per exact model id, with source, source model id and as-of date.
  - Covers subscription models on harnesses not declared usdMetered; leaves Claude out.
  - Is validated by a gate spec and answers no rates when malformed at runtime.
  - satisfies: R2, D2
  - area: `providers`
- **prices:refresh script** (new)
  - Rewrites the snapshot from LiteLLM first-party entries, with OpenRouter as fallback, only when every needed model is priced.
  - Prints every OpenRouter disagreement and unsupported price variant.
  - Exits non-zero naming each unpriced model, or on a fetch or parse failure, leaving the file untouched.
  - Runs only by hand, never in a gate.
  - satisfies: R2, D2, D3
  - area: `api-scripts`
- **Rate override store** (new)
  - Keeps one global override row per exact model id in the models schema, with rates, updatedBy and updatedAt.
  - Upserts a complete row on set and deletes it on clear.
  - Arrives by one additive migration that old binaries ignore and rollback leaves in place.
  - satisfies: R3, D4
  - area: `providers`, `database`, `migrations`
- **Model-rates port** (new)
  - Answers effective rates per model, override over snapshot, with which won, or none.
  - Reads overrides once per call in one bounded query; a failed read is reported as failed, not as absence.
  - Composes the snapshot reader and the override store through core ports.
  - satisfies: R3, R4, D5
  - area: `providers`
- **Model rates admin routes and wire schema** (new)
  - Reads the rate list, sets one model's override and clears it, by exact model id and independent of provider rows.
  - Validates rates as finite, non-negative USD per token within scale and range before any write.
  - Attributes every edit through the verified actor under the Providers page's existing access.
  - Publishes the model-rates wire schema through the shared schemas package's barrel so the routes and the page share one contract.
  - satisfies: R3, D4
  - area: `providers`, `models`, `domain-kernel`
- **Providers page Model rates section** (new)
  - Lists every needed model, snapshot row and override with snapshot rates, source, date, override and effective rates.
  - Sets and clears an override on any row, including models with no provider entry.
  - Takes USD per 1M tokens and converts exactly to the per-token contract.
  - satisfies: R3, D8
  - area: `providers`
- **Request pricer subscription step** (modified)
  - Prices a subscription request with tokens at effective rates, marked estimated, before the route lookup.
  - Uses the answered model when present, else the requested model.
  - Keeps authMode none free and sends everything model rates cannot price to the unchanged route path.
  - Adds no budget: an estimate never caps or stops a run.
  - satisfies: R4, D5, D6
  - area: `harnesses`
- **Composition root wiring** (modified)
  - Builds the model-rates port from the snapshot reader and override store and hands it to the request pricer and the admin routes, in api and worker.
  - Names no harness id.
  - satisfies: D5
  - area: `shared`

## Functional areas

- **`providers`** — existing, primary: Rate snapshot, model-rates port, override store, admin routes and the Providers page section land here; providers already names request pricing and the Providers page.
- **`harnesses`** — existing, touched: The request pricer's folder is mapped to harnesses; it gains the subscription step and no harness part changes.
- **`migrations`** — existing, touched: One additive, schema-qualified migration creates the override table.
- **`database`** — existing, touched: The assembled Prisma schema gains the override model in the models schema.
- **`shared`** — existing, touched: The composition root wires the model-rates port into the pricer and the routes.
- **`models`** — existing, touched: The new model-rates wire schema file lands in the models schemas folder, whose root maps to models.
- **`domain-kernel`** — existing, touched: The shared schemas package's barrel, mapped to domain-kernel, publishes the new model-rates wire schema so the api routes and the Providers page read one contract (wire-contract component P6).
- **`api-scripts`** — existing, touched: prices:refresh is a new api script.
- **`cross-domain-specs`** — existing, touched: The baseline specs pin cost readers across change-requests, run-insights and pricing.
- **`api-test-kit`** — existing, touched: The mixed cost fixture change request lives with the api fixtures.
- **`cr-page`** — existing, touched: The facts wording for unknown, lower-bound and live cost is pinned by a spec beside the change request page's overview.
- **`acp`** — existing, touched: ACP resume subtraction is one of the pinned baseline outputs and must stay as it is.
  - no code lands in it: Only baseline coverage of the shared runner's resume subtraction is pinned; no runtime code lands here.
- **`agents`** — existing, touched: Final request and session persistence is exercised by the baseline and pricing specs through the existing finalizer.
  - no code lands in it: Only coverage of the existing final pricing persistence; no agent definition or finalizer code changes.

## Interface changes

In the detailed design (`detailed-design.md`).

## Data model changes

In the detailed design (`detailed-design.md`).

## Assumptions

- Reading overrides once per pricing call is cheap enough: the table holds a few dozen rows and subscription runs are priced once at run end.
  - asked nobody: Should overrides be cached across pricing calls? (req §36)
- None of the three models carries a flat per-request charge; the per-request rate is 0 for every snapshot and override row.
  - asked nobody: Do any of the three models carry a per-request charge? (req §36)
- A subscription request the model rates cannot price keeps today's route path, so a subscription model that does have a provider row with URL and key stays route-priced as today.
  - asked nobody: Must subscription requests never consult a provider row? (req §36)

**Adopted by Rogo.** The design triage asked the requester these questions and marked them non-blocking. Rogo adopted the assumption stated with each, and this design proceeds on it:

- `QR1` Does 'admin' mean the existing signed-in operator access used by Providers, or must rate overrides introduce a stricter role check?
  - adopted: Use the existing authenticated Providers administration access and verified actor attribution, without introducing a new role system.
