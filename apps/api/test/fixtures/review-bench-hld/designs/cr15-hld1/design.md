# Design — CR-15 Codex: one priced model request per rollout token_usage_record

## High-level design

**Profile:** behaviour · large

Codex reports each model call as its own estimated-priced request, with an unknown start kept null so tool time is never read as model time.

### A Codex call from rollout to priced row

Shows which links are new and that resume subtraction and pricing reuse the shared path unchanged.

```mermaid
sequenceDiagram
  autonumber
  participant P1 as Codex rollout request reader
  participant P2 as Codex launch profile recorded session
  participant x1 as Shared ACP runner
  participant P3 as Model request record with an optional start
  participant P5 as Timing report null-start rules
  P1->>P2: One request per complete usage record, start null (new)
  P2->>x1: Recorded session now carries requests (changed)
  x1->>x1: Drop indices at or below resume baseline, price as estimated
  x1->>P3: Priced requests stored, null start as NULL (changed)
  P3->>P5: Null-start rows add counts and cost, no time (changed)
```

### What a Codex model request holds

The stored start becomes nullable: the one-way part every reader must handle.

```mermaid
erDiagram
  e1["Model request (changed)"] {
    changed started_at "started at#58; Now nullable#59; null when no real start"
    unchanged ended_at "ended at#58; From the record's timestamp"
    unchanged model "From preceding same-turn context, else null"
    unchanged request_index "request index#58; Prefix-stable order of valid records"
    unchanged cost_and_source "cost and source#58; Estimated via CR-14 rates"
  }
```

## Context

- Codex sessions stay unpriced today because the Codex launch profile returns one session token total and no model requests, so CR-14's estimated pricing never sees a Codex call.
- The pinned Codex runtime writes one top-level token_usage_record per model call into its rollout, with response_id, turn_id, a timestamp and usage whose input includes cached tokens and whose output includes reasoning.
- The model for a call is named only by a turn_context line carrying the same turn_id.
- The rollout records when a call ended, never when it started, and R2 forbids a synthetic start.
- A request's start is required today in the core request type, the model_requests table and the trace store mappings.
- The shared ACP headless runner and hosted session drop a resumed drive's earlier requests by the highest request index recorded before it, so indices must not move as the rollout grows.
- The timing report reads the start for model time, overlap, route windows, eviction windows, the request span and after-submit time; the run record's source query orders requests by start.
- CR-14's accepted decisions bind this change: subscription requests with tokens and an exactly matched model price as estimated, unknown stays unpriced, and no dollar budget exists.

## Goals

- Each complete Codex token_usage_record becomes one model request, priced as estimated through CR-14's rates.
- Request and prompt indices stay stable across appends and resumes, so no call is priced twice or dropped.
- A request with no real start keeps a null start in memory, in the database and in the run record.
- A null-start request adds no model time, overlap, window or span, while its tokens, counts and cost still count.

## Non-goals

- Grok usage records (C3).
- Showing tokens or the estimated mark on any surface (C4, C5).
- Changing the pricer, the rate snapshot or overrides (CR-14).
- Inferring a request start from neighbouring events.
- Back-filling or re-pricing past Codex sessions or sealed audits.
- A new harness, runtime upgrade or session implementation.

## Approach

- The Codex adapter reads each complete rollout token_usage_record as one model request with a null start, and the existing recorded-session path prices it.
- Indices are a pure function of the rollout prefix: valid records in file order, a repeated response id taking no index, and attribution only from a preceding same-turn turn_context.
- The request start becomes nullable in the core type, the table (an additive NOT NULL drop), the trace store and the run record, and every reader handles null.
- The timing report gives a null-start request no interval but keeps its counts, tokens and cost, and falls back to the turns' span for the agent loop when no request has a start.
- Storage and readers ship before the Codex producer, so a rollback after null rows exist reverts only the producer.
- No shared ACP code, pricer, rates or harness declaration changes.

### Rollout parsing

A new reader in the Codex adapter walks the rollout once, reading only newline-complete lines. It keeps, for each turn_id, the model named by the most recent turn_context line seen so far, and for each top-level `token_usage_record` builds one model request:

- uncached input = input_tokens − cached_input_tokens; cached input = cached_input_tokens; output = output_tokens. Reasoning tokens sit inside output and are never added again, so they are priced once at the output rate.
- Counts must be finite non-negative integers, with cached not above input; no string coercion, clamping, or absent-count-as-zero.
- model = the model of the most recent turn_context *preceding* the record with exactly its turn_id; null when none precedes it. A later context never enriches an emitted record, a different turn's context never fills it, and the run's configured model is never substituted. The exact model id is kept, with no alias normalisation.
- response id from the record; end time from the record's own timestamp (a finite instant with an explicit zone); start and first token null; provider null (Codex has no route); error null.
- tool calls and retries stay empty and zero: the record does not carry them, and they are never reconstructed from unrelated turn events.

A complete line that is not JSON, a usage record whose counts are invalid, or one whose timestamp does not parse is skipped with a bounded, scrubbed diagnostic through the adapter's existing line-skip logging. It is skipped rather than kept as an error-marked request, because an error request with zero tokens would fall to the route path, find no Codex route and drag the whole session into the unpriced fallback; and rather than kept with a null end, because the timing report reads a request with no end as failed. The shortfall stays visible against the session's last cumulative total. An unterminated last line is ignored until a later read finds it complete. The existing session usage total (last token_count) is kept unchanged beside the requests.

### Indices and resume

Request index is the 1-based order of valid records in the file. A record whose response_id was already seen takes no index and logs a diagnostic: a response id names one model response, so a second occurrence is a replay, not a second call, and counting it would break the N-records-equals-last-total check. Prompt index is the 1-based first-seen order of turn_id across turn_context and usage lines; a record with no turn_id gets its own slot. Both depend only on the complete prefix read, and nothing earlier is ever revisited or repaired.

The adapter finds a thread's rollout by its thread id, one file per thread, and Codex resume appends to it, so a later read never renumbers an earlier request. The shared headless runner's baseline (highest index before the drive) and the hosted session's baseline therefore drop exactly the earlier drives' calls and keep every call completed in this drive. A record half-written when the baseline was read is ignored then and counted by the drive that finds it complete: priced once, never twice. An empty baseline includes everything; an unreadable one keeps today's best-effort behaviour (treated as zero, with a warning — an over-count, never a drop), registered as R6. The cumulative usage baseline stays a separate subtraction and never renumbers requests.

The detailed design checks this policy against the scrubbed fixture from the pinned runtime before implementation; if the fixture shows repeated response ids that are genuinely separate billed calls, the policy is revisited (R3).

### Pricing and finalization

The Codex profile's recorded session returns the requests beside its usage. The shared runner and finalizers keep owning resume subtraction, pricing and persistence, unchanged: a subscription request with positive tokens and a model matching a snapshot row or override exactly reads `estimated`; a null or unknown model, a missing rate or a failed rate read stays unpriced, never zero, and the existing whole-run fallback reports it. When every retained request is priced, the session amount is the sum of the persisted request amounts at the stored decimal scale, not a fresh estimate over aggregate tokens. Earlier drives are never included. Successful termination, cancellation and partial failure all collect whatever complete records have flushed through the runner's existing final read. API-key and unauthenticated behaviour are untouched, and estimated cost is never a budget stop.

### Null starts end to end

The core model request's start becomes nullable. A migration drops NOT NULL on `model_requests.started_at` and rewrites no row; historical rows keep their stamps. The trace store writes a null start as NULL and reads it back as null, never an epoch or an invalid date; the test fake mirrors it, and both the activity-owned and feature-owned recording paths carry it. Within a session, request index is the order when a start is missing.

The sealed run record copies request rows as generic JSON, so a null start is carried as null with no record version; existing sealed records keep their bytes and digests. Its source query orders an attempt's requests by start, which would push null-start rows to the end, so it orders them by session and request index instead. Every reader of a request's start (trace mappings, the run recorder, the run record's source query, the CR timing store and its route-window query, the timing and intake-timing reports) is made null-safe in this change; the detailed design lists them file by file, and any stricter request contract it finds gains the same compatibility before the producer is enabled.

### Timing rules

A null-start request has no interval. It adds 0 to model time, first-token wait and generation time, joins no overlap set, route-busy window or eviction interval, and is left out of the request span. It is never bridged into an interval between two timed requests. It still counts in requests, tokens, cache share, failures, tool calls, cost and after-submit request and output counts; token-based eviction detection still sees it, with its wait and overlap read as unknown. A mixed set derives timing only from its timed requests. An activity whose requests all lack a start takes its agent loop from its captured turns, as a harness with no request record does today; that span may hold tool work, as agent-loop wall time already does, but never feeds model duration or overlap. With neither source the loop span stays unknown. The cross-CR route query selects by start, so a null-start row never enters another CR's window. After-submit classification follows request order where a request carries a submit call; Codex records do not say which call submitted, and that is never inferred from timestamp proximity.

### Harness impact

1. Five parts: only the Codex adapter changes — its rollout reader and its launch profile's recorded session. The id in the shared schemas, the capability declaration, the catalog entries and the pinned runtime are untouched. The nullable request start is a shared domain contract, not a sixth harness part.
2. Id set: no id is added, enumerated again or derived the other way; the set stays in `@rogo/api-schemas` with the core type inferred from it and a declaration asserted for every member.
3. Harness ids: nothing outside the Codex folder names Codex; the null-start handling in the trace store, run record and timing report is harness-neutral and reads no id.
4. Shared driver: the change rides the existing `recordedSession` field of the launch profile; it adds no session or headless runner and no branch in the shared ACP code. Command, args, env, per-run files, config options, tool-name map, resume, close, state dir and provider are unchanged.
5. Configuration: the per-run Codex config and environment are unchanged and still written fresh into the run's temp directory; nothing is tracked, mounted, copied into an image or edited in place.
6. Provider routes: none added; Codex keeps no route, and the strip-and-restore of route keys is untouched.
7. State: the rollout already lives under `$DATA_DIR/harness/codex/` because resume needs it; the change only reads it and keeps no cursor, cache or new file. Parsing state is in-process and transient.
8. Runtime and machine: no runtime, install, compose, image or deploy requirement is added; the runtime stays installed and found by the marker walk. The database migration is application data evolution, applied on container start like every migration.
9. Session tools, owner questions and submit gates: not touched — the loopback session-tool host, awaitOwnerAnswer and every submit handler keep their current code, so their guarantees hold unchanged.
10. Registration and resume scoping: registration stays unconditional; a session still resumes only within its change request and on its worktree.
11. Session modes: `headless` drives and the step-in `auto_session` of Codex both gain priced requests through the same recorded session; `user_session` is unaffected. No Claude Code mode or assignment changes, so headless still never runs on Claude Code.
12. Cost and failure signals: Codex requests become estimated at API-equivalent rates, unknown prices stay null; error classes, `harness.run.error` and the ACP boot and prompt failure diagnostics are unchanged; malformed-record diagnostics are accounting warnings, not run failures.

### Failure modes

- Malformed, invalid-count or bad-timestamp record: skipped and logged, never guessed; the shortfall shows against the last total.
- Missing or late turn_context: model null, unpriced, existing fallback reports it.
- Partial trailing line: ignored until complete; indices unaffected.
- Duplicate response id: counted once, diagnosed.
- Unreadable rollout: existing behaviour — no requests, the session total missing, an unreadable baseline treated as zero (over-count, never a drop).
- Missing rate or failed rate read: unpriced, as CR-14 decided.
- Failed or cancelled drive: the final read returns whatever complete records were flushed.
- A partial sum must never be shown as the whole session price: any unpriced retained request routes the session total through the existing whole-run fallback (R7).

### Rollout and rollback

This is an expand-then-enable change. The first phase lands the migration and every null-safe reader and writer in both api and worker; nothing writes a null yet. The second phase enables the Codex producer. Old timestamped rows read unchanged throughout. Once a null start exists, rollback means reverting the producer phase only, keeping the relaxed column and the null-safe readers. A return to code that requires a start is unsupported against that data: NOT NULL is never reinstated, the migration is never reversed, and starts are never back-filled with guessed values (that would be the synthetic start R2 forbids). An operator who must go further back rolls forward with a fix instead; the release note says so.

### Proof the detailed design owes

Fixture: a scrubbed rollout from the pinned runtime, keeping only what attribution, counters and timestamps need, plus added malformed, unattributed, late-context, duplicate-response and unterminated-last-line cases. Parser cases: N valid records give N requests whose sums equal the last total; uncached = input − cached and reasoning not added; null model on a missing or later turn_context; prefix-stable indices after an append and a completed tail. Shared-driver cases against the fake ACP agent: headless resume excludes the completed prefix; hosted resume includes a newly completed tail; empty and unreadable baselines. Pricing: estimated on an exact snapshot model, unpriced on an unknown one, a missing rate, ten-decimal rounding of the session sum, resumed-drive sums and partial failure. Persistence: a null start round-trips without an epoch on both recording paths, beside historical timestamped rows. Run record: old and null-start rows coexist in request-index order without resealing history. Timing: a ten-minute tool gap between two null-start calls adds 0 ms; mixed timed and untimed requests keep all totals; unknown starts produce no route or eviction window; after-submit counts survive without invented duration; an all-null activity falls back to turns. The CR-14 baseline specs move only for the Codex session, with the reason; stale cr:test seeds holding Codex sessions are named. Local evidence: Codex harness smoke and one `headless-codex-gpt-6-luna` run on a scratch CR whose `model_requests` rows are estimated and sum to the session's cost. `cr:test` on develop stays the release gate for the agents folder, never a plan item.

## Components

- **Codex rollout request reader** (modified)
  - Turns each complete, valid top-level token_usage_record in a Codex rollout into one model request with a null start.
  - Joins each record to the most recent preceding turn_context with its turn_id, leaving the model null when none precedes it.
  - Computes uncached input as input minus cached and keeps reasoning inside output.
  - Assigns prefix-stable request and prompt indices, a repeated response id taking no index.
  - Skips and logs malformed records and ignores an unterminated last line.
  - satisfies: R1, D4, D5, D6
  - area: `codex`, `api-test-kit`
- **Codex launch profile recorded session** (modified)
  - Returns the parsed requests beside the existing session usage total, so the shared runner prices them through CR-14.
  - Leaves the shared ACP driver, configuration, state, runtime and pricer unchanged.
  - satisfies: R1, D7, D8
  - area: `codex`
- **Model request record with an optional start** (modified)
  - Carries a request start that may be null from the harness record to the database and back.
  - Drops NOT NULL on the request start column in an additive migration that rewrites no row.
  - Writes and reads a null start in the trace store and its test fake, never filling it in.
  - Ships with every null-safe reader before the Codex producer writes a null.
  - satisfies: R2, D1, D3
  - area: `agents`, `traces`, `database`, `migrations`, `api-test-kit`
- **Run record request capture** (modified)
  - Orders an attempt's requests in the run record by session and request index, not by start.
  - Keeps historical timestamped rows and new null-start rows readable without resealing history.
  - satisfies: D2
  - area: `run-record`
- **Timing report null-start rules** (modified)
  - Gives a null-start request no interval in model time, wait, overlap, route windows, eviction windows or span.
  - Keeps a null-start request's counts, tokens, cost and after-submit counts.
  - Falls back to the captured turns' span for the agent loop when no request of an activity has a start.
  - Keeps null-start rows out of the cross-CR route window query.
  - satisfies: R2, D9, D10
  - area: `agent-interface`

## Functional areas

- **`codex`** — existing, primary: The rollout request reader and the launch profile's recorded session are the Codex harness's own adapter, with its specs.
- **`agent-interface`** — existing, touched: The timing report, intake timing and the CR timing store with its route-window query must handle null-start requests.
- **`agents`** — existing, touched: The core model request type and the run recorders carry the nullable start.
- **`traces`** — existing, touched: The trace store writes and reads model requests and must round-trip a null start.
- **`database`** — existing, touched: The Prisma schema's model request start becomes optional.
- **`migrations`** — existing, touched: One additive migration drops NOT NULL on the request start column.
- **`run-record`** — existing, touched: The run record's source query orders requests by start; it must order by session and request index so null-start rows keep their place.
- **`api-test-kit`** — existing, touched: The scrubbed rollout fixture lands in the test fixtures and the trace repository fake mirrors the nullable start.
- **`acp`** — existing, touched: Resume-baseline specs for the shared headless runner and hosted session prove Codex requests subtract correctly.
  - no code lands in it: No component changes shared ACP code; only resume-baseline spec files land in its test files.
- **`cross-domain-specs`** — existing, touched: The CR-14 cost baseline specs constrain accounting deltas to the Codex session.
  - no code lands in it: No runtime component lands here; baseline specs move only for the Codex session, with the reason.

## Interface changes

In the detailed design (`detailed-design.md`).

## Data model changes

In the detailed design (`detailed-design.md`).

## Assumptions

- Codex resume appends to the same rollout file, found by its thread id, and never rewrites earlier lines.
  - asked nobody: Does a resumed Codex thread append to its original rollout? (req §36)
- On the pinned runtime, token_usage_record input_tokens includes cached tokens and output_tokens includes reasoning, as the plan states.
  - asked nobody: Are cached and reasoning tokens inside the totals on runtime 0.159.3? (req §36)
- The sealed run record stores model request rows as generic JSON, so a null start needs no record version beyond its query order.
  - asked nobody: Does any sealed record contract type the request start? (req §36)
- A response id names one model response, so a repeated one in a rollout is a replay, not a second billed call.
  - asked nobody: Can Codex bill two calls under one response id? (req §36)
