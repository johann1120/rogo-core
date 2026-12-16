---
name: rogo-documents
description: "Drafts or refreshes a target repository's Rogo control documents — the `_rogo/**/*.md` rules, standards, architecture, checklists and references Rogo delivers into an activity's prompt — derived from the repo's own conventions, never invented; loops on `pnpm documents:lint`. Runs inside the target repo; needs a code map."
when_to_use: "\"control documents\", \"rogo documents\", \"document catalog\", \"/rogo-documents refresh\"."
argument-hint: "[refresh]"
---

# Rogo control documents — put the repo's own rules where an agent is held to them

**Requires:** the rogo-mvp checkout `~/_source/shyfox/rogo/_repos/rogo-mvp` (`pnpm documents:lint` lives there), `pnpm`, a clean code map.

You are running **inside a target repository**. Your job is to turn the rules this
repo already states — in its agent guide, its docs, its lint config, its CI — into
documents Rogo can deliver to the right activity and, where they bind, demand a
disposition on. You do not commit. The human curates.

Two modes:

- **`/rogo-documents`** — no catalog. Draft it.
- **`/rogo-documents refresh`** — a catalog exists. Lint it, check each document
  still matches what the repo says, capture conventions added since, propose the
  smallest edit.

Preconditions, both hard:

- The lint runs from the rogo-mvp checkout, `~/_source/shyfox/rogo/_repos/rogo-mvp` (this works inside rogo-mvp itself too).
- The code map exists and lints clean (`pnpm code-map:lint`). A document's
  `functionalAreas` are validated against the ids the map defines — its central list
  `_rogo/functional-area-list.yaml` (or, on the older format, its defining folder
  policies); without a map every document with `functionalAreas` fails the lint. Run
  `rogo-code-map` first if it does not.

Field reference, body contracts, vocabularies: [schema.md](schema.md). Read it
before writing a document.

## Rules you do not break

- **Never invent a rule.** Every document traces to something the repo already says. A base
  document's source is its `_docs/architecture/` explanation: a description that implies the
  rule is enough — `_docs` describes, this skill extracts the rules. The one exception is the
  SOLID baseline (step 2), which every repository gets.
- **Never keep a binding document that fails the worth test** (step 2). Few strong
  obligations beat many weak ones.
- **Never set `blocking` without naming the evidence** in this repo that makes it a
  hard gate.
- **Never write into `_rogo/decisions/` or `_rogo/change-requests/`.**
- **Never put a modal verb in a rule's `## Statement`.** Modality is the field.
- **Never delete a document** — deprecate or supersede.
- **Never renumber a list item.** Its number is its obligation id (`<documentId>#<n>`); a new item goes at the end, and a rewritten item keeps its number.
- **Never write an obligation nothing can verify.** Each item is a fact a central check decides
  (a claim, a locator, an id that traces, a spec that passes) or one yes/no question a reviewer
  judges with a cited place — no tables, no multi-part items, no judgement without a `To hold:`
  (schema.md §"The authoring rule").
- **Never write a list item without its title.** Every item opens with a bold sentence of its own, `**A start is claimed once.**` — the line a person scans the obligations list by; the lint refuses an item without one.
- **Never commit.** Files stay in the working tree; the human commits.

## What a control document is

One markdown file with YAML frontmatter, anywhere under the **root** `_rogo/`
except `decisions/` and `change-requests/` (reserved). Convention, so a human can
find things — the compiler infers nothing from the folder:

| Folder | `kind` | One document is… |
|---|---|---|
| `_rogo/rules/` | `rule` | one obligation, one sentence, that a gate can ask "does this hold?" about |
| `_rogo/architecture/` | `architecture` | a structure to uphold — layers, boundaries, where things go — its constraints a numbered list |
| `_rogo/standards/` | `standard` | conventions for a technology or layer, as a numbered list |
| `_rogo/checklists/` | `checklist` | numbered items the doer answers one by one and every reviewer attests |
| `_rogo/docs/` | `reference` | information only — never binds |

The frontmatter says **what it is about** (`concerns`), **who reads it and what
they must do with it** (`activities`), **where it applies** (`functionalAreas`,
`paths`, `requestKinds`), and **how hard it binds** (`severity`, `modality`,
`evidence`). Nothing is inferred from the filename, folder or body.

**Every binding document becomes a numbered list of obligations.** Rogo turns each
document an activity is delivered into obligations — a rule is one (`#1`, its
Statement); a checklist, standard or architecture document one per numbered item of
its `## Items` / `## Conventions` / `## Constraints`. The doer (architect, planner,
developer) answers every `must` and `explain` obligation item by item, and every
reviewer of that doer attests each answer from the same list. A reviewer can block
only on an obligation it disputes: a rule you leave as prose is one `#1` the reviewer
judges whole, and a rule nobody wrote down cannot block at all. So write lists as
numbered items, one checkable statement each, every one opening with a short title
sentence (item shape, syntax and levels: schema.md §"Obligation lists").

**Every item is on the list of one level.** The architect (`[architect]`) decides the
approach, the detailed design and the planner (`[design]`) the interfaces and the slices,
the developer and code review (`[code]`) everything checked against the diff. A stage tag
puts an item on that level's list only; untagged, it is on every level's. Tag each item with
the one level it applies to, and keep implementation detail — timeouts, log lines, spans,
per-operation bounds — at `[code]` (schema.md, "Stages" and the table under "The authoring
rule").

## The steps

### 1. Survey — where this repo already states its rules

Read, in this order:

- **the base set's explanations** — the docs root `_rogo/rogo.yaml` names (`documents.docsRoot`,
  default `_docs/architecture/`): `overview.md`, `structure.md`, `quality-goals.md`,
  `principles.md`, `crosscutting.md`, `glossary.md` (`BASE_SLOTS`, schema.md "The base set"). They
  are the first source of the architecture rules. Missing ones are `/rogo-setup`'s to draft, with
  the person — never this skill's.
- the agent guide: `CLAUDE.md`, `AGENTS.md`, `.cursorrules`, `.github/copilot-instructions.md`
- `README`, `CONTRIBUTING`, `_docs/`, `docs/`, `ARCHITECTURE`, any ADR folder
- lint and format config: `eslint.config.*`, `biome.json`, `.editorconfig`,
  `tsconfig` strictness, `.dependency-cruiser.*`, `knip.json`
- CI: `.github/workflows/*`, what the gate actually runs
- PR / issue templates

**Every document must be traceable to one of these.** You are transcribing rules the
repo has already chosen into a form an activity can be held to. If the repo does not
say it, you do not write it. A rule you invented is a rule nobody agreed to, enforced
on every change from now on.

### 2. Pick what becomes a document

**The base set comes first.** Before any other document, fill the base slots (schema.md, "The
base set"): `structure`, `quality-goals`, `design-principles`, `constraints`, and
`crosscutting/<concern>` for `data`, `errors-and-logging` and `security`. Each is drafted from its
`_docs` explanation — the rules the explanation states or implies, in the slot's kind
(`architecture` for structure, quality goals and constraints; the SOLID baseline for design
principles, below; for a cross-cutting concern the standard or rules that already own it, or a new
standard) — and carries `base: <slot>` and `explainedIn: <its _docs file>` (constraints need no
`explainedIn`). A rule a gate already enforces is named in a `## Enforced by the gate` section,
not numbered (worth test 2). An existing document that already holds a slot's rules takes the
`base:` field and keeps its id — never a rename. A slot the repo's docs say nothing about is
**reported missing, never invented**: the lint keeps the gap visible (`documents.baseSet: warn`
reports it; `required` fails on it) until the person writes the explanation (`/rogo-setup`).

From the survey, list the other candidates. Good candidates:

- An obligation phrased as "never", "always", "must", "do not", or enforced by a
  lint rule or CI step → `rule`. One obligation per document. A sentence that
  contains "and" is usually two rules.
- A layering or boundary description (which folder may import which, where adapters
  live, where the composition root is) → `architecture`.
- A convention per technology (import aliases, naming, file placement, test
  placement, how migrations are written) → `standard`.
- A "before opening a PR" or "before declaring done" list → `checklist`.
- Background a reader needs but nothing checks (what the product is, how to run it,
  where the requirements live) → `reference`.

**Keep only the strong ones — the worth test.** Governance costs something on every
change. Each binding item is an answer the doer owes and every reviewer attests,
`advisory` included (its items are owed `explain` answers). Nothing caps what an activity is
delivered: every document that applies reaches it, so every weak document is paid for on every
run it reaches, and waters down the strong ones. A candidate becomes a binding document only if it passes all three tests:

1. **It prevents real damage.** Breaking it causes a bug, an outage, a broken consumer, a
   security or data hole, or wears away a structure the architecture depends on. Taste,
   tidiness and "nice to have" fail.
2. **Nothing already enforces it.** If a lint rule, type check, architecture test or CI
   step already fails the build on it, a document repeating it adds an answer and no
   protection. Name that gate in one line inside the architecture or standard document
   it belongs to instead.
3. **It is not already said.** One obligation lives in one place. When two documents say
   the same thing (a rule restating an architecture constraint, a checklist restating
   the rules), they become one: the constraint in the architecture document, and the
   other deprecated.

Background a reader needs and nothing checks is a `reference` (`info`, owes nothing).
Operational how-to (running the stack, where a doc lives) becomes a `reference` only
when an agent fails a step without it. Otherwise it is left out.

Aim for 5–12 binding documents in a first draft, the base set included, and groom them (below).
More is worse, not better.

**Every repository gets the SOLID baseline, `arch.solid`.** SOLID is always an
architectural requirement, in every repository Rogo governs, whether or not the repo
writes it down. It is the one document Rogo brings rather than derives, and unlike
`check.side-effects` below it is not optional. Its shape:

- `id: arch.solid`, `kind: architecture`, `severity: blocking`, `status: active`,
  `evidence: cite_file`, `delivery: inline`, `concerns: [architecture, boundaries]`,
  `answeredInWork: true` (the designer cites its design, the planner its plan step; the
  coder, whom the field does not reach, cites the code).
- **Scoped by `paths`** to every source root of this repository: every folder holding
  production code, as literal prefixes. Never unscoped (the lint warns), never narrower:
  it holds for all code. Docs, config and data are outside it.
- `## Constraints`: five `[must]` items in this order, so `#1`…`#5` mean the same
  principle in every repository:
  1. **Each unit has one reason to change.** (single responsibility)
  2. **New behaviour extends; it does not edit.** (open/closed)
  3. **Every implementation honours its contract.** (Liskov substitution)
  4. **An interface is as small as its consumers need.** (interface segregation)
  5. **Code depends on abstractions its own layer owns.** (dependency inversion)

  Each one has at most two sentences, plus sub-bullets in this repo's own terms from the
  survey: its extension points (registries, plugin hooks, ports), its shared contracts,
  its layers and composition root. A repo that names none still gets the five items, in
  general terms.
- The five items carry **no stage tag**: every level answers them, each at its own altitude.
- `activities`:
  - `solution_architect`: one line per principle on how the components satisfy it — who
    owns each contract, and which extension point each new behaviour registers into.
  - `detailed_design`: the same, file by file.
  - `planner`: no step leaves a principle broken, not even for a phase.
  - `coder`: walk all five against the diff before done, with no exception for
    "temporary" code.
  - `reviewer`: attest each item by its id; a violation is a dispute that cites the file
    (every reviewer needs exactly this, so the role key).
- A repository that already has a SOLID document under another id or kind keeps that id,
  because decisions and runs hold it. Bring it to this shape — blocking, all five
  numbered in order, all five readers, scoped to every source root — and never add a
  second one beside it. Repo-specific rules that only restate a principle (a "register
  into an extension point" rule, a "the inner ring owns the contract" rule) fold into
  that item's sub-bullets and are deprecated. One with a check of its own stays.

**The architect actively looks for missing service boundaries.** Extend that same SOLID
baseline rather than adding a second SOLID document. Keep items 1-5 stable and append:

- Items 6-8, `[architect] [judgement]`: existing capabilities considered before new owners;
  one authoritative owner per changed policy; and an owning boundary for shared guarantees.
  Each has its own concrete `To hold:` condition, answered in the design's **Service boundaries**
  section. The owner may be a cohesive function or in-process module, not a deployed service.
- Item 9, `[design] [judgement]`: replaced policy paths have explicit removal or delegation in
  the detailed design and owning plan steps, so migration leaves one authority.
- Item 10, `[code] [must]`: migrated consumers use the agreed owner; superseded policy no
  longer remains independent. Cite implementation and observed verification.

**Every repository also gets the basic architecture principles.** Append items 11-16 to the
same baseline, with these fixed titles, each `[judgement]` with one short `To hold:`, and no
stage tag, so every level answers them at its own altitude, like 1-5. Each takes a sub-bullet
naming this repo's own example where the code has one:

11. **Each piece of knowledge lives in one place.** A rule, mapping, constant or formula is
    defined once and imported where it is used, never copied (DRY). To hold: nothing the change
    adds copies a definition that already exists.
12. **Each responsibility has one point of ownership.** One module does a given job, and every
    caller goes through it instead of doing it again. To hold: no job the change does is done
    a second time beside its owner.
13. **Logic is pure; side effects sit at the edges.** Decisions are functions of their inputs;
    the code around them does the reading and writing, and data is not mutated in place.
    To hold: no database, file, clock or network access inside the decision logic the change adds.
14. **The simplest design that works.** A change solves its problem with the fewest moving
    parts (KISS). To hold: each layer or abstraction the change adds has a use today.
15. **Nothing is built before it is needed.** No option, extension point or code path for a
    case nobody has today (YAGNI). To hold: each option or code path the change adds has a caller.
16. **Inputs are checked at the edge.** A request, file or external reply is validated where it
    enters, and bad input is refused there with a clear error, so the core trusts its data.
    To hold: each new entry point validates its input.

Reading ranges in `activities`: `solution_architect` 1-8 and 11-16; `detailed_design` and
`planner` 1-5, 9 and 11-16; `coder` and the code reviews 1-5 and 10-16. A baseline whose
numbers are already taken appends these six at its next free numbers, never renumbering.

Use Rogo's `_rogo/standards/solid-in-run-services.md` as the worked example, adapting its source
paths and existing owners to the target repository. For an existing baseline with additional
items, append with its next numbers instead; never renumber established obligations. Include
the architect and its reviewers through `activities`, never exclude `solution_architect`, and
probe stage-specific delivery before calling the update complete.

Direct-editing agent guides link the canonical standard and state the local plan workflow:
check existing plans, maintain the progress index after each phase, retain unresolved work,
record actual verification and archive only verified completion. Rogo-governed CRs use their
structured plan and stored progress rather than a second Markdown progress record. These
instructions live in the repository; they never depend on a personal skill being installed.

**Offer `check.side-effects` to every repo with write paths.** When the survey finds
code that writes — a migration or schema folder, a data-access or repository layer,
event publishers, workflow/job code, anything that calls out to another system — offer
this checklist, adapted from Rogo's own (`_rogo/checklists/side-effects.md` in the
Rogo repository). It is the one checklist offered rather than derived: reviewers keep
asking these questions of any design that writes, and a design answers them only when
they are on its list. Its shape:

- `id: check.side-effects`, `kind: checklist`, `severity: blocking`,
  `evidence: cite_file`, concerns from the vocabulary that fit (`reliability`,
  `persistence`, `resilience`), **no `minRigor`** — it reaches small designs too.
- **Scoped by `paths`** to this repo's write-path folders (prefixes, no globs), never
  unscoped: a change outside them answers nothing, and one inside can still mark it
  `not_applicable` with a reason when it writes nothing.
- **Item 1, `[design]`** — one yes/no question the design answers in its own "Side effects"
  section: is every write the change adds safe to run twice?
  (`**Every new write is safe to retry.**`)
- **Items 2–7, `[code]`** — the checks code review makes against the diff, per operation
  with side effects: (2) what it writes and where the effect lands; (3) its retry
  identity — the key, or not retryable and why that is safe; (4) each crash point
  between recording and sending, and its recovery; (5) its deadline and what happens on a
  late completion; (6) rollback order and what holds while old and new versions run side
  by side; (7) cleanup of half-done work — its trigger and its bound. Each written in the
  item shape below — a title such as `**A write says where it lands.**`, a sentence, the
  specifics as sub-bullets. All seven `[must]`; none asks for a table.
- `activities`: `detailed_design` — answer item 1 in a "Side effects" section, cited as
  `design/detailed-design.md#Side effects`; `planner` — carry the answer into the step that
  implements it; `coder` — implement each `[code]` item and cite where it landed;
  `code_review_l1` … `code_review_l3` — check each `[code]` item against the diff;
  `reviewer` — attest each item by its id.
- `excludeActivities: [solution_architect]` — the high-level design names no files and no
  writes, so nothing here is the architect's.
- `answeredInWork: true` — the detailed design answers item 1 by citing its own "Side
  effects" section, and the planner by citing its plan step, never existing code (the
  developer, whom the field does not reach, cites the code).

Propose it like any other document — the repo owner accepts, edits or declines it —
and adapt the item wording to the repo's own words (its queue, its job runner, its
ORM); never copy Rogo's `paths`.

### 3. Write each document

For every document:

- **`id`** — `<prefix>.<slug>`: `rule.`, `arch.`, `std.`, `check.`, `ref.`. Stable
  forever; never derived from the path.
- **`concerns`** — from the platform vocabulary in schema.md. If nothing fits,
  add a kebab-case token to `_rogo/rogo.yaml` (`{schemaVersion: 1, concerns: [...]}`)
  and say so in the report. Do not stretch `conventions` to mean everything.
- **`activities`** — one key per reader, and the value is what *that activity* must
  do with the document, in its own terms (≤500 chars). Write it under the **activity key
  of its level** (schema.md, "Role text per level"):
  - `solution_architect:` — only what constrains the approach: components, where they
    land, the interfaces between them, decisions, risks; never files.
  - `detailed_design:` — only what shapes an interface, file by file.
  - `planner:` — how to carry an answer into the step that implements it.
  - `coder:` — what to follow and what never to do.
  - `code_review_l1:` / `code_review_l2:` / `code_review_l3:` — what is judged against the
    diff, and what is a rejection there.

  A role key only for text every type in that role needs: `designer:` reaches both design
  levels, `reviewer:` every reviewer — design, plan and code reviews alike — so it carries
  what they share ("attest each item by its id; dispute one that does not hold, citing the
  place") and never a check only code review can make. Implementation detail (timeouts,
  log lines, spans, per-operation bounds) never goes under `designer:`,
  `solution_architect:`, `detailed_design:` or `reviewer:` — the lint warns. Keys are
  exact activity types or roles (list in schema.md). A rule about code needs `coder` and
  the code review keys; an architecture document usually needs `solution_architect`,
  `detailed_design`, `planner`, `coder` and `reviewer`. A document answered only by how
  the code is written (logger calls, label names, schema names, fixtures, module and port
  layout) gets `excludeActivities: [solution_architect]` — `concerns` alone would deliver
  it to the architect. The exact type key wins over the role key.
- **`answeredInWork: true`** — for a document the designer or planner answers with the
  work it is writing (a design section, a plan step) rather than with code that exists:
  checklists a design must walk, like `check.side-effects`. An item of it still answered
  by existing code is tagged `[in-code]`. Leave it off for anything the code already has
  to show.
- **`functionalAreas`** — only where the rule is genuinely about one part of the
  product, using ids from the map, at the level the rule is about: a document reaches
  every change request whose functional areas meet its own — below it AND above it (one
  bound to a child also reaches a change request classified at its parent; never a
  sibling), so bind to the highest one the rule holds for, not to each child. Use current ids: one the list keeps under
  `formerly` still resolves, but the lint prints an advisory to use the current id.
  `[]` (repo-wide) is the normal case for conventions.
- **`paths`** — literal prefixes (a folder, or one exact file), only when the rule is
  about that code. No globs.
- **`severity`** — `advisory` by default. `blocking` **only** where the repo's own
  material makes it a hard gate (CI fails on it, the guide says "never"/"MUST", a
  lint rule errors) — and then set `evidence` to what a conformance row must show
  (`cite_file` for "where I did it", `name_test` for "which test proves it",
  `quote_line` for "the exact line"). Name the evidence for every `blocking` in your
  report. `info` for background. Keep blocking documents few: nothing caps delivery, so each
  one is owed on every run it reaches (grooming, below).
- **`modality`** — `rule` only. `must` / `must_not` / `should` / `should_not`. It is
  a field: the `## Statement` sentence carries **no** modal verb.
- **`status: active`**. `draft` is delivered but forced to `info`, so a catalog left
  in draft binds nothing — the human's review before commit is the safeguard, not
  the draft flag.
- **`delivery`** — `inline` for rules and checklists (short, binding); `summary` for
  long architecture/standard documents (title line + binding sections; the description
  only when nothing binds);
  `reference` for `reference` kind. Never `reference` with `blocking` — that errors.
- **Body** — the required `##` sections for the kind (schema.md), read by heading.
  `rule`: `## Statement` is one sentence with no modal verb, `## Why` says what goes
  wrong otherwise. `reference`: no all-caps RFC-2119 words anywhere.
- **The list** (`checklist` `## Items`, `standard` `## Conventions`, `architecture`
  `## Constraints`) — numbered `1.`, `2.`, … with no gaps or repeats, one checkable
  statement per item. Every item has the same shape, written for the person who scans
  the obligations list first and the step that answers it second:

  ```markdown
  1. [must] **A start is claimed once.** Every way a change request starts goes through
     one claim, so two clicks never start it twice.
     - Where: `startLinked` in `src/start/start.ts`.
     - The pane and the Dashboard both call it.
     - A second claim of a started request is refused, not retried.
  ```

  - **The title** — `**Title.**` right after the number and tag, a bold sentence of its
    own ending in `.` (or `?` / `!`): a plain-words claim of at most about 8 words. No
    code names in it — no file, table, column or function. It is what every obligations
    list shows; the lint refuses an item without one, and `--fix` never adds it.
  - **Then at most two short sentences** saying what must be true, in plain words.
  - **Then, if needed, sub-bullets** (indented under the item) for the specifics: where
    (the file), the exact names, the edge cases. One fact per bullet. The lint warns on
    an item that runs past about 60 words before its first sub-bullet.

  The level tag is optional: an item takes its document's level (`blocking` → `must`,
  `advisory` → `explain`, `info` → `guideline`) unless the repo's own material makes
  this one item stronger or weaker than the rest. Each item is answered on its own, so
  an item that bundles two checks gets two answers folded into one — split it (the new
  item goes at the end). Prose that is not a list item is context, not an obligation.
- **The stage tag** — `[architect]`, `[design]` or `[code]` before the title (beside a
  level tag), naming the one level whose list the item is on: `[architect]` what the
  approach must hold, `[design]` what an interface or a plan step must hold, `[code]`
  what code review checks against the diff. Leave an item untagged only when every level
  answers it alike. Never ask for a table: a checklist that walks a change item by item
  gives the design **one** `[design]` yes/no question and makes each check a `[code]` item.
- **`activities` for a list** — tell the doer to answer each item by its number in
  `documentConformance` (and, for a designer, where in the design the answers go); tell
  the reviewer to attest every item by its id and to dispute the ones that do not hold —
  its blocking findings name the item they fail.
- **`examples.good` / `.bad`** — real paths in this repo, existence-checked. Use them
  when the repo has a clear exemplar; skip them otherwise.

### 4. Verify — and loop until clean

```
cd ~/_source/shyfox/rogo/_repos/rogo-mvp && pnpm documents:lint <absolute-path-to-this-repo>
cd ~/_source/shyfox/rogo/_repos/rogo-mvp && pnpm documents:lint <absolute-path-to-this-repo> --fix   # number bulleted lists in place, then lint
```

`--fix` rewrites every list that is bulleted throughout as a numbered one, each item
keeping its position as its number, so no obligation id changes. A list that mixes
numbers and bullets is an error `--fix` leaves to you, and so is an item with no title:
write the title yourself, from what the item says.

Output: **Documents (n)** — one line per document with kind/severity/delivery;
**Advisories** — never failing (a functional area named by its `formerly` id);
**Warnings** — sloppy authoring (modality on a non-rule, blocking with no evidence,
`supersededBy` without `status: superseded`, a list item running past about 60 words
before its first sub-bullet) and implementation detail at a design level
(in `designer:` / `solution_architect:` / `detailed_design:` / `reviewer:` text or an
`[architect]` / `[design]` item); **Errors** — the hard rules: a table item, unknown
concern or functional area, a dead or unknown `activities` key, blocking + reference, a missing
required section, a modal verb in a Statement, RFC caps in a reference, a dangling
`replaces`, an example path that does not exist, a file that would not parse, a list
item number repeated, missing (a gap) or 0, numbered and bulleted items mixed, a tag
that is neither a level, a stage nor `[in-code]`, two level tags or two stage tags on one
item, a list item that
does not open with a bold title sentence
(`**Label** is …` and `**Label**: …` are not titles — the bold span itself must end in
`.` / `?` / `!`).

Then look at the list a step will owe, as Rogo will build it:

```
cd ~/_source/shyfox/rogo/_repos/rogo-mvp && pnpm obligations:list --repo <absolute-path-to-this-repo> --activity solution_architect [--paths p,q] [--areas a,b] [--kind feature] [--rigor full]
```

`--activity` is an exact type (`detailed_design`, `developer`, `code_review_l1`, …), never
a role; run it for each doer the catalog addresses — at least once per stage
(`solution_architect`, `detailed_design`, `developer`), since a stage-tagged item is on its
stage's list only. Without `--rigor full`, `minRigor`
documents are left out. It needs the api's environment — if it fails with "Invalid
environment configuration", run it inside the api container. It prints every
obligation's id, level and text, grouped by document with why the document was
selected, and the list's digest. Check each item reads as one thing a
reviewer can confirm or dispute, that its title alone says what that thing is, that each
level's list holds only that level's items (no file, timeout or log line on the
architect's), and that the list is not dominated by `#1`s of documents that are really
lists in prose.

Exit 1 on any error. `Catalog is clean.` prints whenever there are no **errors** — it
says nothing about warnings. Done is no errors and an empty Warnings section; fix
warnings too.

### Grooming — the catalog's cost against its worth

Nothing in the pipeline limits what an activity is delivered: keeping the load right is this
skill's job, in draft and in refresh mode alike.

- **Cost of each binding document:** its obligations × the activities it reaches × the
  reviewers who attest each answer. Measure it with `pnpm obligations:list` per stage
  (`solution_architect`, `detailed_design`, `release_planner`, `developer`, `code_review_l1`)
  on **real area sets** — the areas of recent change requests (`--areas a,b`), not the
  all-areas superset.
- **Worth against cost:** the worth test's three questions plus the cost. Each binding
  document is kept, narrowed in scope, folded into its architecture document's Constraints,
  downgraded to a `reference`, or retired — each outcome named in the report with its reason.
- **Scope:** every binding document scoped as narrowly as its rule allows (`functionalAreas`,
  `paths`, `activities`, stage tags). An unscoped blocking document says, in the report, why it
  holds everywhere.
- **Growth:** a feature's rules go into its architecture document's Constraints, not one
  document per rule. In refresh mode, compare each activity's documents and obligations with
  the last refresh's report and flag what grew.
- **Report:** per activity, on the real area sets, documents and obligations before and after.

### 5. Report

1. **A table** — id → kind → severity → activities → **derived from** (the file and
   line in this repo the document transcribes).
2. **What you left out or cut**: conventions you found but did not turn into documents,
   and every document deprecated or folded away. Name, for each, the worth test it failed
   (no real damage, already enforced by a named gate, already said by a named document),
   or why else (too vague, not a rule).
3. **The judgement calls** — every `blocking` and its evidence; every concern you
   added to `rogo.yaml`; every scope (`functionalAreas`/`paths`) you narrowed; every
   place the repo's own docs contradicted each other and which one you followed.
4. **The base set** — each slot and the document that fills it, or "missing: no explanation
   in `_docs/architecture/`".
5. **The load** — the grooming report: per activity, on the real area sets, documents and
   obligations, and each grooming outcome with its reason.

## Refresh mode

1. Lint first. Errors and warnings are the first half of the drift report.
2. **The base set.** Every slot filled by a delivered document and its `explainedIn` live (the
   lint checks both). Then each `_docs/architecture/` base file is read for rule-shaped
   sentences: a rule found only there is moved to its `_rogo` document; one found in both is cut
   from `_docs` and the `_docs` text links it by id. Then every path, type, function, env var and
   count a base document states — `_docs` and `_rogo` alike — is checked against the code
   (`rg`, `ls`); a wrong one is corrected in `_docs` first, then the `_rogo` copy re-derived from
   it.
3. For each existing document, re-read its **source** (the report from the original
   draft names it; if lost, find the rule in the survey material). A base document's source is
   the `_docs` description it was extracted from: a description that implies the rule is
   enough, and `_docs` no longer wording it as a rule is no reason to deprecate it — a
   description that implies a rule and links its id leaves the active rule unchanged. Still
   stated or implied → leave it. Changed → edit the document to match. Gone →
   `status: deprecated`, never delete.
4. **SOLID baseline.** `arch.solid`, or the repo's existing SOLID document, is present
   and in the baseline shape (step 2). If it is missing, add it; if it is weaker, bring it
   to the shape.
5. **The worth test, on every binding document.** Apply step 2's three tests to each
   one. One that fails becomes `status: deprecated`, or is folded into the document that
   already says it and then deprecated. Its source still stating it is no reason to keep
   it. List each in the report with the test it failed; the human reverts any they want
   to keep.
6. Re-survey the agent guide, docs and lint config for conventions added since; add
   documents for them by the rules above.
7. Lists: a binding standard, architecture document or checklist with no numbered
   list (a `#1` in `pnpm obligations:list`) whose binding text is really a list in
   prose gets its items numbered, wording kept; a bulleted list is numbered with
   `--fix`. An item not yet in the item shape (step 3, "The list") — no title, or one
   dense paragraph of names and edge cases — is rewritten into it: a title, at most two
   short sentences, the specifics as sub-bullets. The meaning stays the same and the
   item keeps its number; only its text changes, so its digest moves (a change request
   in flight re-owes that item) while its id does not. Never renumber, merge or reorder
   items in a rewrite; an item that bundles two checks keeps its number for the first,
   and the second goes at the end as a new item.
8. **Levels.** Move each document's text and items to the level they belong to
   (schema.md, "The authoring rule" and "Role text per level"):
   - Role text under `designer:` that only one design level needs moves to
     `solution_architect:` (what constrains the approach) or `detailed_design:` (what shapes
     an interface); text under `reviewer:` that only code review can check moves to
     `code_review_l1` … `code_review_l3`; implementation detail leaves every design-level
     and `reviewer:` key for `coder:` and the code review keys. Text no level needs is
     deleted.
   - Each numbered item gets the stage tag of the one level it applies to, number kept;
     an item every level answers alike stays untagged.
   - A table item becomes one yes/no question at its level (the item keeps its number, its
     `Answer: table` line goes), and each check its columns asked for becomes a new `[code]`
     item at the end. A multi-part item keeps its number for its first part; each other
     part goes at the end as an item of its own.
   - A `judgement` item with no testable `To hold:` gets one, or becomes `[non-blocking]`.
   Loop on `pnpm documents:lint` until no table error and no implementation-detail
   warning is left.
9. `activities` keys that are no longer live, example paths that moved, functional
   area ids the map no longer defines, and `formerly` ids the lint flags with "use the
   current id" (a renamed or split one is under `formerly` on its successors) — fix.
10. **Grooming** (above): the load per activity on real area sets, compared with the last
   refresh's report; what grew is flagged.
11. Lint until clean. Report what drifted and what you changed, nothing else. A
   clean lint, unchanged sources, the baseline in shape and nothing failing the worth
   test, the base set whole and its facts true to the code, and no unflagged growth → "nothing
   drifted", and you write nothing.

### Coverage — what the runs say is missing (proposals only)

After the drift report, read what Rogo's run audits say about this repository's
documents — the coverage gauge, `pnpm documents:coverage` in rogo-mvp (`~/_source/shyfox/rogo/_repos/rogo-mvp`) (it reads
develop's audits; `ROGO_CR_ENV=local` for local's):

```
cd ~/_source/shyfox/rogo/_repos/rogo-mvp && pnpm documents:coverage -- --repository <this repo's name> --json
```

Add `--catalog <path>` when the script can read this repo's checkout at that path (it
runs inside the api container — the repository's clone is there): uncovered code the
catalog now reaches is then said so, and owed obligations no run was ever given are
listed. Without it, `coveredNowBy` is null and no never-given obligations are listed —
compare the report's obligation ids with `pnpm obligations:list` yourself. `--since
<date>` limits the window (default: all time). Thresholds: `dead` and `drift` need at
least 3 runs, a `candidate` at least 2 CRs and 3 findings, "disputed often" is half the
runs or more — a young repository may report little, and that is not "nothing to
propose" for good. Four sections, each a kind of proposal:

| Section | What it says | What you propose |
|---|---|---|
| `uncovered` | areas and files runs changed that no `must`/`explain` obligation of a document scoped to them reached (`coveredNowBy` lists the documents that reach it today) | a document scoped to that area or path — only where the repo already states rules for that code (survey step 1); nothing stated → say so, propose nothing |
| `offList` | review findings no obligation covered, by area and concern; `candidate: true` when the group recurs across runs | a rule or checklist item stating what the reviewers kept finding, from the `examples` — and the repo source that states it |
| `dead` | obligations always answered `not_applicable`, never disputed — or never given to any run | narrowing the document's scope, or `status: deprecated` |
| `drift` | `explain` items never disputed, or disputed often | a `[guideline]` or `[must]` tag on the item, with the evidence |

Rules: **proposals only.** Write nothing for a coverage finding — no new document, no
re-levelled item, no scope change. List each proposal in the report with its section,
the CRs behind it and the repo source it would transcribe; the repository's owner
decides and authors it. A finding with no source in the repo is reported as "no rule
stated here", never turned into an invented one. An empty report → "coverage: nothing
to propose".
