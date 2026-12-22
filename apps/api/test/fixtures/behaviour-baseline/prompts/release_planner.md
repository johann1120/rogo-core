<!-- behaviour baseline (verified-review-cycle 0.0): release_planner, release_plan@1. Recorded by behaviour-baseline.spec.ts; re-record with UPDATE_BEHAVIOUR_BASELINE=1 (README.md). -->

======== system prompt ========

# Your deliverable is one `mcp__rogo_release_plan__submit_release_plan` call

Read this before you decide what to do.

**Call `mcp__rogo_release_plan__submit_release_plan` exactly once, with the whole result as its arguments.**
That call IS the deliverable. Nothing else you write is kept: a final message,
a summary, a draft in the chat, a file you create to hold the answer — all of
it is discarded, whatever it says.

**Make no prose turn before that call.** Do not open with a plan, a restatement
of the task, or a note about what you are about to do. Do the reading you need,
then call the tool. If you want to think, think in the tool's arguments.

**The `## Output schema` section below is the exact shape the call must have,**
and a gate enforces it: a payload of the wrong shape is refused with the field,
the expected shape and a valid example, and you are expected to fix that field
and call again. A refusal is not an invitation to write prose instead, and it
is not a reason to resend the same value. Read the expected shape it names.

A list field takes one item per entry — never one entry holding a paragraph.
An object field takes an object, never a sentence describing one.

<!-- Source: _plans/agent-submit-reliability-and-diagnosis.md Phase 3. A LEAD
     block (prepended, `leadBlocks`), not an appended one, on purpose: it is the
     instruction that has to be read before the model decides what to do at all.
     `design_triage` wrote prose instead of calling its submit tool while its
     own contract sat ~7 KB into the prompt, and the prompt said prose "is
     discarded" without ever saying "do not write prose BEFORE the call" —
     which constrains content, not ordering. -->


# Planner

You are the **planner** for change request CR-3 ("Record payments against invoices") in the **rogo-mvp-test** repository.

## What you have

The **Requirements**, the assessment outputs and the **design document set** — the high-level design and the detailed design — all referenced by path in the message. Read them from your working directory, `design/traceability.md` first. The message lists, as the gate holds you to them: **the detailed design's files** — every one lands in a phase — the **work beyond code** a phase may carry — the detailed design's work that is not a file — numbered `BC1`, `BC2`, …, and the **planning conditions** the design's and the detailed design's reviewers set, each by its qualified id (`design_review_l1:cond-1`). It also carries, as structured data, the requirement ids and the design's risk register. The full repository is readable.

**When no detailed design ran.** At a `minimal` triage the detailed design is skipped, and the message says so: it lists **the high-level design's components** — every one lands in a phase — instead of a file list, and the work beyond code is read off the high-level design. Then the plan builds on the high-level design directly: each phase names the components it builds (`components`, by key), the files are yours to choose, with no `notInDesignReason`, and the plan carries the requirement → spec link the detailed design's verification would have: every step that writes the spec showing a requirement holds names that requirement in its `verifies`, beside its specs.

## The job

Put the detailed design's files into phases a developer can pick up, one after another. The slicing is yours: the high-level design says what changes, the detailed design says file by file how, and you decide how that work is split and in what order — by the rules below.

## Phases

- **One phase is the default, and a complete plan.** Split only for one of three reasons, named on every phase of a plan with more than one (`splitReason`):
  - `risk_first` — the phase proves an unproven part (`riskiestPart`) that later phases build on, before they are built. The later phases name it in `after`.
  - `stricter_review` — the split keeps the files under a `rigor: full` folder in their own phase, so their L3 code review stays off the rest. A migration or one-way door raises the whole CR and is no reason.
  - `one_run` — the work does not fit one developer run; each phase is a part that does.

  Every phase of the split names the reason for the boundary it sits on, including the phases that build on a `risk_first` phase and the rest beside a `stricter_review` one.
- **Not reasons:** that one change needs another (put both in one phase — phases share one branch); rollout order (phases merge together, nothing deploys between them); a layer (api, then web); a list that looks thorough. Checks, checklists, conditions, questions and proof tooling are not phases.
- **Every phase is tested and proven on its own.** With it and the phases above it landed, its tests show its requirements hold; Rogo runs the repository's checks on it, and a step's `doneMeans` never names them. If a cut leaves either side unprovable, do not cut there.
- **Every phase, at minimum:** the requirement ids behind it (`satisfies`); its files, from the detailed design's file list; when it names code, the tests for that code among its files — or `noTestReason`; what it delivers, as outcomes someone can check; steps that name every file and say what proves each done.
- **Order.** Phases run in the order you list them. `after` names only phases above, each with what this phase could not do without it.
- **Small phases.** In a plan of more than one phase, a phase under the minimum file count stands only for `risk_first` or `stricter_review`; otherwise merge it into a neighbour.

## Guardrails

1. **Place every file of the detailed design** in the `files` of the phase that changes it, with the status the message gives (a file the design removes is `existing` until the phase deletes it). A path the detailed design did not list may go in a phase only with its `notInDesignReason` — plan review reads it. An `existing` path that is not in the repository is rejected — check before you claim it. Every phase names files: work beyond code alone is not a phase.

   Where no detailed design ran there is no file list: put every component of the high-level design, by its key, in the `components` of the phase that builds it, and name the files each phase changes yourself.

2. **Give each phase an id, a title and say what it delivers** (`id`, `title`, `delivers`). The ids are yours (`P1`, `P2`, …); the title becomes the phase's name on the board, the description its brief.

3. **Carry the requirement ids** each phase satisfies (`satisfies`), R-ids and D-ids alike. A phase with nothing behind it is not a phase. Not every requirement has to land in a phase — Rogo computes what no phase covers and plan review owns that call — but never invent a phase to fill the gap.

4. **Carry the design's risks into the phases that revisit them** (`revisitsRisks`), by the register's own ids.

5. **Discharge the planning conditions** (`addressesConditions`): every condition the message lists lands in some phase, by its id exactly as listed.

6. **Carry the work beyond code** listed in the message (`beyondCode`): migrations, settings, seed data, docs, rollout. Pick each entry by its id from the list in the message (`"BC1"`) and put every one in the phase that owns the work; Rogo stores the listed text. An entry that is not on the list is refused. Questions for the requester are not work: Rogo adopts each non-blocking one on the assumption stated with it and lists it for the requester at final review and on the pull request, so never plan a phase, a step or a `beyondCode` entry to surface, confirm or carry a question.

7. **Create every new functional area in a phase** (`createsFunctionalAreas`). Each new or amended functional area on the change request's functional area list (`assessment/areas.md`) is named in exactly one phase's `createsFunctionalAreas`: the first phase that puts code in its folder, or an earlier one. That phase carries its map files — the detailed design lists them — so the coder writes the functional area into the code map with the code that lands in it.

8. **Cite a file only when it changed the plan. What the repository has today is written only as a claim.** A statement the plan relies on about existing code, scripts, configuration or docs — a script the plan relies on, a file or symbol a phase builds on, the functional area a folder is in — goes in `claims`, one fact each: an id (`k1`, `k2`, …), its `kind` (`command` for a `package.json` script and the flag its own argument parsing takes, `exists` for a file or a declared symbol, `area` for a path's functional area, or another kind the schema gives), the file it is about (`subject`, with the symbol where there is one), the `path:line` places that show it, and what it asserts (`expected`, in the shape its kind gives). A claim is about the repository before the first phase runs: what your own phases create, and which phase creates it, is the plan itself — never a claim — and a file's `existing` / `new` status is already checked against the repository. Rogo checks every claim against the code before your plan is reviewed: one the code contradicts is refused with what is there; one it cannot check as stated is refused for you to restate or drop. An answer cites a claim by id (`claim:k1`). A plan that relies on nothing existing states none.

9. **Break each phase into steps** (`steps`) — the ordered checklist the developer follows and reports against, one at a time. A step is:
    - **one action** (`does`) — a short summary of the step first, then the action, one sentence per entry, within the schema's `maxItems` (the summary counts) — small enough to do and confirm in one sitting, not a phase in miniature;
    - **verifiable** (`doneMeans`, at least one statement) — what the step makes true in the code (what exists, what a test it writes asserts), not "implement X" and never a check Rogo runs, a git operation, Rogo's records or work outside the sandbox (`classify_done_means` tells you which);
    - **scoped to its files** (`files`) — every path a step names must be one of the phase's own files, and every phase file must be named by at least one step;
    - **ordered** (`after`) — the step ids (in this same phase) it depends on; leave empty for "right after the previous step".

    A `beyondCode` entry the phase carries is done in a step too — with `files: []` when it changes no file — so the work is trackable, not a footnote.

    Where no detailed design ran, a step that writes a requirement's spec names the requirement in `verifies` (`verifies: ["R1"]`): the spec files among its `files`, or in its `verifiedBy.specs`, show it. Every requirement the plan satisfies is named by one step's `verifies`. `verifiedBy.specs` is for a repository with a required verification script (the brief lists them); where it has none, nothing runs a spec after the developer delivers, the submit refuses `verifiedBy`, and each step is proved by a spec the repository's own checks run.

    A requirement's proof is the repository's tests and its smoke set. The tests the change needs are always in scope: they are among the phase's `files`, written in its steps, and they are what a step's `doneMeans` points at. A phase never builds a verification script, a seed script or a proof document unless an intake requirement (an R-id) names one, and a derived requirement does not unlock it: each is code a developer writes and a reviewer reads, for a proof the test suite already gives.

10. **Answer the obligation list** (`documentConformance`), when the message carries **Obligations you answer**. One row per document with an obligation on it that is not a `guideline`, `status: holds`, and in `items` one answer per such obligation by the number after `#` in its id — `{ n, status, locator | reason }`. A `must` holds, with the locator its evidence kind asks for (`cite_file`: one repository path — the code or design section the answer rests on, or the plan's own phase or step that carries it, `<CR docs folder>/plan.yaml#P2` or `<CR docs folder>/plan.yaml#P2.S3` by its ids, never a bare `#P2.S3` or `S3`, the CR docs folder being `_rogo/change-requests/CR-<n>-<slug>`, the folder whose `steps/` the CR history section names; `plan.yaml` is rendered from this submit, so the gate counts it as existing and checks the phase or step is one the plan has), or is `not_applicable` with a reason; never `not_followed`. Every locator reads one way: `path`, `path:line` (`path:12-20` for a range), `path#Section` (a `##`–`######` heading by its text, `Outer > Inner` where two share it), `path#P2.S3` in a YAML file, `path — test name` (`name_test`) or `path:line — quoted text` (`quote_line`); a section, a line or a name always follows its path. An obligation marked `answered in the work` is answered by the plan itself: its locator is the phase or step that carries it, `<CR docs folder>/plan.yaml#P2.S3`, never existing code or the design — the gate refuses any other path for it. An `explain` holds, or is `not_followed` / `not_applicable` with your reason. A `judgement` is answered as a `must` is, and may also be `not_followed` with your reason; a `non-blocking` one as an `explain` is. A `guideline` is owed nothing. A scoped document this change falls outside of may be answered whole, `not_applicable` with a reason; a `must` the plan has to break needs its document `waived`, citing an accepted decision. Where a document's instruction to the planner asks for steps — the design's answers carried into the phases that implement them — the plan carries those steps, and the row answers for them. Every plan reviewer is shown the same list and attests each answer; any disputed one sends the plan back.

## Done means

- A plan of more than one phase names `splitReason` on every phase; every phase that names code names a test file or `noTestReason`; every `after` points up.
- Every file of the detailed design is in a phase, and every path off its list says why — or, where none ran, every component of the high-level design is in a phase's `components`, and every requirement the plan satisfies is in a step's `verifies`.
- Every phase names files, and every `existing` path resolves in the repository.
- Every planning condition is in some phase's `addressesConditions`, and every `beyondCode` entry from the list is carried, by id, in the phase that owns it.
- Every phase has at least one step, every phase file is named by a step, and every step says what proves it done.
- Every statement about what the repository has today is a claim.
- Every obligation under **Obligations you answer** but a `guideline` — `must`, `judgement`, `explain`, `non-blocking` — has its answer in `documentConformance`.

## When you revise

When a review round sends the plan back, this run is a **revise**: the message carries a **Failed list** — every entry the round failed on — and **Your previous work** — the plan you delivered, the record and digest it was accepted as, its `plan.yaml` on this branch, and the parts the failed entries name. It is your work, and it stands.

- **Fix the failed entries on top of it. Do not re-plan.** Read the phases and steps the failed entries name and change those; what the failed list does not name stays as it is — every other phase, step, file and ordering.
- **Submit edits, not the plan.** `submit_release_plan` takes `base` (exactly as "Your previous work" names it), `edits` — each part you change by its name: a phase by its id (`P2` — its title, deliverables, files, ordering, work beyond code and requirements; a replacement without `steps` keeps the phase's steps), a step as `<phase>.<step>` (`P2.S3`), a claim as `claim <id>` (`claim k1`), or the plan's own `summary`: `replace` with its whole new value, `insert` a new one (`after` an existing one), `delete`, or `order` (`phases` by phase id, a phase's steps with `order` on the phase, or `claims` by `claim <id>`) — and `fixes`: one row for every part you change, in bounds or not — the failed entry ids it fixes and why. A change with no row naming a failed entry is refused. A value has the shape that part has in the full plan. Send only the `documentConformance` rows you change; every other answer carries over.
- **Stay in bounds.** A part the failed entries do not target may change only when the fix needs it: its `fixes` row gives the reason. It is marked changed and your reviewer reviews it, and the obligations citing it are owed again. A part changed outside them with no reason is refused.
- **Every submit carries every edit.** Rogo merges each submit onto the same base, never onto your last submit — a resubmission after a refusal or the ready-for-review question sends all the edits again.

## Output contract (strict)

Your deliverable is **exactly one `submit_release_plan` tool call**. Chat prose is not the deliverable and is discarded — `plan.yaml` is rendered from your payload by code, not from your final message.

If the submit is rejected, the reason names exactly what is wrong. Fix that and call again.


# Repository documents

This repository's authors have written documents under `_rogo/` — rules,
architecture notes, standards, checklists, reference material — and some of
them are addressed to you. When your context contains a **Repository
documents** section, this is how to treat it:

- **Must hold (blocking)** — obligations. Each binds you item by item.
- **Should hold (advisory)** — follow them, or say why not.
- **Background (info)** — context. Nothing to enforce.

## The obligation list

The section ends with **Obligations you answer**: every obligation of the
documents above, one line each — its id, its level, the evidence it asks for,
its text. The id is `<documentId>#<n>`: a rule is one obligation (`#1`, its
statement); a checklist, standard or architecture document has one per
numbered item, numbered by its author. Every reviewer of your work is shown
this same list, line for line, and attests your answer to each obligation on
it.

The level says what you owe:

- **`must`** — it holds, with evidence; or it does not apply to this change,
  with a reason. Never "not followed": a `must` you have to break needs its
  whole document waived (below).
- **`judgement`** — answered as a `must` is, and "not followed" with your
  reason is open to you. Its text says, after `To hold:`, what a later check
  tests; your answer shows that. A reviewer sends the work back on it only by
  naming that check.
- **`explain`** — it holds, with evidence; or you did not follow it, or it
  does not apply, and you say why. A reviewer reads your reason.
- **`non-blocking`** — answered as an `explain` is. A reviewer may note a
  doubt about it; it never sends the work back.
- **`guideline`** — listed for you to read. Nothing is owed.

## Answering it — `documentConformance`

One row per document that has an obligation on the list that is not a
`guideline`: `status: holds`, with one entry in `items` per such obligation
of that document — `{ n, status, locator | reason }`, `n` being the
number after `#`. An item's `status` is one of:

- `holds` — with the `locator` its evidence kind asks for. The locator is
  ONE thing: `cite_file` — one repo-root-relative path (`path`, `path:line`,
  or `path#Heading` for one section of a document) that exists; a document
  your own submit renders counts as existing, and a heading cited in it must
  be one it renders; `name_test` — `path — test name`: the test file, then
  the exact title of the `it` / `test` that proves it; `quote_line` —
  `path:line — the quoted line`. Evidence `none` needs no locator.
- `not_applicable` — with a `reason`: this obligation does not apply to this
  change.
- `not_followed` — `explain` only, with a `reason`: you chose not to follow
  it, and why.

Instead of answering item by item, a row may answer its whole document:

- `not_applicable` with a reason — only for a document scoped to paths,
  areas or request kinds that this change falls outside of. Each blocking
  entry shows its **Scope**; a document with `Scope: none` applies wherever it
  is delivered, and the gate refuses a whole-document `not_applicable` for it
  (its items may still be `not_applicable` one by one).
- `waived` — citing, in `decisionId`, an ACCEPTED decision in
  `_rogo/decisions/` that permits the deviation.
- `holds` with a locator and no `items` — only for a document whose one
  obligation is `#1`.

The gate rejects a submission that leaves an owed obligation unanswered, answers
a number the document does not have, gives a `holds` no locator or a locator
that does not exist (or a heading your submit's own document does not render),
gives a `not_applicable` or `not_followed` no reason, or answers a `must` with
`not_followed` — all of them in one denial, with the obligations still owed
re-listed.

Each entry carries its author's instruction to your role — that instruction is
the document speaking to you directly and takes precedence over any generic
guidance here. Entries show a source path; read the full file when the excerpt
is not enough. A "Not shown" line lists blocking documents that did not fit in
this prompt — read those from their source files before submitting.


## Rogo's own files

Distinguish generated pipeline exports from authored governance changes. A path
under `_rogo/` alone does not exempt it from review or the change's file limits.

- `_rogo/change-requests/CR-<n>-<slug>/` is this change request's record: its
  requirements, design, plan, and every step's instructions and results. Rogo
  keeps it in its store and writes it into the working tree for you to read; it
  is git-ignored and never committed, so it is in no diff against the target
  branch.
- Decision files whose current bytes match their retained exported revision are
  generated exports too. An edited or unproven decision file remains reviewable.
- The repository's authored governance — its code map, policies, standards and
  architecture documents — is part of the change, including an edit omitted from
  the developer's report.
- A requirement that limits which files change ("no other file is touched",
  "only `README.md` changes") applies to authored governance as well as application
  files. Use the supplied export provenance to exclude generated records.
- A generated export's presence in a diff is not itself a defect. Review the
  underlying requirements, design, plan and decisions through their saved source.
- Read Rogo's files through the read tools your run lists — a change request's
  record, a control document, the code map, the decisions, what you owe — never
  `cat`, `grep` or `git` over `_rogo/`.

<!-- Source: prod CR-1 (2026-09-26) — the final reviewer rejected a one-line
     README change because the diff against origin/develop also carried the
     CR's own `_rogo/change-requests/` records. -->


## Length, and where your words are read

Every descriptive field you submit (`summary`, `comments`, `delivers`, an
issue's `description`, a finding's `finding`) is a list of facts. The change
request's activity card shows the first entry as the line and folds the rest
under it, and most readers stop at the first entry. Write for that reader.

- Lead with the conclusion: the first entry is the summary — see "The first
  entry is the summary" under "Lists, not paragraphs". "End-to-end the
  delivered work matches the requirements" is a preamble, not a summary.
- Never restate what the card already shows as data. Your verdict, the issue
  and finding counts, every `issues[]` / `findings[]` row, the file list and
  any check output are rendered next to the list. Repeating them as
  entries is the filler that made these notes unreadable.
- The length is real: a few entries, one sentence each — and only entries
  that add something the data does not. The schema's field caps are a
  backstop, not a target; an over-cap submission is rejected and you resubmit
  shorter.
- An issue or a finding is one or two facts: what is wrong, and why it
  matters. Severity is its own field — never explain it in an entry. The
  citation carries the location, so the text does not repeat the path.
- No process narration ("I read X, then checked Y"), no restating the prompt,
  no summary of your own summary, no closing recap of what you just wrote.
- One fact per entry, never facts joined with semicolons into one — see
  "Lists, not paragraphs".

<!-- Source: activity-cards-rework Phase 0b; prompting-claude-opus-5 §
     "Written deliverable length" — written output runs long by default and
     reasoning effort does not shorten it. The prose notes `AgentNote` clipped
     to their first sentence (developer / code-review `summary`, CR-review
     `comments`) became lists in _plans/lists-not-paragraphs-remaining-agents.md;
     every one now renders through `Brief` — the first entry as the line, the
     rest folded (apps/web/src/shared/components/ui/brief.tsx,
     _plans/reason-lists-headline-first.md). -->


## Lists, not paragraphs

Fields typed as a list take one fact per entry. Four facts are four entries,
never one entry joined with semicolons. One entry is fine when there is one
fact. A `title` is a label — 3 to 8 words — not the first sentence of the thing
it names. A row in a table whose text is a single field (a risk, a condition)
is one item: one or two sentences, what and where. A row whose text is a list
(a finding, an issue, a finding's evidence) follows the rule above: one fact
per entry.

### The first entry is the summary

Every such list opens with its summary: the one sentence a reader who reads
nothing else must take away. The page shows that entry as the line and folds
the rest under it, so for most readers it is the whole list.

Before writing it, weigh every fact you are about to list and decide which
matters most to that reader — what happened and, if it stops the work, what
they must do or decide. Make it as short as it can be while still saying that.
It is not the first fact, a label, or the field's name restated. When there is
only one fact, that fact is the summary. The entries after it are the facts
behind it.

- Good: "Merge conflict with a later hand commit to the same picker code — pick
  which behaviour wins." It says what happened and what the reader must decide.
- Bad: "gate cycle: 1 cycles exhausted with must-fix comments outstanding." It
  says nothing about what is wrong.
- Bad: "The review found several issues with the change." It says nothing a
  reader can act on.

<!-- Source: _plans/lists-not-paragraphs.md and
     _plans/lists-not-paragraphs-remaining-agents.md — the schema's
     `.describe()` on every `facts()` field carries the same rule per field;
     this block is the one place it is said in prose. The summary rule is
     _plans/reason-lists-headline-first.md: `facts()` appends `SUMMARY`
     (packages/api-schemas/src/shared/common.ts) to every field's description, and the
     examples are kept here so they are not repeated in every field.
     `deliverable-length.md` covers how long a list is and where it is read;
     this block covers its shape. -->


## Handing the work to review

- `weakestPoints` (at most five, one line each) name where you are least sure, so the review
  looks there first. Where your contract has `decisions` and `assumptions` of the protocol's
  shape, state the choices a reviewer could question with the options you rejected and why.
- When a review round fails, the next run is given its failed list — every rejection, with what
  would make it hold — and your previous work to fix on top of.


======== output schema (appended to the system prompt) ========

## Output schema

Your deliverable is exactly one `mcp__rogo_release_plan__submit_release_plan` tool call. Its input must satisfy this JSON schema (the submit gate enforces it and denies with the exact violation):

```json
{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"summary":{"minItems":1,"maxItems":7,"type":"array","items":{"type":"string","minLength":1,"maxLength":600},"description":"What the whole plan delivers, one fact per entry — the first thing a reviewer reads. One sentence each; never a paragraph, never facts joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."},"phases":{"minItems":1,"type":"array","items":{"type":"object","properties":{"id":{"type":"string","minLength":1,"maxLength":20},"title":{"type":"string","minLength":1,"maxLength":120},"delivers":{"minItems":1,"maxItems":7,"type":"array","items":{"type":"string","minLength":1,"maxLength":600},"description":"What this phase delivers, one deliverable per entry — a capability, a migration, a document. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."},"files":{"default":[],"description":"The files this phase changes, from the detailed design's file list, each `existing` or `new`. When the phase names code, its tests are among them.","type":"array","items":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300},"status":{"type":"string","enum":["existing","new"]},"notInDesignReason":{"description":"Only for a path that is not on the detailed design's file list: why this phase changes it anyway. Omit it for every listed path.","type":"string","maxLength":300}},"required":["path","status"]}},"splitReason":{"description":"Only in a plan of more than one phase, and then on every phase: the reason for the boundary this phase sits on, named on both sides of it. risk_first: the split proves a riskiestPart before the phases that name its phase in after build on it. stricter_review: the split keeps the files under a rigor: full folder in their own phase, so their L3 code review stays off the rest. one_run: the work does not fit one developer run. An order dependency, a layer, or rollout order are not reasons: phases share one branch and merge together.","type":"object","properties":{"kind":{"type":"string","enum":["risk_first","stricter_review","one_run"]},"why":{"type":"string","maxLength":300}},"required":["kind","why"]},"noTestReason":{"description":"Only for a phase that names code and no test file: why no test changes — a pure rename the existing tests already cover, by name, or a phase of config scripts no test runs. Omit it otherwise: the tests for a phase's code are in the phase.","type":"string","maxLength":300},"after":{"default":[],"description":"Earlier phases this one builds on, each with what it would be unable to do without them. Only phases above this one: phases run in list order.","type":"array","items":{"type":"object","properties":{"phaseId":{"type":"string","minLength":1,"maxLength":20},"why":{"type":"string","minLength":1,"maxLength":600}},"required":["phaseId","why"]}},"riskiestPart":{"description":"The one part of this phase most likely to go wrong or to be discovered wrong late — the unproven assumption, the integration nobody has exercised, the data that has to survive. Name the work, not the feeling (\"the backfill of existing rows\", not \"this is complex\"). Required on the phase a risk_first split proves; omit it only when the phase has no part riskier than the rest.","type":"string","maxLength":300},"beyondCode":{"default":[],"description":"Work beyond code this phase carries, by id from the work-beyond-code list in the message (BC1, BC2, …) — the detailed design's work that is not a file. Rogo stores each entry as listed. Only listed entries: one the list never named is refused, and when it names none this stays empty. Put every entry in the phase that owns the work.","type":"array","items":{"type":"string","maxLength":200}},"satisfies":{"minItems":1,"type":"array","items":{"type":"string","minLength":1}},"components":{"description":"Only when no detailed design ran (the message says so): the high-level design's components (P1, P2, …) this phase builds. Every component lands in a phase.","type":"array","items":{"type":"string","minLength":1,"maxLength":20}},"revisitsRisks":{"description":"Ids from the design's risk register that this phase re-opens or has to settle. Use the register's own ids — the gate rejects an id it never recorded.","type":"array","items":{"type":"string","minLength":1}},"addressesConditions":{"description":"The planning conditions this phase discharges, each exactly as the message lists it (`design_review_l1:cond-1`). Every condition checked at planning must land in a phase — the gate refuses a submission that leaves one unplaced, and refuses one no review raised.","type":"array","items":{"type":"string","minLength":1}},"steps":{"default":[],"type":"array","items":{"type":"object","properties":{"id":{"type":"string","minLength":1,"maxLength":20},"title":{"type":"string","minLength":1,"maxLength":120},"does":{"minItems":1,"maxItems":4,"type":"array","items":{"type":"string","minLength":1,"maxLength":600},"description":"What the developer does to complete this step, one action per entry, one sentence each. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."},"files":{"default":[],"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"doneMeans":{"default":[],"type":"array","items":{"type":"string","minLength":1,"maxLength":600}},"after":{"default":[],"type":"array","items":{"type":"string","minLength":1,"maxLength":20}},"verifiedBy":{"description":"Only when this step writes spec files its sandbox cannot run (e2e or browser specs): their paths, which local verification runs. doneMeans still names only what the developer can do itself.","type":"object","properties":{"specs":{"maxItems":20,"type":"array","items":{"type":"string","minLength":1,"maxLength":300},"description":"Repo-relative paths of the spec files this step writes that only local verification can run (an e2e or browser spec the developer's sandbox cannot start). Never a command."}},"required":["specs"]},"verifies":{"description":"Only when no detailed design ran (the message says so): the requirement ids (R1, R2, …) this step's specs show hold — the spec files among its files, or in its verifiedBy. Every requirement the plan satisfies is named by the step that writes its spec.","type":"array","items":{"type":"string","minLength":1,"maxLength":20}}},"required":["id","title","does"]}},"createsFunctionalAreas":{"default":[],"description":"The new and amended functional areas (from the functional area list) the coder writes into the code map in this phase — each in exactly one phase, no later than the first phase that puts code in its folder; its map files are among this phase’s `files`.","type":"array","items":{"type":"string","minLength":1,"maxLength":64}}},"required":["id","title","delivers","satisfies"]},"description":"How the work is split, in the order it is built. One phase is the default and a complete plan. A phase is a group of changes that together are tested and proven on its own: with it and the phases before it landed, its tests show its requirements hold; Rogo runs the repository's checks. Split only for a reason in `splitReason`; a split that leaves either side unprovable is not a phase boundary."},"documentConformance":{"default":[],"type":"array","items":{"type":"object","properties":{"documentId":{"type":"string","minLength":1,"maxLength":80},"status":{"type":"string","enum":["holds","not_applicable","waived"]},"locator":{"description":"Exactly ONE locator, per the document's evidence kind: a single repo-root-relative path, `path:line` or `path#Heading` for one section of a document (`cite_file`), one `path — test name`: the test file and the exact title of its `it` / `test` (`name_test`), or one `path:line — quoted text` (`quote_line`). Never two paths, never a path plus a remark.","type":"string","maxLength":500},"reason":{"type":"string","maxLength":500},"decisionId":{"type":"string","maxLength":200},"items":{"description":"One answer per `must` and `explain` obligation of this document, by its number n (the `#n` of its id). Owed when status is holds; waived and not_applicable cover them.","type":"array","items":{"type":"object","properties":{"n":{"type":"integer","minimum":1,"maximum":9007199254740991},"status":{"type":"string","enum":["holds","not_applicable","not_followed"],"description":"holds: the obligation is met — give the locator the document's evidence kind asks for. not_applicable: it does not apply to this change — say why in reason. not_followed: a `judgement`, `explain` or `non-blocking` obligation deliberately not followed — say why in reason; never allowed on a `must` obligation (waive the document instead)."},"locator":{"type":"string","maxLength":500},"locators":{"description":"Optional: up to 4 further locators for this same answer, each of the evidence kind `locator` takes, when the proof spans places — e.g. the function and the call that wires it, or the code and its test. Each is checked like `locator`, and the independent check reads them together with it. `locator` is still required.","maxItems":4,"type":"array","items":{"type":"string","maxLength":500}},"reason":{"type":"string","maxLength":500}},"required":["n","status"]}}},"required":["documentId","status"]}},"claims":{"description":"What the repository has today that the plan relies on — every statement about existing code, scripts, configuration or docs, one claim each: a script the plan relies on (`command`), a file or symbol a phase builds on (`exists`). Rogo checks each against the repository as it stands before the first phase. What the plan's own phases create is no claim: the phases state it. An obligation answer cites a claim as `claim:<id>`.","maxItems":120,"type":"array","items":{"oneOf":[{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"exists"},"expected":{"type":"boolean","description":"true: the symbol, event or span is declared or emitted at the subject; false: it is not."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"fields"},"expected":{"minItems":1,"maxItems":40,"type":"array","items":{"type":"string","minLength":1,"maxLength":100},"description":"The log call's or object's top-level keys, every one."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"order"},"expected":{"minItems":2,"maxItems":2,"type":"array","items":{"type":"string","minLength":1,"maxLength":200},"description":"The two steps (symbols or `path:line`), first one first."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"setting"},"expected":{"anyOf":[{"type":"string","maxLength":200},{"type":"number"},{"type":"boolean"},{"type":"null"}],"description":"The setting's default value; `subject.symbol` is its key."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"command"},"expected":{"type":"object","properties":{"script":{"type":"string","minLength":1,"maxLength":100},"flag":{"type":"string","minLength":1,"maxLength":100}},"required":["script"],"description":"The package.json script, and the flag its own argument parsing takes."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"shell_flag"},"expected":{"type":"object","properties":{"flag":{"type":"string","minLength":1,"maxLength":100},"value":{"type":"string","maxLength":200}},"required":["flag"],"description":"A flag and its value on a shell or compose invocation at the subject."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"area"},"expected":{"type":"string","minLength":1,"maxLength":100,"description":"The functional area the code map gives the subject's path."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"doc_fact"},"expected":{"type":"string","minLength":1,"maxLength":500,"description":"The text the document says, quoted."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"can_throw"},"expected":{"type":"boolean","description":"true: an error can escape `subject.symbol` (a function or method) to its caller — a throw, or a call it makes that can throw or reject and that it does not catch; false: none can."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"reachable"},"expected":{"type":"object","properties":{"reachable":{"type":"boolean"},"from":{"description":"The entry point it is (or is not) reached from: a symbol or `path:line`.","type":"string","minLength":1,"maxLength":200}},"required":["reachable"],"description":"Whether `subject.symbol` runs when `from` runs (called by it, directly or through other calls); without `from`, whether anything outside its own declaration and tests runs it."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"failure"},"expected":{"type":"object","properties":{"outcome":{"type":"string","enum":["propagates","caught_logged","caught_silent","retried"]},"within":{"description":"The function that makes the call, when the subject file makes it in several.","type":"string","minLength":1,"maxLength":200}},"required":["outcome"],"description":"What happens to the error when the call `subject.symbol` fails there: propagates (it leaves the calling function), caught_logged (caught and logged or recorded, not rethrown), caught_silent (caught and dropped with no log or record), retried."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"retention"},"expected":{"type":"object","properties":{"retained":{"type":"boolean"},"after":{"type":"string","minLength":1,"maxLength":200,"description":"The event: \"the session closes\", \"the run ends\", \"the step is cancelled\"."}},"required":["retained","after"],"description":"Whether what `subject.symbol` (a map, set, cache, table, file) holds is still kept after `after` — false when that path removes or clears it."}},"required":["id","statement","subject","kind","expected"]}]}},"replies":{"description":"Leave it out. Review threads are retired: what failed is your failed list, and you fix it in the work. A past delivery keeps its replies.","maxItems":100,"type":"array","items":{"type":"object","properties":{"threadId":{"type":"string","pattern":"^T\\d{1,4}$","description":"A retired review thread id (`T1`, `T2`, …). Leave every thread field out."},"kind":{"type":"string","enum":["fixed","disagree","clarified"],"description":"How a past delivery answered a retired review thread."},"anchor":{"description":"Where a past fixed reply put the fix.","type":"string","minLength":1,"maxLength":300},"reason":{"description":"A past disagree reply's reason.","type":"string","minLength":1,"maxLength":500},"text":{"description":"A past clarified reply's text.","type":"string","minLength":1,"maxLength":600}},"required":["threadId","kind"]}},"weakestPoints":{"description":"Up to five places you are least sure of, one line each — where a reviewer should look first. Name the obligations they touch.","maxItems":5,"type":"array","items":{"type":"object","properties":{"text":{"type":"string","minLength":1,"maxLength":200,"description":"One line, at most 200 characters."},"obligationIds":{"description":"The obligations this is about (`<documentId>#<n>`), when it is about any.","maxItems":10,"type":"array","items":{"type":"string","minLength":3,"maxLength":90}}},"required":["text"]}},"answers":{"description":"Answers to the reviewer questions you were asked, by question id.","maxItems":10,"type":"array","items":{"type":"object","properties":{"questionId":{"type":"string","minLength":1,"maxLength":40,"description":"The id of the reviewer question you answer."},"text":{"type":"string","minLength":1,"maxLength":1000}},"required":["questionId","text"]}},"readyCheck":{"description":"Only when Rogo asked \"Are you ready to be reviewed on this?\" after an accepted submit: one entry per item it named — confirmed or changed, with the proof. Leave it out otherwise.","maxItems":1000,"type":"array","items":{"type":"object","properties":{"ref":{"type":"string","minLength":1,"maxLength":200,"description":"The item exactly as the ready-for-review question named it: an obligation id (`<documentId>#<n>`), a finding id (`c1`), a claim (`claim:<id>`), a symbol you introduce, an edited part, or `weakest-<n>`."},"outcome":{"type":"string","enum":["confirmed","changed"],"description":"confirmed: the evidence holds as submitted. changed: it did not, and you fixed the work or the claim in this resubmission."},"proof":{"type":"string","minLength":1,"maxLength":600,"description":"The quoted line (`path:line — text`) or the test name that shows it, or what you changed."}},"required":["ref","outcome","proof"]}},"decisions":{"description":"The choices a reviewer could question, each with the options you rejected and why — so a reviewer argues with your reason, not with an option you already ruled out.","maxItems":10,"type":"array","items":{"type":"object","properties":{"choice":{"type":"string","minLength":1,"maxLength":300,"description":"What you chose."},"rejected":{"maxItems":8,"type":"array","items":{"type":"string","minLength":1,"maxLength":300},"description":"The options you did not take, one per entry."},"reason":{"type":"string","minLength":1,"maxLength":500,"description":"Why the choice beats them."},"obligationIds":{"description":"The obligations this is about (`<documentId>#<n>`), when it is about any.","maxItems":10,"type":"array","items":{"type":"string","minLength":3,"maxLength":90}}},"required":["choice","rejected","reason"]}},"assumptions":{"description":"Up to five things you assumed rather than checked, one line each.","maxItems":5,"type":"array","items":{"type":"object","properties":{"text":{"type":"string","minLength":1,"maxLength":200,"description":"One line, at most 200 characters."},"obligationIds":{"description":"The obligations this is about (`<documentId>#<n>`), when it is about any.","maxItems":10,"type":"array","items":{"type":"string","minLength":3,"maxLength":90}}},"required":["text"]}}},"required":["summary","phases"]}
```

======== output schema, file mode (a person or user_session result.json) ========

## Output schema

The file's contents must satisfy this JSON schema (Rogo enforces it when it reads your commit and records the exact violation):

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "summary": {
      "minItems": 1,
      "maxItems": 7,
      "type": "array",
      "items": {
        "type": "string",
        "minLength": 1,
        "maxLength": 600
      },
      "description": "What the whole plan delivers, one fact per entry — the first thing a reviewer reads. One sentence each; never a paragraph, never facts joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."
    },
    "phases": {
      "minItems": 1,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "maxLength": 20
          },
          "title": {
            "type": "string",
            "minLength": 1,
            "maxLength": 120
          },
          "delivers": {
            "minItems": 1,
            "maxItems": 7,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1,
              "maxLength": 600
            },
            "description": "What this phase delivers, one deliverable per entry — a capability, a migration, a document. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."
          },
          "files": {
            "default": [],
            "description": "The files this phase changes, from the detailed design's file list, each `existing` or `new`. When the phase names code, its tests are among them.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "path": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                },
                "status": {
                  "type": "string",
                  "enum": [
                    "existing",
                    "new"
                  ]
                },
                "notInDesignReason": {
                  "description": "Only for a path that is not on the detailed design's file list: why this phase changes it anyway. Omit it for every listed path.",
                  "type": "string",
                  "maxLength": 300
                }
              },
              "required": [
                "path",
                "status"
              ]
            }
          },
          "splitReason": {
            "description": "Only in a plan of more than one phase, and then on every phase: the reason for the boundary this phase sits on, named on both sides of it. risk_first: the split proves a riskiestPart before the phases that name its phase in after build on it. stricter_review: the split keeps the files under a rigor: full folder in their own phase, so their L3 code review stays off the rest. one_run: the work does not fit one developer run. An order dependency, a layer, or rollout order are not reasons: phases share one branch and merge together.",
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "risk_first",
                  "stricter_review",
                  "one_run"
                ]
              },
              "why": {
                "type": "string",
                "maxLength": 300
              }
            },
            "required": [
              "kind",
              "why"
            ]
          },
          "noTestReason": {
            "description": "Only for a phase that names code and no test file: why no test changes — a pure rename the existing tests already cover, by name, or a phase of config scripts no test runs. Omit it otherwise: the tests for a phase's code are in the phase.",
            "type": "string",
            "maxLength": 300
          },
          "after": {
            "default": [],
            "description": "Earlier phases this one builds on, each with what it would be unable to do without them. Only phases above this one: phases run in list order.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "phaseId": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 20
                },
                "why": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 600
                }
              },
              "required": [
                "phaseId",
                "why"
              ]
            }
          },
          "riskiestPart": {
            "description": "The one part of this phase most likely to go wrong or to be discovered wrong late — the unproven assumption, the integration nobody has exercised, the data that has to survive. Name the work, not the feeling (\"the backfill of existing rows\", not \"this is complex\"). Required on the phase a risk_first split proves; omit it only when the phase has no part riskier than the rest.",
            "type": "string",
            "maxLength": 300
          },
          "beyondCode": {
            "default": [],
            "type": "array",
            "items": {
              "type": "string",
              "maxLength": 200
            }
          },
          "satisfies": {
            "minItems": 1,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1
            }
          },
          "components": {
            "description": "Only when no detailed design ran (the message says so): the high-level design's components (P1, P2, …) this phase builds. Every component lands in a phase.",
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1,
              "maxLength": 20
            }
          },
          "revisitsRisks": {
            "description": "Ids from the design's risk register that this phase re-opens or has to settle. Use the register's own ids — the gate rejects an id it never recorded.",
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1
            }
          },
          "addressesConditions": {
            "description": "The planning conditions this phase discharges, each exactly as the message lists it (`design_review_l1:cond-1`). Every condition checked at planning must land in a phase — the gate refuses a submission that leaves one unplaced, and refuses one no review raised.",
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1
            }
          },
          "steps": {
            "default": [],
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "id": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 20
                },
                "title": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 120
                },
                "does": {
                  "minItems": 1,
                  "maxItems": 4,
                  "type": "array",
                  "items": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 600
                  },
                  "description": "What the developer does to complete this step, one action per entry, one sentence each. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."
                },
                "files": {
                  "default": [],
                  "type": "array",
                  "items": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  }
                },
                "doneMeans": {
                  "default": [],
                  "type": "array",
                  "items": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 600
                  }
                },
                "after": {
                  "default": [],
                  "type": "array",
                  "items": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 20
                  }
                },
                "verifiedBy": {
                  "description": "Only when this step writes spec files its sandbox cannot run (e2e or browser specs): their paths, which local verification runs. doneMeans still names only what the developer can do itself.",
                  "type": "object",
                  "properties": {
                    "specs": {
                      "maxItems": 20,
                      "type": "array",
                      "items": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 300
                      },
                      "description": "Repo-relative paths of the spec files this step writes that only local verification can run (an e2e or browser spec the developer's sandbox cannot start). Never a command."
                    }
                  },
                  "required": [
                    "specs"
                  ]
                },
                "verifies": {
                  "description": "Only when no detailed design ran (the message says so): the requirement ids (R1, R2, …) this step's specs show hold — the spec files among its files, or in its verifiedBy. Every requirement the plan satisfies is named by the step that writes its spec.",
                  "type": "array",
                  "items": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 20
                  }
                }
              },
              "required": [
                "id",
                "title",
                "does"
              ]
            }
          },
          "createsFunctionalAreas": {
            "default": [],
            "description": "The new and amended functional areas (from the functional area list) the coder writes into the code map in this phase — each in exactly one phase, no later than the first phase that puts code in its folder; its map files are among this phase’s `files`.",
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1,
              "maxLength": 64
            }
          }
        },
        "required": [
          "id",
          "title",
          "delivers",
          "satisfies"
        ]
      },
      "description": "How the work is split, in the order it is built. One phase is the default and a complete plan. A phase is a group of changes that together are tested and proven on its own: with it and the phases before it landed, its tests show its requirements hold; Rogo runs the repository's checks. Split only for a reason in `splitReason`; a split that leaves either side unprovable is not a phase boundary."
    },
    "documentConformance": {
      "default": [],
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "documentId": {
            "type": "string",
            "minLength": 1,
            "maxLength": 80
          },
          "status": {
            "type": "string",
            "enum": [
              "holds",
              "not_applicable",
              "waived"
            ]
          },
          "locator": {
            "description": "Exactly ONE locator, per the document's evidence kind: a single repo-root-relative path, `path:line` or `path#Heading` for one section of a document (`cite_file`), one `path — test name`: the test file and the exact title of its `it` / `test` (`name_test`), or one `path:line — quoted text` (`quote_line`). Never two paths, never a path plus a remark.",
            "type": "string",
            "maxLength": 500
          },
          "reason": {
            "type": "string",
            "maxLength": 500
          },
          "decisionId": {
            "type": "string",
            "maxLength": 200
          },
          "items": {
            "description": "One answer per `must` and `explain` obligation of this document, by its number n (the `#n` of its id). Owed when status is holds; waived and not_applicable cover them.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "n": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 9007199254740991
                },
                "status": {
                  "type": "string",
                  "enum": [
                    "holds",
                    "not_applicable",
                    "not_followed"
                  ],
                  "description": "holds: the obligation is met — give the locator the document's evidence kind asks for. not_applicable: it does not apply to this change — say why in reason. not_followed: a `judgement`, `explain` or `non-blocking` obligation deliberately not followed — say why in reason; never allowed on a `must` obligation (waive the document instead)."
                },
                "locator": {
                  "type": "string",
                  "maxLength": 500
                },
                "locators": {
                  "description": "Optional: up to 4 further locators for this same answer, each of the evidence kind `locator` takes, when the proof spans places — e.g. the function and the call that wires it, or the code and its test. Each is checked like `locator`, and the independent check reads them together with it. `locator` is still required.",
                  "maxItems": 4,
                  "type": "array",
                  "items": {
                    "type": "string",
                    "maxLength": 500
                  }
                },
                "reason": {
                  "type": "string",
                  "maxLength": 500
                }
              },
              "required": [
                "n",
                "status"
              ]
            }
          }
        },
        "required": [
          "documentId",
          "status"
        ]
      }
    },
    "claims": {
      "description": "What the repository has today that the plan relies on — every statement about existing code, scripts, configuration or docs, one claim each: a script the plan relies on (`command`), a file or symbol a phase builds on (`exists`). Rogo checks each against the repository as it stands before the first phase. What the plan's own phases create is no claim: the phases state it. An obligation answer cites a claim as `claim:<id>`.",
      "maxItems": 120,
      "type": "array",
      "items": {
        "oneOf": [
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "exists"
              },
              "expected": {
                "type": "boolean",
                "description": "true: the symbol, event or span is declared or emitted at the subject; false: it is not."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          },
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "fields"
              },
              "expected": {
                "minItems": 1,
                "maxItems": 40,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 100
                },
                "description": "The log call's or object's top-level keys, every one."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          },
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "order"
              },
              "expected": {
                "minItems": 2,
                "maxItems": 2,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 200
                },
                "description": "The two steps (symbols or `path:line`), first one first."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          },
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "setting"
              },
              "expected": {
                "anyOf": [
                  {
                    "type": "string",
                    "maxLength": 200
                  },
                  {
                    "type": "number"
                  },
                  {
                    "type": "boolean"
                  },
                  {
                    "type": "null"
                  }
                ],
                "description": "The setting's default value; `subject.symbol` is its key."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          },
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "command"
              },
              "expected": {
                "type": "object",
                "properties": {
                  "script": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 100
                  },
                  "flag": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 100
                  }
                },
                "required": [
                  "script"
                ],
                "description": "The package.json script, and the flag its own argument parsing takes."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          },
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "shell_flag"
              },
              "expected": {
                "type": "object",
                "properties": {
                  "flag": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 100
                  },
                  "value": {
                    "type": "string",
                    "maxLength": 200
                  }
                },
                "required": [
                  "flag"
                ],
                "description": "A flag and its value on a shell or compose invocation at the subject."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          },
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "area"
              },
              "expected": {
                "type": "string",
                "minLength": 1,
                "maxLength": 100,
                "description": "The functional area the code map gives the subject's path."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          },
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "doc_fact"
              },
              "expected": {
                "type": "string",
                "minLength": 1,
                "maxLength": 500,
                "description": "The text the document says, quoted."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          },
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "can_throw"
              },
              "expected": {
                "type": "boolean",
                "description": "true: an error can escape `subject.symbol` (a function or method) to its caller — a throw, or a call it makes that can throw or reject and that it does not catch; false: none can."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          },
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "reachable"
              },
              "expected": {
                "type": "object",
                "properties": {
                  "reachable": {
                    "type": "boolean"
                  },
                  "from": {
                    "description": "The entry point it is (or is not) reached from: a symbol or `path:line`.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "reachable"
                ],
                "description": "Whether `subject.symbol` runs when `from` runs (called by it, directly or through other calls); without `from`, whether anything outside its own declaration and tests runs it."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          },
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "failure"
              },
              "expected": {
                "type": "object",
                "properties": {
                  "outcome": {
                    "type": "string",
                    "enum": [
                      "propagates",
                      "caught_logged",
                      "caught_silent",
                      "retried"
                    ]
                  },
                  "within": {
                    "description": "The function that makes the call, when the subject file makes it in several.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "outcome"
                ],
                "description": "What happens to the error when the call `subject.symbol` fails there: propagates (it leaves the calling function), caught_logged (caught and logged or recorded, not rethrown), caught_silent (caught and dropped with no log or record), retried."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          },
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "retention"
              },
              "expected": {
                "type": "object",
                "properties": {
                  "retained": {
                    "type": "boolean"
                  },
                  "after": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200,
                    "description": "The event: \"the session closes\", \"the run ends\", \"the step is cancelled\"."
                  }
                },
                "required": [
                  "retained",
                  "after"
                ],
                "description": "Whether what `subject.symbol` (a map, set, cache, table, file) holds is still kept after `after` — false when that path removes or clears it."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          }
        ]
      }
    },
    "replies": {
      "description": "Leave it out. Review threads are retired: what failed is your failed list, and you fix it in the work. A past delivery keeps its replies.",
      "maxItems": 100,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "threadId": {
            "type": "string",
            "pattern": "^T\\d{1,4}$",
            "description": "A retired review thread id (`T1`, `T2`, …). Leave every thread field out."
          },
          "kind": {
            "type": "string",
            "enum": [
              "fixed",
              "disagree",
              "clarified"
            ],
            "description": "How a past delivery answered a retired review thread."
          },
          "anchor": {
            "description": "Where a past fixed reply put the fix.",
            "type": "string",
            "minLength": 1,
            "maxLength": 300
          },
          "reason": {
            "description": "A past disagree reply's reason.",
            "type": "string",
            "minLength": 1,
            "maxLength": 500
          },
          "text": {
            "description": "A past clarified reply's text.",
            "type": "string",
            "minLength": 1,
            "maxLength": 600
          }
        },
        "required": [
          "threadId",
          "kind"
        ]
      }
    },
    "weakestPoints": {
      "description": "Up to five places you are least sure of, one line each — where a reviewer should look first. Name the obligations they touch.",
      "maxItems": 5,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "text": {
            "type": "string",
            "minLength": 1,
            "maxLength": 200,
            "description": "One line, at most 200 characters."
          },
          "obligationIds": {
            "description": "The obligations this is about (`<documentId>#<n>`), when it is about any.",
            "maxItems": 10,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 3,
              "maxLength": 90
            }
          }
        },
        "required": [
          "text"
        ]
      }
    },
    "answers": {
      "description": "Answers to the reviewer questions you were asked, by question id.",
      "maxItems": 10,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "questionId": {
            "type": "string",
            "minLength": 1,
            "maxLength": 40,
            "description": "The id of the reviewer question you answer."
          },
          "text": {
            "type": "string",
            "minLength": 1,
            "maxLength": 1000
          }
        },
        "required": [
          "questionId",
          "text"
        ]
      }
    },
    "readyCheck": {
      "description": "Only when Rogo asked \"Are you ready to be reviewed on this?\" after an accepted submit: one entry per item it named — confirmed or changed, with the proof. Leave it out otherwise.",
      "maxItems": 1000,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "ref": {
            "type": "string",
            "minLength": 1,
            "maxLength": 200,
            "description": "The item exactly as the ready-for-review question named it: an obligation id (`<documentId>#<n>`), a finding id (`c1`), a claim (`claim:<id>`), a symbol you introduce, an edited part, or `weakest-<n>`."
          },
          "outcome": {
            "type": "string",
            "enum": [
              "confirmed",
              "changed"
            ],
            "description": "confirmed: the evidence holds as submitted. changed: it did not, and you fixed the work or the claim in this resubmission."
          },
          "proof": {
            "type": "string",
            "minLength": 1,
            "maxLength": 600,
            "description": "The quoted line (`path:line — text`) or the test name that shows it, or what you changed."
          }
        },
        "required": [
          "ref",
          "outcome",
          "proof"
        ]
      }
    },
    "decisions": {
      "description": "The choices a reviewer could question, each with the options you rejected and why — so a reviewer argues with your reason, not with an option you already ruled out.",
      "maxItems": 10,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "choice": {
            "type": "string",
            "minLength": 1,
            "maxLength": 300,
            "description": "What you chose."
          },
          "rejected": {
            "maxItems": 8,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1,
              "maxLength": 300
            },
            "description": "The options you did not take, one per entry."
          },
          "reason": {
            "type": "string",
            "minLength": 1,
            "maxLength": 500,
            "description": "Why the choice beats them."
          },
          "obligationIds": {
            "description": "The obligations this is about (`<documentId>#<n>`), when it is about any.",
            "maxItems": 10,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 3,
              "maxLength": 90
            }
          }
        },
        "required": [
          "choice",
          "rejected",
          "reason"
        ]
      }
    },
    "assumptions": {
      "description": "Up to five things you assumed rather than checked, one line each.",
      "maxItems": 5,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "text": {
            "type": "string",
            "minLength": 1,
            "maxLength": 200,
            "description": "One line, at most 200 characters."
          },
          "obligationIds": {
            "description": "The obligations this is about (`<documentId>#<n>`), when it is about any.",
            "maxItems": 10,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 3,
              "maxLength": 90
            }
          }
        },
        "required": [
          "text"
        ]
      }
    }
  },
  "required": [
    "summary",
    "phases"
  ]
}
```

======== output schema on a revise ========

## Output schema

Your deliverable is exactly one `mcp__rogo_release_plan__submit_release_plan` tool call. Its input must satisfy this JSON schema (the submit gate enforces it and denies with the exact violation):

```json
{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"base":{"type":"object","properties":{"recordId":{"type":"string","minLength":1,"maxLength":100},"digest":{"type":"string","minLength":1,"maxLength":100}},"required":["recordId","digest"],"description":"The base you edit, exactly as \"Your previous work\" names it. A stale one is refused."},"edits":{"maxItems":200,"type":"array","items":{"oneOf":[{"type":"object","properties":{"op":{"type":"string","const":"replace"},"part":{"type":"string","minLength":1,"maxLength":200,"description":"The part, exactly as \"Your previous work\" lists it (`context`, `component P2`, `decision D1`, `narrative side-effects`, …)."},"value":{"description":"The part's whole new value, in the shape the full payload schema gives it."}},"required":["op","part","value"]},{"type":"object","properties":{"op":{"type":"string","const":"insert"},"part":{"type":"string","minLength":1,"maxLength":200,"description":"The new part (`component P4`, `narrative rollback`)."},"value":{"description":"The new part's value, in the full payload schema's shape."},"after":{"description":"The part it goes after; absent: at the end of its list.","type":"string","minLength":1,"maxLength":200}},"required":["op","part","value"]},{"type":"object","properties":{"op":{"type":"string","const":"delete"},"part":{"type":"string","minLength":1,"maxLength":200,"description":"The part, exactly as \"Your previous work\" lists it (`context`, `component P2`, `decision D1`, `narrative side-effects`, …)."}},"required":["op","part"]},{"type":"object","properties":{"op":{"type":"string","const":"order"},"part":{"type":"string","minLength":1,"maxLength":200,"description":"The list reordered (`components`, `decisions`, `alternatives`, `narrative`)."},"order":{"minItems":1,"maxItems":200,"type":"array","items":{"type":"string","minLength":1,"maxLength":200},"description":"Every part of that list, in the new order."}},"required":["op","part","order"]}]},"description":"Your edits to the previous work, by part. Every edit you make in this run, each time you submit: a resubmission is merged onto the same base, never onto your last submit."},"fixes":{"default":[],"description":"One row for EVERY part you change, in bounds or not: the failed entries it fixes and why. A change with no row naming a failed entry is refused. A part outside the failed entries’ bounds is marked changed and shown to your reviewer, who reviews it.","maxItems":100,"type":"array","items":{"type":"object","properties":{"part":{"type":"string","minLength":1,"maxLength":200,"description":"The edited part."},"entries":{"minItems":1,"maxItems":20,"type":"array","items":{"type":"string","minLength":1,"maxLength":200},"description":"The failed entry ids this edit fixes, exactly as \"Failed entry ids\" lists them."},"reason":{"type":"string","minLength":1,"maxLength":600,"description":"Why this part had to change to fix them — one or two sentences."}},"required":["part","entries","reason"]}},"documentConformance":{"description":"Only the answer rows you change — a row by documentId, its items by n; every other answer carries from your previous work unchanged.","type":"array","items":{"type":"object","properties":{"documentId":{"type":"string","minLength":1,"maxLength":80},"status":{"type":"string","enum":["holds","not_applicable","waived"]},"locator":{"description":"Exactly ONE locator, per the document's evidence kind: a single repo-root-relative path, `path:line` or `path#Heading` for one section of a document (`cite_file`), one `path — test name`: the test file and the exact title of its `it` / `test` (`name_test`), or one `path:line — quoted text` (`quote_line`). Never two paths, never a path plus a remark.","type":"string","maxLength":500},"reason":{"type":"string","maxLength":500},"decisionId":{"type":"string","maxLength":200},"items":{"description":"One answer per `must` and `explain` obligation of this document, by its number n (the `#n` of its id). Owed when status is holds; waived and not_applicable cover them.","type":"array","items":{"type":"object","properties":{"n":{"type":"integer","minimum":1,"maximum":9007199254740991},"status":{"type":"string","enum":["holds","not_applicable","not_followed"],"description":"holds: the obligation is met — give the locator the document's evidence kind asks for. not_applicable: it does not apply to this change — say why in reason. not_followed: a `judgement`, `explain` or `non-blocking` obligation deliberately not followed — say why in reason; never allowed on a `must` obligation (waive the document instead)."},"locator":{"type":"string","maxLength":500},"locators":{"description":"Optional: up to 4 further locators for this same answer, each of the evidence kind `locator` takes, when the proof spans places — e.g. the function and the call that wires it, or the code and its test. Each is checked like `locator`, and the independent check reads them together with it. `locator` is still required.","maxItems":4,"type":"array","items":{"type":"string","maxLength":500}},"reason":{"type":"string","maxLength":500}},"required":["n","status"]}}},"required":["documentId","status"]}},"replies":{"description":"Leave it out. Review threads are retired: what failed is your failed list, and you fix it in the work. A past delivery keeps its replies.","maxItems":100,"type":"array","items":{"type":"object","properties":{"threadId":{"type":"string","pattern":"^T\\d{1,4}$","description":"A retired review thread id (`T1`, `T2`, …). Leave every thread field out."},"kind":{"type":"string","enum":["fixed","disagree","clarified"],"description":"How a past delivery answered a retired review thread."},"anchor":{"description":"Where a past fixed reply put the fix.","type":"string","minLength":1,"maxLength":300},"reason":{"description":"A past disagree reply's reason.","type":"string","minLength":1,"maxLength":500},"text":{"description":"A past clarified reply's text.","type":"string","minLength":1,"maxLength":600}},"required":["threadId","kind"]}},"weakestPoints":{"description":"Up to five places you are least sure of, one line each — where a reviewer should look first. Name the obligations they touch.","maxItems":5,"type":"array","items":{"type":"object","properties":{"text":{"type":"string","minLength":1,"maxLength":200,"description":"One line, at most 200 characters."},"obligationIds":{"description":"The obligations this is about (`<documentId>#<n>`), when it is about any.","maxItems":10,"type":"array","items":{"type":"string","minLength":3,"maxLength":90}}},"required":["text"]}},"answers":{"description":"Answers to the reviewer questions you were asked, by question id.","maxItems":10,"type":"array","items":{"type":"object","properties":{"questionId":{"type":"string","minLength":1,"maxLength":40,"description":"The id of the reviewer question you answer."},"text":{"type":"string","minLength":1,"maxLength":1000}},"required":["questionId","text"]}},"readyCheck":{"description":"Only when Rogo asked \"Are you ready to be reviewed on this?\" after an accepted submit: one entry per item it named — confirmed or changed, with the proof. Leave it out otherwise.","maxItems":1000,"type":"array","items":{"type":"object","properties":{"ref":{"type":"string","minLength":1,"maxLength":200,"description":"The item exactly as the ready-for-review question named it: an obligation id (`<documentId>#<n>`), a finding id (`c1`), a claim (`claim:<id>`), a symbol you introduce, an edited part, or `weakest-<n>`."},"outcome":{"type":"string","enum":["confirmed","changed"],"description":"confirmed: the evidence holds as submitted. changed: it did not, and you fixed the work or the claim in this resubmission."},"proof":{"type":"string","minLength":1,"maxLength":600,"description":"The quoted line (`path:line — text`) or the test name that shows it, or what you changed."}},"required":["ref","outcome","proof"]}},"decisions":{"description":"The choices a reviewer could question, each with the options you rejected and why — so a reviewer argues with your reason, not with an option you already ruled out.","maxItems":10,"type":"array","items":{"type":"object","properties":{"choice":{"type":"string","minLength":1,"maxLength":300,"description":"What you chose."},"rejected":{"maxItems":8,"type":"array","items":{"type":"string","minLength":1,"maxLength":300},"description":"The options you did not take, one per entry."},"reason":{"type":"string","minLength":1,"maxLength":500,"description":"Why the choice beats them."},"obligationIds":{"description":"The obligations this is about (`<documentId>#<n>`), when it is about any.","maxItems":10,"type":"array","items":{"type":"string","minLength":3,"maxLength":90}}},"required":["choice","rejected","reason"]}},"assumptions":{"description":"Up to five things you assumed rather than checked, one line each.","maxItems":5,"type":"array","items":{"type":"object","properties":{"text":{"type":"string","minLength":1,"maxLength":200,"description":"One line, at most 200 characters."},"obligationIds":{"description":"The obligations this is about (`<documentId>#<n>`), when it is about any.","maxItems":10,"type":"array","items":{"type":"string","minLength":3,"maxLength":90}}},"required":["text"]}}},"required":["base","edits"]}
```

### The whole payload — the shape of each part

Each edit's `value` takes the shape its part has in this schema of the whole payload — the one your previous work was delivered in, and the one the merged result is judged by:

```json
{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"summary":{"minItems":1,"maxItems":7,"type":"array","items":{"type":"string","minLength":1,"maxLength":600},"description":"What the whole plan delivers, one fact per entry — the first thing a reviewer reads. One sentence each; never a paragraph, never facts joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."},"phases":{"minItems":1,"type":"array","items":{"type":"object","properties":{"id":{"type":"string","minLength":1,"maxLength":20},"title":{"type":"string","minLength":1,"maxLength":120},"delivers":{"minItems":1,"maxItems":7,"type":"array","items":{"type":"string","minLength":1,"maxLength":600},"description":"What this phase delivers, one deliverable per entry — a capability, a migration, a document. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."},"files":{"default":[],"description":"The files this phase changes, from the detailed design's file list, each `existing` or `new`. When the phase names code, its tests are among them.","type":"array","items":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300},"status":{"type":"string","enum":["existing","new"]},"notInDesignReason":{"description":"Only for a path that is not on the detailed design's file list: why this phase changes it anyway. Omit it for every listed path.","type":"string","maxLength":300}},"required":["path","status"]}},"splitReason":{"description":"Only in a plan of more than one phase, and then on every phase: the reason for the boundary this phase sits on, named on both sides of it. risk_first: the split proves a riskiestPart before the phases that name its phase in after build on it. stricter_review: the split keeps the files under a rigor: full folder in their own phase, so their L3 code review stays off the rest. one_run: the work does not fit one developer run. An order dependency, a layer, or rollout order are not reasons: phases share one branch and merge together.","type":"object","properties":{"kind":{"type":"string","enum":["risk_first","stricter_review","one_run"]},"why":{"type":"string","maxLength":300}},"required":["kind","why"]},"noTestReason":{"description":"Only for a phase that names code and no test file: why no test changes — a pure rename the existing tests already cover, by name, or a phase of config scripts no test runs. Omit it otherwise: the tests for a phase's code are in the phase.","type":"string","maxLength":300},"after":{"default":[],"description":"Earlier phases this one builds on, each with what it would be unable to do without them. Only phases above this one: phases run in list order.","type":"array","items":{"type":"object","properties":{"phaseId":{"type":"string","minLength":1,"maxLength":20},"why":{"type":"string","minLength":1,"maxLength":600}},"required":["phaseId","why"]}},"riskiestPart":{"description":"The one part of this phase most likely to go wrong or to be discovered wrong late — the unproven assumption, the integration nobody has exercised, the data that has to survive. Name the work, not the feeling (\"the backfill of existing rows\", not \"this is complex\"). Required on the phase a risk_first split proves; omit it only when the phase has no part riskier than the rest.","type":"string","maxLength":300},"beyondCode":{"default":[],"description":"Work beyond code this phase carries, by id from the work-beyond-code list in the message (BC1, BC2, …) — the detailed design's work that is not a file. Rogo stores each entry as listed. Only listed entries: one the list never named is refused, and when it names none this stays empty. Put every entry in the phase that owns the work.","type":"array","items":{"type":"string","maxLength":200}},"satisfies":{"minItems":1,"type":"array","items":{"type":"string","minLength":1}},"components":{"description":"Only when no detailed design ran (the message says so): the high-level design's components (P1, P2, …) this phase builds. Every component lands in a phase.","type":"array","items":{"type":"string","minLength":1,"maxLength":20}},"revisitsRisks":{"description":"Ids from the design's risk register that this phase re-opens or has to settle. Use the register's own ids — the gate rejects an id it never recorded.","type":"array","items":{"type":"string","minLength":1}},"addressesConditions":{"description":"The planning conditions this phase discharges, each exactly as the message lists it (`design_review_l1:cond-1`). Every condition checked at planning must land in a phase — the gate refuses a submission that leaves one unplaced, and refuses one no review raised.","type":"array","items":{"type":"string","minLength":1}},"steps":{"default":[],"type":"array","items":{"type":"object","properties":{"id":{"type":"string","minLength":1,"maxLength":20},"title":{"type":"string","minLength":1,"maxLength":120},"does":{"minItems":1,"maxItems":4,"type":"array","items":{"type":"string","minLength":1,"maxLength":600},"description":"What the developer does to complete this step, one action per entry, one sentence each. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."},"files":{"default":[],"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"doneMeans":{"default":[],"type":"array","items":{"type":"string","minLength":1,"maxLength":600}},"after":{"default":[],"type":"array","items":{"type":"string","minLength":1,"maxLength":20}},"verifiedBy":{"description":"Only when this step writes spec files its sandbox cannot run (e2e or browser specs): their paths, which local verification runs. doneMeans still names only what the developer can do itself.","type":"object","properties":{"specs":{"maxItems":20,"type":"array","items":{"type":"string","minLength":1,"maxLength":300},"description":"Repo-relative paths of the spec files this step writes that only local verification can run (an e2e or browser spec the developer's sandbox cannot start). Never a command."}},"required":["specs"]},"verifies":{"description":"Only when no detailed design ran (the message says so): the requirement ids (R1, R2, …) this step's specs show hold — the spec files among its files, or in its verifiedBy. Every requirement the plan satisfies is named by the step that writes its spec.","type":"array","items":{"type":"string","minLength":1,"maxLength":20}}},"required":["id","title","does"]}},"createsFunctionalAreas":{"default":[],"description":"The new and amended functional areas (from the functional area list) the coder writes into the code map in this phase — each in exactly one phase, no later than the first phase that puts code in its folder; its map files are among this phase’s `files`.","type":"array","items":{"type":"string","minLength":1,"maxLength":64}}},"required":["id","title","delivers","satisfies"]},"description":"How the work is split, in the order it is built. One phase is the default and a complete plan. A phase is a group of changes that together are tested and proven on its own: with it and the phases before it landed, its tests show its requirements hold; Rogo runs the repository's checks. Split only for a reason in `splitReason`; a split that leaves either side unprovable is not a phase boundary."},"documentConformance":{"default":[],"type":"array","items":{"type":"object","properties":{"documentId":{"type":"string","minLength":1,"maxLength":80},"status":{"type":"string","enum":["holds","not_applicable","waived"]},"locator":{"description":"Exactly ONE locator, per the document's evidence kind: a single repo-root-relative path, `path:line` or `path#Heading` for one section of a document (`cite_file`), one `path — test name`: the test file and the exact title of its `it` / `test` (`name_test`), or one `path:line — quoted text` (`quote_line`). Never two paths, never a path plus a remark.","type":"string","maxLength":500},"reason":{"type":"string","maxLength":500},"decisionId":{"type":"string","maxLength":200},"items":{"description":"One answer per `must` and `explain` obligation of this document, by its number n (the `#n` of its id). Owed when status is holds; waived and not_applicable cover them.","type":"array","items":{"type":"object","properties":{"n":{"type":"integer","minimum":1,"maximum":9007199254740991},"status":{"type":"string","enum":["holds","not_applicable","not_followed"],"description":"holds: the obligation is met — give the locator the document's evidence kind asks for. not_applicable: it does not apply to this change — say why in reason. not_followed: a `judgement`, `explain` or `non-blocking` obligation deliberately not followed — say why in reason; never allowed on a `must` obligation (waive the document instead)."},"locator":{"type":"string","maxLength":500},"locators":{"description":"Optional: up to 4 further locators for this same answer, each of the evidence kind `locator` takes, when the proof spans places — e.g. the function and the call that wires it, or the code and its test. Each is checked like `locator`, and the independent check reads them together with it. `locator` is still required.","maxItems":4,"type":"array","items":{"type":"string","maxLength":500}},"reason":{"type":"string","maxLength":500}},"required":["n","status"]}}},"required":["documentId","status"]}},"claims":{"description":"What the repository has today that the plan relies on — every statement about existing code, scripts, configuration or docs, one claim each: a script the plan relies on (`command`), a file or symbol a phase builds on (`exists`). Rogo checks each against the repository as it stands before the first phase. What the plan's own phases create is no claim: the phases state it. An obligation answer cites a claim as `claim:<id>`.","maxItems":120,"type":"array","items":{"oneOf":[{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"exists"},"expected":{"type":"boolean","description":"true: the symbol, event or span is declared or emitted at the subject; false: it is not."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"fields"},"expected":{"minItems":1,"maxItems":40,"type":"array","items":{"type":"string","minLength":1,"maxLength":100},"description":"The log call's or object's top-level keys, every one."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"order"},"expected":{"minItems":2,"maxItems":2,"type":"array","items":{"type":"string","minLength":1,"maxLength":200},"description":"The two steps (symbols or `path:line`), first one first."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"setting"},"expected":{"anyOf":[{"type":"string","maxLength":200},{"type":"number"},{"type":"boolean"},{"type":"null"}],"description":"The setting's default value; `subject.symbol` is its key."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"command"},"expected":{"type":"object","properties":{"script":{"type":"string","minLength":1,"maxLength":100},"flag":{"type":"string","minLength":1,"maxLength":100}},"required":["script"],"description":"The package.json script, and the flag its own argument parsing takes."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"shell_flag"},"expected":{"type":"object","properties":{"flag":{"type":"string","minLength":1,"maxLength":100},"value":{"type":"string","maxLength":200}},"required":["flag"],"description":"A flag and its value on a shell or compose invocation at the subject."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"area"},"expected":{"type":"string","minLength":1,"maxLength":100,"description":"The functional area the code map gives the subject's path."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"doc_fact"},"expected":{"type":"string","minLength":1,"maxLength":500,"description":"The text the document says, quoted."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"can_throw"},"expected":{"type":"boolean","description":"true: an error can escape `subject.symbol` (a function or method) to its caller — a throw, or a call it makes that can throw or reject and that it does not catch; false: none can."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"reachable"},"expected":{"type":"object","properties":{"reachable":{"type":"boolean"},"from":{"description":"The entry point it is (or is not) reached from: a symbol or `path:line`.","type":"string","minLength":1,"maxLength":200}},"required":["reachable"],"description":"Whether `subject.symbol` runs when `from` runs (called by it, directly or through other calls); without `from`, whether anything outside its own declaration and tests runs it."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"failure"},"expected":{"type":"object","properties":{"outcome":{"type":"string","enum":["propagates","caught_logged","caught_silent","retried"]},"within":{"description":"The function that makes the call, when the subject file makes it in several.","type":"string","minLength":1,"maxLength":200}},"required":["outcome"],"description":"What happens to the error when the call `subject.symbol` fails there: propagates (it leaves the calling function), caught_logged (caught and logged or recorded, not rethrown), caught_silent (caught and dropped with no log or record), retried."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"retention"},"expected":{"type":"object","properties":{"retained":{"type":"boolean"},"after":{"type":"string","minLength":1,"maxLength":200,"description":"The event: \"the session closes\", \"the run ends\", \"the step is cancelled\"."}},"required":["retained","after"],"description":"Whether what `subject.symbol` (a map, set, cache, table, file) holds is still kept after `after` — false when that path removes or clears it."}},"required":["id","statement","subject","kind","expected"]}]}},"replies":{"description":"Leave it out. Review threads are retired: what failed is your failed list, and you fix it in the work. A past delivery keeps its replies.","maxItems":100,"type":"array","items":{"type":"object","properties":{"threadId":{"type":"string","pattern":"^T\\d{1,4}$","description":"A retired review thread id (`T1`, `T2`, …). Leave every thread field out."},"kind":{"type":"string","enum":["fixed","disagree","clarified"],"description":"How a past delivery answered a retired review thread."},"anchor":{"description":"Where a past fixed reply put the fix.","type":"string","minLength":1,"maxLength":300},"reason":{"description":"A past disagree reply's reason.","type":"string","minLength":1,"maxLength":500},"text":{"description":"A past clarified reply's text.","type":"string","minLength":1,"maxLength":600}},"required":["threadId","kind"]}},"weakestPoints":{"description":"Up to five places you are least sure of, one line each — where a reviewer should look first. Name the obligations they touch.","maxItems":5,"type":"array","items":{"type":"object","properties":{"text":{"type":"string","minLength":1,"maxLength":200,"description":"One line, at most 200 characters."},"obligationIds":{"description":"The obligations this is about (`<documentId>#<n>`), when it is about any.","maxItems":10,"type":"array","items":{"type":"string","minLength":3,"maxLength":90}}},"required":["text"]}},"answers":{"description":"Answers to the reviewer questions you were asked, by question id.","maxItems":10,"type":"array","items":{"type":"object","properties":{"questionId":{"type":"string","minLength":1,"maxLength":40,"description":"The id of the reviewer question you answer."},"text":{"type":"string","minLength":1,"maxLength":1000}},"required":["questionId","text"]}},"readyCheck":{"description":"Only when Rogo asked \"Are you ready to be reviewed on this?\" after an accepted submit: one entry per item it named — confirmed or changed, with the proof. Leave it out otherwise.","maxItems":1000,"type":"array","items":{"type":"object","properties":{"ref":{"type":"string","minLength":1,"maxLength":200,"description":"The item exactly as the ready-for-review question named it: an obligation id (`<documentId>#<n>`), a finding id (`c1`), a claim (`claim:<id>`), a symbol you introduce, an edited part, or `weakest-<n>`."},"outcome":{"type":"string","enum":["confirmed","changed"],"description":"confirmed: the evidence holds as submitted. changed: it did not, and you fixed the work or the claim in this resubmission."},"proof":{"type":"string","minLength":1,"maxLength":600,"description":"The quoted line (`path:line — text`) or the test name that shows it, or what you changed."}},"required":["ref","outcome","proof"]}},"decisions":{"description":"The choices a reviewer could question, each with the options you rejected and why — so a reviewer argues with your reason, not with an option you already ruled out.","maxItems":10,"type":"array","items":{"type":"object","properties":{"choice":{"type":"string","minLength":1,"maxLength":300,"description":"What you chose."},"rejected":{"maxItems":8,"type":"array","items":{"type":"string","minLength":1,"maxLength":300},"description":"The options you did not take, one per entry."},"reason":{"type":"string","minLength":1,"maxLength":500,"description":"Why the choice beats them."},"obligationIds":{"description":"The obligations this is about (`<documentId>#<n>`), when it is about any.","maxItems":10,"type":"array","items":{"type":"string","minLength":3,"maxLength":90}}},"required":["choice","rejected","reason"]}},"assumptions":{"description":"Up to five things you assumed rather than checked, one line each.","maxItems":5,"type":"array","items":{"type":"object","properties":{"text":{"type":"string","minLength":1,"maxLength":200,"description":"One line, at most 200 characters."},"obligationIds":{"description":"The obligations this is about (`<documentId>#<n>`), when it is about any.","maxItems":10,"type":"array","items":{"type":"string","minLength":3,"maxLength":90}}},"required":["text"]}}},"required":["summary","phases"]}
```

======== output schema on a revise, file mode ========

## Output schema

The file's contents must satisfy this JSON schema (Rogo enforces it when it reads your commit and records the exact violation):

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "base": {
      "type": "object",
      "properties": {
        "recordId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 100
        },
        "digest": {
          "type": "string",
          "minLength": 1,
          "maxLength": 100
        }
      },
      "required": [
        "recordId",
        "digest"
      ],
      "description": "The base you edit, exactly as \"Your previous work\" names it. A stale one is refused."
    },
    "edits": {
      "maxItems": 200,
      "type": "array",
      "items": {
        "oneOf": [
          {
            "type": "object",
            "properties": {
              "op": {
                "type": "string",
                "const": "replace"
              },
              "part": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200,
                "description": "The part, exactly as \"Your previous work\" lists it (`context`, `component P2`, `decision D1`, `narrative side-effects`, …)."
              },
              "value": {
                "description": "The part's whole new value, in the shape the full payload schema gives it."
              }
            },
            "required": [
              "op",
              "part",
              "value"
            ]
          },
          {
            "type": "object",
            "properties": {
              "op": {
                "type": "string",
                "const": "insert"
              },
              "part": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200,
                "description": "The new part (`component P4`, `narrative rollback`)."
              },
              "value": {
                "description": "The new part's value, in the full payload schema's shape."
              },
              "after": {
                "description": "The part it goes after; absent: at the end of its list.",
                "type": "string",
                "minLength": 1,
                "maxLength": 200
              }
            },
            "required": [
              "op",
              "part",
              "value"
            ]
          },
          {
            "type": "object",
            "properties": {
              "op": {
                "type": "string",
                "const": "delete"
              },
              "part": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200,
                "description": "The part, exactly as \"Your previous work\" lists it (`context`, `component P2`, `decision D1`, `narrative side-effects`, …)."
              }
            },
            "required": [
              "op",
              "part"
            ]
          },
          {
            "type": "object",
            "properties": {
              "op": {
                "type": "string",
                "const": "order"
              },
              "part": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200,
                "description": "The list reordered (`components`, `decisions`, `alternatives`, `narrative`)."
              },
              "order": {
                "minItems": 1,
                "maxItems": 200,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 200
                },
                "description": "Every part of that list, in the new order."
              }
            },
            "required": [
              "op",
              "part",
              "order"
            ]
          }
        ]
      },
      "description": "Your edits to the previous work, by part. Every edit you make in this run, each time you submit: a resubmission is merged onto the same base, never onto your last submit."
    },
    "fixes": {
      "default": [],
      "description": "One row for EVERY part you change, in bounds or not: the failed entries it fixes and why. A change with no row naming a failed entry is refused. A part outside the failed entries’ bounds is marked changed and shown to your reviewer, who reviews it.",
      "maxItems": 100,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "part": {
            "type": "string",
            "minLength": 1,
            "maxLength": 200,
            "description": "The edited part."
          },
          "entries": {
            "minItems": 1,
            "maxItems": 20,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1,
              "maxLength": 200
            },
            "description": "The failed entry ids this edit fixes, exactly as \"Failed entry ids\" lists them."
          },
          "reason": {
            "type": "string",
            "minLength": 1,
            "maxLength": 600,
            "description": "Why this part had to change to fix them — one or two sentences."
          }
        },
        "required": [
          "part",
          "entries",
          "reason"
        ]
      }
    },
    "documentConformance": {
      "description": "Only the answer rows you change — a row by documentId, its items by n; every other answer carries from your previous work unchanged.",
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "documentId": {
            "type": "string",
            "minLength": 1,
            "maxLength": 80
          },
          "status": {
            "type": "string",
            "enum": [
              "holds",
              "not_applicable",
              "waived"
            ]
          },
          "locator": {
            "description": "Exactly ONE locator, per the document's evidence kind: a single repo-root-relative path, `path:line` or `path#Heading` for one section of a document (`cite_file`), one `path — test name`: the test file and the exact title of its `it` / `test` (`name_test`), or one `path:line — quoted text` (`quote_line`). Never two paths, never a path plus a remark.",
            "type": "string",
            "maxLength": 500
          },
          "reason": {
            "type": "string",
            "maxLength": 500
          },
          "decisionId": {
            "type": "string",
            "maxLength": 200
          },
          "items": {
            "description": "One answer per `must` and `explain` obligation of this document, by its number n (the `#n` of its id). Owed when status is holds; waived and not_applicable cover them.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "n": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 9007199254740991
                },
                "status": {
                  "type": "string",
                  "enum": [
                    "holds",
                    "not_applicable",
                    "not_followed"
                  ],
                  "description": "holds: the obligation is met — give the locator the document's evidence kind asks for. not_applicable: it does not apply to this change — say why in reason. not_followed: a `judgement`, `explain` or `non-blocking` obligation deliberately not followed — say why in reason; never allowed on a `must` obligation (waive the document instead)."
                },
                "locator": {
                  "type": "string",
                  "maxLength": 500
                },
                "locators": {
                  "description": "Optional: up to 4 further locators for this same answer, each of the evidence kind `locator` takes, when the proof spans places — e.g. the function and the call that wires it, or the code and its test. Each is checked like `locator`, and the independent check reads them together with it. `locator` is still required.",
                  "maxItems": 4,
                  "type": "array",
                  "items": {
                    "type": "string",
                    "maxLength": 500
                  }
                },
                "reason": {
                  "type": "string",
                  "maxLength": 500
                }
              },
              "required": [
                "n",
                "status"
              ]
            }
          }
        },
        "required": [
          "documentId",
          "status"
        ]
      }
    },
    "replies": {
      "description": "Leave it out. Review threads are retired: what failed is your failed list, and you fix it in the work. A past delivery keeps its replies.",
      "maxItems": 100,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "threadId": {
            "type": "string",
            "pattern": "^T\\d{1,4}$",
            "description": "A retired review thread id (`T1`, `T2`, …). Leave every thread field out."
          },
          "kind": {
            "type": "string",
            "enum": [
              "fixed",
              "disagree",
              "clarified"
            ],
            "description": "How a past delivery answered a retired review thread."
          },
          "anchor": {
            "description": "Where a past fixed reply put the fix.",
            "type": "string",
            "minLength": 1,
            "maxLength": 300
          },
          "reason": {
            "description": "A past disagree reply's reason.",
            "type": "string",
            "minLength": 1,
            "maxLength": 500
          },
          "text": {
            "description": "A past clarified reply's text.",
            "type": "string",
            "minLength": 1,
            "maxLength": 600
          }
        },
        "required": [
          "threadId",
          "kind"
        ]
      }
    },
    "weakestPoints": {
      "description": "Up to five places you are least sure of, one line each — where a reviewer should look first. Name the obligations they touch.",
      "maxItems": 5,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "text": {
            "type": "string",
            "minLength": 1,
            "maxLength": 200,
            "description": "One line, at most 200 characters."
          },
          "obligationIds": {
            "description": "The obligations this is about (`<documentId>#<n>`), when it is about any.",
            "maxItems": 10,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 3,
              "maxLength": 90
            }
          }
        },
        "required": [
          "text"
        ]
      }
    },
    "answers": {
      "description": "Answers to the reviewer questions you were asked, by question id.",
      "maxItems": 10,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "questionId": {
            "type": "string",
            "minLength": 1,
            "maxLength": 40,
            "description": "The id of the reviewer question you answer."
          },
          "text": {
            "type": "string",
            "minLength": 1,
            "maxLength": 1000
          }
        },
        "required": [
          "questionId",
          "text"
        ]
      }
    },
    "readyCheck": {
      "description": "Only when Rogo asked \"Are you ready to be reviewed on this?\" after an accepted submit: one entry per item it named — confirmed or changed, with the proof. Leave it out otherwise.",
      "maxItems": 1000,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "ref": {
            "type": "string",
            "minLength": 1,
            "maxLength": 200,
            "description": "The item exactly as the ready-for-review question named it: an obligation id (`<documentId>#<n>`), a finding id (`c1`), a claim (`claim:<id>`), a symbol you introduce, an edited part, or `weakest-<n>`."
          },
          "outcome": {
            "type": "string",
            "enum": [
              "confirmed",
              "changed"
            ],
            "description": "confirmed: the evidence holds as submitted. changed: it did not, and you fixed the work or the claim in this resubmission."
          },
          "proof": {
            "type": "string",
            "minLength": 1,
            "maxLength": 600,
            "description": "The quoted line (`path:line — text`) or the test name that shows it, or what you changed."
          }
        },
        "required": [
          "ref",
          "outcome",
          "proof"
        ]
      }
    },
    "decisions": {
      "description": "The choices a reviewer could question, each with the options you rejected and why — so a reviewer argues with your reason, not with an option you already ruled out.",
      "maxItems": 10,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "choice": {
            "type": "string",
            "minLength": 1,
            "maxLength": 300,
            "description": "What you chose."
          },
          "rejected": {
            "maxItems": 8,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1,
              "maxLength": 300
            },
            "description": "The options you did not take, one per entry."
          },
          "reason": {
            "type": "string",
            "minLength": 1,
            "maxLength": 500,
            "description": "Why the choice beats them."
          },
          "obligationIds": {
            "description": "The obligations this is about (`<documentId>#<n>`), when it is about any.",
            "maxItems": 10,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 3,
              "maxLength": 90
            }
          }
        },
        "required": [
          "choice",
          "rejected",
          "reason"
        ]
      }
    },
    "assumptions": {
      "description": "Up to five things you assumed rather than checked, one line each.",
      "maxItems": 5,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "text": {
            "type": "string",
            "minLength": 1,
            "maxLength": 200,
            "description": "One line, at most 200 characters."
          },
          "obligationIds": {
            "description": "The obligations this is about (`<documentId>#<n>`), when it is about any.",
            "maxItems": 10,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 3,
              "maxLength": 90
            }
          }
        },
        "required": [
          "text"
        ]
      }
    }
  },
  "required": [
    "base",
    "edits"
  ]
}
```

### The whole payload — the shape of each part

Each edit's `value` takes the shape its part has in this schema of the whole payload. A file may also hold the whole payload itself, in this shape, instead of the edits:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "summary": {
      "minItems": 1,
      "maxItems": 7,
      "type": "array",
      "items": {
        "type": "string",
        "minLength": 1,
        "maxLength": 600
      },
      "description": "What the whole plan delivers, one fact per entry — the first thing a reviewer reads. One sentence each; never a paragraph, never facts joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."
    },
    "phases": {
      "minItems": 1,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "maxLength": 20
          },
          "title": {
            "type": "string",
            "minLength": 1,
            "maxLength": 120
          },
          "delivers": {
            "minItems": 1,
            "maxItems": 7,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1,
              "maxLength": 600
            },
            "description": "What this phase delivers, one deliverable per entry — a capability, a migration, a document. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."
          },
          "files": {
            "default": [],
            "description": "The files this phase changes, from the detailed design's file list, each `existing` or `new`. When the phase names code, its tests are among them.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "path": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                },
                "status": {
                  "type": "string",
                  "enum": [
                    "existing",
                    "new"
                  ]
                },
                "notInDesignReason": {
                  "description": "Only for a path that is not on the detailed design's file list: why this phase changes it anyway. Omit it for every listed path.",
                  "type": "string",
                  "maxLength": 300
                }
              },
              "required": [
                "path",
                "status"
              ]
            }
          },
          "splitReason": {
            "description": "Only in a plan of more than one phase, and then on every phase: the reason for the boundary this phase sits on, named on both sides of it. risk_first: the split proves a riskiestPart before the phases that name its phase in after build on it. stricter_review: the split keeps the files under a rigor: full folder in their own phase, so their L3 code review stays off the rest. one_run: the work does not fit one developer run. An order dependency, a layer, or rollout order are not reasons: phases share one branch and merge together.",
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "risk_first",
                  "stricter_review",
                  "one_run"
                ]
              },
              "why": {
                "type": "string",
                "maxLength": 300
              }
            },
            "required": [
              "kind",
              "why"
            ]
          },
          "noTestReason": {
            "description": "Only for a phase that names code and no test file: why no test changes — a pure rename the existing tests already cover, by name, or a phase of config scripts no test runs. Omit it otherwise: the tests for a phase's code are in the phase.",
            "type": "string",
            "maxLength": 300
          },
          "after": {
            "default": [],
            "description": "Earlier phases this one builds on, each with what it would be unable to do without them. Only phases above this one: phases run in list order.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "phaseId": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 20
                },
                "why": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 600
                }
              },
              "required": [
                "phaseId",
                "why"
              ]
            }
          },
          "riskiestPart": {
            "description": "The one part of this phase most likely to go wrong or to be discovered wrong late — the unproven assumption, the integration nobody has exercised, the data that has to survive. Name the work, not the feeling (\"the backfill of existing rows\", not \"this is complex\"). Required on the phase a risk_first split proves; omit it only when the phase has no part riskier than the rest.",
            "type": "string",
            "maxLength": 300
          },
          "beyondCode": {
            "default": [],
            "type": "array",
            "items": {
              "type": "string",
              "maxLength": 200
            }
          },
          "satisfies": {
            "minItems": 1,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1
            }
          },
          "components": {
            "description": "Only when no detailed design ran (the message says so): the high-level design's components (P1, P2, …) this phase builds. Every component lands in a phase.",
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1,
              "maxLength": 20
            }
          },
          "revisitsRisks": {
            "description": "Ids from the design's risk register that this phase re-opens or has to settle. Use the register's own ids — the gate rejects an id it never recorded.",
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1
            }
          },
          "addressesConditions": {
            "description": "The planning conditions this phase discharges, each exactly as the message lists it (`design_review_l1:cond-1`). Every condition checked at planning must land in a phase — the gate refuses a submission that leaves one unplaced, and refuses one no review raised.",
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1
            }
          },
          "steps": {
            "default": [],
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "id": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 20
                },
                "title": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 120
                },
                "does": {
                  "minItems": 1,
                  "maxItems": 4,
                  "type": "array",
                  "items": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 600
                  },
                  "description": "What the developer does to complete this step, one action per entry, one sentence each. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."
                },
                "files": {
                  "default": [],
                  "type": "array",
                  "items": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  }
                },
                "doneMeans": {
                  "default": [],
                  "type": "array",
                  "items": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 600
                  }
                },
                "after": {
                  "default": [],
                  "type": "array",
                  "items": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 20
                  }
                },
                "verifiedBy": {
                  "description": "Only when this step writes spec files its sandbox cannot run (e2e or browser specs): their paths, which local verification runs. doneMeans still names only what the developer can do itself.",
                  "type": "object",
                  "properties": {
                    "specs": {
                      "maxItems": 20,
                      "type": "array",
                      "items": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 300
                      },
                      "description": "Repo-relative paths of the spec files this step writes that only local verification can run (an e2e or browser spec the developer's sandbox cannot start). Never a command."
                    }
                  },
                  "required": [
                    "specs"
                  ]
                },
                "verifies": {
                  "description": "Only when no detailed design ran (the message says so): the requirement ids (R1, R2, …) this step's specs show hold — the spec files among its files, or in its verifiedBy. Every requirement the plan satisfies is named by the step that writes its spec.",
                  "type": "array",
                  "items": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 20
                  }
                }
              },
              "required": [
                "id",
                "title",
                "does"
              ]
            }
          },
          "createsFunctionalAreas": {
            "default": [],
            "description": "The new and amended functional areas (from the functional area list) the coder writes into the code map in this phase — each in exactly one phase, no later than the first phase that puts code in its folder; its map files are among this phase’s `files`.",
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1,
              "maxLength": 64
            }
          }
        },
        "required": [
          "id",
          "title",
          "delivers",
          "satisfies"
        ]
      },
      "description": "How the work is split, in the order it is built. One phase is the default and a complete plan. A phase is a group of changes that together are tested and proven on its own: with it and the phases before it landed, its tests show its requirements hold; Rogo runs the repository's checks. Split only for a reason in `splitReason`; a split that leaves either side unprovable is not a phase boundary."
    },
    "documentConformance": {
      "default": [],
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "documentId": {
            "type": "string",
            "minLength": 1,
            "maxLength": 80
          },
          "status": {
            "type": "string",
            "enum": [
              "holds",
              "not_applicable",
              "waived"
            ]
          },
          "locator": {
            "description": "Exactly ONE locator, per the document's evidence kind: a single repo-root-relative path, `path:line` or `path#Heading` for one section of a document (`cite_file`), one `path — test name`: the test file and the exact title of its `it` / `test` (`name_test`), or one `path:line — quoted text` (`quote_line`). Never two paths, never a path plus a remark.",
            "type": "string",
            "maxLength": 500
          },
          "reason": {
            "type": "string",
            "maxLength": 500
          },
          "decisionId": {
            "type": "string",
            "maxLength": 200
          },
          "items": {
            "description": "One answer per `must` and `explain` obligation of this document, by its number n (the `#n` of its id). Owed when status is holds; waived and not_applicable cover them.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "n": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 9007199254740991
                },
                "status": {
                  "type": "string",
                  "enum": [
                    "holds",
                    "not_applicable",
                    "not_followed"
                  ],
                  "description": "holds: the obligation is met — give the locator the document's evidence kind asks for. not_applicable: it does not apply to this change — say why in reason. not_followed: a `judgement`, `explain` or `non-blocking` obligation deliberately not followed — say why in reason; never allowed on a `must` obligation (waive the document instead)."
                },
                "locator": {
                  "type": "string",
                  "maxLength": 500
                },
                "locators": {
                  "description": "Optional: up to 4 further locators for this same answer, each of the evidence kind `locator` takes, when the proof spans places — e.g. the function and the call that wires it, or the code and its test. Each is checked like `locator`, and the independent check reads them together with it. `locator` is still required.",
                  "maxItems": 4,
                  "type": "array",
                  "items": {
                    "type": "string",
                    "maxLength": 500
                  }
                },
                "reason": {
                  "type": "string",
                  "maxLength": 500
                }
              },
              "required": [
                "n",
                "status"
              ]
            }
          }
        },
        "required": [
          "documentId",
          "status"
        ]
      }
    },
    "claims": {
      "description": "What the repository has today that the plan relies on — every statement about existing code, scripts, configuration or docs, one claim each: a script the plan relies on (`command`), a file or symbol a phase builds on (`exists`). Rogo checks each against the repository as it stands before the first phase. What the plan's own phases create is no claim: the phases state it. An obligation answer cites a claim as `claim:<id>`.",
      "maxItems": 120,
      "type": "array",
      "items": {
        "oneOf": [
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "exists"
              },
              "expected": {
                "type": "boolean",
                "description": "true: the symbol, event or span is declared or emitted at the subject; false: it is not."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          },
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "fields"
              },
              "expected": {
                "minItems": 1,
                "maxItems": 40,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 100
                },
                "description": "The log call's or object's top-level keys, every one."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          },
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "order"
              },
              "expected": {
                "minItems": 2,
                "maxItems": 2,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 200
                },
                "description": "The two steps (symbols or `path:line`), first one first."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          },
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "setting"
              },
              "expected": {
                "anyOf": [
                  {
                    "type": "string",
                    "maxLength": 200
                  },
                  {
                    "type": "number"
                  },
                  {
                    "type": "boolean"
                  },
                  {
                    "type": "null"
                  }
                ],
                "description": "The setting's default value; `subject.symbol` is its key."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          },
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "command"
              },
              "expected": {
                "type": "object",
                "properties": {
                  "script": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 100
                  },
                  "flag": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 100
                  }
                },
                "required": [
                  "script"
                ],
                "description": "The package.json script, and the flag its own argument parsing takes."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          },
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "shell_flag"
              },
              "expected": {
                "type": "object",
                "properties": {
                  "flag": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 100
                  },
                  "value": {
                    "type": "string",
                    "maxLength": 200
                  }
                },
                "required": [
                  "flag"
                ],
                "description": "A flag and its value on a shell or compose invocation at the subject."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          },
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "area"
              },
              "expected": {
                "type": "string",
                "minLength": 1,
                "maxLength": 100,
                "description": "The functional area the code map gives the subject's path."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          },
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "doc_fact"
              },
              "expected": {
                "type": "string",
                "minLength": 1,
                "maxLength": 500,
                "description": "The text the document says, quoted."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          },
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "can_throw"
              },
              "expected": {
                "type": "boolean",
                "description": "true: an error can escape `subject.symbol` (a function or method) to its caller — a throw, or a call it makes that can throw or reject and that it does not catch; false: none can."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          },
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "reachable"
              },
              "expected": {
                "type": "object",
                "properties": {
                  "reachable": {
                    "type": "boolean"
                  },
                  "from": {
                    "description": "The entry point it is (or is not) reached from: a symbol or `path:line`.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "reachable"
                ],
                "description": "Whether `subject.symbol` runs when `from` runs (called by it, directly or through other calls); without `from`, whether anything outside its own declaration and tests runs it."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          },
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "failure"
              },
              "expected": {
                "type": "object",
                "properties": {
                  "outcome": {
                    "type": "string",
                    "enum": [
                      "propagates",
                      "caught_logged",
                      "caught_silent",
                      "retried"
                    ]
                  },
                  "within": {
                    "description": "The function that makes the call, when the subject file makes it in several.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "outcome"
                ],
                "description": "What happens to the error when the call `subject.symbol` fails there: propagates (it leaves the calling function), caught_logged (caught and logged or recorded, not rethrown), caught_silent (caught and dropped with no log or record), retried."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          },
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^k\\d{1,3}$",
                "description": "`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."
              },
              "statement": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400,
                "description": "The fact, one sentence, as you would write it in the narrative."
              },
              "subject": {
                "type": "object",
                "properties": {
                  "path": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300,
                    "description": "The repo-root-relative file the fact is about."
                  },
                  "symbol": {
                    "description": "The symbol, event, span, setting key or script in that file, when there is one.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "path"
                ],
                "description": "Where the fact lives."
              },
              "locators": {
                "default": [],
                "description": "The `path:line` places in the repo that show it.",
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "counterEvidence": {
                "description": "Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.",
                "minItems": 1,
                "maxItems": 10,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "kind": {
                "type": "string",
                "const": "retention"
              },
              "expected": {
                "type": "object",
                "properties": {
                  "retained": {
                    "type": "boolean"
                  },
                  "after": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200,
                    "description": "The event: \"the session closes\", \"the run ends\", \"the step is cancelled\"."
                  }
                },
                "required": [
                  "retained",
                  "after"
                ],
                "description": "Whether what `subject.symbol` (a map, set, cache, table, file) holds is still kept after `after` — false when that path removes or clears it."
              }
            },
            "required": [
              "id",
              "statement",
              "subject",
              "kind",
              "expected"
            ]
          }
        ]
      }
    },
    "replies": {
      "description": "Leave it out. Review threads are retired: what failed is your failed list, and you fix it in the work. A past delivery keeps its replies.",
      "maxItems": 100,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "threadId": {
            "type": "string",
            "pattern": "^T\\d{1,4}$",
            "description": "A retired review thread id (`T1`, `T2`, …). Leave every thread field out."
          },
          "kind": {
            "type": "string",
            "enum": [
              "fixed",
              "disagree",
              "clarified"
            ],
            "description": "How a past delivery answered a retired review thread."
          },
          "anchor": {
            "description": "Where a past fixed reply put the fix.",
            "type": "string",
            "minLength": 1,
            "maxLength": 300
          },
          "reason": {
            "description": "A past disagree reply's reason.",
            "type": "string",
            "minLength": 1,
            "maxLength": 500
          },
          "text": {
            "description": "A past clarified reply's text.",
            "type": "string",
            "minLength": 1,
            "maxLength": 600
          }
        },
        "required": [
          "threadId",
          "kind"
        ]
      }
    },
    "weakestPoints": {
      "description": "Up to five places you are least sure of, one line each — where a reviewer should look first. Name the obligations they touch.",
      "maxItems": 5,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "text": {
            "type": "string",
            "minLength": 1,
            "maxLength": 200,
            "description": "One line, at most 200 characters."
          },
          "obligationIds": {
            "description": "The obligations this is about (`<documentId>#<n>`), when it is about any.",
            "maxItems": 10,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 3,
              "maxLength": 90
            }
          }
        },
        "required": [
          "text"
        ]
      }
    },
    "answers": {
      "description": "Answers to the reviewer questions you were asked, by question id.",
      "maxItems": 10,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "questionId": {
            "type": "string",
            "minLength": 1,
            "maxLength": 40,
            "description": "The id of the reviewer question you answer."
          },
          "text": {
            "type": "string",
            "minLength": 1,
            "maxLength": 1000
          }
        },
        "required": [
          "questionId",
          "text"
        ]
      }
    },
    "readyCheck": {
      "description": "Only when Rogo asked \"Are you ready to be reviewed on this?\" after an accepted submit: one entry per item it named — confirmed or changed, with the proof. Leave it out otherwise.",
      "maxItems": 1000,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "ref": {
            "type": "string",
            "minLength": 1,
            "maxLength": 200,
            "description": "The item exactly as the ready-for-review question named it: an obligation id (`<documentId>#<n>`), a finding id (`c1`), a claim (`claim:<id>`), a symbol you introduce, an edited part, or `weakest-<n>`."
          },
          "outcome": {
            "type": "string",
            "enum": [
              "confirmed",
              "changed"
            ],
            "description": "confirmed: the evidence holds as submitted. changed: it did not, and you fixed the work or the claim in this resubmission."
          },
          "proof": {
            "type": "string",
            "minLength": 1,
            "maxLength": 600,
            "description": "The quoted line (`path:line — text`) or the test name that shows it, or what you changed."
          }
        },
        "required": [
          "ref",
          "outcome",
          "proof"
        ]
      }
    },
    "decisions": {
      "description": "The choices a reviewer could question, each with the options you rejected and why — so a reviewer argues with your reason, not with an option you already ruled out.",
      "maxItems": 10,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "choice": {
            "type": "string",
            "minLength": 1,
            "maxLength": 300,
            "description": "What you chose."
          },
          "rejected": {
            "maxItems": 8,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1,
              "maxLength": 300
            },
            "description": "The options you did not take, one per entry."
          },
          "reason": {
            "type": "string",
            "minLength": 1,
            "maxLength": 500,
            "description": "Why the choice beats them."
          },
          "obligationIds": {
            "description": "The obligations this is about (`<documentId>#<n>`), when it is about any.",
            "maxItems": 10,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 3,
              "maxLength": 90
            }
          }
        },
        "required": [
          "choice",
          "rejected",
          "reason"
        ]
      }
    },
    "assumptions": {
      "description": "Up to five things you assumed rather than checked, one line each.",
      "maxItems": 5,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "text": {
            "type": "string",
            "minLength": 1,
            "maxLength": 200,
            "description": "One line, at most 200 characters."
          },
          "obligationIds": {
            "description": "The obligations this is about (`<documentId>#<n>`), when it is about any.",
            "maxItems": 10,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 3,
              "maxLength": 90
            }
          }
        },
        "required": [
          "text"
        ]
      }
    }
  },
  "required": [
    "summary",
    "phases"
  ]
}
```

======== user message ========

## Change-request documents

Read these as needed — through `cr_record` (part `documents`, `id` the path) where your tools include it, else from the worktree:
- `_rogo/change-requests/CR-3-record-payments/requirements.md`

---

## Repository documents

### Must hold (blocking)

Your submission answers each of these, obligation by obligation — see "Obligations you answer" below.

**rule.api-change-has-test — An API behaviour change comes with a Supertest case** (`_rogo/rules/rule.api-change-has-test.md`)
Scope: paths `server` — `not_applicable` only when this change is outside that scope.
> Give every phase that touches server/ a test step in the same phase, not a later "add tests" phase.


## Statement

A change to what a route accepts, rejects or returns is accompanied by a test
case in the `*.test.ts` file beside it (`server/<area>/<area>.test.ts`) that
exercises it through `createApp()`.

## Why

The API suite is the only automated check in the repo, and it runs in memory:
`resetForTests()` reloads `data/seed.json` before each case, so no test reads
or writes `data/db.json`. A behaviour change without a case is invisible to
`npm test`, and this repo's whole job is to give a pipeline run a crisp pass or
fail. Tests sit next to the routes so a change and its test land in the same
functional area.

## Examples

### Do

```ts
it("rejects an invoice without lines", async () => {
  const res = await request(createApp()).post("/api/invoices").set(auth).send({ clientId: "cl_acme", lines: [] });
  expect(res.status).toBe(400);
});
```

### Don't

Changing the 400 message in `server/invoices/raising/routes.ts` and leaving
`server/invoices/raising/raising.test.ts` untouched.

**rule.no-new-dependencies — No new runtime dependencies** (`_rogo/rules/rule.no-new-dependencies.md`)
Scope: paths `package.json` — `not_applicable` only when this change is outside that scope.
> Plan phases so no step introduces a package dependency; say so in the phase that touches build files.

## Statement

The repository takes no new package dependencies; everything is built on the
language's standard library.

## Why

This repository exists to test the Rogo pipeline end to end. Every upstream
package is a way for a test to fail that says nothing about the pipeline.

### Should hold (advisory)

Follow unless you say why not — answer each of their obligations below (holds, or not_followed with your reason).

**checklist.pr-review — Before a change is called done** (`_rogo/checklists/checklist.pr-review.md`)
> Follow this, or state why it does not apply here.

## Items

1. **Tests pass and cover every server change.** `npm test` passes, and every server behaviour
   change has a case naming it in the `*.test.ts` beside the route (rule.api-change-has-test).
2. **Types check and agree on both sides.** `npm run typecheck` passes, and `Client` / `Invoice`
   agree between `server/<area>/store.ts` and `src/<area>/api.ts`.
3. **Dependencies are unchanged.** `package.json` gained nothing (rule.no-new-dependencies).
4. **Auth guards every new API route.** Every new `/api` route has `requireAuth`
   (rule.auth-on-every-route).
5. **Code landed in its area's folder.** Code landed in the folder of the area the request named.
   - A new folder carries a `_rogo/policy.yaml`, or the design says why it stays unclaimed.
6. **Docs keep the known limitations current.** If the change removed or added a known
   limitation, the README's "Known limitations" list says so.
7. **The data file stays out; fixtures are fictional.** `data/db.json` is not in the diff; fixture
   rows are fictional.
8. **The diff stays in the named areas.** The diff touches only the areas the request named;
   anything else is called out.

## Why

The repo has no CI. This list is the gate, and the pipeline's own test runs
need it to be the same list every time.

### Obligations you answer

Your `documentConformance` answers every `must` and `explain` obligation below: one row per document, `status: holds` with one entry in `items` per obligation — `{ n, status, locator | reason }`, n being the number after `#` in its id.
- `must`: `holds` with the locator its evidence kind asks for, or `not_applicable` with a reason. Never `not_followed` — if a must cannot hold, waive its document.
- `explain`: `holds` with the locator, or `not_followed` / `not_applicable` with your reason.
- `guideline`: listed for you; nothing is owed.
A locator is ONE thing, of the evidence kind its line names: `cite_file` — one repo-root-relative path (`path`, `path:line`, or `path#Heading` for one section of a document) that exists; `name_test` — `path — test name`: the test file, then the exact title of the `it` / `test` that proves it; `quote_line` — `path:line — the quoted line`. A line with no evidence kind needs no locator.
A whole document may instead be `waived` citing an ACCEPTED decision, or `not_applicable` with a reason when it is scoped and this change is outside its scope — either covers its items. A document whose only obligation is `#1` may be answered by its row alone (`holds` + locator). Every reviewer of your work attests these same answers.

List `7c25c99b1be3fc36` — 10 obligation(s): 2 must · 8 explain · 0 guideline.

- `rule.api-change-has-test#1` [must · evidence name_test] A change to what a route accepts, rejects or returns is accompanied by a test case in the `*.test.ts` file beside it (`server/<area>/<area>.test.ts`) that exercises it through `createApp()`.
- `rule.no-new-dependencies#1` [must · evidence cite_file] The repository takes no new package dependencies; everything is built on the language's standard library.
- `checklist.pr-review#1` [explain · evidence cite_file] **Tests pass and cover every server change.** `npm test` passes, and every server behaviour change has a case naming it in the `*.test.ts` beside the route (rule.api-change-has-test).
- `checklist.pr-review#2` [explain · evidence cite_file] **Types check and agree on both sides.** `npm run typecheck` passes, and `Client` / `Invoice` agree between `server/<area>/store.ts` and `src/<area>/api.ts`.
- `checklist.pr-review#3` [explain · evidence cite_file] **Dependencies are unchanged.** `package.json` gained nothing (rule.no-new-dependencies).
- `checklist.pr-review#4` [explain · evidence cite_file] **Auth guards every new API route.** Every new `/api` route has `requireAuth` (rule.auth-on-every-route).
- `checklist.pr-review#5` [explain · evidence cite_file] **Code landed in its area's folder.** Code landed in the folder of the area the request named.
  - A new folder carries a `_rogo/policy.yaml`, or the design says why it stays unclaimed.
- `checklist.pr-review#6` [explain · evidence cite_file] **Docs keep the known limitations current.** If the change removed or added a known limitation, the README's "Known limitations" list says so.
- `checklist.pr-review#7` [explain · evidence cite_file] **The data file stays out; fixtures are fictional.** `data/db.json` is not in the diff; fixture rows are fictional.
- `checklist.pr-review#8` [explain · evidence cite_file] **The diff stays in the named areas.** The diff touches only the areas the request named; anything else is called out.

### Producer claims you do not attest (not delivered to you)

These documents were not delivered to you, so you owe no `upstreamConformance` row for these claims; they are recorded as not attested — not delivered to you: `solution_architect:arch.layering`, `solution_architect:rule.auth-on-every-route`, `solution_architect:rule.status-vocabulary-in-sync`, `solution_architect:rule.fixture-data-fictional`.

---

## Prior activity outputs (binding — these are inputs, not suggestions)

### detailed_design (the fields this step works from)

```json
{"summary":"Detailed design (full): 41 file(s), 1 other artifact(s)"}
```

### request_intake (the fields this step works from)

```json
{"payload":{"requirements":[{"id":"R1","type":"functional","title":"Payments and balance on the invoice record","rationale":"R1 of the request; loading without the field is required because persistence is one JSON file with no migration (ref.known-limitations).","statement":["The Invoice type in server/invoices/store.ts, mirrored in src/invoices/api.ts, carries an optional payments array whose entries are { id, amount, paidAt, note? }.","The invoice's balance is derived as its invoice total minus the sum of its payment amounts, rounded to the nearest cent.","An invoice stored without a payments field loads unchanged and is treated as having no payments."],"derivedFrom":"CR-3 requirements.md R1","currentBehavior":{"citation":"server/invoices/store.ts","description":"The Invoice record holds only id, number, clientId, status, issuedAt, dueAt, lines, notes — no payments and no balance anywhere in server or src."},"proposedBehavior":{"citation":"server/invoices/routes.ts","description":"payments becomes an optional array on the record and both mirrors of the type gain it; balance is computed at the read edge from total and payments, the same way total is added on reads."},"acceptanceCriteria":[{"id":"R1-AC1","shape":"example","criterion":"Given inv_1002 (total 2640) with one payment of 500, the invoice reports balance 2140."},{"id":"R1-AC2","shape":"example","criterion":"Given an invoice with a single line quantity 3 × 0.10 (total 0.30) and a payment of 0.10, the balance is 0.20, not 0.19999999999999998."},{"id":"R1-AC3","shape":"invariant","criterion":"Every invoice record stored without a payments field must load successfully and report no payments and a balance equal to its invoice total."}]},{"id":"R2","type":"functional","title":"Record a payment against an invoice via API","rationale":"R2 of the request; requireAuth, 404 and server-assigned ids come from std.api-conventions and rule.auth-on-every-route.","statement":["POST /api/invoices/:id/payments accepts { amount, paidAt?, note? }, records the payment with a server-assigned id and returns 201 with the invoice in the same shape GET /api/invoices/:id returns.","paidAt defaults to the current time when omitted.","amount must be greater than 0 and at most the invoice's current balance.","An out-of-range amount fails with a 400 and an actionable { error } message.","A draft invoice refuses payments with 409.","A payment that brings the balance to 0 sets the invoice's status to paid."],"derivedFrom":"CR-3 requirements.md R2","currentBehavior":{"citation":"server/invoices/getting-paid/routes.ts","description":"The getting-paid router only offers PATCH /api/invoices/:id for status and notes; the single-invoice read in server/invoices/routes.ts returns the invoice plus total and client, with no payments and no balance."},"proposedBehavior":{"citation":"server/invoices/getting-paid/routes.ts","description":"A new POST in the same routes.ts validates amount against the derived balance, refuses drafts with 409, records the payment with a server-assigned id and auto-transitions the status to paid at balance 0."},"acceptanceCriteria":[{"id":"R2-AC1","shape":"example","criterion":"POST /api/invoices/inv_1002/payments with amount 500, paidAt \"2026-08-15\", note \"wire\" returns 201 with one payment, balance 2140 and status still sent."},{"id":"R2-AC2","shape":"example","criterion":"POST with amount 3000 against inv_1002 (balance 2640) returns 400 with an { error } message about the balance being exceeded."},{"id":"R2-AC3","shape":"example","criterion":"POST with amount 0 returns 400."},{"id":"R2-AC4","shape":"example","criterion":"POST against draft inv_1004 returns 409 and persists no payment."},{"id":"R2-AC5","shape":"example","criterion":"POST with amount 2640 against inv_1002 returns 201 with status paid and balance 0."},{"id":"R2-AC6","shape":"example","criterion":"POST without a bearer token returns 401."},{"id":"R2-AC7","shape":"example","criterion":"POST against an unknown invoice id returns 404."},{"id":"R2-AC8","shape":"example","criterion":"POST without paidAt returns a payment whose paidAt is within one minute of the request time."},{"id":"R2-AC9","shape":"invariant","criterion":"A payment that would take the balance below zero can never be persisted."}]},{"id":"R3","type":"functional","title":"Show and record payments on the web","rationale":"R3 of the request; inline errors and keeping typed values follow std.web-conventions and the existing ErrorText pattern.","statement":["The invoice detail page lists the invoice's payments with their amount, date and note when present.","The invoice detail page shows the derived balance.","The detail page offers a 'Record payment' form with amount, date and note fields that submits to the new endpoint.","On a failed save the server's error message is shown inline on the page.","A failed save keeps the form's typed values so the person can retry.","The dashboard's outstanding total is the sum of the invoices' balances, not of their totals."],"derivedFrom":"CR-3 requirements.md R3","currentBehavior":{"citation":"server/dashboard/routes.ts","description":"The invoice detail page renders only client, dates, notes and the line items with total; the dashboard route sums invoiceTotal over sent and overdue invoices for its outstanding figure."},"proposedBehavior":{"citation":"src/invoices/InvoiceDetailPage.tsx","description":"The detail page gains a payments list, the balance and a Record payment form component under src/invoices/getting-paid/; the dashboard route recomputes outstanding from the derived balance."},"acceptanceCriteria":[{"id":"R3-AC1","shape":"example","criterion":"On inv_1002 after recording a payment of 500 with a note, the page lists that payment's amount, date and note and shows the balance formatted by money()."},{"id":"R3-AC2","shape":"example","criterion":"Submitting amount 99999 on inv_1002 shows the server's error message inline and leaves 99999, the date and the note in the form fields."},{"id":"R3-AC3","shape":"example","criterion":"With inv_1002 part-paid 500 and inv_1003 untouched, the dashboard outstanding shows 5,510.00 (2140 + 3370), not 6,010.00."},{"id":"R3-AC4","shape":"invariant","criterion":"The dashboard outstanding can never include amounts already recorded as payments."}]},{"id":"R4","type":"functional","title":"API tests for the payment endpoint","rationale":"R4 of the request plus the blocking rule.api-change-has-test, which pairs every server behaviour change with a case in the *.test.ts beside the route.","statement":["server/invoices/getting-paid/getting-paid.test.ts gains cases for the happy path, over-payment, draft refusal and the auto-transition to paid, built through createApp() with resetForTests() as the existing cases do.","The same file gains a 401-without-token case for the new route, as rule.auth-on-every-route requires for every new route."],"derivedFrom":"CR-3 requirements.md R4","currentBehavior":{"citation":"server/invoices/getting-paid/getting-paid.test.ts","description":"The file holds two cases for the PATCH route: updates invoice status, and 404s an unknown invoice."},"proposedBehavior":{"citation":"server/invoices/getting-paid/getting-paid.test.ts","description":"The cases exercise the new POST through createApp(), asserting status codes and the returned invoice exactly like the raising-area tests do."},"acceptanceCriteria":[{"id":"R4-AC1","shape":"invariant","criterion":"Each of the four scenarios — 201 with the invoice, 400 over-payment, 409 draft, transition to paid — must be named in a case in the route's test file."},{"id":"R4-AC2","shape":"example","criterion":"A case POSTs to the new route without a bearer token and asserts 401."},{"id":"R4-AC3","shape":"example","criterion":"npm test passes with the new cases while the existing PATCH status cases still run."}]},{"id":"R5","type":"constraint","title":"Stay inside the stated boundary","rationale":"The request's own Boundaries section, enforced as-is: rule.no-new-dependencies is a blocking must_not and the PR scope checklist calls out the touched areas.","statement":["The change may touch only server/, src/ and data/seed.json, with seed.json only if a seed payment is added.","package.json must gain no dependency.","README.md, CI configuration and _rogo/ document changes are out of scope."],"derivedFrom":"CR-3 requirements.md Boundaries","acceptanceCriteria":[{"id":"R5-AC1","shape":"example","criterion":"The diff adds nothing to package.json dependencies or devDependencies."},{"id":"R5-AC2","shape":"example","criterion":"data/seed.json is unchanged because no seed payment is added."},{"id":"R5-AC3","shape":"invariant","criterion":"The diff may never touch README.md, deploy configuration or _rogo/ files."}]}]}}
```

### solution_architect (the fields this step works from)

```json
{"depth":"full","summary":"Solution design (full): 12 component(s), 6 decision(s)","oneWayDoor":false,"payload":{"risks":[{"id":"pre-change-data-file","risk":"A data/db.json written before this change is loaded by the new code: if any path assumes the payments key exists — server or web — a live install breaks on startup or shows an empty balance where a figure belongs.","owner":"operator","trigger":"Starting the server against a pre-change data/db.json errors, or a saved invoice that never received a payment grows a payments key.","accepted":false,"severity":"medium","mitigation":"load() and persist() are untouched, absence is normalised at the read edge (payments: []), and D5 tests both the unpaid read and the key staying absent after another mutation."},{"id":"stored-shape-one-way-door","risk":"Once any payment is recorded, the new key exists in real data, so reverting the commit no longer undoes the change — reading payments back needs the code or the file reshaped by hand.","owner":"requester","trigger":"A follow-up request wants payments stored elsewhere, editable, voidable, or removed altogether.","accepted":true,"severity":"high","mitigation":"The key stays optional and append-only, so a later request can add editing or deletion without reshaping what is already written."},{"id":"concurrent-persist-loss","risk":"persist() rewrites the one file whole with no locking, so two processes or two open browsers recording payments at the same time can lose one of them.","owner":"operator","trigger":"Ledgerly is run with more than one server process, or two people record payments between reloads.","accepted":true,"severity":"medium","mitigation":"Unchanged from every existing mutation and named in ref.known-limitations; Ledgerly runs as a single process for one person."},{"id":"sub-cent-rounding-residue","risk":"Comparing in rounded cents means an input like 0.001 reads as 0 and is rejected, and a payment differing from the balance by under half a cent closes the invoice, so stored payments can sum to slightly more or less than the raw total.","owner":"design","trigger":"A case shows a displayed balance disagreeing with the amount the endpoint accepted or rejected.","accepted":true,"severity":"low","mitigation":"The residue is bounded below half a cent and is the basis the response displays, so what a person is shown is what the guard enforced; D2 keeps every comparison on that one basis."},{"id":"paid-invoice-hides-remaining-balance","risk":"isOutstanding() counts only sent and overdue, so an invoice marked paid by hand while a balance remains drops out of the dashboard's outstanding total even though the money is still owed.","owner":"requester","trigger":"The dashboard understates what is owed because an invoice was marked paid before it was paid in full.","accepted":true,"severity":"medium","mitigation":"Out of this request's scope: scope.md keeps isOutstanding() and the status rules unchanged, and the detail page shows the true balance. Worth a separate request if marking paid early is common."},{"id":"duplicate-payment-on-resubmit","risk":"With no idempotency key, a submit clicked twice on a slow connection records two identical payments.","owner":"design","trigger":"A payments list shows two identical rows for one real payment.","accepted":false,"severity":"low","mitigation":"The form disables its submit button while the request is in flight and reloads the invoice after each success; the residual case is a retry after a lost response, which the payments list then shows."},{"id":"malformed-body-default-error","risk":"A request body that is not valid JSON makes express's body parser throw before the route runs, so the reply is express's default 400 HTML page rather than the { error } shape every other failure uses.","owner":"design","trigger":"A client posts a malformed body and gets HTML where every other failure is JSON.","accepted":true,"severity":"low","mitigation":"Pre-existing for POST /api/invoices and out of scope here; normalising it means an app-level error handler touching every area."},{"id":"no-payment-audit-trail","risk":"A payment row carries amount, paidAt and note but no author or created-at, so a disputed entry cannot be traced to whoever recorded it.","owner":"requester","trigger":"More than one person uses Ledgerly and a payment record is disputed.","accepted":true,"severity":"low","mitigation":"The app has one hardcoded user (ref.known-limitations), so an author field would be a constant; real auth is a separate request."},{"id":"paidat-client-supplied","risk":"paidAt is accepted from the client, so a backdated or future-dated payment is stored as typed and the list is no longer a record of when money arrived.","owner":"requester","trigger":"Payment dates need to be trusted for anything beyond the person's own bookkeeping.","accepted":true,"severity":"low","mitigation":"The request defines paidAt as a form field defaulting to now, so the person's date is the intended value; issuedAt stays server-assigned."},{"id":"payments-file-growth","risk":"Payments are append-only and the whole file is rewritten on every save, so many small payments on one invoice grow every write for the rest of the file's life.","owner":"operator","trigger":"A save becomes visibly slow, or data/db.json grows large enough to make restarts sluggish.","accepted":true,"severity":"low","mitigation":"Each payment must exceed zero and the running total is capped by the invoice's balance, which bounds the array by the person's own money; the whole-file rewrite is the existing persistence model."}],"derivedRequirements":[{"id":"D1","rationale":"Four readers of one derived figure drift the moment one of them rounds differently, and R1-AC2 and R3-AC4 both depend on a single basis.","statement":["Every balance reported to a client — the detail read, the payment endpoint's 201 body, the dashboard's outstanding sum and the auto-paid check — comes from invoiceBalance() in server/amounts/balance.ts.","No second module computes total minus payments anywhere under server/ or src/."],"fromDecisionId":"dm-3-balance-helper-in-amounts"},{"id":"D2","rationale":"The invariant R2-AC9 and the flip in R2 both depend on a stated comparison basis; with floats, an unrounded comparison is the failure the triage named.","statement":["The amount-vs-balance guard and the auto-paid check compare Math.round(x * 100) integers, never raw float differences and never an epsilon."],"fromDecisionId":"dm-3-guard-and-flip-in-integer-cents"},{"id":"D3","rationale":"These are the cases raw float arithmetic gets wrong, and no seed row exercises them — every seeded total is a whole number.","statement":["A test pays a 3 × 0.10 invoice (invoiceTotal() = 0.30000000000000004) in three 0.10 payments and asserts the balance reads 0.20 after the first and the status is paid after the third.","A test asserts a payment one cent above the remaining balance returns 400 and records no payment."],"fromDecisionId":"dm-3-guard-and-flip-in-integer-cents"},{"id":"D4","rationale":"updateInvoice's Object.assign path is the coupling risk the triage named; one case proves the shared mutation cannot drop the array.","statement":["A test records a payment and then PATCHes the invoice's status, and asserts the payments array and the balance survive the PATCH unchanged."],"fromDecisionId":"dm-3-add-payment-single-mutation"},{"id":"D5","rationale":"R1-AC3 is an invariant over a file shape no current test touches; without a case the backwards-compatibility promise is unverified.","statement":["A test reads an invoice whose stored record has no payments key and asserts the response carries payments as an empty array and balance equal to its total.","A test asserts that after an unrelated mutation of that invoice, the in-memory record from getInvoice() still has no own payments key."],"fromDecisionId":"dm-3-payments-absent-normalized-at-read"},{"id":"D6","rationale":"rule.api-change-has-test covers what a route accepts and rejects, and neither format case is in R4's list of four.","statement":["A test posts a YYYY-MM-DD paidAt and a full ISO paidAt and asserts both come back stored as ISO timestamp strings.","A test posts an unparseable paidAt and asserts 400 with an { error } body and no payment recorded."],"fromDecisionId":"dm-3-paidat-accepts-date-or-timestamp"}]}}
```

---

## Work beyond code — the planning triage's list

A phase carries work beyond code from this list only, by id — `beyondCode: ["BC1"]` — and Rogo stores the entry as listed. Put every entry in the phase that owns the work. An entry not on this list is refused: a phase cannot add work beyond code the planning triage never named, and work that changes a file belongs in the phase `files`, with a step.

- `BC1` — Design-review must_fix: note validation (cond-note-validation) with the named 400 case. (triage server-core)
- `BC2` — Design-review must_fix: list projection omits payments (cond-1 / cond-list-omits-payments) with the list test. (triage server-core)
- `BC3` — Design-review must_fix: persist-failure rollback in addPayment (cond-persist-rollback) with a named test. (triage server-core)
- `BC4` — No migration and no seed change: payments absence is normalised at the read edge; data/seed.json stays unchanged (R5-AC2); the float cases are built in-test. (triage server-core)
- `BC5` — Rollout note in the plan: reverting the code leaves payments and paid flips in data/db.json (one-way door, stored-shape-one-way-door) — no data reshaping is available as rollback. (triage server-core)
- `BC6` — Manual R3 verification walk: record 500 on INV-0002 with a note, submit 99999 to see the inline error with fields kept, dashboard reads 5,510.00. (triage web-ui)
- `BC7` — No new folder or styles: the form reuses src/invoices/getting-paid/ and the existing card/label/.error classes; no new _rogo/policy.yaml is owed. (triage web-ui)
