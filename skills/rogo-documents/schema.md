# `_rogo/**/*.md` — control document reference

**Contents:** Frontmatter · `kind` and the body · The base set · Obligation lists (the authoring rule, items, numbering, levels, stages) · Vocabularies (`concerns`, `activities` keys, role text per level) · Hard rules (lint errors) · Defaults worth knowing

Every authored document under the root `_rogo/` (except `decisions/` and
`change-requests/`): YAML frontmatter between `---` fences, then a markdown body
read by `##` heading. The schema is `documentFrontmatterSchema` in rogo-mvp
`packages/api-schemas/src/governance/documents.ts`; the lint is `pnpm documents:lint`. A
file that fails the schema is skipped by the compiler and refused by the lint. **A key the
schema does not know is dropped silently** — no error, no warning — and its field takes its
default: a misspelled `functionalArea:` leaves `functionalAreas: []`, so the document goes
repo-wide. Spell every key from the block below.

## Frontmatter

```yaml
---
# ── identity ──────────────────────────────────────────────────────────────
id: rule.no-console-output       # 1–4 dot-joined kebab segments, ≤80. Declared, never path-derived.
title: Runtime output goes through the logger   # ≤120
description: All runtime output uses the project logger so it can be captured and filtered.  # ≤200, third person
kind: rule                       # rule | architecture | standard | checklist | reference
status: active                   # draft | active | deprecated | superseded   (default draft — draft is forced to info)

# ── subject ───────────────────────────────────────────────────────────────
concerns: [logging, conventions] # ≥1, closed vocabulary (below + _rogo/rogo.yaml)

# ── routing ───────────────────────────────────────────────────────────────
activities:                      # ≥1 key. Key = exact activity type or role. Value ≤500 chars,
  coder: >                       # rendered VERBATIM into that activity's prompt beside the document.
    Route every new runtime message through the logger. Never call console.log directly.
  reviewer: >
    Reject the change if any added line writes to the console directly; cite the file.
                                 # A document reached only through `concerns` (no key for that
                                 # activity) gets a generic line by severity instead.
excludeActivities: []            # same tokens as activities; evaluated last, always wins
functionalAreas: []              # code-map ids, any level; reaches every functional area below AND above (never a sibling). [] = repo-wide
paths: []                        # literal prefixes, no globs: a folder or one exact file. [] = not file-scoped
excludePaths: []
requestKinds: []                 # bug | feature | change | chore. [] = all
minRigor: full                   # optional: minimal | full — binds only where the map declares that floor

# ── force ─────────────────────────────────────────────────────────────────
severity: blocking               # blocking | advisory | info      (default advisory)
modality: must                   # must | must_not | should | should_not   — kind: rule ONLY
evidence: cite_file              # none | cite_file | name_test | quote_line   (default cite_file) — what every answer's locator is
answeredInWork: true             # optional. The designer's / planner's `holds` cites its OWN design section
                                 # or plan step, never existing code (the obligation is answered by the
                                 # work being written). Other activities, the coder included, get the
                                 # document unmarked. Lint warns when set on a reference, with evidence
                                 # other than cite_file / quote_line, or with no designer/planner key.
                                 # One item still answered by existing code: tag it [in-code].

# ── delivery ──────────────────────────────────────────────────────────────
delivery: inline                 # inline | summary (title line + binding text; description only when
                                 # there is no binding text) | reference   (default inline)

# ── reviewer aid (optional) ───────────────────────────────────────────────
remedy: Replace the console call with the project logger.          # ≤300
denyHint: Direct console output found; cite the file you changed.  # ≤300
examples:
  good: [server/lib/logger.ts]   # ≤5 real paths each — existence-checked
  bad: []
check:
  runner: allowlisted_script     # allowlisted_script | path_exists | glob_absent
  script: lint                   # allowlisted_script: a key the OPERATOR allowlisted in Rogo, never from this repo
  # pattern: "..."               # path_exists / glob_absent: required instead of script

# ── base set (optional) ───────────────────────────────────────────────────
base: structure                  # the base slot this document fills (see "The base set"): structure |
                                 # quality-goals | design-principles | constraints | crosscutting/<concern>
explainedIn: _docs/architecture/structure.md   # repo path of the explanation the rules come from —
                                 # existence-checked; required where the slot has a `_docs` file

# ── lineage (optional) ────────────────────────────────────────────────────
replaces: []                     # document ids — must exist in the catalog
supersededBy: null               # document id — must exist; pair with status: superseded
owner: platform                  # ≤120, display only
authority: SOC 2 CC6.1           # ≤200, display only
---
```

## `kind` and the body

Sections are read **by `##` heading**, not position. `###` headings belong to their
enclosing `##` section.

| `kind` | Required `##` sections | Optional | Binding text (what a gate holds the change to) | Obligations |
|---|---|---|---|---|
| `rule` | `Statement` (one sentence, **no modal verb**), `Why` | `Examples` → `### Do` / `### Don't` | `Statement` | `#1` — the Statement |
| `architecture` | `Summary` (≤200 words), `Constraints` | `Rationale`, `Details` | `Summary` + `Constraints` | one per numbered item of `Constraints` |
| `standard` | `Summary`, `Conventions` | `Examples`, `Rationale` | `Summary` + `Conventions` | one per numbered item of `Conventions` |
| `checklist` | `Items` | `Why` | `Items` | one per numbered item of `Items` |
| `reference` | — | anything | never binds; **no all-caps RFC-2119 word** anywhere in it | none |

A checklist, standard or architecture document whose list section lists nothing still
binds as one obligation, `#1` — its binding text read whole.

## The base set

Every governed repo has a fixed minimum of architecture documents: an **explanation** for
people in its docs root (`_docs/architecture/` by default) and a **rule set** in `_rogo/` that
Rogo delivers to agents. `_docs/` describes the architecture; the rules here are extracted from
that description and name it in `explainedIn`. The one definition is `BASE_SLOTS` in
`packages/api-schemas/src/governance/documents.ts`:

| Slot | `_docs` file (explanation) | `_rogo` (rules) — `base:` value | `explainedIn` | Owners |
|---|---|---|---|---|
| overview | `overview.md` — purpose, context, external systems, containers | — | — | — |
| structure | `structure.md` — domains, layering, ports, a coarse code map | an `architecture` document, `base: structure` | required | 1 |
| quality-goals | `quality-goals.md` — 3–5 goals as scenarios, with trade-offs | an `architecture` document, `base: quality-goals` | required | 1 |
| design-principles | `principles.md` — why the design principles, how a boundary is found | the SOLID baseline (`arch.solid` or the repo's own), `base: design-principles` | required | 1 |
| crosscutting | `crosscutting.md` — data, errors and logging, security | per concern, `base: crosscutting/data` · `crosscutting/errors-and-logging` · `crosscutting/security` | required | up to 3 per concern |
| constraints | — | an `architecture` document, `base: constraints` — technology, platform, organisation | — | 1 |
| decisions | — | `_rogo/decisions/` (the store; written only by Rogo, never claimed) | — | — |
| glossary | `glossary.md` — the shared vocabulary | — | — | — |

A slot is filled by the field, never by the path: an existing document (`arch.solid`, a
repo's own SOLID standard) fills its slot without a rename, so the ids decisions and run
records cite stay. `_rogo/rogo.yaml` sets where the explanations live and how strictly the
lint holds the repo to the set:

```yaml
documents:
  docsRoot: _docs/architecture   # default
  baseSet: warn                  # warn (default) | required
```

`warn` reports a missing slot or `_docs` file and passes, so a repo onboarding gradually is told,
not blocked; `required` fails on one. A `deprecated` reference retired in favour of a `_docs`
file takes `explainedIn` too (where its content went) and leaves `supersededBy` null.

## Obligation lists — the authoring rule, items, numbering, levels, stages

Rogo turns every delivered document into obligations, id `<documentId>#<n>`. The doer
(architect, release planner, developer) answers each `must` and `explain` one in
`documentConformance` — `holds` with a locator per `evidence`, `not_applicable` with a
reason, or (`explain` only) `not_followed` with a reason — and every reviewer of that
doer is handed the same list and attests each answer, `confirmed` or `disputed`. A
reviewer's blocking finding must name an obligation it disputed.

### The authoring rule — only what can be verified

Every obligation is one of two things, and nothing else:

- **(a) A fact a central check decides** — a claim about the code, a locator that must
  resolve, an id that must trace to the level above, a spec that must pass. The doer's
  submit and every reviewer run the same check.
- **(b) One yes/no question the reviewer judges**, answered with a cited place — a design
  section, a plan step, a file.

So:

- **No tables.** An item never asks for an answer in rows and columns (`Answer: table — …`).
  The lint refuses one. Ask the design one question at its level; each check the table asked
  for becomes a numbered `[code]` item that code review judges against the diff.
- **No multi-part items.** One question per item. An item that asks two things gets two
  answers folded into one — split it (the new item goes at the end).
- **No judgement without a testable `To hold:`.** A `judgement` item states, on a line
  `To hold: …`, what a later check tests — the spec that keeps it, a file that must exist, a
  claim. Without one it is `[non-blocking]`, or it goes (the lint refuses it).
- **Each item names the one level it applies to**, by its stage tag (below). What goes where:

  | Source | `[architect]` — solution architect | `[design]` — detailed design, planner | `[code]` — developer, code review |
  |---|---|---|---|
  | Architecture documents | constraints on the approach | applied to the interfaces | — |
  | Rules | only those that constrain the approach | only those that shape an interface | the rest — most of them |
  | Checklists | which part of a system changes | one question per checklist | every item-by-item check, against the diff |

  An item every stage answers alike (`arch.solid`'s principles, 1-5 and 11-16) stays untagged.
  Implementation detail — timeouts, log lines, spans, per-operation bounds — is always
  `[code]`.

### Items

An item is a top-level list entry of the kind's list section:

```markdown
## Items

1. [design] [must] **A write says where it lands.** The design names each write, where its
   effect lands and who reads it.
   - The writer and its reader, by file.
   - A write to the database names its table.
2. [code] **A retry is the same write.** A second attempt carries the first attempt's key,
   so it changes nothing twice. A line indented under the item continues it.
   - The key: `idempotencyKey` in `src/orders/write.ts`, from the request's id.
   - A nested list folds into its parent item; it is never an item of its own.
3. [guideline] **Names say what a thing is.** Name the operation after what it writes.
```

- **Syntax:** `N. [stage] [level] **Title.** text` at column 0 (`N)` works too). Both tags
  are optional, in either order; the bold title is required.
- **Shape:** a person scans the obligations list by its titles and opens an item only
  for the detail, so every item is written the same way:
  - **The title** — a bold sentence of its own, ending in `.` (or `?` / `!`): a
    plain-words claim of at most about 8 words, `**A start is claimed once.**`. No code
    names in it — files, tables, columns and functions go in the sub-bullets. It is the
    obligation's `title`, what every obligations list shows. It is part of the item's
    text, so it is in the digest: rewording a title is a change.
    `**Label** is …` and `**Label**: …` are not titles — the bold span itself must end
    the sentence.
  - **At most two short sentences** after it, saying what must be true, in plain words.
  - **Sub-bullets, if needed**, for the specifics: where (the file), the exact names, the
    edge cases. One fact per bullet.
- **Numbering:** `1..k`, each number once, in order. The number is the obligation's id
  for good — add new items at the end; an item rewritten into the shape above keeps its
  number (its digest moves, its id does not). A bulleted list (`-` / `*`) is numbered by
  position and warned; `pnpm documents:lint <repo> --fix` numbers it in place without
  changing any id.
- **Excluded:** fenced code blocks (``` or ~~~), nested list items (folded into the
  parent), and prose between items. `###` sub-headings stay inside the `##` section,
  and their items count.
- **Levels:** `[must]`, `[judgement]`, `[explain]`, `[non-blocking]`, `[guideline]`, lower
  case, at most one per item. Untagged, an item takes its document's level (frontmatter
  `level: judgement | non-blocking` sets it for untagged items in place of the one severity
  gives). One more tag exists, `[in-code]`: on an `answeredInWork` document it marks an item
  answered by existing code instead (warned on any other document); it combines with a level
  tag and a stage tag.

  | Level | Untagged from | What the doer owes | A disputed one leads to |
  |---|---|---|---|
  | `must` | `severity: blocking` | `holds` + evidence, or `not_applicable` + reason; never `not_followed` (waive the document instead) | the work sent back |
  | `judgement` | frontmatter `level: judgement` | as a `must`; `not_followed` + reason is open; the item states `To hold: …` | the work sent back, only through a finding naming the `To hold:` check |
  | `explain` | `severity: advisory`; a `rule` with modality `should` / `should_not` | `holds` + evidence, or `not_followed` / `not_applicable` + reason | a condition, or a send-back |
  | `non-blocking` | frontmatter `level: non-blocking` | as an `explain` | a note — never a send-back |
  | `guideline` | `severity: info`; **every** `draft` document, whatever its tags | nothing — listed | nothing |

- **Stages:** `[architect]`, `[design]`, `[code]`, lower case, at most one per item — the
  level of the work the item is on the list of:

  | Stage | On the list of |
  |---|---|
  | `architect` | `solution_architect`, and its design reviews (they attest its list) |
  | `design` | `detailed_design` and `release_planner`, and their reviews |
  | `code` | `developer` and `code_review_l1..l3` |

  Untagged, an item is on every stage's list. An item tagged with one stage is on no other
  stage's list, even when the document is delivered there: a `[code]` item of a checklist
  the detailed design reads is not on the detailed design's list. Its number is the same on
  every list — the numbering counts every item, tagged or not. A list whose items are all
  another stage's owes that step nothing (not even `#1`). An activity of no stage (an
  analyst, `cr_reviewer`) gets every item. The stage changes which items are owed, never
  which documents are delivered: role text and `concerns` still decide that.
- **Digest:** each obligation's digest covers its id, level and text (title included),
  plus the `answeredInWork` mark and the stage tag when the item carries them — so
  rewording, re-titling, re-levelling or re-staging an item is a visible change (rewrapping
  its lines is not; an untagged item keeps the digest it had before stages existed). A change request
  in flight re-owes an item whose digest moved. Only a rule's `#1` (and an empty list's)
  takes its title from the frontmatter `title`, which is not hashed.
- **Probe:** `pnpm obligations:list --repo <repo> --activity <exact type> [--paths p,q]
  [--areas a,b] [--kind bug|feature|change|chore] [--rigor minimal|full] [--json]` prints
  the list an activity would owe, with the digest. `--activity` takes an exact type, never
  a role. Without `--rigor`, every `minRigor` document is left out. It boots the api's
  config, so it needs the api's environment (run it in the api container, or with the
  clone's `.env` loaded); `documents:lint` does not.
- **Order, no cap:** every document that applies to a change reaches the activity —
  nothing is cut. Within a severity, documents are ordered: carrying an item tagged with
  the activity's stage, then addressed to that activity, then claimed upstream, then
  narrowest scope. Every binding document therefore costs every run it reaches: its
  obligations × the activities it reaches × the reviewers who attest each answer. Keeping
  that load right is the catalog's grooming (SKILL.md), never a limit in the pipeline.

## Vocabularies

### `concerns` — platform baseline

```
architecture  boundaries  api-contract  data-model  persistence  integration
concurrency   state
security      authn-authz secrets       privacy     compliance
performance   reliability error-handling observability logging   resilience
testing       style       naming        conventions dependencies documentation
accessibility i18n        ui            communication process
```

Repo additions: `_rogo/rogo.yaml`

```yaml
schemaVersion: 1
concerns: [kiosk-hardware, speech]   # kebab-case
```

### `activities` keys — exact type or role

| Role | Live activity types |
|---|---|
| `analyst` | `design_triage` `planning_triage` `cr_intake` `run_analysis` `run_conversation` `target_chat` `ask_judge` `cr_assist` |
| `designer` | `solution_architect` (high-level, no files) `detailed_design` (file by file) |
| `planner` | `release_planner` `phase_planner` |
| `coder` | `developer` `merge_resolution` |
| `reviewer` | `design_review_l1` `design_review_l2` `design_review_l3` `detailed_design_review_l1` `detailed_design_review_l2` `detailed_design_review_l3` `plan_review_l1` `plan_review_l2` `plan_review_l3` `code_review_l1` `code_review_l2` `code_review_l3` `cr_reviewer` `integration_review` |
| `verifier` | `local_verification` `remote_ci` `preview_deploy` |
| `committer` | `phase_committer` |
| `closer` | `phase_closer` `cr_closer` |

A role key reaches every live type in that role. The Ask purposes are valid keys too:
`similar_work`, `suggest_functional_areas`, `change_impact`, `review_follow_up_summary`.
An unknown token, or one that expands to zero live activities, is a lint error — in
`activities` and `excludeActivities` alike.

### Role text per level

Role text (the value of an `activities` key) is instruction prose: it is rendered beside the
document and owes nothing on its own — the numbered items are the list. Write it under the
**activity** key of the level it is for; the exact type key wins over the role key:

| Key | Only what… |
|---|---|
| `solution_architect:` | constrains the approach — components, where they land, the interfaces between them |
| `detailed_design:` | shapes an interface — file by file |
| `planner:` | carries an answer into the step that implements it |
| `coder:` | the code must do |
| `code_review_l1:` `code_review_l2:` `code_review_l3:` | is judged against the diff |

A role key — `designer:` (both design levels), `reviewer:` (every reviewer: design, plan and
code reviews alike) — only for text every type in that role needs, such as "attest each item
by its id". Implementation detail (timeouts, log lines, spans, per-operation bounds) under
`designer:`, `solution_architect:`, `detailed_design:` or `reviewer:` is warned: it belongs
under `coder:` and the code review keys.

## Hard rules (lint errors)

1. Unknown `concerns` / `functionalAreas` / `activities` value.
2. `severity: blocking` with `delivery: reference` — if it binds, it is in the prompt.
3. A modal verb (`must`, `shall`, `should`, `may`) inside a `rule`'s `## Statement`.
4. An all-caps RFC-2119 keyword anywhere in a `reference` document.
5. A required `##` section missing for the kind.
6. `replaces` / `supersededBy` naming an id not in the catalog.
7. `examples` path that does not exist; `check.runner` without its `script`/`pattern`.
8. Bad YAML, schema violation, duplicate `id`, no frontmatter — compiler skips, lint refuses.
9. A list item number used twice, a gap in the numbering, an item numbered 0, numbered and
   bulleted items mixed in one list section, a tag after the marker that is neither a level,
   a stage nor `[in-code]`, two level tags on one item, two stage tags on one item.
10. A list item that does not open (after its tags) with a bold title ending in `.` / `?` /
    `!`. `--fix` never writes one.
11. A list item that asks for its answer as a table — an `Answer:` line (`Answer: table — …`),
    at any level. Nothing reads a table answer.
12. Base set: a slot claimed by more documents than it allows (one owner, or three per
    cross-cutting concern); a base document whose `explainedIn` is missing where the slot
    requires one, or names a path that does not exist (any document's `explainedIn` is
    existence-checked); a `base:` document that is `deprecated` or `superseded`; under
    `baseSet: required`, a slot no document claims and a missing `_docs` base file. An unknown
    `base:` value is a schema violation (hard rule 8).

Warnings: `modality` on a non-rule (ignored); `blocking` with `evidence: none`;
`supersededBy` set while `status` is not `superseded`; a blocking document with no scope
(no `paths`, `functionalAreas` or `requestKinds` — none of its answers may be a
whole-document `not_applicable`); a bulleted list (number it — `--fix`); list numbers out
of order; a list item running past about 60 words before its first sub-bullet (title
included — move the specifics into sub-bullets); the `answeredInWork` / `[in-code]` cases
above;
implementation detail — a timeout, a log line, a span, a per-operation bound — in
`designer:`, `solution_architect:`, `detailed_design:` or `reviewer:` text, or in an item
tagged `[architect]` / `[design]` (tag it `[code]`, or say it under `coder:` and the code
review keys); a missing or broken `_rogo/rogo.yaml` (the baseline concerns still apply);
under `baseSet: warn` (the default), a slot no document claims and a missing `_docs` base
file.

Advisories (printed, never failing): a functional area named by its `formerly` id — use
the current one.

**`Catalog is clean.` prints whenever there are no errors — warnings included.** Done
means no errors *and* no warnings; read the Warnings section, not just the last line.

## Defaults worth knowing

- An axis left empty admits everything: `functionalAreas: []`, `paths: []`,
  `requestKinds: []` mean repo-wide, all files, all kinds. Exclusion is the
  deliberate act.
- `status: draft` delivers but forces `info` — a catalog left in draft binds nothing.
- `severity` defaults to `advisory` so a fresh catalog cannot wedge a repo.
- The id prefixes (`rule.`, `arch.`, `std.`, `check.`, `ref.`) are convention; the schema
  does not enforce them. Keep them anyway — people find documents by them.
- Without a code map only documents with `functionalAreas` fail the lint; `paths`- and
  `requestKinds`-scoped ones still lint.
