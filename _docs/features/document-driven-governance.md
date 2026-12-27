# Document-driven governance — the `_rogo` document schema

**Status**: implemented · **Updated**: November 7, 2026

The frontmatter every authored document under a target repository's `_rogo/` carries.
One schema for all of them; `kind` selects the body contract. This is the schema
`packages/api-schemas/src/governance/documents.ts` parses and `pnpm documents:lint` enforces.

The documents are one of the instruments a target repository authors to govern Rogo's work
— the other is its code map ([`code-map.md`](code-map.md)). Rogo compiles them, selects the
ones an activity must see, delivers them into the prompt, records what was delivered, and
gates the activity's output on them. The code lives under
`apps/api/src/governance/core/document-driven-governance/` — see §"Where the code is".

Built under [`_plans/_archive/rogo-document-catalog.md`](../../_plans/_archive/rogo-document-catalog.md)
(Phases 1–5: schema + compiler + lint, selector + profile, delivery, prompts, conformance gate)
and [`_plans/documents-audit/audit-pipeline-mvp-composition.md`](../../_plans/documents-audit/audit-pipeline-mvp-composition.md)
(Phase 2: the `documents.delivered` audit fact; Phase 7: the reviewer's attestation of the
producer's conformance rows), then per obligation under
[`_plans/design-review-convergence.md`](../../_plans/design-review-convergence.md) (Phase 7: the
obligation ledger — §"The obligation ledger"), then per design level under
[`_plans/design-review-rework/design-levels-adoption.md`](../../_plans/design-review-rework/design-levels-adoption.md)
(the authoring rule, stage tags, one tick per obligation, notes passed down — §"The authoring
rule", §"Stages", §"What a reviewer re-checks", §"Levels — each doer at its own level").

Original rationale and the decisions behind the fields:
[`_plans/_archive/constraints-catalog/doc-schema.md`](../../_plans/_archive/constraints-catalog/doc-schema.md)

---

## Service ownership across models

Rogo's canonical SOLID/service-ownership standard is
[`std.solid-in-run-services`](../../_rogo/standards/solid-in-run-services.md). Its historical
id and filename are preserved; its source scope now covers all production roots, not only
run services. The architect is explicitly included. Every model receives the same delivered
obligations through the existing document profile and ledger, independent of personal skills.

- Items 1-5 keep the five SOLID principles at each level's altitude.
- Items 6-8 make the architect inspect existing capabilities, assign policy authority and
  identify the shared owner of required guarantees, citing its Service boundaries section.
- Item 9 makes detailed design/planning carry replacements into removal or delegation.
- Item 10 makes code review verify that changed consumers use the agreed owner.

Reviewers attest their producer's pinned obligation list; they do not invent another service
checklist. This adds authored policy, not a new model-specific gate. Existing claims about the
code remain subject to claim verification, and missing/disputed answers use existing gates.

AGENTS.md and CLAUDE.md point direct editing sessions to the same standard and the repository's
plan-progress rules. A governed CR's structured plan and CR-store progress remain authoritative;
generated exports are not edited to imitate a personal Markdown plan-management skill.

`skills/rogo-documents/SKILL.md` carries the onboarding guidance for other repositories. An
authored `_rogo/` standard governs its own repository; it does not silently install policy in
other repos. Existing CRs retain their pinned document profile until the normal refresh path
selects a new one. Probe the actual delivered list, including cap truncation, for every stage.

## Frontmatter

```yaml
---
# ── identity ──────────────────────────────────────────────────────────────
id: arch.high-level                  # 1-4 dot-joined kebab segments, <=80. Declared, never path-derived.
title: High-level architecture — layering and boundaries
description: How the api, core and infrastructure layers may depend on each other.   # <=200 chars
kind: architecture                   # rule | architecture | standard | checklist | reference
status: active                       # draft | active | deprecated | superseded      (default: draft)

# ── subject ───────────────────────────────────────────────────────────────
concerns: [architecture, boundaries] # >=1, closed vocabulary

# ── routing ───────────────────────────────────────────────────────────────
activities:                          # activity → what it must do with this document (prose)
  designer: >                        #   key: exact activity type | role
    Place every new component in one of the three layers named in Constraints.
    State which, and cite the port it goes through.
  reviewer: >
    Reject the design if any component reaches infrastructure/ without a port.
  developer: Follow the layering. Never import infrastructure/ from core/.
excludeActivities: [request_intake]  # evaluated last, always wins
functionalAreas: [invoicing]         # code-map ids (_rogo/functional-area-list.yaml), any level; reaches every functional area below AND above.  [] = repo-wide
paths: ['apps/web']                  # literal directory prefixes (no globs). [] = not file-scoped
excludePaths: []
requestKinds: [feature, change]      # bug | feature | change | chore.  [] = all
minRigor: full                       # minimal | full.  Binds only where the code map declares it.

# ── force ─────────────────────────────────────────────────────────────────
severity: blocking                   # blocking | advisory | info                   (default: advisory)
modality: must_not                   # must | must_not | should | should_not        (kind: rule only)
evidence: cite_file                  # none | cite_file | name_test | quote_line    (default: cite_file)
answeredInWork: true                 # answered in the design / plan itself            (default: false)
level: judgement                     # judgement | non-blocking — untagged items' level (default: severity decides)

# ── delivery ──────────────────────────────────────────────────────────────
delivery: summary                    # inline | summary | reference                 (default: inline)

# ── reviewer aid (optional) ───────────────────────────────────────────────
remedy: Move the query behind a repository method in a domain's apps/api/src/<domain>/infrastructure/.
denyHint: Raw SQL found outside the repository layer; cite the file you moved it to.
examples:
  good: [apps/api/src/change-requests/infrastructure/data/prisma/PrismaCrSnapshotService.ts]
  bad: []
check:
  runner: allowlisted_script         # allowlisted_script | path_exists | glob_absent
  script: lint:style                 # must be a key in repository.settings.verification.scripts

# ── lineage (optional) ────────────────────────────────────────────────────
replaces: [arch.layering-old]
supersededBy: null
owner: platform
authority: SOC 2 CC6.1
---
```

---

## Fields

| Field | Required | Values | Purpose |
|---|---|---|---|
| `id` | ✔ | 1–4 kebab segments, ≤80 | Permanent handle. Declared, never derived from path — a moved file must not dangle every reference to it. |
| `title` | ✔ | ≤120 chars | Names it in the index and every delivered block. |
| `description` | ✔ | ≤200 chars, third person | With `title`, all a `reference`-tier consumer sees. Capped so it stays a routing key, not a summary. |
| `kind` | ✔ | see below | Selects the body contract. Does **not** affect routing or binding. |
| `status` | default `draft` | `draft` `active` `deprecated` `superseded` | `draft` delivers but is forced to `info` severity — the safe bootstrap path. |
| `concerns` | ✔ (≥1) | closed vocab | What it is **about**. Subject routing, contradiction detection, coverage gaps. |
| `activities` | ✔ (≥1) | map of activity → instruction | **Who** reads it and **what they must do with it**. Key: activity type or role. Value: prose, ≤500 chars, written to that activity. The instruction is rendered verbatim into that activity's prompt beside the document. A key expanding to zero activities is a compile error. |
| `excludeActivities` | default `[]` | same tokens | Negative selector. One exclusion beats six inclusions and survives a roster change. |
| `functionalAreas` | default `[]` | code-map ids, any level (the central list `_rogo/functional-area-list.yaml`) | **Where** in the product. A document bound to a functional area reaches a change request classified at it, at any functional area below it, or at any above it — the ones it meets; never a sibling. `[]` = repo-wide. The only scope axis that works before a diff exists. |
| `paths` / `excludePaths` | default `[]` | literal directory prefixes, or one exact file path (no globs — `read_scope` set the idiom) | File scope, matched once the change's files are known (§"Delivery: the documents that apply"). Exclude always wins. |
| `requestKinds` | default `[]` | `bug` `feature` `change` `chore` | `[]` = all. |
| `minRigor` | optional | `minimal` `full` | Binds only where the code map declares that process floor. |
| `severity` | default `advisory` | `blocking` `advisory` `info` | Gate consequence. Default is advisory so a fresh catalog cannot wedge a repo. |
| `modality` | `rule` only | `must` `must_not` `should` `should_not` | RFC 2119 strength, rendered UPPER-CASE. Orthogonal to `severity`. |
| `evidence` | default `cite_file` | `none` `cite_file` `name_test` `quote_line` | What a `holds` answer's locator must be, for every obligation of the document: one existing repo path (`cite_file`, checked against the worktree), a test name (`name_test`), or `path:line — quoted text` (`quote_line`). Meaningful wherever an obligation is owed an answer (every level but `guideline`). |
| `answeredInWork` | default `false` | `true` | Every obligation of the document is answered in the work itself — a design or a plan *says* the answer — so a designer's or a planner's `holds` cites what its submit writes (`<CR docs dir>/design/design.md#Side effects`, `<CR docs dir>/plan.yaml#P2.S3`), never existing code. An item tagged `[in-code]` is answered by existing code, as without the field. Read for the `designer` and `planner` keys only (`WORK_ANSWERING_KEYS`, `select.ts`): any other activity, the coder included, is delivered the document without it. See §"Answered in the work". |
| `level` | optional | `judgement` `non-blocking` | The level of every obligation of the document that carries no level tag of its own — a rule's statement, an empty list's `#1`, an untagged item — in place of the one `severity` and `modality` give (verified-review-cycle 4.5). `must`, `explain` and `guideline` are what severity and modality already say, so the field takes only the two they cannot; any other value fails the schema and the lint refuses the document. A `draft` document's obligations stay guidelines. Warned on a `reference` (it owes nothing) and on an `info` document (it raises guidelines to owed answers). See §"Levels at every gate". |
| `delivery` | default `inline` | `inline` `summary` `reference` | How much enters the prompt. |
| `remedy` | optional | ≤300 | What to do instead. |
| `denyHint` | optional | ≤300 | The exact sentence the gate emits when this document denies. |
| `examples.good` / `.bad` | optional | ≤5 paths each | Rubric anchors — existence-checked. |
| `check` | optional | see block above | Deterministic verification of the work, where the work is code (the developer); at design and plan it is not checked. `path_exists` / `glob_absent`: `pattern`, one `.gitignore`-style line, against the work's files listed at submit. `allowlisted_script`: `script` must name an **operator-allowlisted** key of `repository.settings.verification.scripts` (`{ <key>: { command, timeoutMs?, install? } }`), never one resolved from the target repo; it runs inside the developer's session. See §"A document's own check". |
| `replaces` | default `[]` | document ids | Rewrite, never delete. |
| `supersededBy` | default `null` | document id | " |
| `owner` / `authority` | optional | ≤120 / ≤200 | Display only. Never gates. |

**Compiler-added, never authored:** `sourceFile`, `bodySections[]`, `statement`, `digest` (sha256 over `id\|statement\|severity\|modality`, first 8 — never rendered into a prompt), `matchedBy[]`.

---

## `kind` and the body

Sections are read **by heading, not position**.

| `kind` | Required sections | Optional | Binding text | Obligations (§"The obligation ledger") |
|---|---|---|---|---|
| `rule` | `## Statement` (one sentence), `## Why` | `## Examples` → `### Do` / `### Don't` | `## Statement` | one: `#1`, the Statement |
| `architecture` | `## Summary` (≤200 words), `## Constraints` | `## Rationale`, `## Details` | `## Summary` + `## Constraints` | one per numbered item of `## Constraints`; `#1` = Summary + Constraints when it lists none |
| `standard` | `## Summary`, `## Conventions` | `## Examples`, `## Rationale` | `## Summary` + `## Conventions` | one per numbered item of `## Conventions`; `#1` = Summary + Conventions when it lists none |
| `checklist` | `## Items` | `## Why` | `## Items` | one per numbered item of `## Items`; `#1` = the Items prose when it lists none |
| `reference` | — | anything | — (never binding) | none |

- `rule` — one obligation a gate can demand a disposition on.
- `architecture` — structures to uphold. Its Constraints, as a numbered list, are its obligations.
- `standard` — conventions for a technology or layer, numbered. A guideline-strength standard is this with `severity: advisory` (its items are `explain`), or with items tagged `[guideline]`.
- `checklist` — numbered items the doer answers one by one, and every reviewer of that doer attests one by one.
- `reference` — information only.

A list item is `N. [level] **Title.** text`, specifics in sub-bullets — the number is the
obligation's id for good, the level tag is optional, the bold title sentence is required
(§"Items, ids and levels").

---

## Vocabularies

Unknown value = **compile error**, everywhere.

### `concerns` — platform baseline

```
architecture   boundaries   api-contract   data-model   persistence   integration
concurrency    state
security       authn-authz  secrets        privacy      compliance
performance    reliability  error-handling observability logging      resilience
testing        style        naming         conventions  dependencies  documentation
accessibility  i18n         ui             communication              process
```

Repo additions in `_rogo/rogo.yaml`: `{ schemaVersion: 1, concerns: [...] }`.

### `activities` — the instruction per activity

The value is what that activity must **do** with the document, in the author's words. Same document, different job per reader:

- designer — how to design against it, and what to cite
- reviewer — what to check, and what is a rejection
- developer — what to follow, and what never to do

It is rendered verbatim into that activity's prompt next to the document. `severity` still decides whether the gate can reject on it; the instruction says how.

A document reaching an activity only by `concerns` match, with no key for it, is delivered with the generic line for its `kind` and `severity` ("must hold — cite where"). Explicit keys are better.

### `activities` — two key forms

| Form | Example |
|---|---|
| exact activity type | `solution_architect` |
| role | `analyst` `designer` `planner` `coder` `reviewer` `verifier` `committer` `closer` |

Live activity types and their roles are whatever `liveActivityTypes()` in
`apps/api/src/change-requests/core/activities/activity-types.ts` returns — the lint checks against it, and
`skills/rogo-documents/schema.md` carries the current table. Roles are the stable tokens;
prefer them.

`designer` is both halves of the design: `solution_architect` writes the high-level design
(components, where each lands, the interfaces between them, decisions, risks — no files) and
`detailed_design` details it file by file. **Role text goes under the activity key of the level it
is for** (design-levels-adoption 3.2; `skills/rogo-documents/schema.md`, "Role text per level"):
`solution_architect:` only what constrains the approach, `detailed_design:` only what shapes an
interface, `planner:` what carries an answer into a step, `coder:` what the code must do, and
`code_review_l1..l3:` what is judged against the diff. A role key — `designer:` (both design
levels), `reviewer:` (every reviewer) — only for text every type in that role needs; the exact type
key wins (`instructionFor`, `render.ts`). Role text is instruction prose and owes nothing on its
own: the numbered items are the list, and their stage tags (§"Stages") decide which level owes
each. The lint warns on implementation detail — timeouts, log lines, spans, per-operation bounds —
under `designer:`, `solution_architect:`, `detailed_design:` or `reviewer:`. A document answered
only by how the code is written — logger calls, label and schema names, fixtures, module and port
layout — carries `excludeActivities: [solution_architect]`, since a shared concern would otherwise
deliver it to the architect (`_rogo/standards/telemetry-conventions.md`).

### `functionalAreas`

Ids from the repository's code map (`code-map.md`): the functional areas its central list
`_rogo/functional-area-list.yaml` defines — or, in a repository still on the older format, the
`functionalArea` its defining folder policies declare. Any level.

A document bound to a functional area reaches every change request whose functional areas MEET
it — above it and below it. Rogo expands the change request's functional areas to every
functional area that meets them, their ancestors and their descendants, before it selects
(`meetingIds`, `resolve.ts`). Down: a document on `billing` is delivered to a change request
classified under `invoicing` or `sending-an-invoice`. Up: a document on `sending-an-invoice` is
also delivered to a change request classified at `invoicing` or `billing`, because a parent
covers its children's code. Siblings never meet: a document on `invoicing` does not reach a
change request classified only at `payments`. Bind a document at the highest level its rule
holds for, not to each child. An id the central list keeps under `formerly` still resolves, to every entry that
lists it, and `documents:lint` prints an advisory to use the current id (never a failure);
write the current id.

---

## Hard rules

1. Unknown `concerns` / `functionalAreas` / `activities` value → compile error. A token expanding to zero activities → compile error.
2. `severity: blocking` + `delivery: reference` → compile error. If it binds, it is in the prompt.
3. No modal verb (`must`, `shall`, `should`, `may`) inside a `rule`'s `## Statement`. Modality is a field, not prose.
4. No all-caps RFC-2119 keyword anywhere in a `kind: reference` document.
5. An axis left empty admits everything. Delivery is the default; exclusion is the deliberate act.
6. Nothing is inferred from filename, folder or body. Folder layout under `_rogo/` is free.

## Delivery: the documents that apply

Every blocking document delivered to an activity whose contract files
`documentConformance` costs a row from it, and a document scoped by nothing
cannot be answered `not_applicable`. So delivery narrows to the documents that
apply as soon as the change's files are known (pipeline-efficiency #12):

- **The committed profile stays the superset.** `documents-profile.json` is
  resolved once at design triage, before any file is known, with every path
  axis admitting. Nothing re-resolves it.
- **Each activity's slice is matched against the files its run is at**, as its
  definition declares (`documentPaths` on `ActivityTypeDefinition`):
  `'plan'` — the plan file's files, the phase's (its own and its steps') at a
  phase step, every phase's at CR level (plan review, the developer, the CR
  reviewer); `'working_tree'` — the phase's uncommitted files, the gate's "Now"
  rule (the code reviewers). An
  activity that declares neither — intake, design, the triages, the release
  planner that writes the plan — gets the superset. A read that fails also
  gets the superset, with a logged warning: over-delivering costs bytes,
  under-delivering hides an obligation.
- **One filter, every host.** `resolveDocumentsForActivity` reads the files
  (the plan through `IPlanFileStore`, the working tree through `GitService`)
  from the run's position — repository, CR, branch, CR docs dir, phase row —
  which the headless gatherer and the interactive session pass alike. A
  producer and its reviewers at the same point are shown the same set, and
  the conformance gate scores the set the prompt showed (both read
  `AgentContext.documents`). What a reviewer attests is not its own slice but
  the producer's stamped obligation list, handed over verbatim (§"The
  obligation ledger"); a claim of a producer from before the ledger on a
  document the reviewer was not shown is owed no attestation
  (`claimsNotDelivered`).
- **Only answering activities are asked for rows.** A contract that answers its
  obligation list declares `answersObligations` (the solution architect, the
  release planner, the developer); the per-activity profile carries it as
  `rowsOwed`. A contract that attests declares `attestsObligations` (the design,
  plan and code reviewers, the CR reviewer); its profile carries the producers'
  lists as `ledgersOwed`. An activity with neither (the triages) is told the
  blocking documents bind its work and the review steps hold the change to them
  — the rendered section's note, the scope lines, and the shared section
  (`_repository-documents-no-rows.md` instead of `_repository-documents.md`;
  the no-rows variant also teaches a reviewer how to attest).
- **Known facts are documents too.** An accepted known fact (`known-facts.md`) is delivered as a
  `reference` document of its functional area, `_rogo/facts/<area>.md`, built from the store for
  the run's repository before that file lands, and replacing the file's copy after it lands
  (`withKnownFacts`, `resolve.ts`). It binds nothing, so no obligation is owed. A `doc_fact` claim
  on it is checked against the store's facts.
- **The lint asks for a scope.** `documents:lint` warns on a blocking, deliverable
  document with no `paths`, `functionalAreas` or `requestKinds`. A warning,
  not an error: a rule that holds everywhere is unscoped by right.

## The obligation ledger

One list between a doer and its reviewers (`_plans/design-review-convergence.md` Phase 7). The
documents delivered to a doer — the solution architect, the detailed design, the release planner,
the developer — are turned into numbered obligations, each level's own (§"Stages"); the doer answers every one, and every reviewer of that
doer is handed the same list, line for line, and attests every answer. A blocking finding then
means "obligation X fails, here is why", the same for every doer/reviewer pair. Nothing in it
branches on an activity type or a harness: a contract is a doer because it declares
`answersObligations`, a reviewer because it declares `attestsObligations`
(`change-requests/core/structured-contract/obligations.ts`).

### Items, ids and levels

An obligation is `{ id, documentId, n, text, title, documentTitle, level, evidence, digest }`
(`@rogo/api-schemas` `governance/obligations.ts`; `documentTitle` is its document's frontmatter
`title`, what a document answered not applicable as a whole folds under on the CR page), extracted per document `kind` (`extract.ts`, the table in
§"`kind` and the body"): a rule is `#1`, its Statement; a checklist, standard or architecture
document has one obligation per top-level item of its list section (`## Items`,
`## Conventions`, `## Constraints`), or `#1` — its binding prose — when the section lists
nothing; a reference has none.

One item parser (`items.ts`) serves the extractors, the lint and `--fix`:

```markdown
## Items

1. [must] **A write says where it lands.** The design names each write, where its effect
   lands and who reads it.
   - The writer and its reader, by file.
   - A write to the database names its table.
2. **A retry is the same write.** A second attempt carries the first attempt's key, so it
   changes nothing twice.
   - The key: `idempotencyKey` in `src/orders/write.ts`, from the request's id.
   - A retry after a timeout reuses the key too.
3. [guideline] **Names say what a thing is.** …
```

Continuation lines are indented and join the item with single spaces; a nested list folds into
its parent's text (each sub-bullet on a line of its own) and is never an item of its own.

**The shape of an item** (obligation-readability Phase 4). An item is read first by a person
scanning a list of obligations, then by the step that answers it. Write every list item in
`## Items`, `## Conventions` and `## Constraints` the same way:

- **A title first.** The item opens, after its number and tags, with `**Title.**` — a bold
  sentence of its own, ending in `.` (or `!` / `?`): a plain-words claim of at most about 8
  words, "A start is claimed once". No code names in the title — no file, table, column or
  function; those go in the sub-bullets.
- **Then at most two short sentences** saying what must be true, in plain words.
- **Then, if needed, sub-bullets** for the specifics: where (the file), the exact names, the
  edge cases. One fact per bullet.
- **An item keeps its number.** Rewriting an item to this shape changes its text, so its digest
  moves (a CR in flight re-owes it); its id never does. A rewrite is never a renumbering.

The title is the line an obligations list shows, with the rest folded behind it
(obligation-readability Phases 2–3). The extractor stamps it as the obligation's `title`
(`splitObligation` in `@rogo/api-schemas` `governance/obligation-title.ts`: the bold sentence
without a final `.`, in plain text); it is never part of the digest, so a record stored before
titles existed still parses, and how a title is cut moves no digest. A rule's title, and an
empty list's `#1`'s, is the document's frontmatter `title`. An item written without a sentence
label still gets a title — a mid-sentence label (`**Label** is …`) or its first sentence, cut
near 80 characters — but the lint refuses it (below).

- **The id** is `<documentId>#<n>`, `n` the author's number — the obligation's handle, so a
  new item goes at the end. A gap is refused (below), so removing an item from the middle
  renumbers the ones after it and changes their ids. The author's numbers are used when every
  item is numbered and none repeats; otherwise items are numbered by position.
- **The lint** (`item-lint.ts`, inside `pnpm documents:lint`) refuses a repeated number, a gap,
  an item numbered 0, numbered and bulleted items mixed in one section, a tag that is neither a
  level nor `[in-code]` (a near miss — `[judgment]`, `[nonblocking]`, `[Must]` — names the level
  meant), two level tags on one item, a `judgement` obligation that states no `To hold:`
  condition (below), and an item that does not open (after its
  tags) with a bold title ending in `.` / `!` / `?` (`hasSentenceLabel`, the same rule
  `splitObligation` cuts the title by — `**Label** is …` and `**Label**: …` are not titles). It
  warns on `[in-code]` in a document that is not `answeredInWork: true`, on a bulleted list (its
  ids are positions, so an insertion renumbers the rest), on numbers out of order, and on an
  item whose lead — its text before the first sub-bullet, title included, continuation lines
  joined — runs past 60 words: the specifics belong in sub-bullets, which the count leaves out;
  and on frontmatter `level` on a `reference` or an `info` document.
  `pnpm documents:lint [path] --fix` rewrites every bulleted list as a numbered one in place,
  keeping each item's position as its number, so no id changes (`fix.ts`); a mixed list is left
  to the author, and so is a missing title — `--fix` never invents one.
- **A fenced block** inside a list section never becomes an item, and its content is left out
  of the item it sits in. `###` sub-headings stay inside their `##` section, and so do the
  items under them.
- **The level** (`level.ts`) defaults to the document's — frontmatter `level` where it is set,
  else what `severity` and `modality` give — and may be set per item with a tag right after the
  marker — `[must]`, `[judgement]`, `[explain]`, `[non-blocking]`, `[guideline]`, lower case:

  | Level | Untagged default | The doer answers | A reviewer | A reviewer's dispute leads to |
  |---|---|---|---|---|
  | `must` | a `blocking` document | `holds` + evidence, or `not_applicable` + reason (never `not_followed`), or its document `waived` | attests it | the work sent back |
  | `judgement` | frontmatter `level: judgement` | as a `must`, and `not_followed` + reason is allowed | attests it | the work sent back — only through a blocking finding whose `toHold` a later check can test; one without is refused |
  | `explain` | an `advisory` document; a `rule` with modality `should` / `should_not` | `holds` + evidence, or `not_followed` / `not_applicable` + reason | attests it | a condition naming it (a send-back where the verdict has no conditional) |
  | `non-blocking` | frontmatter `level: non-blocking` | as an `explain` | owes no row; may dispute it | nothing: a note on the record, never on the failed list |
  | `guideline` | an `info` document; every `draft` document, whatever its tags or `level` | nothing — listed | never attests it | nothing |

  A `judgement` obligation states the condition it is held to, on a line of its own that opens
  `To hold:` — a sub-bullet of an item, a paragraph (or line) of a rule's Statement — saying what
  a later check tests: the spec that keeps it, a file that must exist, a claim. The lint refuses
  one without (`statedToHold`, `to-hold.ts`): a judgement no check can test blocks nothing, so it
  is `[non-blocking]` or it goes.

  ```markdown
  3. [judgement] **Shared code holds only what every harness needs.** A file under the shared
     folder serves more than one harness.
     - To hold: each `files[]` path under `harnesses/acp/` has a change entry naming the
       harnesses that use it — two, or one and an accepted decision.
  4. [non-blocking] **What is worth counting or timing.** The design names the metrics it adds.
  ```

- **Digests.** Each obligation carries `sha256(id|level|text)` (8 hex), so a reworded or
  re-levelled item is a visible change; rewrapping a paragraph is not. The `title` is not in
  it. A list's `ledgerDigest` is `sha256` over its ordered `id:digest` lines (16 hex,
  `ledger.ts`).

### The authoring rule — only what can be verified

An obligation is one of two things (design-levels-adoption 3.1; the full rule, with where each
kind of item goes, is `skills/rogo-documents/schema.md`, "The authoring rule"):

- **(a) a fact a central check decides** — a claim about the code, a locator that must resolve, an
  id that must trace to the level above, a spec that must pass. The doer's submit and every
  reviewer run the same registered check (§"Levels — each doer at its own level");
- **(b) one yes/no question the reviewer judges**, answered with a cited place.

So no item asks for a table (§"No table answers"), no item asks two things, no `judgement` lacks a
testable `To hold:` (§"Items, ids and levels"), and each item names the one stage it applies to
(below). Implementation detail — timeouts, log lines, spans, per-operation bounds — is always
`[code]`. Prefer deleting an item to adding one: an obligation that cannot be reliably verified
costs a round and trust every time it is judged.

### Stages — one document, one list per level

A document is delivered on its concerns and keys to every step that matches, so its items would
reach every level alike. A stage tag gives each level its own list (design-levels-adoption 3.4;
`governance/core/obligation-ledger/stage.ts`): `[architect]`, `[design]` or `[code]`, beside the
level tags, lower case, at most one per item, either order (`3. [code] [must] **…**`).

| Stage | On the list of | Declared by |
|---|---|---|
| `architect` | `solution_architect` and `design_review_l1..l3` | the architect's level |
| `design` | `detailed_design`, `release_planner` and their reviews | the detailed design's and the planner's levels |
| `code` | `developer` and `code_review_l1..l3` | the developer's level |

- **Untagged is every stage**, as before stages existed. A tagged item is kept only on its stage's
  lists: extraction takes the step's stage from its level declaration (`stageOfActivity`,
  `core/levels/levels.ts`), stamped as `obligationStage` on each delivered profile entry where the
  slice is selected, so the ledger imports nothing of change-requests. An activity of no level
  (an analyst, and `cr_reviewer` on a change request that froze the retired final review) gets
  every item.
- **The number is the same on every list** — numbering counts every item, tagged or not — so
  `check.side-effects#3` is one obligation wherever it is owed, and a list whose items are all
  another stage's owes that step nothing (not even `#1`).
- **The stage changes which items are owed, never which documents are delivered.** An item of
  another stage still appears in the document's inline body in the prompt; it is only off that
  step's obligation list.
- **The digest** of a tagged item appends `|stage:<s>`; an untagged item keeps the digest it had,
  so a document that uses no stage tag keeps every digest.
- **The lint** refuses an unknown stage tag or a second one on an item, and warns on implementation
  detail in an `[architect]` or `[design]` item (pointing to `[code]`).
- **The checklists.** `check.side-effects`, `check.observability-design` and `check.harness-change`
  keep every item's number and meaning as one `[code]` claim code review judges against the diff;
  each design level gets one question at the end (side-effects #8 `[design]`, observability #12
  `[design]`, harness-change #13 `[architect]` and #14 `[design]`).

### No table answers

An item once asked for its answer as a table (verified-review-cycle 4.2): an `Answer: table —
<columns>` line, answered by the detailed design `holds` with `rows`, each cell checked. That is
retired (design-levels-adoption 6.2). An obligation is one fact a central check decides or one
yes/no question the reviewer judges (`skills/rogo-documents/schema.md`, "The authoring rule"), so:

- **The lint refuses a table item** (`item-lint.ts`) — any item with an `Answer:` line, at any level.
  No document has one: the three checklists that did (`check.side-effects`,
  `check.observability-design`, `check.harness-change`) ask each design level one question, and
  every check their tables asked for is a numbered `[code]` item code review judges against the diff.
- **Every doer answers with plain rows.** No tool schema carries `rows`. A detailed design stored
  before still parses with them (`storedTableDocumentConformanceSchema`), and a revise of one
  carries them from its base through the merge (`carriedTableDocumentConformanceSchema`, the
  detailed design's submit schema — never advertised). Nothing reads them; they stay in the
  answer's digest (`answerDigest`) only where given, so a confirm made on one does not lapse for
  being read again.
- **Requirements declare their proof** (principle 7). Execution proof may name specs; inspection
  and analysis remain valid where declared and do not require an invented test file. The specs a change
  is held to are the test decision's cases (`test_determination`, decided once after the detailed
  design: reused, strengthened and added tests by spec file and title) — on a definition frozen
  before that step, the detailed design's `verification` entries' `specs` — or, where neither ran
  (`minimal`), the plan steps' `verifies` beside their specs. One central check, `code.requirement-specs`
  (`structured-contract/checks/requirement-specs.ts`, design-levels-adoption 7.2), reads them at
  the developer's gate and is shown to code review: a named spec missing from the work is flagged
  (always right), one present but on no verification manifest is not checked, one on a manifest is
  clear. It is advisory; code review's own rule refuses an `approve` at the plan's last phase while
  a named spec is missing (`design_test_missing`, naming the requirement and the path), an earlier
  phase's is not.

### Completion conditions and saved evidence

The obligation ledger remains the owner of document obligations. Completion also includes the
declared requirement, plan, verification and scope conditions that apply at that transition;
these are not fabricated ledger findings. Source adapters prepare their evidence for the common
pure assessor (`mvp_design_workflow_engine.md` §6.6.11). The frozen declaration names sources and
policy revision, and each saved condition names its original source/revision, proof and owner.

`code.requirement-specs` retains its findings and items. A named due spec missing from the work
blocks C11; a spec present without readable manifest coverage remains advisory. Earlier-phase
proof is explicitly not yet required. Unreadable applicability is unavailable, and an
inspection/analysis-only proof is distinguished from execution that has not run. Registered
checks share their existing mandatory/advisory admission with the recorded-check adapter; this
does not promote every `not_checked` result to blocking. Advisory checks still need calibration
before promotion.

Review, phase close and aggregate approval consume the same exact accepted deliveries and
current source receipts. Modern managed proof names its saved execution record, includes required
command coverage and revalidates the actual candidate/settings/fingerprint. No newer successful
attempt or earlier quick receipt silently substitutes for it. A changed input needs applicable
fresh proof. Older definitions use named compatibility readers rather than a blanket fallback.

A submission may be accepted while completion remains blocked. A review cannot approve an
applicable unresolved mandatory condition merely by mentioning it in prose. Its saved assessment
retains the condition, evidence and bounded action independently of model findings, so a system
reason can support an honest send-back without inventing a code finding. The shared saved view
shows these separate facts in prompts, review documents and readers. Exact person authorization
can permit its named transition while retaining failed evidence; a check waiver does not grant
new scope or become a closure override.

### The list a doer owes, and how it answers

The doer's list is `obligationLedgerFor(profile.entries)` — its delivered documents, in profile
order, each document's obligations in `n` order, all three levels. The delivery cap counts
documents, not obligations; a blocking document over the cap is named in the prompt ("Not
shown") but is not on the list. Under the cap a document carrying an item tagged with the step's
stage ranks first, so a level always gets the documents holding its own items, and a document all
of whose items are another stage's takes no blocking slot (`selectForActivity`). The prompt renders the list under **Obligations you answer**
(`render.ts`), one line per obligation: `` - `check.side-effects#2` [must · evidence cite_file] **What makes a retry the same write?** … ``.

The doer's `documentConformance` has one row per document that has an obligation owed an answer
(every level but `guideline`). A row `holds` carries `items` — one `{ n, status, locator | reason }` per owed
obligation, `status` one of `holds` / `not_applicable` / `not_followed` (`conformance-rule.ts`).
A row may instead answer its whole document: `not_applicable` with a reason (only a scoped
document — one with `paths`, `functionalAreas` or `requestKinds` — that the change falls
outside of), `waived` citing an ACCEPTED decision, or `holds` with a locator and no items when
the document's one obligation is `#1`. A `cite_file` locator must resolve in the run's worktree
snapshot (the developer may also cite a file its own submission creates); with no snapshot it is
logged as not checked, never passed.

**One locator grammar.** The gate, the judge, the ready turn and a reviewer's attestation read a
locator the same way — the citation reader's `parseLocator`
(`apps/api/src/shared/core/domain/citation/`) — so none of them can accept what another cannot read:

| Form | Example | Names |
|---|---|---|
| `path` | `src/a.ts`, `src/feature/` | a file, or a directory (its entries) |
| `path:line`, `path:line-end` | `src/a.ts:12`, `src/a.ts:12-20`, `src/a.ts:L12`, `src/a.ts#L12` | lines the file has (CRLF reads as LF, and a trailing newline starts no line); a column, `:12:4`, is not read |
| `path#Section` | `design.md#Side effects`, `design.md#Approach > Side effects` | a markdown heading of level 2–6 — the `#` title names the document, not a section — matched by slug, so case, spacing and punctuation never decide and `Риски` is a word; `Outer > Inner` names the one of two same-named headings under `Outer` |
| `path#<id path>` | `plan.yaml#P2`, `plan.yaml#P2.S3` | a YAML mapping with an `id`, named by the ids from the root joined with `.` |
| `path — name` | `src/a.spec.ts — rejects twice` | a test of that title (`name_test`); for any other kind, the declaration or line that names it — a hint, never a miss |
| `path:line — quote` | `src/a.ts:12 — const x = 1` | the quoted text, within three lines of that line (`quote_line`) |
| a bare name | `rejects twice` | a test of that title in the test files under the document's `paths` (`name_test` only) |

The path ends at the first `#`, at a `:` a line follows, at an em or en dash (spaces optional), or
at `-` / `--` with whitespace on both sides; everything after `#` is the section, dashes included.
It is repo-relative: `\` reads as `/`, a leading `./`, a doubled `/` and a trailing `/` are dropped,
and an absolute, drive or `..` path names no repo file. A locator in backticks — whole, or just its
path before the `#`, line or dash — is read without them; a name or quote loses one pair of wrapping
quotes, and a quote its leading and trailing `…` or `...`. A section, a line or a name always follows its
path: `#P2.S3`, or a bare `S3`, names no file. A heading two sections share is refused, never
resolved to the first — cite it as `Outer > Inner`, or by its line.

**Answered in the work** (in-session-doer-validation Phase 2). A document marked
`answeredInWork: true` asks the design or the plan to say its answer, so an existing code line is
not one. Each of its obligations carries `answeredInWork: true` — except an item tagged
`[in-code]` (`1. [must] [in-code] …`, tags separated by spaces) — and the mark enters the item's
digest (`${id}|${level}|${text}|answeredInWork`) only when set, so a document without the field
keeps every digest. The mark reaches a designer's and a planner's list only: `profileForActivity`
delivers the document to any other activity without the field. The list line shows it
(`[must · evidence cite_file · answered in the work]`), and the doer's instructions say it. A
`holds` on a marked obligation cites a file the submit writes (`citablePaths`, the rule's
`written`) — where that file renders sections and the evidence is `cite_file`, by its `#section`;
a `quote_line` by its line — else `obligation_not_cited_in_work` names the obligation and the
sections the work has (`work-citation.ts`). A submit that renders no citable work (no CR docs dir,
a render that threw) leaves these answers not checked, never refused.

The gate also reads the bytes an answer cites, at every submit, so a resubmit after an edit is
judged on the new bytes (in-session-doer-validation Phase 1). `judgedGateContext`
(`build-config.ts`) reads them through one reader per submit (`worktree-read.ts`
`createSubmitReader`: contained in the worktree, symlinks resolved, 512 KiB a file, 50 files a
submit shared with the contract's own `prepareGate`, the `must` answers' evidence first); a
citation into the doer's own rendered work — a design section, a `plan.yaml` anchor — is read
from the submission's render, not the disk. Against those bytes (`evidence-checks.ts`): a
`path:line` is in range (`citation_line_out_of_range`); a `quote_line` is `path:line — text`
(`quote_line_malformed`) and its whitespace-normalised text sits within three lines of the cited
line (`QUOTE_LINE_WINDOW`; `quote_line_mismatch` re-emits what the line says). A `name_test` is
`path — test name`, or a bare name searched in the test files under the document's `paths`: a
test declaration (`it(` / `test(`, any members; a `describe(` names a suite and never counts) of
exactly that title. A `.each` table, a template substitution, an expression title or a
parameterised name is not checked. A missing test is refused (`name_test_missing`, naming the
obligation and the tests the file has) only where the work's code exists — the contract's
capability says `codeExists` (the developer; a code review's confirm,
`attestation_locator_test_missing`) — and the gate then takes the work's listing at submit; at
design and plan it is not written yet, and not checked. A file not read, a failed read or one past
the cap is not checked — never a denial.

### A document's own check

A document may declare one `check:` (in-session-doer-validation Phase 3), run only where the work
is code (`answersObligations.codeExists`, the developer); at design and plan it is not checked. A
failed check refuses a row that `holds` (`document_check_failed`, the matches or the command's
output bounded, the obligations named); a passed one stamps the row `verified: checked`; anything
else is not checked, never passed and never a denial.

- `path_exists` / `glob_absent` (`document-checks.ts`): `pattern` is matched, as a `.gitignore`
  line (`gitignore.ts`), against the work as the run left it — the worktree listed at submit
  (`listWorkFiles`, `.gitignore` honoured), with the files the payload writes added and the ones
  it deletes taken out; never the snapshot taken before the run.
- `allowlisted_script` (`completion/document-script-check.ts`): the key names a command in
  `repository.settings.verification.scripts` (`readVerificationScripts`, `verify.ts`). It runs as a
  turn-end I/O completion check in the developer's session, under `run_check`'s write guard, its
  install the script's `install`, else the repository's `verification.install`. Its result is
  kept on the run's validation record (`documentChecks`) with the work revision it ran on — a
  digest of the files the payload writes and deletes — and a failure is the next prompt, with the
  output. The submit gate (`judgedGateContext`, at submit and at delivery) never runs it; it reads
  the record and trusts a result only for the revision the work has now. A key that is not
  allowlisted, no `package.json`, an install that stopped the run, a timeout or unavailable
  execution is `not_checked` on the record. An item a check passed is stamped `verified: checked` on the stored output and on
`gate.decided`'s items (`VerifiedObligationAnswer`); the model's item schema has no such field.

### Before the doer's session ends — the ready turn and the judge

Two turn-end completion checks test a doer's answers while its session is still open. The
headless host installs them (`headless-host.ts`, [mvp_design_agent_system.md
§4.1](../mvp_design_agent_system.md#41-headless)); a hosted session has neither. Both are keyed on
the capability, never on an activity type: a contract declaring `answersObligations` takes them
unless it says `readyForReview: false` / `obligationJudge: false`. They advise; the gate decides,
and the reviewers still attest.

- **The ready-for-review turn** (`completion/ready-for-review.ts`, design-review-convergence
  8.8, in-session-doer-validation 4). After the run's first accepted submit, the next prompt asks once whether the work is
  ready to be reviewed, one question per item. An obligation answer is asked about the
  obligation, off the doer's ledger — its level, its text, and where the work meets it: a
  `holds` citing the doer's own work (`citablePaths`, or a file it wrote) "which section of your
  work states this obligation? Quote the sentence"; one citing existing code what that line,
  section or file shows about it; a `name_test` what the test asserts — not to quote the line it
  cited. Every `must` is asked, first, and none is cut; `MAX_QUESTIONS` (30) and the "…and N
  more" tail cover only the rest. No ledger, or a ledger read that throws: the citation is asked
  about, as before. The answer is a resubmission carrying `readyCheck`, one `{ ref, outcome,
  proof }` per item, bounded by `READY_CHECK_MAX_ITEMS` (1000, `@rogo/api-schemas`
  `review-protocol.ts`) — room for every `must` a step can be delivered (40 documents × 20 items,
  plus the 30). The developer is the exception: it is asked one self-review of its own changes
  instead, and no `readyCheck` (`completion/self-review.ts`; the field stays readable on stored
  reports).
- **The obligation judge — retired** (`_plans/design-review-rework/verified-review-cycle.md` 11.4).
  It read each `must` answered `holds` against an excerpt of its locator, in a model of another
  family, and called it `supports`, `contradicts` or `unsupported`. It is gone: its check, port,
  adapter and settings (`harnesses.headless.completion.obligationJudgeAttempts`,
  `harnesses.headless.obligationJudgeDisputeRounds`) are removed, and no tool offers
  `judgeReply`. Truth is decided by the one claim verifier instead (claims a doer or a code
  reviewer's finding states, `completion/claim-verifier-check.ts`), and only determinable
  obligations block. What it left stays readable: the judge rounds on a stored validation record
  (`validation-record.ts`, `outputData.validationRecord`), the `judge` section of a stored
  `outputData.validation`, a stored answer's `judgeReply` (`storedObligationAnswerSchema`), and the
  judge calls a reviewer is shown of a producer delivered before the retirement. A stored override
  of a removed setting is reported by the settings readiness check (`no setting declares this
  key`) until it is reset.

### Blocking relevance and individual findings

The obligation is the compliance unit. The finding is the repair unit. In a versioned gate
every blocker identifies the disputed producer and obligation, the supported path, concrete
failure, impact, evidence and acceptance condition. A true claim is not necessarily relevant:
cite an unmet requirement, a violated applicable obligation, or a demonstrated regression
against the phase base. For a repair regression also compare with the previously reviewed
delivery. Explain a missed original defect separately. A changed file or a possible exception
alone does not establish impact. Unrelated existing concerns go to follow-up. Mandatory
safety obligations still apply even on rare paths. Independent verification is unchanged.

A code review may also block on a material defect in the change that no obligation describes:
a blocking finding with no `obligationId`, a `requirement` or `regression` basis and evidence
from code inspection or a reproduced failure. It reaches the developer as its own failed entry
and is answered and closed like any other; an approval over an open one is refused
(`verdict_with_open_defect`). Design and plan reviews do not take one.

Separate findings can share a target and one finding can span files. Each reaches the doer
under the original review record and local ID. A reviewer decides each fix or dispute;
a continuing problem links to that origin. Check failures cannot clear findings. Unchanged,
unaffected confirmations can carry under failed-only recheck; full recheck still covers all
owed work. See [gate history and response rules](../mvp_design_workflow_engine.md#66-levels--the-doerreviewer-framework).

### A revise — answers carried, judgements kept

After a rejected round the doer's next run is a revise: a new session that answers the round's
failed list on top of its previous accepted delivery, submitting edits that the server merges onto
that base (`_plans/obligation-list-review-and-scoped-revision.md`, Phase 3; the envelope, the
merge and the scope rule are [mvp_design_workflow_engine.md
§6.4.1](../mvp_design_workflow_engine.md#641-the-next-doer-fixes-the-previous-work-revise)). Its
list is the same list: `owedOf` (`conformance-rule.ts`) is unchanged, and so is the hand-over.

- **Answers carry by merge.** The envelope sends only the `documentConformance` rows it changes;
  `mergeAnswers` (`structured-contract/revise-merge.ts`) lays them over the base's, a row by
  `documentId` (its own fields over the base row's), an item by `n` (replacing the base's); a row
  or item not sent carries unchanged, a new one is appended. The stored answers — and so the
  stamped ledger and every reader of it — are whole, as on any delivery. The answers delivered
  exactly as the base gave them, and that base, are stamped beside them as `carriedAnswers: {
  from, obligations }` (`revise-carry.ts`, `<documentId>#<n>`): the answer item's schema takes no
  extra field, so the carry is recorded on the output, not on each item.
- **Only failed answers may change.** The scope rule (`review-protocol/revise-scope-rule.ts`)
  counts each changed answer as a part, `answer <documentId>#<n>` (a row's own fields `answer
  <documentId>`; a `judgeReply` alone is no change). The disputed obligations' answers are in
  bounds, and so are an answer the judge called in this run, an answer whose locator names a part
  the revise changed (its line moved with the edit), and a row's own fields when one of its items
  is. Any other changed answer is outside: with a `fixes` row and a reason it is shown to the
  reviewer and owed again, without one the submit is refused (`revise_out_of_bounds`).
- **The judge keeps its judgements.** The revise run's validation record starts from its base's
  (`seededValidationRecord`, `validation-record.ts`; seeded by the engine once the draft is
  hydrated, `seedReviseValidation`): per obligation, the base's latest call — a judgement, never
  a `not_checked` — kept as it was made (round, work digest, excerpt digest, `at`) and marked
  `carriedFrom`, the delivery whose run made it (kept through a chain of revises), with the
  replies to those calls; rebound to this run's record. The base run's own rounds, ready turns,
  dropped follow-ups and script runs are not carried. A retry or a resumed run that already keeps
  a record of its own is not seeded again. The judge decides what to ask from that record
  (`needsJudging`), so an answer the revise carried unchanged, citing the same bytes, keeps its
  judgement and is not asked again; one it changed is asked like any other. A carried call is
  answered with `judgeReply` only on the very answer it was made on.
- **Fail closed, kept.** The seed holds only judgements the judge check can reuse: an answer whose
  digest or cited bytes changed is judged again whatever the seed says, a carried `not_checked` is
  no judgement, and a judge that cannot answer is handled as on any run
  (`_plans/obligation-judge-fail-closed.md`). A carried call is the base run's, not this one's:
  the scope rule's judge-driven exemption reads this run's calls only (`withReviseWork`), and the
  run audit keeps the two apart (`isCarried`, `run-audit/checks/validation-reads.ts`, read by
  `doer-claims.ts` and `review-ready-check-v2.ts`). The delivered summary
  (`outputData.validation`) takes a carried call on the answer it was made on, as any other.
- **What the reviewer is shown.** Every part a revise changed outside its failed list, with its
  reason, under that producer's list under **Obligations you attest** (`render.ts`): the part,
  the failed entries it says it fixes, its reason, and the obligations whose answers cite it — to
  be attested afresh, whatever an earlier round confirmed (`outOfBounds`, `reowes`).

### The hand-over — one list, identical for doer and reviewer

The doer's accepted submit stamps its list on its output (`obligationLedger`: digest +
obligations) and the `gate.decided` audit event carries its `ledgerDigest`. A reviewer's list is
never re-derived from its own profile: the context gatherer reads every prior output carrying a
stamped list (`producerLedgersOf`, `attestation-rule.ts`) — plan review attests the design's and
the plan's, the CR reviewer every doer's, one developer phase as `developer@phase-<n>` — and
the reviewer's profile carries them verbatim as `ledgersOwed`. The prompt renders each under
**Obligations you attest**, `#### <producer key>`, through the same `renderObligationList` the
doer's list went through, so the two prompts carry the list byte for byte
(`document-driven-governance-render.spec.ts`, `obligation-ledger-contracts.spec.ts`).
The reviewer's accepted submit stamps `attestedLedgers` (producer → digest); a list judged
against any other digest than the one its prompt showed is refused
(`attestation_ledger_mismatch`, Rogo's fault, never the agent's).

### Attestation and the verdict

What an obligation is owed and what it got are read by one function for the gate, the audit and
the CR page (`obligationProof`, `packages/api-schemas/src/governance/obligation-proof.ts`): whether
an answer is owed and given, whether a citation is owed and supplied, whether a review is owed, and
the assessment. They are separate facts. A supplied citation says evidence was named; a quotation
that matches confirms the text and does not by itself establish the behavior it is cited for — the
reviewer's assessment does. A confirmation carried from an earlier review names that review; a
dispute after a resolution reopens the item for that obligation version. Each assessment is tied to
the exact delivery it judged (`reviewedDeliveries` on the review's input, read by
`reviewedDeliveryFor`); a record from before those fields keeps its missing metadata unknown.

In review and fix (the detailed design's and the developer's gate, [workflow engine
§6.6](../mvp_design_workflow_engine.md#review-and-fix--how-the-design-and-the-code-are-reviewed)) a
reviewer that corrects the work submits a revision instead of a list of disputes; the revision is
published as the producer's next delivery and a different agent attests its list. A
blocking finding outside the list is kept as an independent finding there and raises no off-list
violation.

A gate runs one reviewer per level, and this list is its whole job
(`_plans/obligation-list-review-and-scoped-revision.md`, Phase 1; [mvp_design_agent_system.md
§7, Reviewers](../mvp_design_agent_system.md#reviewers--one-per-level-on-the-obligation-list)):
it confirms what holds and disputes what does not, and does not design. The reviewer's
`upstreamConformance` has one row per `must`, `judgement` and `explain` obligation on each
list — no fewer, and no more but a dispute of a `non-blocking` one, which is owed no row
(below): `{ activityType, obligationId, documentId, assessment, reason,
locator }`, `confirmed` or `disputed` with a reason. A reviewer owes only the obligations on
documents in its own delivered slice (`ledgerDeliveredTo`, `attestation-rule.ts`; the prompt
renders the same narrowed list, `resolve.ts` / `render.ts`, and names the documents left out as
owed no row), and the digest
it is judged against is the narrowed list's — `attestedLedgers` still stamps the producer's whole
digest. So a phase's code review, handed the design's and the plan's lists beside its developer
phase's, attests their claims against the phase's diff, on the documents that phase's slice
reaches (in-session-doer-validation 9). A `guideline` is never attested. A `confirmed`
on a `cite_file` answer whose path is not in the review-time worktree is refused. A producer record
from before the ledger (rows, no list) is attested per BLOCKING row, by `documentId`, as
before.

An agent's `confirmed` carries its own evidence (in-session-doer-validation 6.1, 6.2): always a
reason (at most 500 characters, the dispute's bound) saying what it checked — the location on a
producer's `holds`, the applicability on a `not_applicable`, the accepted decision on a `waived` —
and, on a `holds` whose obligation has an evidence kind, a `locator` of where it looked. The
producer's own locator may be echoed; the reviewer's locator is checked like a doer's, with the
obligation's evidence kind, against the bytes the gate read at submit (`must` rows first): the path
exists, a `path:line` is in range, a quote is within three lines of its line. A read that failed or
hit the cap is not checked. A locator that passed is stamped `verified: checked` on the row in the
stored output. The schema leaves both fields optional, so attestations stored before still parse;
the rule demands them. A person's attestation is held to none of this (it owes no row, and what it
writes is checked as before) — save one rule that holds everyone, a person included: a
`confirmed` on an answer the judge called `contradicts` (the producer's `outputData.validation`)
needs a reason (`contradictedConfirmRule`, `attestation_contradicted_confirm_reason_missing`; the
refusal quotes the call). An `unsupported` is attested like any other answer. The reviewer's
prompt marks the judge's calls: after each producer's list under **Obligations you attest**,
every `contradicts` and `unsupported` on an obligation it owes, with the judge's sentence and
quote, the producer's reply, and whether a bound kept the call from the producer (`render.ts`).

Its verdict follows from what it disputed (`obligation-ledger-rule.ts`, through each contract's
`verdictPolicy`): a disputed `must` or `judgement` → a send-back verdict; a disputed `explain`
and no must → the conditional verdict, with a condition naming each such obligation (a
send-back where the contract has no conditional); a disputed `non-blocking` → nothing; nothing
disputed that blocks → an approving verdict, provided the prepared mandatory completion
conditions also permit approval (§"Completion conditions and saved evidence"). A finding its contract
counts as blocking (`must_fix`, `blocking`, `blocker`, through `findingsOf`) names the
obligation it fails (`obligationId`), and the reviewer disputed it; a concern no obligation
covers is dropped, or, when it lies outside the change, raised as an out-of-scope follow-up
(below). The verdict and blocking-finding rules hold an agent's
submission only (a person's verdict, `submittedBy: 'person'`, is theirs), skip an exempt verdict
(a plan review's `defer` / `hold` / `kill`, and a code review's `split_required`, which only a
record stored before the review size limit was removed can still carry), and apply only
where the reviewer was shown at least one `must` or `explain` obligation.

An unresolved prepared completion condition is a separate system-owned send-back reason. It
does not need a fabricated disputed obligation or model finding. The shared assessor supplies
its exact source, evidence and bounded remedy, and the normal routing owner carries it forward.
An empty send-back with neither a blocking model reason nor a prepared mandatory condition is
still refused. These contextual checks run at the gate; the payload schema alone cannot judge
whether that system reason exists.

| Verdict policy | Approving | Conditional | Send back | Exempt |
|---|---|---|---|---|
| design review (`design_review_*`) | `approve` | `approve_with_conditions` | `revise` | — |
| plan review (`plan_review_*`) | `approve` | — | `revise` | `defer`, `hold`, `kill` |
| code review (`code_review_*`) | `approve` | — | `revise` | `split_required` (stored records only) |
| final review (`cr_reviewer`, retired: a change request that froze it) | `approved` | — | `rejected` | — |

### Levels at every gate — what a dispute does

The same documents reach every doer and every reviewer of a change request, so a level means the
same at every gate that reads them (verified-review-cycle 4.5; `OBLIGATION_LEVELS` in
`@rogo/api-schemas` `governance/obligations.ts`, `levelOwesAttestation` / `levelDisputeBlocks` /
`levelBlockable` beside it). **A reviewer may block only on a determinable rule that fails — a
`must`, or an `explain` where the verdict has no conditional form — or on a `judgement` item,
with a `toHold` stated as a condition a later check can test.** Everything interpretive that is
not stated that way is `non-blocking`, or it goes.

- **A `judgement` dispute blocks through its finding.** On a send-back, the disputed `judgement`
  has a blocking finding naming it, as any dispute does, and that finding's `toHold` names in
  backticks at least one thing the citation reader resolves: a repository file — `path`,
  `path:line`, `path#Section`, `path — test name`; the spec that keeps it, the file that must
  exist or change — or a claim, `claim:<id>` (`checkableToHold`, `to-hold.ts`). Whether it
  exists is not asked: a spec the developer has not written yet is checked at code review. A
  finding on a `judgement` whose `toHold` names none is refused
  (`blocking_finding_judgement_unchecked`, `review-protocol/rule.ts`): if the reviewer cannot
  name the check, the item is not shown to fail, and it confirms with its reason. A disputed
  `judgement` on an approving verdict is refused as a disputed `must` is
  (`verdict_must_send_back`).
- **A `non-blocking` dispute never sends work back.** It is owed no row (`owedAttestations`);
  a reviewer may still dispute it with a reason (`attestation_not_owed` refuses rows on a
  `guideline` only). The dispute is a note: it does not constrain the verdict, needs no finding
  (`dispute_without_blocking_finding` skips it), and is left off the failed list the doer fixes
  (`failedListOf`, `obligations.ts`). A blocking finding naming one is refused
  (`blocking_finding_on_non_blocking`), and a send-back verdict whose only disputes are
  `non-blocking` is refused (`verdict_non_blocking_only`).
- **A `must` is as before**, and so is an `explain`.

| Gate | `must` disputed | `judgement` disputed | `explain` disputed | `non-blocking` disputed |
|---|---|---|---|---|
| design review and detailed-design review (`design_review_*`, `detailed_design_review_*`) | `revise` | `revise`, its `must_fix` `toHold` checkable | `approve_with_conditions`, a condition naming it | a note; the verdict is what the rest says |
| plan review (`plan_review_*`) | `revise` | `revise`, its `must_fix` `toHold` checkable | `revise` (no conditional form) | a note — never sends the plan back |
| code review (`code_review_*`) — the design's, the plan's and the developer's lists | `revise` | `revise`, its `blocking` finding's `toHold` checkable | `revise` | a note |
| final review (`cr_reviewer`, retired: a change request that froze it) | `rejected` | `rejected`, its `blocker`'s `toHold` checkable | `rejected` | a note |

At each doer's own gate (solution architect, detailed designer, release planner, developer) a
`judgement` and a `non-blocking` obligation are answered like the others (`conformance-rule.ts`
reads `must` alone for `obligation_must_not_followed` and `obligation_claim_assumed`): a
`not_followed` with a reason is open to both. The panel consolidator of a review carries its
members' disputes of every level as it does today.

The rendered list says what the levels mean only where one appears: the headline counts a
`judgement` or `non-blocking` only when the list has one, and the doer's and the reviewer's
instructions gain their lines for them only then (`render.ts`) — a list without either renders
byte for byte as before. A ledger stored before these levels parses unchanged; a document that
uses none of them keeps every digest.

### What a reviewer re-checks — `review-and-ship.recheckScope`

After a failed round the reviewer meets the doer's revise, and what it attests then is a setting
(`_plans/obligation-list-review-and-scoped-revision.md`, Phase 4; `settings/review-and-ship.ts`):
`review-and-ship.recheckScope`, `all` or `failed` (the default since verified-review-cycle 5.6;
it was `all`), set at global, customer or repository scope and frozen per change request. A
reviewer's contract is built for it on every run (`withRecheckScope`,
`structured-contract/for-run.ts`): under `failed` — also with no frozen settings, or a snapshot
without the key — it is marked `recheckScope: 'failed'`; under `all`, frozen explicitly, it is the
contract itself. A change request frozen before the default changed keeps the value it froze; one
whose snapshot lacks the key reads the new default mid-run (the plan's "Live rules" risk).

- **`all`** — the reviewer attests the whole list every round, as above.
- **`failed`** — the reviewer owes a row only for what it has not already confirmed in this gate
  run, on an unchanged answer, unchanged cited parts and unchanged cited files; its earlier
  confirms carry. Agent reviewers only: a person (`submittedBy: 'person'`) reviews as under `all`,
  and a person's row never carries (`rechecksFailed`, `structured-contract/recheck-run.ts`).

**When a confirm carries** (`review-protocol/recheck.ts`: `carryCandidatesOf`,
`carriedConfirmsOf`; the engine reads the files in `recheck-run.ts` before the run). Every one of
these holds, or it is owed again:

- **This reviewer type made it** — its activity type. A level change is a new reviewer type, which
  holds no confirms of its own.
- **In this gate run, after its last verify-only round.** `gateRunOf` tells the gate run from the
  gate's deliveries in finish order, the run itself counted as the next: a delivery starts a new
  run when the run already holds one at a later cycle, or one of its own type at the same cycle or
  later. A park resume and a redo restart the gate at cycle 1 with no new producer delivery, so
  that is how they show. A verify-only round — the reviewers skipped because verification failed —
  is a doer delivery whose execute input's failed list held a `verifier` entry; no confirm made
  before it carries.
- **As its latest word.** Only the reviewer's last row on the obligation in the run counts; a
  later dispute ends the confirm.
- **On the same obligation — one tick per obligation.** What the tick is bound to on the
  producer's list is a setting, `review-and-ship.tickLapse` (design-levels-adoption 2.4), frozen per
  change request like `recheckScope`:
  - `obligation` (the default): the confirm row is stamped with its obligation's own digest
    (`obligationDigest` — id, level, text, and the stage tag where the item has one), and the tick
    carries while the producer's list holds that very obligation. An added or changed obligation
    unticks only itself; every other confirm still carries. The tick is also bound to the assurance
    level its reviewer was told (`inputData.parameters.assuranceLevel`).
  - `list`: the producer's list digest now is the one the confirm's review attested
    (`attestedLedgers`); an added obligation changes it, and every confirm on that producer's list
    lapses — the rule before 2.4. A change request whose frozen snapshot lacks the key started
    before it and keeps `list` (`frozenValueOrBefore`, `for-run.ts`), byte for byte.

  The same ticks settle across gates (`settled-upstream.ts`): an obligation an earlier, approved
  gate's reviewer ticked is not owed again at a later gate, for the same or a higher assurance
  level only — an L1 tick never stands in for L3's own review. Reuse within a gate and settlement by
  an approved upstream gate stay distinct.
- **On the same answer.** The producer's answer has the digest stamped on the row (`answerDigest`:
  obligation, status, locator, as the judge's record keys it).
- **On the same parts** (verified-review-cycle 5.6). What the row and the answer cite
  (`confirmCitations`, by the obligation's evidence kind) is read against the delivery the reviewer
  reviews (`ReviewProtocolGateContext.reviewed`). A locator into a document that delivery rendered
  (its output's `documents`) rests on the parts its doer adapter says it names (`partsAt`, through
  `partsNamedBy` — `detailed-design.md#Side effects` → `narrative side-effects`, `#Files` → every
  `file …` part), each with the digest of its value (`partDigest`, the checkpoint's) stamped on the
  row (`citedParts`). An edit of another part of the same document leaves the confirm standing; an
  edit of its own part lapses it. A cited claim (`claim:k3`, the producer's when bare) rests on its
  part, `claim k3` — the reviewed delivery's, else the claim as its producer states it — and on the
  files its verdict read (`claimVerdicts`' `reads`), as cited files; a claim no producer states is
  never carried. No reviewed delivery (none in the gate, a history not read), a doer that names no
  parts, or a place no part holds (the document cited whole): the file, as below.
- **On the same files.** Every other file the row and the answer cite — code, another producer's
  document — has, read from the worktree now, the content digest stamped on the row at attest time
  (`citedFiles`). A row stamped before 5.6 has no `citedParts` and its document among its files,
  compared whole as stamped.
- **Inside the bounds.** The producer's revise changed no part outside its failed list that the
  obligation cites (`reowedObligationIds` — the `outOfBounds` parts' `reowes`, above).

So the whole list is owed again after a level change, a park resume and a verify-only round (and
after added obligations under `tickLapse: list`), and an obligation is owed again when it was
added or changed, or its answer, a part or a file it cites changed, or an out-of-bounds part cites
it. Never carried: a row stamped under `all` (only `failed` stamps), a
person's row, a row from before the setting, a confirm citing a file that could not be read or was
past the read budget (200 files, `RECHECK_MAX_FILES`), and a confirm resting on a bare test name —
searched for in its document's scope, it names no file.

**What only narrows** (decision 7). The carried confirms go on the gate context
(`AttestationGateContext.carried`), and `missingRule` alone reads them, through `owedNow`
(`attestation-rule.ts`; the Null host's canned reviewer, `canned.ts`, owes the same). Everything
else stays whole: the list shown and the prompt are unchanged, the digest check compares the whole
shown list (`attestation_ledger_mismatch`), and the verdict rule applies wherever the list holds a
`must` or `explain` (`owedAttestations`, `obligation-ledger-rule.ts`) — an empty owed set does not
switch it off, so a reviewer that carries everything and disputes nothing approves. A reviewer may
still attest a carried obligation; its own row then stands.

**The stamps.** Under `failed`, an agent reviewer's accepted submit stamps each confirm row of its
`upstreamConformance` with what the next round compares — `answerDigest` and `citedFiles: [{ path,
digest }]`, the files read from the worktree at submit, `digest: null` for one not read
(`withRecheckStamps`, `withRecheckStampsOfRun`). What it carried and did not attest again is
stamped on its output as `carriedConfirms: [{ producer, obligationId, fromRecordId, round }]` —
the confirm's own record and the round it was made in (`carriedConfirmsField`, `outputOf` in
`obligations.ts`); absent when it carried none. The run audit reads it: `obligations.unattested@2`
does not fire on a carried confirm (`_docs/observability-framework.md`, `audit@7`).

### What a review submit carries

An agent reviewer's submit is attestations, disputes and a verdict, plus the approval acts it
keeps (last below). The agent's submit schema and the review protocol's rule
(`change-requests/core/review-protocol/rule.ts`, appended by `judgeGate` beside the ledger rule on
every contract that declares `reviewProtocol` — the design, plan, code and final reviews) hold
it:

- **No questions, no in-scope suggestions.** A `question` comment, a `suggestion` that is not
  `outOfScope`, and any entry in `questions[]` are refused. The design and plan reviews' submit
  schema narrows the comment kinds to `must_fix`, `suggestion` and `note_down` (§"Levels — each doer
at its own level"); each contract's `storedSchema`
  keeps every kind, so stored reviews and a person's verdict still parse. Code review has no
  such kinds and keeps its severities (`major` and below are non-blocking). Every reviewer-facing
  text — the prompts, the rendered list's instructions, the refusals — says the same of a concern:
  dispute the obligation it fails, or drop it.
- **A send-back names what to fix.** Every obligation disputed on a send-back verdict has a
  blocking finding with `toHold` — what would make it hold — and an anchor; the two are joined
  on `(activityType, obligationId)`, the finding naming its producer where the obligation id is
  on more than one list it attests (code review).
- **Out of scope is a follow-up.** A non-blocking finding marked `outOfScope` is allowed: it
  becomes a pending Tech-debt work item proposal (`review-protocol/follow-ups.ts`) and never
  reaches the doer.
- **What the reviewer keeps.** `mustAnswer`, the conditions on `approve_with_conditions` and
  plan review's `acceptedOutOfScope` are approval acts, not obligations — the design's questions
  to the requester are answered by the reviewer and recorded as decisions on approval
  (`design-decision-driven-governance/on-approval.ts`), and no doer answers its own — so the
  design and plan review gates keep enforcing them.

A person (`submittedBy: 'person'`) is exempt: their verdict is theirs.
Past CRs' reviews carry questions, suggestions, lens reviewers' findings, panel members' reviews,
provisional verdicts superseded after the questions round, the doer's thread replies and the L3
refuter's kills — all from the old review flow, removed
(`_plans/obligation-list-review-and-scoped-revision.md`, Phase 5). They are read as stored: the
stored schemas keep `replies`, `closes` and `threadId` (described "Leave it out" to an agent), and
the review threads stay for the run record (the CR store document's `reviewThreads`).

### Levels — each doer at its own level

The doer/reviewer pairs above are one framework (design-levels-adoption; the workflow side,
[mvp_design_workflow_engine.md §6.6](../mvp_design_workflow_engine.md#66-levels--the-doerreviewer-framework)):
four declared levels — the architect, the detailed design, the planner and the developer — each a
`LevelDefinition` (`change-requests/core/doer-reviewer/level.ts`) naming its doer, its reviewers by
assurance level, its parent, its registered checks, its stage and where a reviewer's below-level
note goes. Each delivers only its level, and its reviewer blocks only at that level.

- **Checks: one function, doer and reviewer alike.** A level names the registered checks its
  delivery is held to (`core/levels/checks.ts`); the doer's gate runs each, and the reviewer is shown
  the result instead of deriving it (`doer-reviewer/recorded-checks.ts`). The declaration is what the
  gate is held to: each gate's steps are built through `levelGateSteps`, which fails the import on a
  check the level does not declare, one it declares that no step runs, or one out of the declared
  order — except `obligation-ledger` and `claims`, which `judgeGate` runs for every contract by its
  capabilities (`CHECKS_THE_ENGINE_RUNS`). The gate places each check among its own rules (that
  order is the order of a denial's findings), and the record keeps its advisory steps
  (`advisorySteps`). This ledger's rule is one
  of them (`obligation-ledger`), beside `claims`, locator, coverage and placement. A `blocking` check
  refuses the submit only where it is deterministic and always right when it fires. A new check is
  `advisory`: what it found is recorded on the delivery under `checks`, logged, and shown in the
  reviewer's brief — never a refusal — until the run record shows it reliable (`architect.interfaces`,
  `design.trace`, `code.requirement-specs` today). Everything else is the reviewer's judgement,
  bounded to its level.
- **`note_down` — passed down, never sent back** (design-levels-adoption 8.1). A defect below the
  reviewer's level — a file, a field, a mechanic the next level decides — is a comment of kind
  `note_down`, anchored and naming no obligation. It is never blocking, never on the failed list or
  the problem summary, and a send-back whose only comments are note_downs is refused at the schema.
  It reaches the brief of the level its reviewer's level names as `noteDownTo` — the architect's
  reviewers' notes the detailed design's, the detailed design's and the planner's the developer's —
  under "## Passed down from <reviewer>", read from each source reviewer's latest accepted verdict
  (`doer-reviewer/passed-down.ts`, `levels/passed-down.ts`). Where the target level did not run (the
  detail at `minimal`), the note reaches the level that built on its parent instead: the planner.
- **Deviation is recorded, not refused.** The developer's submit carries `deviations` — design
  guidance it departed from, what it did instead and why — shown in code review's brief, in
  `changes.md` and on the CR page; it never sends work back up.
- **The detailed design is skipped at `minimal`.** At a `minimal` triage the planner builds on the
  high-level design (its parent is then the architect, `parentWhenSkipped`), places its components
  and carries each step's `verifies`; every reader of the detail treats "skipped at minimal" like a
  design from before the split.
- **Size is a guide.** The architect's prompt says about 2 pages and ~10 claims, the detail's about
  3 pages and ~25 claims. Nothing refuses a design for its size; each accepted design's pages (3000
  characters of its rendered markdown to a page) and claims are kept on its output (`size`) and land
  in the run audit's numbers (`designs.size@1`, scope `delivery`; `_docs/observability-framework.md`,
  `audit@13`). A reviewer may call a bloated design out as a judgement — a `note_down` — never on its
  size alone.

### The rule codes

`obligationLedgerRule` is one pure, synchronous rule, appended by `judgeGate` to the gate of
every contract that declares a capability; every finding lands in one denial, and each is a
gate code (`gate.decided`'s `codes`, `pnpm cr:timing`'s submits):

| Side | Codes |
|---|---|
| doer, per document | `doc_unknown_id` · `doc_rows_missing` · `doc_locator_missing` · `doc_citation_missing` · `doc_not_applicable_unscoped` · `doc_reason_missing` · `doc_waiver_uncited` |
| doer, per obligation | `obligation_answer_missing` · `obligation_unknown_item` · `obligation_must_not_followed` · `obligation_evidence_missing` · `obligation_citation_missing` · `obligation_reason_missing` · `citation_line_out_of_range` · `quote_line_malformed` · `quote_line_mismatch` · `obligation_not_cited_in_work` |
| reviewer, attestation | `attestation_ledger_mismatch` · `attestation_per_obligation` · `attestation_unknown` · `attestation_not_owed` · `attestation_duplicate` · `attestation_missing` · `attestation_reason_missing` · `attestation_confirm_reason_missing` · `attestation_contradicted_confirm_reason_missing` · `attestation_confirm_locator_missing` · `attestation_stale_locator` · `attestation_locator_unresolved` · `attestation_locator_line_out_of_range` · `attestation_locator_quote_malformed` · `attestation_locator_quote_mismatch` · `attestation_disputed_on_approve` |
| reviewer, verdict | `verdict_must_send_back` · `verdict_needs_condition` · `verdict_without_dispute` · `verdict_non_blocking_only` · `condition_names_no_obligation` · `blocking_finding_off_list` · `blocking_finding_not_disputed` · `dispute_without_blocking_finding` |

The review protocol's own rule (`review-protocol/rule.ts`) adds, for an agent reviewer:
`review_comment_question` · `review_comment_suggestion_in_scope` · `review_questions_asked`
beside the blocking-finding codes (`blocking_finding_without_to_hold` · `blocking_finding_low_confidence` ·
`blocking_finding_out_of_scope` · `blocking_finding_on_non_blocking` ·
`blocking_finding_judgement_unchecked`).

A doer's revise (above) adds, from the merge and the scope rule:

| Code | Refused when |
|---|---|
| `revise_stale_base` | the envelope's `base` is not the delivery this revise edits — the refusal names the right `{ recordId, digest }` |
| `revise_not_applied` | an edit names no part of the previous work, or a part it cannot take |
| `revise_without_base` | an envelope (`edits`) arrives on a run that is not a revise — submit the whole payload |
| `revise_out_of_bounds` | a part or an answer changed outside the failed list's bounds with no `fixes` row naming only this list's entry ids, with a reason — never for a person's delivery |
| `revise_edit_without_fixes` | a part changed inside the failed list's bounds — or any changed part when no entry carries a bound — with no `fixes` row naming this list's entry ids, with a reason (verified-review-cycle 5.4: each edit names the findings it fixes) — never for a person's delivery |

The first three come from the merge (`structured-contract/revise-merge.ts`), before the schema
parse; `revise_out_of_bounds` and `revise_edit_without_fixes` from the scope rule in `judgeGate`
(`review-protocol/revise-scope-rule.ts`), the first naming the obligations of the answers it covers. An
envelope that fails its own shape is a schema denial.

A denial re-lists what is still owed, with each obligation's text, so the model never has to
remember it. The prompts teach the same rules up front: the rendered list's instructions
(`render.ts`), the shared sections (`_docs/prompts/_repository-documents.md` for a doer,
`_repository-documents-no-rows.md` for a reviewer), each role prompt's output contract, the
`severity.md` block, and each document's own `activities.*` instruction.

### Probing a list — `pnpm obligations:list`

```
pnpm obligations:list --repo <path> --activity <type> [--areas a,b] [--paths p,q] [--kind <request kind>] [--rigor minimal|full] [--json]
```

Read-only (`apps/api/scripts/obligations-list.ts`): compiles the repo's catalog, builds the
CR-wide profile and the activity's slice with the functions the pipeline calls, and prints the
ledger digest, the documents over the cap, and per document why it was selected and each
obligation's id, level and text. Two runs — or a doer and the list its reviewer is handed —
compare by the digest. Use it after editing a document to see the list a step will owe.

## The repo's own tooling leaves `_rogo/` alone

Rogo commits into `_rogo/` — step files under `change-requests/` (JSON, NDJSON, Markdown),
decisions, map proposals — in its own formatting. A governed repo MUST exclude the whole
folder from every formatter and linter that covers the tree: `"!_rogo"` in biome's
`files.includes`, `_rogo/` in `.prettierignore`, `'_rogo/**'` in the eslint config's ignores.
Otherwise the repo's own `lint` fails on Rogo's files — in the dev gate's `local_verification`
and in the PR's CI alike (prod CR-1: 24 biome errors, two dev-gate cycles). `pnpm code-map:lint`
refuses a repo whose biome, prettier or eslint config still covers `_rogo/`
(`code-map-driven-governance/tooling-exclusion.ts`, reading the configs' text, running
nothing); `/rogo-setup` adds the exclusions.

---

## Example

`_rogo/architecture/arch.high-level.md`

```markdown
---
id: arch.high-level
title: High-level architecture — layering and boundaries
description: How the api, core and infrastructure layers may depend on each other.
kind: architecture
status: active
concerns: [architecture, boundaries, persistence]
activities:
  designer: >
    Place every new component in one of the three layers named in Constraints.
    State which layer, and cite the port it reaches the outside world through.
  reviewer: >
    Reject the design if any component reaches infrastructure/ without a port.
    Check traceability.md as well as design.md.
  planner: Put a port, the adapters that implement it and the spec that proves them in the same phase.
  developer: Follow the layering. Never import infrastructure/ from core/.
excludeActivities: [request_intake]
severity: blocking
delivery: summary
---

## Summary

Rogo's api is a ports-and-adapters application. `core/` holds domain logic and port
interfaces and imports nothing from `infrastructure/`. `infrastructure/` implements
ports and is wired in exactly one place. `features/` composes both behind HTTP routes.

## Constraints

1. **The core depends on nothing outside it.** Domain logic never reaches into the adapters or
   the routes.
   - `core/` never imports from `infrastructure/` or `features/`.
2. **The outside world is reached through a port.** Every external dependency sits behind an
   interface the domain owns.
   - The interface lives in its domain's `core/ports/`.
3. **Adapters are built in one place.** Nothing else constructs one.
   - The place: `infrastructure/wiring.ts`.

## Rationale

...

## Details

...
```

---

## Where the code is

| | |
|---|---|
| `packages/api-schemas/src/governance/documents.ts` | the frontmatter schema above, the compiled-document shape, the conformance and attestation rows, `_rogo/rogo.yaml` |
| `apps/api/src/governance/core/document-driven-governance/compile.ts` | reads a repo's `_rogo/**/*.md` into one flat `DocumentIndex`; bad YAML, schema violations and duplicate ids become warnings |
| `…/vocabulary.ts` | the closed `concerns` baseline plus the repo's `_rogo/rogo.yaml` additions |
| `…/lint.ts` | the "Hard rules" above as errors, plus authoring warnings; pure — vocabulary, live activity keys, functional area ids and path existence are injected |
| `…/select.ts` | which documents reach which activity for a CR — every routing axis, exclusions last |
| `…/profile.ts` | `documents-profile.json`: the CR-wide superset, resolved once at design triage and committed with the CR; downstream activities filter it, never re-resolve |
| `…/scope.ts` | the files an activity's slice is matched against — the plan's (phase or whole) or the phase's working tree; pure |
| `…/render.ts` | the one repository-documents prompt block, grouped by effective severity, shared by the headless and the interactive host; renders the doer's list and each producer's list through one `renderObligationList` |
| `…/resolve.ts` | one resolution of a CR's document delivery for both hosts; emits the `documents.delivered` audit fact |
| `packages/api-schemas/src/governance/obligations.ts` | the wire shapes of the ledger: `Obligation`, `ObligationLedger`, the levels |
| `apps/api/src/governance/core/obligation-ledger/items.ts` | the one item parser — top-level list items of a `##` section, numbers, level tags, continuation, nested lists and fences |
| `…/obligation-ledger/extract.ts` · `level.ts` · `stage.ts` | one extractor per document `kind`; an item's level from its tag or its document; the stage tags and the per-stage filter |
| `…/obligation-ledger/ledger.ts` | `obligationLedgerFor` (the doer's list) and its `ledgerDigest` |
| `…/obligation-ledger/item-lint.ts` · `fix.ts` | the list lint inside `documents:lint`; `documents:lint --fix` numbering a bulleted list |
| `…/obligation-ledger/conformance-rule.ts` | the doer's half: one `documentConformance` row per owing document, an answer per obligation, evidence and citations, waivers |
| `…/obligation-ledger/work-citation.ts` | a work-answered obligation's `holds` cites the work the submit writes (`obligation_not_cited_in_work`) |
| `…/obligation-ledger/attestation-rule.ts` | the reviewer's half: `producersOf` / `producerLedgersOf`, one attestation per obligation, stale locators, the digest check |
| `…/obligation-ledger/obligation-ledger-rule.ts` | the one rule: both halves, the verdict and blocking-finding rules, the denial renderer |
| `…/obligation-ledger/canned.ts` | the hermetic (Null host) answers and attestations that always meet the rule |
| `…/obligation-ledger/evidence-reads.ts` · `evidence-checks.ts` · `apps/api/src/change-requests/core/structured-contract/worktree-read.ts` | the locators a submit cites, the bytes read for them (one 50-file budget per submit), and the line and quote checks against those bytes |
| `apps/api/src/change-requests/core/structured-contract/completion/ready-for-review.ts` · `…/structured-contract/validation-record.ts` | the ready-for-review turn, and the validation record it writes on the draft (the retired judge's stored rounds read there too) |
| `apps/api/src/change-requests/core/structured-contract/revise-merge.ts` · `…/revise-carry.ts` · `apps/api/src/change-requests/core/review-protocol/revise-scope-rule.ts` | a revise: the answers merged onto the base and the carry stamped, and only failed answers changed; the judge's seed is `seededValidationRecord` in `validation-record.ts` |
| `apps/api/src/change-requests/core/review-protocol/recheck.ts` · `…/structured-contract/recheck-run.ts` · `…/structured-contract/for-run.ts` | `review-and-ship.recheckScope: failed` (the default): the gate run, the confirms carried and their stamps — by part of the reviewed delivery and by file (pure) — the files read for them, and the reviewer built for the setting (`withRecheckScope`) |
| `apps/api/src/change-requests/core/structured-contract/obligations.ts` | the `answersObligations` / `attestsObligations` capabilities, `judgeGate`, the stamping of `obligationLedger` / `attestedLedgers` |
| `apps/api/src/change-requests/core/doer-reviewer/` · `…/core/levels/` · `…/core/activities/<activity>/level.ts` | the doer/reviewer framework: `LevelDefinition`, the `Check` port, recorded checks, passed-down notes; the declared levels and the check registry |
| `apps/api/src/change-requests/core/domain/delivery-size.ts` | a design's size — pages and claims — kept on its output |
| `apps/api/scripts/obligations-list.ts` | `pnpm obligations:list` — the probe above |
| `apps/api/src/governance/core/ports/DocumentCatalog.port.ts` · `apps/api/src/governance/infrastructure/git/worktree-docs/DiskDocumentCatalog.ts` | the read-side port and its disk adapter over a worktree's `_rogo/` |
| `_docs/prompts/_repository-documents.md` · `_docs/prompts/_repository-documents-no-rows.md` · `apps/api/src/change-requests/infrastructure/agents/execution/prompt-resolver.ts` | the shared prompt section (the row-filing variant, and the one for an activity that files no rows) and where it is appended to every activity that was handed a profile |
| `apps/api/scripts/documents-lint.ts` | `pnpm documents:lint [path] [--fix]` — compile + lint a target checkout; `--fix` numbers bulleted obligation lists first |
| `packages/audit-events/src/events/documents-delivered.ts` | the `documents.delivered` audit event contract |
| `apps/api/test/unit/governance/document-driven-governance-{compile,lint,select,render,conformance}.spec.ts` · `attestation-rule.spec.ts` · `obligation-ledger{,-rule,-cases}.spec.ts` · `document-scope-at-delivery.spec.ts` · `apps/api/test/unit/change-requests/obligation-ledger-contracts.spec.ts` | the unit coverage (the ledger per contract and the hand-over in the last) |
| `apps/api/test/integration/document-scope-at-delivery.int.spec.ts` | path scoping and `rowsOwed` through the shared resolution, the gatherer, the gate and the prompt resolver |
| `skills/rogo-documents/` | the authoring skill + schema reference — personal via a wrapper in `~/.claude/skills/rogo-documents/` |
