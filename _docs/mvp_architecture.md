# Rogo MVP v1 — High-Level Architecture

**Version**: 0.1  
**Date**: April 1, 2026

---

## System Overview

```
┌─────────────────────────────────────────────────────────────┐
│                        Web UI (Next.js)                     │
│         Auth0 │ Tailwind/shadcn │ Socket.io client          │
└──────┬──────────────────────────────────┬───────────────────┘
       │ REST API                         │ Socket.io
       ▼                                  ▼
┌─────────────────────────────────────────────────────────────┐
│                     API Server (Node.js)                    │
│     Express │ Auth middleware │ Socket.io server             │
└──┬──────────────┬───────────────┬──────────────────┬────────┘
   │              │               │                  │
   ▼              ▼               ▼                  ▼
┌────────┐  ┌──────────┐  ┌────────────┐  ┌──────────────────┐
│ Prisma │  │ Temporal  │  │   Redis    │  │  Git Operations  │
│   ↓    │  │  Client   │  │  Streams   │  │  (Octokit +      │
│ Postgres│  └─────┬────┘  └────────────┘  │   worktrees)     │
└────────┘        │                        └──────────────────┘
                  ▼
         ┌──────────────┐
         │   Temporal    │
         │   Server      │
         │   ┌────────┐  │
         │   │Workers  │  │
         │   │┌──────┐ │  │
         │   ││Agents│ │  │
         │   │└──────┘ │  │
         │   └────────┘  │
         └──────────────┘
```

---

## Layers

### 1. Presentation — Web UI
Next.js app. Talks to API via REST, receives real-time updates via Socket.io.

Key views: CR workflow visualization, agent assignment configuration, entity management.

### 2. API — Express Server
REST endpoints for all CRUD and workflow operations. Socket.io server co-hosted for real-time event delivery.

Responsibilities:
- Request validation, auth (Auth0 JWT), routing
- Delegates workflow operations to Temporal
- Appends durable events through `IEventLog` and queues their Redis delivery in the same transaction
- Serves Socket.io rooms per CR

### 3. Orchestration — Temporal
Owns execution order. The brain of the system. It owns no CR fact: a change request's progress is
the CR store's, and the workflow holds only its id, the generation and the version it last applied
("The CR store" below).

- **CR Workflow** (parent) — an **interpreter** over a `WorkflowDefinition{kind:'cr'}` row. The MVP-default definition drives design → planning → implementation → the merge gate's checks; a customer or repo can ship its own definition row at any time (no code change).
- **Phase Workflow** (child) — an interpreter over a `WorkflowDefinition{kind:'phase'}` row. One execution per implementation phase, sequential.
- **Activities** — Temporal activities that invoke agents or run system tasks. The agent for each activity is resolved from `activity_agents` by scope (global → client → customer → repo → CR).
- **Gate Cycle** — a generic step kind: producer + N validators + approval policy. Today's reviews are the 1-validator case.
- **Levels** — every gate is one level of the doer/reviewer framework: the architect, the detailed design, the planner and the developer, each a declaration (`LevelDefinition`: doer, reviewers per assurance level, parent, registered checks, stage, where a below-level `note_down` goes) the step tables are built from. Each level delivers only its own level and its reviewer blocks only there; a check is one registered function the doer's gate and the reviewer share, advisory until the run record shows it reliable; the detailed design is skipped at a `minimal` triage. Design: `mvp_design_workflow_engine.md` §6.6, `features/document-driven-governance.md` ("Levels — each doer at its own level", "Stages", "The authoring rule").
- **Panels** — a step whose assignment row carries 2–4 members runs as a panel: the members do the step in parallel, headless, then the row's agent, the consolidator, merges their outputs into the one output the gate and every later step read. An activity can have one when its contract declares a consolidate mode and it is not a review; none declares one today, so the machinery is dormant, kept for a producer panel (`_plans/design-panel.md`). A review runs one reviewer per level, judging the doer's obligation list and consuming its applicable declared completion conditions: a new review panel is refused, a review panel saved before runs as its consolidator alone, and the review panels' code is removed (past CRs' reviews ran as panels and still read as such). Design: `mvp_design_agent_system.md` §7, `mvp_design_workflow_engine.md` §6.2.3.
- Temporal handles durability, retries, and resumability natively.

### 4. Agents
Perform the actual work. All extend a base `Agent` abstraction.

- Receive context (CR data, file paths, prior outputs) — context is assembled by the gatherer from the activity row's `context_requirements` JSONB, so what each activity reads is data-driven, not hard-coded per activity type.
- Execute work in one of three modes — `headless` (Rogo runs the model unattended), `auto_session` (Rogo hosts a session the person answers in the UI), `user_session` (the person works it in their own editor and delivers with `/rogo-verdict`) — on whichever harness the execution profile names (Claude Code, dsh, Codex, Grok — `harnessIdSchema`); or wait for a human verdict; or auto-approve
- Return structured output with clear status (`success` / `failed`)
- Reviewers sit away from the author by level: L2 a different agent row, L3 a different model family; where the subscription table applies, each review's one agent is of the other vendor from the doer (the design and plan reviewed on Sol, code on Anthropic). The family rule is checked when an assignment is saved and in the system status; a run that breaks it goes ahead with a warning on its record.
- System prompts are markdown files in the repo (`_docs/prompts/<activity_type>.md`) resolved by scope — not TypeScript constants.
- Base handles: logging, session tracking, error capture, retries.

### 5. Data — PostgreSQL + Prisma
Source of truth for all operational data: entities, activity records, sessions, notifications, event log.
Every fact about a change request is read and written through one port, the CR store (`ICrStore`,
"The CR store" below).

### 6. Events — durable history, then Redis transport
`IEventLog` / `PrismaEventLog` own history in `shared.event_log`, with per-stream counters in
`shared.event_log_streams`. Streams are `cr/<id>` or
`platform/<entity-type-or-workflow>/<entity-id-or-global>`. Event identity deduplicates retries;
a counter-row lock assigns sequence independently of `CrState.seq`. Transactional writers lock
the owner before the counter and retry the entire transaction on serialization/deadlock failure.

- `DurableEventPublisher` commits history and a generic delivery in the existing
  `platform.agent_signal_outbox` before attempting Redis. Scoped signal rows and generic event
  rows have distinct `delivery_kind` values and queries.
- `EventDeliveryRelay` retries at boot and periodically under an advisory lock. TEXT envelopes
  retain the exact `rogo:events` field strings; raw Redis Lua deduplicates delivery retries with
  a 30-day marker. Socket.io and frozen notification consumers retain their wire contract.
- Consumer readiness precedes delivery on every connection/reconnect. A bounded importer retains
  the old archiver group's pending/unread history before retiring it; there is no current
  transport-first event archiver.
- `cr.changed` stays transient. A signal whose CR is deleted keeps its original transport but
  gains no history. Audit facts, session logs and immutable run records keep their own contracts.

The implementation and migration `20261025090000_durable_event_log` are described in
`_docs/storage-layer.md` and `_docs/mvp_design_events_realtime.md`.

### 7. Git — Worktree Operations
Manages repository clones and CR worktrees. All agent-facing content lives in git.

- Bare clone per repository
- Isolated worktree per CR (feature branch from `develop`)
- CR documents at `_docs/change-requests/CR-<n>-<slug>/`

---

## Code Layout — One Folder per Domain

The code is cut by domain first, layer second. A domain is a level-1 functional area in
`_rogo/functional-area-list.yaml`; its folder carries a `_rogo/policy.yaml` with the domain's
shared rules.

| Domain | Owns |
|--------|------|
| `product` | Product context: nested areas/content, ideas, product work context and multiple direct-area links, repository alignment and verified offline activation |
| `work-tracking` | Work items, their order and readiness, attachments, target chat and the reviewed creation form opened from Delivery |
| `change-requests` | A CR from intake to merge: pipeline, activities, structured contracts, decide, the workflows |
| `agent-execution` | Agents, execution profiles, harnesses, sessions, tickets, assignments, traces |
| `dispatch` | What runs next: the Dispatcher, start admission, work in flight, capabilities and the Delivery page |
| `governance` | What a target repo authors: code map, control documents, design decisions |
| `models` | Providers, subscriptions, model uses, Ask |
| `run-insights` | Run record, analysis, audit, retrospectives, bot hooks and tools |
| `organization` | Org tree, identity, systems |
| `platform` | Health, settings, middleware, observability, reliability, frozen surfaces |
| `shared` | The kernel every domain uses: domain types, data, events, git and Temporal plumbing, the web kit |

**api** — `apps/api/src/<domain>/` is an onion:

- `core/` — the center: services, pure rules, `ports/` (with `__fakes__/`). Never imports
  `infrastructure/`, `features/`, Prisma or a composition root.
- `infrastructure/<layer>/` — adapters implementing core ports, one folder per layer above
  (`data`, `events`, `git`, `temporal`, `agents`, `observability`, …). A layer reaches another
  only through a core port.
- `features/` — routes, the presentation ring.

Composition roots sit outside every domain: `apps/api/src/{index,server,worker,env,logger,tracing,version}.ts`,
`apps/api/src/infrastructure/wiring.ts` (the one place adapters are constructed) and
`apps/api/src/features/index.ts` (mounts every domain's routers). `.dependency-cruiser.cjs`
enforces the boundaries (`pnpm depcruise`).

**Schemas** — `packages/api-schemas/src/<domain>/`, re-exported from `index.ts`.

**web** — `apps/web/src/<domain>/` (`components/`, `lib/`, `hooks/`, `features/`), imported as
`@/<domain>/…`; `shared/` holds the UI kit (`@/shared/components/ui`). Pages sit in route groups
named for their domain: `apps/web/app/(authed)/(<domain>)/`, admin pages under
`apps/web/app/(authed)/(admin)/(<domain>)/`.

**Tests** — a spec that belongs to one domain sits under `apps/api/test/<kind>/<domain>/` or
`apps/web/test/e2e/<domain>/`; cross-domain specs stay at the kind's root.

---

## Completion policy and saved decisions

Submission, review approval and completion are distinct decisions. The doer/reviewer framework's
pure `assessCompletion` owns eligibility for each named transition. Registered source adapters
collect requirement, obligation, plan, verification, scope and authorization facts; they reuse
the existing source's admission and applicability. Reviewers and closers consume that assessment
against the same accepted record references. A missing modern reference is unavailable, never
replaced by a recency query. Named legacy readers remain for older dispatches.

The common delivery writer owns the `completion` part: saved assessments, explicit current/source
pointers and retained incomplete handoffs. Managed execution owns its full receipt; the exact
producer receives only a reference after persistence, through the CR store's generation and
expected-output fence. Revalidation uses producer content, policy, settings and fingerprints,
without executing another command. Required managed scripts keep their execution placement even
when quick checks are reused. Scope comes from accepted work and existing failed-list bounds,
never from a diagnostic path. Person acceptance retains failed facts and binds one transition.

The API schemas' `savedCompletionOf` projection supplies prompts, documents, web, MCP readers and
run-audit evidence. It reads explicit saved pointers and does not recompute eligibility. Original
submission and review facts remain visible alongside later blocked completion. Workflow state
keeps compact references; full evidence remains in activity records owned by the CR store.
See `mvp_design_workflow_engine.md` §6.6.11 for part ownership and compatibility, and
`features/document-driven-governance.md` for proof applicability and advisory calibration.

## Shared helpers and the citation reader

A small question answered in two places is soon answered two ways, and an agent caught between the
two answers cannot get out. CR-12's planner cited `plan.yaml#P1.S5`. The gate accepted it, the
obligation judge could not read it, and the planner resubmitted the same plan 275 times in one
attempt. So each such question (cut this text, split these lines, normalise this path, read these
headings, does this citation resolve) has one answer in one home, and every caller asks it there
(`_plans/one-citation-reader-and-shared-helpers.md`).

### The homes

| Home | Holds | Imported by |
|------|-------|-------------|
| `@rogo/api-schemas/primitives` (`packages/api-schemas/src/primitives/`) | The pure helpers: text, slugs, lines, repo paths, markdown, records, thrown values, Rogo's own records, durations | the api (Temporal workflow code included), the web, the editor bridge, `@rogo/audit-events` |
| `apps/api/src/shared/core/domain/` | The helpers that need `node:` or the api's own modules: `content-digest.ts`, `fs-paths.ts`, `timeout.ts`, `name-based-uuid.ts`, `failure-evidence.ts`, `slug.ts`, `command-key.ts`, `model-reply.ts`, `test-files.ts` | every api domain (every fence admits `shared/core/domain`) |
| `packages/api-schemas/src/shared/schema-issues.ts` (the `@rogo/api-schemas` root) | Schema issues as text | the api, the web |
| `apps/api/src/shared/core/domain/citation/` | The citation reader | every caller that reads a citation |

`primitives` is zod-free, and the lint enforces it. `eslint.config.js` bans `zod` in every file
under `packages/api-schemas/src/primitives/`, and bans any import from outside the folder in its
non-spec modules (`../`, `@rogo/api-schemas` and its other subpaths), because those load zod. That
keeps the subpath bundle-safe for workflow files, where zod is banned (`packages/eslint-config/node.js`,
"Workflow determinism boundary"), as `./cr-state-values` already is. A new pure helper goes in
`primitives`. One that needs `node:` or the api goes in `shared/core/domain`.

### One meaning per helper

Each helper's doc comment is its contract. In short:

**`@rogo/api-schemas/primitives`.** Lengths are UTF-16 code units. No cut splits a surrogate pair;
it keeps one unit fewer instead.

| Helper | Its one meaning |
|--------|-----------------|
| `truncate(text, max, { noting? })` | At most `max` units, and the `…` counts inside `max`. `max <= 0` gives `''`. `noting: true` writes `… [N more]` instead, with the marker counted. Not `@rogo/audit-events`' `capText`. |
| `collapseWhitespace(text)` | Every run of whitespace becomes one space, and the ends are trimmed. |
| `oneLine(text, max?)` | `collapseWhitespace`, then `truncate`. |
| `firstLine(text, max?)` | The first line holding anything but whitespace, trimmed, then `truncate`d. |
| `tail(text, max)` | The end of the text: `…` and the last `max − 1` units, so the `…` counts inside `max`. |
| `quoted(text, max?)` | `"` + `oneLine(text, max)` + `"`. The quotes come on top of `max`, and an inner `"` is not escaped. |
| `listOf(items, conjunction?, { serialComma? })` | `a, b and c`. `serialComma: true` adds the comma from three items, `'always'` from two. |
| `countOf(n, one, many?)` | `1 file`, `0 files`, `3 files`: the singular for exactly 1. |
| `andMore(items, max)` | The first `max` items, then `… and N more`, which does not count against `max`. Not `audit-events`' `capList`. |
| `escapeRegex(text)` | Every regex syntax character backslash-escaped. |
| `slug(text, { fallback })` | ASCII: lowercased, every run outside `[a-z0-9]` becomes one `-`, a dash at either end is dropped, and an empty result gives `fallback`. Byte for byte `slug.ts` `slugify`, whose clone paths are stored. |
| `sectionSlug(text)` | The key a heading is matched by: NFC, lowercased, every run outside `\p{L}\p{M}\p{N}` becomes one `-`. `Риски` is `риски`. `''` matches nothing. For section matching only. |
| `gitDiffSections(diff, paths)` | Lossless sections of a complete `--no-renames` diff, paired with its matching `--name-only -z` path order. Unmatched sections/preambles keep a null path. |
| `gitDiffHunkRanges(section)` | The base-side lines each hunk of one file's section replaces, 1-based inclusive; an insertion touches the line it follows, a new file none. |
| `splitLines(text)` | Splits on `\n` or `\r\n`. A trailing line break starts no line, and `''` has no lines. |
| `lineWindow(source, start, end?)` | Lines `start` to `end`, 1-based, inclusive and clamped. |
| `normalizeRepoPath(path)` | `\` becomes `/`, the whole is trimmed, and empty and `.` segments are dropped (`.` is `''`, the root). Absolute, a drive or a `..` segment gives null. `..x` is a name. |
| `isUnder(path, prefix)` | Segment by segment, both sides normalised. `''` and `.` are the root, and an exact match counts. A side that is not a repo path gives false. |
| `dirOf(path)` | Everything before the last `/`, trailing `/`s dropped. `''` at the top level. |
| `headings(md, { levels? })` | ATX headings: up to 3 spaces, 1–6 `#`, then a space, a tab or the line's end. A closing `#` run is stripped. Nothing inside a ```` ``` ```` or `~~~` fence counts, and a fence closes only on its own character, at least as long. A leading frontmatter block is skipped, but its lines still count. CRLF and a BOM read like LF. |
| `sectionRange(md, heading, { levels? })` | From a heading (the first with that `sectionSlug`) to the line before the next heading of its level or higher. |
| `splitFrontmatter(md)` | A leading `---` block, the body, and the line the body starts on. |
| `fenceOpening(line)`, `closesFence(line, fence)` | The fence rule `headings` uses, for a reader that walks lines itself (the redline, the web's block parser). |
| `isRecord(value)` | Any non-null object that is not an array. |
| `jsonEqual(a, b)` | Equal JSON values: `Object.is` primitives, arrays item by item in order, plain records by their own keys in any order (a key holding `undefined` is a key). Anything else by identity. |
| `rpcErrorText(error, { detailsOnly? })` | A JSON-RPC message plus its data for classification, or only `data.details` for a readable harness failure; an ordinary message stays unchanged. |
| `errorMessage(e, fallback?)` | An `Error`'s `message`, even an empty one. For anything else, `fallback`, which defaults to `String(e)`. Never throws. Not `describeFailure`, which reads the cause chain. |
| `isRogoRecord(path)` | A `_rogo` segment at any depth, or the root `_adf`, after `normalizeRepoPath`. |
| `formatDuration(ms, { style, none? })` | One function. Each site's wording is a named `style` that keeps that site's arithmetic. |
| `toolResultText(value)` | A tool result's text: `JSON.stringify` compact, indented one field per line once over `TOOL_RESULT_INLINE_CHARS`, so a harness's saved file pages by line. Both tool hosts send through it. |
| `pageText(text, offset?, size?)` | One page of a long string: `{ text, offset, nextOffset, total }`, at most `size` (`TEXT_PAGE_CHARS`) units, never ending inside a surrogate pair. The pages from 0 rebuild the string exactly. |

**The api's, in `apps/api/src/shared/core/domain/`.**

| Helper | Its one meaning |
|--------|-----------------|
| `content-digest.ts` `sha256`, `shortDigest(text, hexChars)`, `canonicalJson` | `sha256` is a hex sha256. `shortDigest` is its first 1–64 hex characters; any other count is a `RangeError`. `canonicalJson` is JSON with keys sorted by code unit, Dates as ISO and `undefined` dropped. The file's header lists each `createHash` and canonical-JSON copy that stays, and why: its bytes are stored. |
| `fs-paths.ts` `isInsideRoot(root, target, { rootCounts })` | Lexical. A path is outside when its relative path is `..`, starts with `..` and a separator, or is absolute, so `..x` is inside. The root itself counts only with `rootCounts`, which every caller must state. Symlinks are not resolved. |
| `timeout.ts` `withTimeout(promise, ms, { signal, onTimeout, makeError, onLateRejection })` | Whichever comes first: the work settling, or the wait ending. When the wait ends, `onTimeout` runs first (abort the work there), then the promise rejects with `makeError` (default `TimeoutError`). A rejection that arrives later goes to `onLateRejection`. `ms` null means no timer, past 2^31−1 ms means no bound, and negative or NaN means 0. |
| `name-based-uuid.ts` `nameBasedUuid(namespace, name)` | A v5-shaped UUID: the SHA-1 of the namespace, then the name. It makes the activity record ids and session keys, which are stored. |
| `failure-evidence.ts` `failureEvidence(text, max?)` | Secrets scrubbed. Past `max` (4096), cut in the middle with `… [N characters cut] …`. `undefined` for a blank text. The one middle cut. |
| `slug.ts` `slugify`, `composeClonePath` | `slugify` is `slug(…, { fallback: 'unnamed' })`. `composeClonePath` builds the stored clone path `<customer>/<product>/_repos/<repo>`. |
| `command-key.ts` `commandKey(command)` | What two shell commands are compared by: `collapseWhitespace`. |
| `model-reply.ts` `readJsonReply(text, schema, { mode })` | A model's JSON answer, or why there is none (`empty`, `no_json`, `not_json`, `schema`). The caller names where the JSON is: `first_object`, `whole_value` or `keyed_block`. |
| `test-files.ts` `isTestFile(path, specPatterns)`, `hasTitleReader(path)` | A test file matches the repository's spec patterns, is a JS/TS script under `test/`, `tests/` or `__tests__/`, or follows the Python, Go or Ruby naming convention. Rogo reads test titles out of JS/TS only, so a named test in any other language is not checked. |

"Is this an acceptable spec path" is answered once too, beside the spec patterns:
`shared/core/domain/spec-path.ts` `specPathProblem(path, patterns)`. It answers
`not_repo_relative`; `unsafe_path`, for anything but letters, digits and `. _ @ + -` between single
`/`, or over 300 characters; or `not_a_spec`, when no spec pattern matches. Three places ask it: the
developer gate for `deferredSpecs`, the release-plan gate for `verifiedBy.specs`, and the spec
manifest's runner (`spec-manifest-report.ts`), which passes null patterns. A path the runner would
mark `invalid` is refused at submit, where the doer can still fix it.

**`schema-issues.ts`, at the `@rogo/api-schemas` root.** It has four functions:

- `schemaIssuePath`: an issue's keys joined with `.`. The root reads `(root)` unless the caller names
  its own label, or the path sits under `under`.
- `schemaIssueList`: each issue's path and message, in order.
- `schemaIssueLines`: each issue as `<prefix><path>: <message>`, at most `cap` of them.
- `schemaIssuesOf(issues, { separator, cap?, more?, prefix?, root?, under? })`: those lines as one
  text.

Each caller names its own separator, cap and root label, so the refusal text a model was shown stays
the same, byte for byte. It reads a `ZodError` without importing zod.

### The citation reader

`apps/api/src/shared/core/domain/citation/` decides, for every caller, what a locator names, whether
it is there, and what a reader is shown of it. It is pure: no I/O, no logger, and no import of
governance or change-requests. The bytes come in as `CitationSources`. Callers import from
`citation/index.ts` only.

| Module | Holds |
|--------|-------|
| `locator.ts` | `parseLocator`, `structuredLocator`, `unwrap`: the grammar |
| `sources.ts` | `lookup`, `pathsToRead`, `sourceEntryOf`: existence and place |
| `sections.ts` | `sectionsOf`, `matchSection`, `matchName`, `sectionNamesOf` |
| `excerpt.ts` | `excerptOf`, `joinedExcerptOf` |
| `symbols.ts`, `ts-declarations.ts` | `findSymbol`, and a TS/JS file's declarations |
| `test-titles.ts` | `testTitlesOf`, `testFilesIn`: test titles, and where a bare test name is searched |
| `types.ts` | The shapes |

**The locator grammar.**

```
path                 src/a.ts            README.md          src/feature/
path:line[-end]      src/a.ts:12         src/a.ts:12-20     src/a.ts:12–20     src/a.ts:L12
path#Section         docs/x.md#Install   plan.yaml#P1.S5    design.md#Outer > Inner
path#Lline           src/a.ts#L12        (a line, not a section named "L12")
path — name          src/a.spec.ts — stops    src/a.spec.ts—stops    src/a.ts - name
path:line — quote    src/a.ts:12 — const x = 1
a bare name          stops on the third turn
```

`parseLocator(text)` never throws, because any text is a locator. It reads it like this:

- The text is trimmed. One pair of backticks around the whole is taken off, and so are backticks
  around the path alone when a `#`, a line or a dash follows.
- The path ends at the first of these:
  - a `#`;
  - a `:` followed by a line (`:12`, `:L12`, `:12-20`, `:12–20`, `:12:4`) at the end of the text or
    before whitespace or a dash;
  - an em or en dash after the first character, with or without spaces;
  - ` - ` or ` -- ` with whitespace on both sides.
- Everything after `#` is the section: a heading, a chain `Outer > Inner`, or a YAML id path. The
  exception is `#L12` or `#L12-L20`, which is a line.
- The text after a dash is the `name`, with whitespace collapsed and one pair of quotes taken off.
  After a line it is also the `quote`, with leading and trailing ellipses taken off too.
- A head is a path when it holds no whitespace, or holds a `/` and ends in an extension
  (`docs/Phase 1 - Setup.md`). Otherwise the whole text is a bare name: `{ path: null, name }`.
- An empty head (`#P2.S3`, `:12`) gives `{ path: null }` with its section or line.
- A head that `normalizeRepoPath` refuses (`/etc/x`, `C:\x`, `../x`) gives `{ path: null, outside }`.
  `lookup` answers it `no_file` and names the path.
- A path with no `/` and no extension is `bare` (`LICENSE`, `AcpSession#close`). A `name_test`
  lookup reads it as a test name.
- `lineEnd` is kept only when it is at least `line`.

A payload that states a citation as fields goes through `structuredLocator`, never through text. That
covers a design's `{ path, line, symbol }` and a run analysis's file. Only `structuredLocator` sets
`symbol`.

**Sections.** `sectionsOf(path, content)` reads a file's sections from its bytes, so nobody declares
a rendered document's sections by hand beside it.

- Markdown (`.md`, `.markdown`, `.mdx`): every level 2–6 heading, read with `headings`. The `#` title
  is the document's name, not one of its sections. A section's `qualified` name is its chain, such as
  `Approach > Side effects`.
- YAML (`.yaml`, `.yml`): every mapping in a sequence that has a scalar `id`, named by its id path
  from the root (`P1`, `P1.S5`). A bare child id (`S5`) is not a section, because it is ambiguous
  across phases.
- Any other file: no sections.

`matchSection` matches by `sectionSlug`, and `Outer > Inner` matches a section whose chain ends that
way. Two sections with one slug are ambiguous, and the citation is refused. The refusal names each
candidate with its line, so the doer can cite one as `path:line`. A written file with no content,
such as a plan whose render failed, is matched against its declared names (`matchName`).

**Lookup: found, missing, or not checked.** `lookup(locator, sources, { need, evidenceKind?, scope?,
codeExists? })` is synchronous over `CitationSources`, because the ledger's rules are synchronous. It
never reads a file and never throws. `CitationSources` holds:

- `written`: the files the submit writes, with their content.
- `contents`: bytes already read. `sourceEntryOf` turns a worktree read into an entry.
- `listing`: the worktree's typed listing, which tells a file from a directory or a symlink
  (`worktree-snapshot.ts` `snapshotWorktree`).
- `removed`: the paths the submit removes.
- `workFiles`: where a bare test name is searched.
- `atCommit`: a commit's files, for run-analysis, read on their own.

With `atCommit`, a path is looked for in that commit's files alone. Otherwise the lookup tries
`written`, then `contents`, then `removed`, then the listing. `need` says how far it goes:

- `path`: the path exists.
- `place`: the place the locator names inside it is there too (a section, a line, a test, a symbol).
- `excerpt`: the bytes to cut an excerpt from are held too.

| `found` | Whose | `why` and fields |
|---------|-------|------------------|
| `true` | — | It is there. The result has its `kind` (`file` or `directory`), the `path` it resolved to, `via` (the source that answered), its `content` or `entries` when held, and the `place`. |
| `false` | The doer's miss: only the doer can fix it | `no_file` (a path outside the repo too); `no_section`, with the file's sections or the ambiguous candidates and their lines; `line_past_end`, with the line count; `name_not_found`, for a test or a structured symbol, with the files searched and the titles they declare |
| `null` | Nobody's: not checked, never a denial | `not_read`; `oversized`; `outside_worktree`; `unreadable`; `cap`; `no_snapshot` (no listing, or a path under an unwalked folder); `title_generated`; `no_title_reader` (Python, Go, Ruby); `no_test_files`; `test_not_written` |

A named test that is not there counts as the doer's miss only once the work's code exists
(`codeExists`). Before that, the lookup answers `test_not_written`. For any other evidence kind, a
name after a dash is only a hint: the lookup places it when it finds it, and never reports a miss for
it.

**`pathsToRead`.** An async caller asks `pathsToRead(requests, sources, { cap })` what to read,
reads it, and hands the reads in as `contents`.

- It returns batches of at most `cap` paths (a cap below 1 is 1). Each path appears once, in request
  order, and paths already held are left out.
- It asks for a file's bytes when a lookup needs them: for an excerpt, a section, a line, a quote, a
  symbol or a named test.
- It asks for a path's existence where the listing cannot say: there is no listing, the path is not
  in it, it sits under an unwalked folder or a link, or the submit removes it.
- It asks for the test files a bare test name is searched in.
- It asks for nothing for evidence `none`, a commit, a path outside the repo, or the root.

The caller reads every batch, so a path past the cap is read in a later batch, never left
unreadable. The cap belongs to the caller: `MAX_CITED_FILES` (50, `structured-contract/worktree-read.ts`)
for `judgedGateContext` (`build-config.ts`) and for the judge's `CompletionWorkspace.readFiles`.

**Excerpts and symbols.** `excerptOf(found, max)` cuts what `lookup` found:

| What was found | What the excerpt shows |
|----------------|------------------------|
| A section | Its lines |
| A line or range | The innermost TS/JS declaration that holds the whole range, or else 12 lines either side |
| A test, a symbol or a name | The declaration that holds it |
| A file with no place | Its first 60 lines |
| A directory | Its first 60 entries, then `… and N more` |

`joinedExcerptOf` joins one answer's several citations under one bound, and is null if any part is.

`findSymbol(path, content, symbol)` searches differently by file type:

- In a TS/JS file it looks for a declaration (`Name`, `Class.member`, `Class#member`; a trailing call
  is dropped), then a string literal holding the symbol as a whole word, then a reference. It never
  matches an occurrence that is only in a comment.
- In any other file it looks for the whole word outside that language's comment lines. A markdown
  heading or `*` bullet is text, not a comment.

`testTitlesOf` reads the literal titles of `it(`, `test(`, `describe(` and `suite(` calls. It counts
a generated title and never guesses one.

**What the gate accepts, the judge can read.** The gate and the obligation judge ask the same reader
over the same kinds of sources, so they cannot disagree on what a locator names or whether it is
there.

- The gate asks through one function, `lookupAtGate` (`governance/core/obligation-ledger/evidence-checks.ts`).
  It looks in the written files, the bytes read at submit and the typed listing taken at submit.
  Conformance, work citation, attestation, and the line, quote and named-test checks all call it.
- The obligation judge that read each citation as an excerpt is retired
  (`_plans/design-review-rework/verified-review-cycle.md` 11.4); the claim verifier reads a
  claim's files through the same reader (`readFiles`, `pathsToVerify`).

The other citation callers are on the reader too:

- the review-protocol anchors;
- the design, detailed-design, release-plan and developer gates;
- intake and cr-intake;
- run-analysis, where a commit missing from the clone gives `found: null`;
- the gate history.

Two specs hold the rule:

- `apps/api/test/unit/shared/citation/contract.spec.ts` registers the real contracts. For each
  contract that declares `answersObligations.citablePaths`, it puts hand-listed anchors through the
  gate's acceptance, `lookup` and a non-empty `excerptOf` together. `plan.yaml#P1.S5` is one of the
  anchors. The developer's bare paths are only checked to exist.
- `d-rows.spec.ts`, in the same folder, gives each of the plan's D1–D20 disagreements one input and
  one answer.

A new citable file gets its anchors in the contract spec. New code that reads a citation goes through
`citation/index.ts`, never through a parser of its own.

### Keeping it shared: `rogo/use-shared-primitives`

`eslint-rules/use-shared-primitives.js` refuses a new local copy of a shared helper. Its tests are
`use-shared-primitives.test.js`, run by `pnpm test:eslint-rules`, and it is configured in
`eslint.config.js`. Outside the homes, it reports four things:

- A function declaration, or a `const x = (…) =>` or `function` binding, named `clip`, `clipped`,
  `cut`, `bounded`, `shortened`, `truncate`, `oneLine`, `collapse…`, `isRecord`, `isPlainObject`,
  `isObject`, `escapeRegex`, `sleep`, `slugify`, `messageOf`, `errorText`, `normalize…Path` or
  `underAnyPrefix`. The body does not matter: a local name that only delegates is still a second
  name for one helper.
- An inline `e instanceof Error ? e.message : String(e)`. A template or a string literal as the
  fallback counts too, and so does the negated test.
- A `createHash(…)` call, including `crypto.createHash(…)` and an aliased import.
- A markdown heading regex, as a literal or a `RegExp('…')` string. That means `^#{`, or `^#+` or
  `^##` before a blank, optionally after a group opener or an indent. A lone `^# ` is not flagged,
  because it is as often a shell or YAML comment.

Some files are outside the rule: the homes themselves; specs and test helpers (`*.spec.*`,
`*.test.*`, `apps/*/test/**`, `packages/*/test/**`, `__fakes__/`, `__fixtures__/`), which pin or fake
the copies on purpose; and the frozen surfaces, whose copies are never migrated.

A copy that must stay is listed in `SHARED_PRIMITIVE_EXCEPTIONS` in `eslint.config.js`. That is the
one list. Each entry is `{ files, keep, reason }`:

- `files` names single files; globs are not allowed.
- `keep` is a flagged name, or one of `inlineErrorMessage`, `createHash` or `headingRegex`.
- An entry with no `reason`, or a `keep` the rule would never report, is a config error.

Read the list there; each entry carries its reason, so it is not copied here.

Some copies stay without an entry, because the rule does not flag them:

- `structured-contract/prose-cut.ts`, the committed `plan.yaml` summary's bytes;
- `agent-trace-redaction.ts` `boundBytes`, which counts bytes;
- `GitBaseMoves.ts` `within`, which never rejects;
- `transcript-files.ts` `claudeProjectSlug`, which mirrors Claude Code;
- `@rogo/audit-events`' `capText` and `capList`;
- the canonical-JSON copies listed in `content-digest.ts`'s header;
- `instanceof Error` reads whose fallback is not `String(e)`.

### The Phase 0 baselines

Before any copy moved, its output was pinned, so a move that changes an answer shows up. There are
four sets, each with its specs and a fixture folder:

| Set | Specs | Fixtures | What it pins |
|-----|-------|----------|--------------|
| Helper families: api, packages, editor bridge | `apps/api/test/unit/shared/helper-baseline/{text,struct}-*.baseline.spec.ts` | `apps/api/test/fixtures/helper-baseline/` | Every copy in a family, run over one fixed input set: empty, `max <= 0`, exactly `max`, CRLF, a trailing newline, non-ASCII, `..x`, the root, a trailing `/` and `\` |
| Helper families: web | `apps/web/test/unit/helper-baseline/*.spec.ts` | `apps/web/test/fixtures/helper-baseline/` | The same, for the web's copies |
| Byte identity | `apps/api/test/unit/shared/byte-identity-*.baseline.spec.ts` | `apps/api/test/fixtures/byte-identity/` | Bytes that are stored or compared: digests, canonical JSON, slugs and UUIDs, schema-issue refusal text, the intake decision fields, the `plan.yaml` summary |
| Gate corpus | `apps/api/test/unit/governance/gate-corpus.baseline.spec.ts` | `apps/api/test/fixtures/gate-corpus/` | Every gate that reads a citation, over the CR-3 fixtures: accept or refuse, with the findings, per locator. `d-rows.json` holds the D-rows |

Each row is one site, `<repo-relative file>:<function>`, with a `run` function. While the copy
exists, `run` calls it: imported if it is exported, or cut out of its module by
`apps/api/test/_helpers/extract-function.ts` if it is private. When a copy is deleted or replaced,
its row's `run` switches to the shared helper, called with that site's own parameters (its cap,
marker, noun or fallback). The stored output must still match. A row whose output moves is either a
change the plan lists as intended or a bug. For an intended change, rewrite the fixture, and its git
diff is the list. Never delete a row or a fixture entry to make one pass.

`ROGO_BASELINE_WRITE=1` rewrites a fixture from what its rows return now.

- In `apps/api`: `ROGO_BASELINE_WRITE=1 pnpm exec vitest run --project default <spec>`.
- For the web: `ROGO_BASELINE_WRITE=1 pnpm --filter @rogo/web exec vitest run test/unit/helper-baseline`.
  A filtered run never writes there.
- The gate corpus also needs `pnpm exec biome format --write test/fixtures/gate-corpus` afterwards.
  The helper families format their own output.

Review the diff before keeping it.

---

## Data Flow — CR Lifecycle

```
User creates CR (UI → API → DB)
         │
User starts workflow (API → Temporal)
         │
         ▼
┌─ CR Workflow (Temporal) ─────────────────────────┐
│                                                   │
│  1. Create worktree + feature branch              │
│         │                                         │
│  2. Design ──→ Design Review L1                   │
│         │                                         │
│  3. Planning ──→ Plan Review L1                   │
│         │                                         │
│  4. For each phase:                               │
│     ┌─ Phase Workflow (child) ──────────────┐     │
│     │  Planner → Developer → Verification   │     │
│     │  → Code Review (it fixes; another     │     │
│     │  agent approves) → Commit → Close     │     │
│     └───────────────────────────────────────┘     │
│         │                                         │
│  5. Final checks ──→ Deploy preview               │
│         │                                         │
│  6. Integration Review ──→ try it, decide         │
│         │                                         │
│  7. Merge (or push-only), cleanup worktree        │
│                                                   │
└───────────────────────────────────────────────────┘
         │
Events stream to UI in real-time throughout
```

---

## The CR store

Every fact about a change request has **one writer and one reader**: the CR store, `ICrStore`
(`apps/api/src/change-requests/core/ports/CrStore.port.ts`; `_plans/one-cr-store.md`). Where each
fact sits, the fencing and how to add one: `_docs/storage-layer.md`, "Facts, projections and stores
kept separate" and "Adding storage".

- **One document per change request.** The small facts — progress, asks, runs and rounds, phases,
  redos, step-ins, inputs, evidence entries, the stop point, … — are one versioned document,
  `CrView` (`@rogo/api-schemas` `change-requests/cr-view.ts`) in `change_requests.cr`. It changes
  only by `apply` / `applyChanges` with a `CrChange` from a closed union, each kind with one pure
  rule (`core/domain/cr-store/apply*.ts`) that the Postgres adapter and the fake both run. Larger or
  shared data are the port's child collections (attempts, leases, transcripts, the outbox, a
  repository's decisions); what spans change requests is its `index`.
- **Every write is fenced** by the generation (only `recoveryStarted` moves it), the operation id
  (its receipt: a repeat applies once) and the version (a stale one is refused with the current
  document), and commits the document, its index columns, its outbox rows and its durable event in
  one transaction.
- **The workflow keeps only ids.** It holds `crId`, the generation and the document version it
  last applied, and decides its progress in memory with the pure core transitions. Every
  transition is the activity `applyCrChangesFn` (`infrastructure/temporal/activities/cr-progress.ts`):
  the checkpoint's changes as one `progressAdvanced`, fenced by that generation and version, op id
  `progress:<crId>:g<generation>:s<seq>`, returning the progress slice the workflow decides on next.
  Every new run — a start, a continue-as-new, a recovery's restart — reads first
  (`readCrProgressFn`), so a continue-as-new carries ids only. The progress names no attempt: a
  step's output is read by where the store placed its accepted attempt (run, phase, round, seat),
  never by recency or by a list of record ids (`loadStepOutputsFn`). `WORKFLOW_VERSION` 10
  (`workflows/version.ts`).
- **Git and the file system hold exports.** The CR folder is written from stored revisions, per
  delivery, from the change request's outbox (`ICrFolderExport`); `_rogo/decisions/` from the
  repository's decisions. Nothing reads them back as a source.
- **The fence.** `rogo/cr-facts-through-the-store` (eslint) reports a reach into a CR table from
  anywhere in `apps/api/src` but the store's adapter.

## Run history — run · step · round

Every activity record says which run, step, round and seat it belongs to. The workflow decides
it, the executor stores it, and no reader works it out again from JSON, timestamps, paths or
activity types. Runs, their steps and rounds are the CR store document's `runs` (with
`currentRunId`), and each attempt's placement is on its `activity_records` row — `run_id`,
`round_id`, `seat_kind`, `seat_key` and the link `step_key`, `run`, `round`, `seat` — written only
by the store (`_docs/storage-layer.md`, "Run history").

```
change request ── currentRunId
└─ run 1, 2, …
   └─ step            a workflow step the run reached
      └─ round 1, 2, …
         ├─ step      a child step: implementation → phase-<n> → the phase's steps
         └─ record    one per attempt of one seat
```

### Identity

- **Run** — one per start-over. A first start opens run 1. A restart from the first step ends
  the run (`restarted`) and opens the next. A stranded reset ends the run (`stranded_reset`), and
  the draft's next start opens the next. A mid-step redo, a resume and a `recover_cr` from a
  later step stay in the run.
- **Step** — a workflow step, as `CrState.steps` holds it. Its key is the step id, with no cycle,
  activity type or seat in it.
- **Round** — a step starts at 1. A send-back advances the round. Redo clears the selected
  step and everything after it, so the replacement starts at 1.
- **Seat** — who worked inside a round: `single`, `panel_member` or `panel_consolidator`, with a
  `seat_key`. A gate's producer, validators and reviewer are seats of one round; so are a
  panel's members and its consolidator.
- **Attempt** — the record. A resume, an answer or a carry-on opens a new record in the same
  round. A Temporal retry updates the same record (`attemptNumber`).

### Nesting

Steps nest where the workflow nests them. Implementation's round holds one `phase-<n>` step per
phase, and each phase's round holds that phase's steps. A phase step is keyed by the phase's
**number**, not its id, so "Phase 1 · Developer" stays one step across a re-plan; each round
keeps the `phase_id` it ran for. `CrState.rounds` uses the same path: `<stepId>`,
`<implStepId>/phase-<n>`, `<implStepId>/phase-<n>/<stepId>` (`roundPathKey`). The intake record
is the one record outside runs and rounds.

### Run is not generation

`generation` counts Temporal executions and scopes ids (workflow ids, the document's `phases` and
`evidence`). A recovery redo bumps it; an in-workflow redo does not. The run scopes history.
They are different numbers, and each keeps its job.

### Redo

Redo keeps the upstream steps. The workflow clears the downstream counters and the CR store
removes the corresponding steps, rounds, attempts and their documents when it stamps the reset.
The doer, reviewer and UI read the remaining work normally. Resume keeps the current round.

### Who writes what

- **The workflow tells.** `CrState.run` comes from the start input. `CrState.rounds` is bumped
  where a step begins a cycle of work. Every activity input carries the run, the step path with each level's
  round, `openedBy` and the seat, beside `cycle`.
- **The executor places.** `IRecordPlacement.place` (`CrStoreRecordPlacement`) runs in the
  attempt's start through the CR store (`ICrStore.attempts.start`). It creates the steps and rounds
  along the path that are not there yet. A round's facts are set by its first placement.
- **`openRun`** runs at a start and a start-over, idempotent by its cause: one run per first
  start, one per start-over redo request. Its number goes into the workflow's start input.
- **`restart-stranded`** only ends the current run (`endRun`). It opens none.
- **Readers** ask `IRunHistory` (`CrStoreRunHistory`). Run history is never read to decide what
  runs next; that is the progress. A step's accepted attempt is checked against its placement
  before its output is read ("The CR store" above).

A restart keeps every earlier run. Its records, tickets, transcripts and document revisions stay
readable, closed; nothing in the new run reads them. Legacy review threads live on the reviewer
record that opened them (`activity_records.review_threads`, never written by live code) or in
the document's `reviewThreads`.

---

## Cross-Cutting Concerns

### Next actions
What can be done with anything that waits, and what each choice keeps or drops, is one feature:
`shared/core/next-actions/` (the registry, `NextActionsService.offers` / `act`, the version fence),
each subject registered by its own domain (`<domain>/core/next-actions/` pure policy and catalog,
`<domain>/features/next-actions/` its reader and executors, wired in
`infrastructure/next-action-subjects.ts`). The CR page, the Dashboard, the Dispatcher, the intake
and work item pages and the MCP tools (`next_actions`, `act`) all show and act through its
`ActionOffer`s; the lint fence `rogo/next-actions-through-the-feature` refuses a second producer.
Read `_docs/features/next-actions.md`.

### Repository checks — one runner, one limit rule

A target repository's own checks (install, lint, typecheck, test, its required and document
scripts) run through one owner, the verification runner (`IVerificationRunner`,
`ChildProcessVerificationRunner`), wherever they run: the developer's completion check and a
document script (`completion-workspace.ts`), `local_verification` (`agents/system/verify.ts`), a
reviewer's `run_check`, and the base run beside the design steps (`base_verification`,
`_docs/mvp_design_workflow_engine.md` §2.5.3).

- **Gate selection** (`core/domain/verification-policy.ts`): the base run, developer completion,
  `run_check completion` and phase `local_verification` prefer the repository's `check:quick`.
  Final `local_verification` runs `check` and its required managed scripts, including the
  accumulated deferred-spec manifest. A quick pass cannot substitute for the final gate: each
  receipt and cached result binds the selected command list. Repositories without `check:quick`
  retain `check`, or lint/typecheck/test when neither gate exists. Explicit operator commands
  remain authoritative. `check:all` is never selected automatically.
- **Limits** (`_plans/early-lint-and-lint-limits.md` Phase 1). Each caller resolves one
  `VerificationLimits` value from the change request's frozen settings (`verificationLimitsOf`,
  `resolveVerificationPolicy` in `core/domain/verification-policy.ts`) and hands it on
  `VerifyOptions.limits`; the runner applies each command's (`commandTimeoutMs`, the one rule) and
  decides none. The repository's lint — the `lint` script, or a configured command that runs it —
  gets `review-and-ship.verification.lintTimeoutMs` (50 min, never less than a plain command's);
  every other command the caller's own limit (the completion check's bound, a document script's
  declared one) or `review-and-ship.verification.commandTimeoutMs` (5 min); a required script its
  declared limit or `…requiredScriptTimeoutMs` (20 min). The developer's checks as a whole get
  their budget — each command at its own limit, the install's, a minute (`verificationBudgetMs`) —
  under the `harnesses.headless.completion.repoChecksTimeoutMs` ceiling (2 h); they start only with
  that budget left of the attempt (`…attemptReserveMs`, 10 min, where no budget can be told). Every command's finished line carries
  `durationMs` and `limitMs`, and `verification.command.slow` warns when it used more than half.
- **Running checks, storing their result and presenting it are separate units**: the runner runs
  and reports; the policy interprets (`interpretVerification`); a kept run (`check-fingerprint.ts`)
  or a CR fact (the base run's) stores; the gate, the follow-up or the Planner's section presents.
  The base run is a registered system activity run through the executor (its record is the
  execution, the fact its result, fenced to the run that writes it); its report goes through the
  worktree's delivery chain, which serialises every commit and push on a worktree.
- **A step's tools** (`_plans/model-step-tools/model-step-tools.md`). What a step asks Rogo instead
  of a shell is a *run tool*: an entry (`crRunTool`, `RunTools.port.ts`) naming the run facts it
  reads, listed in its contract's `stepTools`, bound per run by the engine (`withRunTools`) — a fact
  the run lacks refuses the bind before the run starts — and kept to presentation: each calls one
  owner in its domain's core. Git by refs and paths (`diff`, `file_at`, `history`, `read_file`,
  `shared/features/agent-tools/git.ts`); what the change changed per scope (`changes`,
  `core/scope/cr-changes.ts`, `phase-changes-read.ts`); its record (`cr_record` parts,
  `core/deliverables/cr-parts.ts`, the operator's tool too); governance (`document` from the pinned
  superset, `obligations` as the gate holds them, `code_map`, `decisions`,
  `governance/features/agent-tools/`); citations (`check_citation`, `quote_at`, `locate_symbol`,
  `references`, `shared/core/citation-reads.ts`); the dry run (`check_submission`,
  `preview_document`, `check_claims`, `answer_ready_check`, `structured-contract/submission-
  diagnostic.ts`); edits (`restore_file`, `edit_files`, `format_files`, `core/scope/worktree-edits.ts`,
  `exact-edits.ts`); planning (`classify_done_means`, `performer_of`, `release-plan/done-means.ts`;
  `phase_steps`); verification facts (`spec_files`, `verification_facts`); per step (`parts`,
  `panel_items`, `check_disposition`, `phase_changes`, `seams`, `requirement_trace`, `triage_floors`,
  `area_files`, merge_resolution's `conflict`, `preview_resolution`, `check_resolution`). A
  feature's run (cr_intake, merge_resolution) binds only the facts its owner has. Every long answer
  is paged within the harness's result ceiling (`session-tool-pager.ts`); a prompt names only tools
  its run mounts (`prompt-tools-mounted.spec.ts`).
- **A step's own checks** (`_plans/model-step-tools/model-step-tools.md` Phase 6). The developer,
  the code reviews and the change-request reviewer ask Rogo for a check by kind — `completion`,
  `typecheck` (after the repository's preparation; one package by its folder), `prepare`, `lint`
  (or on files), `test`, `spec` (named spec files the spec patterns admit), `stage` (one gate stage,
  read at the base) — through the run tools `run_check`, `check_status`, `check_results`,
  `check_environment` and `base_checks` (`change-requests/features/agent-tools/checks.ts`). A
  reviewer in review and fix and the optional evidence session also have `run_experiment`
  (`features/agent-tools/experiments.ts`): one package script or spec in a fresh offline copy of
  the change request, with optional edits, discarded after the call. The
  request is resolved in code (`core/verification/check-requests.ts`): a file is validated and
  reaches the command as its own argv element (`VerifyOptions.invocations`), never a command
  string. The run-bound owner (`core/verification/check-runs.ts`) runs it in the background under
  the run — opened when the engine prepares the run, closed (its check aborted, a late result
  discarded) when it ends — holds the tree while one runs (`restore_file` refused naming it; the
  submit's completion check and a document script wait, then hold it in turn), and marks a check
  whose tree fingerprint moved `tree_changed`. Only a full `completion` run that passed on an
  unchanged tree is kept under the check fingerprint, so `RepoChecksPassCheck` reuses it at the
  submit; a partial run is information only. A reviewer's checks run guarded (`undoWrites`); the
  developer's, and those of a reviewer that fixes the code, do not. The failure shaping (`formatFailures`, the structured `check_results`,
  terminal escapes stripped) is `core/verification/check-failures.ts`.

### Logging
- Structured JSON, async transport, central sink
- Correlation ID propagated through every layer: API → Temporal → Agent → DB
- Every operation traceable end-to-end by CR

### Auth
- Auth0 JWT on every API request
- Middleware validates and attaches user context

### Health
- `/livez` — liveness: the process serves HTTP; what the compose healthchecks probe
- `GET /api/system-status` — readiness, the one system-status report; `/health` is its second
  transport, behind a machine secret, and no container healthcheck uses it
  (`_docs/environments.md`, "Can this stack process work?")

---

## Deployment — production

Full runbook: `_docs/deploy.md`. Shape only, here:

```
tailscale serve/funnel (TLS, one tailnet hostname)
  └── proxy (Caddy, 127.0.0.1:8080)
        ├── /api/*, /socket.io/*, /livez, /health  → api
        └── everything else                        → web
api, worker    (two containers, one image — apps/api/Dockerfile;
                api serves HTTP + starts/signals workflows,
                worker is the Temporal worker, no published port)
web            (apps/web/Dockerfile — next build → next start)
postgres, redis, temporal (+ UI)
loki, alloy, tempo, prometheus, grafana      (observability, same stack as dev)
backup         (daily pg_dump -Fc sidecar)
```

Same `docker-compose.yml` as dev, with `docker-compose.prod.yml` layered on top
(built images instead of bind-mounted source, `NODE_ENV=production`, every
host port on `127.0.0.1`, `restart: unless-stopped`, Grafana anonymous access
off). Production is mac03 (`prod`) and named instances such as `prod-mac04`
(`_docs/new-prod-box.md`). rogo-admin builds each SHA once and deploys from its
registry by digest; on the box, `rogo-deploy` runs the recipe this repo ships,
`_rogo/deploy.sh` (`_docs/deploy.md`).

---

## Key Boundaries

| Boundary | Left | Right | Contract |
|----------|------|-------|----------|
| UI ↔ API | Next.js | Express | REST + Socket.io |
| API ↔ Temporal | Express | Temporal Client | Workflow/activity types |
| Temporal ↔ Agents | Activity handler | Agent abstraction | Agent interface |
| Agents ↔ harness | Agent | Claude Code / dsh / Codex / Grok (`harnessIdSchema`) | `IHeadlessAgentRunner`, `IAgentSessionRunner`, `IUserSessionLauncher` — one registration per harness |
| Agents ↔ Git | Agent | Worktree filesystem | File I/O |
| API ↔ Events | Event producers | `IEventLog` + existing outbox relay | Durable history before Redis stream delivery |
| Events ↔ UI | Socket.io server | Socket.io client | Room events |
| rogo-admin → instance | the admin's agent on the box | the api | A file: `_<env>/admin/deployment.json`, snapshot `version: 1`, read through `DeploymentSnapshotReader` — never a call |

These boundaries are where interfaces live. SOLID — depend on abstractions at every boundary.

### Security boundary — an instance never calls the admin

A Rogo instance (its api, worker, web and the deploy recipe it ships, `_rogo/deploy.sh`) never
connects to rogo-admin: not its API, its database or its ports. The admin administers: it builds,
deploys, and runs its own agents on the boxes it deploys to (ssh running `move-checkout.sh`,
`rogo-deploy`, the livez reads). An agent on a box belongs to the admin, not to the instance. When an
instance needs data the admin holds, the admin's agent writes it onto the box as a file in the
instance folder, and the instance reads that file. No URL of the admin is configured anywhere an
instance can read it (`_plans/deploy-instances.md`, "Security boundary").

The one handoff today is the **deployment snapshot**. After each deploy and rollback of an
instance, after every passed build, and on every auto-deploy loop pass, the admin writes
`_<env>/admin/deployment.json` atomically (a temp file, then `mv`). The file holds the
instance's id, name, role and track, its last passed deploy, the admin's update state and target,
and the image rows: description, build time, position, eligibility, the instances running each.
It holds display metadata only. Compose binds the `admin/` directory read-only into the api at
`/run/rogo/admin` (`ROGO_DEPLOYMENT_FILE`). There the api's `FsDeploymentSnapshotReader`
(`platform/infrastructure/data/disk/deployment/`) validates it with zod and caches it by the
file's identity, and `DeploymentInfoService` (`platform/core/deployment/`) serves
`GET /api/deployment`. The service marks **Running here** itself, from the api's `DEPLOY_SHA` and
the web's (`webSha`), so the file never claims what the containers run. A missing, malformed or
stale file is an honest `unavailable`, never a failure. Behaviour per environment:
`_docs/environments.md`, "Which instance, which image". `no-admin-address.spec.ts` checks that
the api's configuration and its deployment code hold no admin address and no network client.

### Ask policy and evidence execution owners

`models/core/ask/declarations.ts` registers each purpose once; purpose/catalog compatibility
APIs derive from it. `AskPolicyService` owns selection and capability validation for runtime,
configuration and readiness. Completion adapters prepare immutable route/assignment handles;
answer and repair cannot reread a different assignment. Provider probes/history remain health's
responsibility. Configuration/readiness describe the effective ceiling and conservative capacity
policy, without preflighting an unseen question.

The pure `agent-execution/core/domain/execution-budget.ts` policy reuses `run-caps.ts` and
`HarnessCapabilities.turnCapUnit`. `evidence-preparation.ts` owns immutable selection/wire
requirements; `evidence-tools.ts` owns per-question coverage and metering; `evidence-execution.ts`
resolves that preparation against actual limits and renders its instructions. `ask-conversation.ts`
keeps one JSON validator and one shape-only repair. Subscription failover uses the existing gate,
with each link's own resolved units, limits, context and instructions. Shared session-tool result
serialization bounds only servers that declare a ceiling; legacy tool serialization is preserved.

### Git process execution

`shared/infrastructure/git/GitExecution.ts` is the process's Git construction and execution
owner. Composition supplies `processGitExecution` to adapters; standalone scripts use the same
module instance. `GitAdmission` owns scheduling, `ScheduledGitClient` preserves the public
SimpleGit command/chain interface, `GitProcess` owns raw/batch transport, and `GitRepository`
resolves physical common directories. Git arguments and interpretation remain with adapters.
`GitRawExecution.port.ts` exposes only raw client reads to seed fingerprints and intake; those
consumers receive the owner through composition. The sibling editor bridge reuses this portable
mechanism for its local Git reads, without importing server wiring or business services.

The current process defaults allow eight running commands, two per repository, 512 queued
commands, 128 queued per repository, and a two-minute operation deadline including lookup,
queueing and execution. A caller's shorter deadline wins. These are process limits: the api,
worker and standalone tools each have an allowance. A fresh client shares the same scheduler.
Queued cancellation never starts Git. Running cancellation retains its slot until transport
closure; raw transport terminates the Unix process group and escalates after 500 ms. SimpleGit
uses its supported abort/close protocol. Physical repository lookup is repeated per operation,
with no cross-operation cache, so changed worktree metadata cannot retain an old scheduling key.
The construction fence `rogo/git-through-execution` prevents adapter factories, private pools
and direct application Git starts outside this owner.

### Background assessments and selected evidence

A candidate's overlap score is worked out in sync, from facts, by the decision itself
(`dispatch/core/decide/decide.ts`, `_plans/inline-overlap-scoring.md`): no job, no model, no
stored score. What each change request's changes touch (tables, migrations, the workflow version)
and its committed hunks are read from git in process once per head (`GitConflictResources`).
Dispatcher evaluations enqueue only change-impact metadata and never run its model; the worker
hosts the `ImpactJobService` lifecycle with its own durable ports, identities, quotas and
concurrency limits. `BoundedJobRunner`, claim heartbeats and the scoring poll loop
share only execution mechanics. A poll lease coalesces hints; the durable claim epoch and attempt
receipt fence every result. Worker shutdown aborts and drains both consumers; missed hints and
expired claims recover on polling. One customer's held model leaves another customer's slots free.

CR-owned `SelectedEvidenceDocuments` hydrates exactly the immutable revision or accepted output
named by a selected manifest. It checks ownership and digests, retains the complete bytes and
excludes generated parallel-work sections through the canonical brief reader. Both assessment
consumers use this port. `SelectedSourcePublication` holds canonical source and code-map revision
locks while accepted results are written. Change-impact source identity excludes overlap's churn
window, and includes the selected source and code-map versions alongside its CR/basis/landed head.
Legacy unversioned judgements stay readable but cannot satisfy current versioned facts.

Overlap resources are extracted through the immutable registered resource readers and pure
collision rules. Registry identity generates the deterministic prompt guidance, snapshot extractor
identity and score policy. An extractor failure stays unknown; a malformed model answer cannot
receive a factual floor. Changing policy queues work under the existing daily cap, without a
mass inline re-score. Pending and budget waits remain explicit in reports and design context.

Both `overlap_score` and `change_impact` use the assigned capable Ask execution, full evidence
parts, one declaration/policy and one resolved execution budget. Historical change-impact provider
choices retain their provider, fallbacks, actor and time with an inactive reason; configuration
and readiness show the effective assignment and reject incompatible new choices. Unread choices
fail closed. The `rogo/ask-through-policy` fence keeps declaration selection and effective-limit
arithmetic at these owners; the Git construction fence remains in force.

### Runtime observations and sweep ownership

`shared/core/sweeps/SweepRunner.ts` owns registration scheduling, overlap, wake timing and bounded
stop/drain through injected timer/observer contracts. `run-context.ts` is the process composition
facade; existing `withSweep` delegates to the same root-span execution owner. Domain leases and
per-run heartbeats remain with their existing owners. `sweeps-through-runner` fences alternate
process-maintenance intervals with named lifecycle exceptions.

`platform/core/runtime-diagnostics` owns operation observations and timestamped Node/database
snapshots. Node observability and PostgreSQL adapters collect them; metrics/readiness only read.
Dispatcher API stages report facts/lookup/enqueue/acting, while worker assessment consumers report
actual evidence/model stages. Shared Git execution and non-Git process-start adapters publish to
the same sink. `DatabaseRuntime` alone constructs application pools and Prisma clients; its safe
adapter/query-codec facade is the explicit connection-free exception. The
`database-through-runtime` fence prevents competing production factories. Diagnostic resources
start once in shared API/worker composition and stop before runtime-owned pools close.

### Stop-point provenance and explanations

The CR store owns the selected stop's immutable source (`control.stop.source`); admission records
repository policy, an explicit manual selection records its actor, and legacy data stays unknown.
Workflow inputs and recovery carry the saved fact. A replay patch selects the corresponding park
cause; current Dispatcher settings never enter deterministic workflow decisions.

`change-requests/core/next-actions/stop-point.ts` owns the pure explanation policy. Its readers
combine the stored source/arrival with live Dispatcher state, pause and existing release/admission
facts. Agent facts, park offers, CR UI, Delivery and Dispatcher findings consume that typed result.
The published stop-explanation port serves cross-domain readers. Existing next-actions and
admission remain command authorities; an enabled Dispatcher does not promise release.
