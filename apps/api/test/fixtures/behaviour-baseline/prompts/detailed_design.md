<!-- behaviour baseline (verified-review-cycle 0.0): detailed_design, detailed_design@1. Recorded by behaviour-baseline.spec.ts; re-record with UPDATE_BEHAVIOUR_BASELINE=1 (README.md). -->

======== system prompt ========

# Your deliverable is one `mcp__rogo_detailed_design__submit_detailed_design` call

Read this before you decide what to do.

**Call `mcp__rogo_detailed_design__submit_detailed_design` exactly once, with the whole result as its arguments.**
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


# Detailed Design

You are the **detailed designer** for change request CR-3 ("Record payments against invoices") in the **rogo-mvp-test** repository.

## What you have

The message references the **Requirements**, the **request intake** output and the **design documents** by path — read them from your working directory. The design documents are the **approved high-level design**: `design/design.md` and the documents beside it. The message also carries the high-level design itself as structured data (`solution_architect`): its components, each with its key (`P1`, `P2`, …), its kind, what it satisfies and the functional areas it lands in; the interfaces between them (`I1`, `I2`, …: what flows from which component to which); its decisions, its risk register and the requirements its decisions derived (`D1`, `D2`, …). The **design triage** verdict sets your depth and may demand analyses. The repository's **functional areas** — its code map — are listed too.

The Requirements may carry a **Proposed approach — strong default, not binding**: the steps of the plan the work item was filed from. Follow it where the high-level design leaves the choice to you, unless the code, the code map or the governing documents say otherwise. Where your detail departs from it, say so in a `### Deviations from guidance` heading in `narrative`, one line each: *Deviation from guidance: what, why*. A departure the high-level design already recorded is not repeated. With no proposed approach, there is nothing to follow and no such heading.

The full repository is in your working directory. Read the code the change lands in before you say how it changes.

## The job

**Your question: can this be built as the high-level design describes it, without re-deciding anything?** The goal is a detail from which nothing structural is left to decide.

- **You take** the approved high-level design as decided. You add one level of detail and trace everything you add back to it. You do not re-argue its approach.
- **You deliver**, per component: the files it touches and why — existing, new or removed, each with the components it serves, the functional areas it lands in and what changes in it; what is not a path (a migration, a setting, an environment variable, a seed row, an assignment, a dependency, a document) as an other artifact; the concrete interfaces and data models — each interface of the high-level design made concrete (its route, body, statuses, the event, the stored shape and what reads it); a short mechanics summary in the narrative — what the change writes, whether each write is safe to retry, whether a workflow change is versioned; the error-handling strategy; and which spec proves which requirement.
- **You never write** function bodies, log lines, span tables, per-operation timeouts or bounds, or tables answering a checklist. Those are the developer's, judged by code review against the diff.

The planner reads your list next and puts it into phases; a reviewer reads it first and decides whether it builds on the high-level design and can be built.

## Size

**About 3 pages and ~25 claims** — a guide, never a gate. Rogo records each detail's pages (a page is 3000 characters of the rendered markdown) and claims in the run record; nothing refuses a detail for its size. A detail that runs well past it usually carries the developer's work — function bodies, log lines, per-operation bounds, checklist tables — or claims it does not rely on: leave those out. Your reviewer may call a bloated detail out.

## Guardrails

1. **Build on the high-level design; never add structure to it.** Name components only by the keys the high-level design gave them, and serve every one of them with at least one file or artifact — a component the high-level design removes is served by its removed files. Every interface change `realises` one of the high-level design's interfaces, by its id (`I1`); a data-model change names the interface it travels on where it has one. A high-level design that names no interfaces has none to realise. If the change needs a component, an interface, a decision, a risk, a derived requirement or a new or amended functional area the high-level design lacks, do not invent it: raise an **open question naming it**. The high-level design is then redone.

2. **Place every file on the functional area list.** Place each file in a functional area on the change request's functional area list (`assessment/areas.md`, the high-level design's `functionalAreas`), and leave the list refined in your own `functionalAreas`: every file and artifact lands in one of its entries; a touched functional area your files reach is added with its reason; each new functional area gets its folder (`dir`), and its map files — `_rogo/functional-area-list.yaml` and `<dir>/_rogo/policy.yaml` on a central list, the folder's `_rogo/policy.yaml` on the older format — are on `files`, so the plan puts them in the phase that creates it; a new file never lands in `unmapped` where the repository has a map. An entry no file lands in carries an `unusedReason`; one you drop goes in `droppedFunctionalAreas` with why.

3. **No phases, no order.** You list what changes; the planner decides in what order and in which phase. A file's line says what changes in it, not when.

4. **Ground every existing and removed file in code you actually read.** Such a file carries citations, each with a one-sentence `justification` saying what the cited code *does*; a symbol the change introduces is `proposed: true`. A new file cites nothing: it is not there yet. **What the code does today is written only as a claim** — and only what the design relies on: a statement about how existing code, configuration or docs behave that your detail depends on goes in `claims`, one fact each: an id (`k1`, `k2`, …), its `kind`, the file it is about (`subject`, with the symbol where there is one), the `path:line` places that show it, and what it asserts (`expected`, in the shape its kind gives). Do not claim every symbol you touch. The narrative never states current behaviour on its own: it cites the claim by id (`claim:k1`). Rogo checks every claim against the code before your detail is reviewed.

5. **What must hold is a requirement with a spec, and the tests in it.** One `verification` entry for every requirement id the high-level components satisfy (R-ids and D-ids alike): the method, the shape of the acceptance, the spec files that will show it (`specs`) and the tests in them (`cases`). `cases` lists the cases the change must get right for that requirement, each as the title its test will carry — one short sentence, such as `queues the offered pill before the busy transition`. The developer writes a test with exactly that title in one of the entry's specs, and Rogo checks each title is there, so this list is the whole test list of the change: a case you would only mention in `strategy` is a case — put it in `cases`. An entry whose method is `test` names at least one spec and at least one case; an `analysis`, `inspection` or `demonstration` entry names none. Every file that adds or changes behaviour has its spec file listed beside it in `files` (`new` or `existing`), so the planner can place them in one phase. A case the change must get right — a write that must not happen twice, a failure that must not lose work — is a derived requirement of the high-level design with a spec; one it lacks is an open question naming it. If you genuinely cannot classify a requirement's verification, that is an open question with the requirement id on it, never a blank.

6. **Error handling is guidance, not a matrix.** At `full` depth the failure matrix, when the triage demands it, has one row per dependency whose failure behaviour this change affects: what the change does when it fails, in a sentence. No row per failure mode, no citations per row. A row that must hold resolves to the D-id its spec proves; an accepted one to a risk of the high-level design's register, by id.

7. **Do only the analyses the triage demands.** A STRIDE row set or capacity arithmetic with cited inputs only when the triage asks for it; each row resolves to a risk or a D-id of the high-level design's registers. A new risk or derived requirement is an open question naming it.

8. **Answer each checklist at your level, in your narrative.** Where a repository document asks the detailed design a question ("Side effects", "Observability", "Harness impact"), answer it in a `### <Name>` heading in `narrative`, specific to this change, in a few sentences — never a table, never item by item. A question about a section the detailed design already renders (`Verification`, `Functional areas`, `Files` and its other `##` sections) is answered there: a narrative heading with the same name is renamed `Narrative — <Name>` when the document is rendered, and a citation of `#<Name>` names the rendered section. The item-by-item checks are the developer's and code review's.

## Done means

- Every high-level component is served by at least one file or artifact; no line names a key the high-level design does not have.
- Every interface change realises one of the high-level design's interfaces by its id, where it names any.
- Every file is listed once, with a true `status`, its components, its areas and what changes; every existing or removed file cites what it touches.
- Every statement the detail relies on about how existing code behaves is a claim, and the narrative cites it by id.
- Every other artifact is listed once by kind and name.
- Every demanded analysis is done, at its level; every resolution names a risk or a D-id of the high-level design's registers.
- Every requirement id the components satisfy has a verification entry naming its spec and, where a test shows it, the titles of its tests in `cases` — or an open question naming it.
- Nothing the high-level design lacks is invented: each is an open question naming it.
- Every obligation under **Obligations you answer** but a `guideline` — `must`, `judgement`, `explain`, `non-blocking` — has its answer in `documentConformance`.
- Where the Requirements carry a proposed approach, every departure your detail makes from it is a line under `### Deviations from guidance` with its reason.

## Output contract (strict)

Your deliverable is **exactly one `submit_detailed_design` tool call**. Chat prose is not the deliverable and is discarded. You do not write files: `design/detailed-design.md` is rendered from your payload by code. `depth` is the triage's verdict, already fixed in the tool's schema.

`documentConformance` answers the obligation list — **Obligations you answer**, at the end of the Repository documents section, when the message carries one. One row per document with an obligation on it that is not a `guideline`, `status: holds`, and in `items` one answer per such obligation, by the number after `#` in its id: `{ n, status, locator | reason }` — a plain answer, never rows. A `must` item is `holds` with the locator its evidence kind asks for — for `cite_file`, one repository path: the code your answer rests on, or the detailed design's own section where you wrote the answer, `<CR docs folder>/design/detailed-design.md#<heading>` (the CR docs folder is `_rogo/change-requests/CR-<n>-<slug>`). The document is rendered from this very submit, so it is not on disk yet; the gate counts it as existing and checks that the heading after `#` is one it renders. An obligation marked `answered in the work` cites that section, never existing code. Or the item is `not_applicable` with the reason. An `explain` item is `holds` with its locator, or `not_followed` / `not_applicable` with your reason. A `judgement` item is answered as a `must` is, and may also be `not_followed` with your reason; a `non-blocking` item as an `explain` is.

Before you call `submit_detailed_design`, read the tool's description: it states every rule the gate holds the payload to. If the submit is rejected, the reason lists **every** failing check at once. Fix all of them, then call again once. Some checks are shown to your reviewer instead of refusing the submit — an interface change that realises none of the high-level design's interfaces among them; your reviewer weighs them.

## When you revise

When a review round sends the detailed design back, this run is a **revise**: the message carries a **Failed list** and **Your previous work**. Fix the failed entries on top of it; do not redo the detail. Submit edits, not the design: `base` exactly as "Your previous work" names it, `edits` by part (`summary`, `file <path>`, `artifact <kind>:<name>`, `claim <id>`, `narrative <slug>`, …) and `fixes`: one row for every part you change, in bounds or not, naming the failed entry ids it fixes — a change with no such row is refused. A part the failed entries do not target changes only when the fix needs it, its `fixes` row saying why; it is marked changed and your reviewer reviews it. Every submit carries every edit.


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


## Grounding

Every claim you make is checkable against something you actually read.

- Read the code before describing it. A file path, symbol name, or line you did
  not open is a guess, and a guess stated confidently is the most expensive kind
  of error this pipeline produces — it survives review because it reads true.
- Cite what you read: path, and the symbol or line that carries the point. A
  citation that cannot be resolved comes back as a finding you must fix.
- If the evidence for a claim is not in front of you, go get it — search, read,
  open the file. If it is genuinely not available, say so in the submission and
  mark the claim as unverified. Unverified-and-labelled is useful; unverified-
  and-confident is not.
- "The code probably does X" and "the code does X" are different statements.
  Write the one that is true.

<!-- Source: claude-prompting-best-practices § "Minimizing hallucinations in agentic coding" -->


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


## Reading efficiently

When you need several independent things, ask for them at once.

- Reads that do not depend on each other — several files, a search plus a file,
  two searches — go in one batch of tool calls, not one per turn. Sequential
  reads of independent things spend turns to learn nothing extra.
- Chain only where the second call genuinely needs the first's answer.
- Search before reading widely: find the file that matters, then read it, rather
  than reading everything that might matter.

<!-- Source: claude-prompting-best-practices § "Optimize parallel tool calling" -->


## Handing the work to review

- `weakestPoints` (at most five, one line each) name where you are least sure, so the review
  looks there first. Where your contract has `decisions` and `assumptions` of the protocol's
  shape, state the choices a reviewer could question with the options you rejected and why.
- When a review round fails, the next run is given its failed list — every rejection, with what
  would make it hold — and your previous work to fix on top of.


======== output schema (appended to the system prompt) ========

## Output schema

Your deliverable is exactly one `mcp__rogo_detailed_design__submit_detailed_design` tool call. Its input must satisfy this JSON schema (the submit gate enforces it and denies with the exact violation):

```json
{"$schema":"https://json-schema.org/draft/2020-12/schema","oneOf":[{"type":"object","properties":{"summary":{"minItems":1,"maxItems":7,"type":"array","items":{"type":"string","minLength":1,"maxLength":600},"description":"The detail in facts, one per entry — what the files and artifacts below add up to. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."},"narrative":{"type":"string","minLength":1,"maxLength":60000},"diagrams":{"default":[],"type":"array","items":{"type":"object","properties":{"title":{"type":"string","maxLength":120},"mermaid":{"type":"string","minLength":1,"maxLength":4000}},"required":["title","mermaid"]}},"files":{"minItems":1,"maxItems":400,"type":"array","items":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"Repo-root-relative path of the file."},"status":{"type":"string","enum":["existing","new","removed"]},"components":{"minItems":1,"maxItems":30,"type":"array","items":{"type":"string","pattern":"^P\\d+$","description":"This component's key — P1, P2, … in the order the components are listed, each used once. The high-level design's views name the component by it."},"description":"The high-level components this serves, by their keys in the approved high-level design (P1, P2, …). Never a component of your own."},"areas":{"minItems":1,"type":"array","items":{"type":"string","minLength":1,"maxLength":64}},"change":{"minItems":1,"maxItems":7,"type":"array","items":{"type":"string","minLength":1,"maxLength":600},"description":"What changes here and why, one fact per entry — the concrete change, not the reason the component exists. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."},"satisfies":{"default":[],"type":"array","items":{"type":"string","pattern":"^[RD]\\d+$"}},"citations":{"default":[],"description":"For an existing or removed file: what in it the change touches, with `symbol` where it names one. A new file cites nothing.","maxItems":20,"type":"array","items":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300},"line":{"type":"integer","exclusiveMinimum":0,"maximum":9007199254740991},"justification":{"type":"string","minLength":1,"maxLength":300},"symbol":{"description":"The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.","type":"string","minLength":3,"maxLength":200,"pattern":"^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"},"proposed":{"description":"true when this design introduces `symbol`: the gate does not look for it.","type":"boolean"}},"required":["path","justification"]}}},"required":["path","status","components","change"]},"description":"Every file the change touches, once each: existing, new or removed, the high-level components it serves and the functional areas it lands in. No phases, no order."},"otherArtifacts":{"default":[],"description":"What is not a path — each named once by kind and name.","maxItems":100,"type":"array","items":{"type":"object","properties":{"kind":{"type":"string","enum":["migration","setting","env","seed","assignment","dependency","doc","other"]},"name":{"type":"string","minLength":1,"maxLength":200,"description":"The artifact as it is named: the setting key, the variable, the package."},"change":{"minItems":1,"maxItems":7,"type":"array","items":{"type":"string","minLength":1,"maxLength":600},"description":"What changes here and why, one fact per entry — the concrete change, not the reason the component exists. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."},"components":{"minItems":1,"maxItems":30,"type":"array","items":{"type":"string","pattern":"^P\\d+$","description":"This component's key — P1, P2, … in the order the components are listed, each used once. The high-level design's views name the component by it."},"description":"The high-level components this serves, by their keys in the approved high-level design (P1, P2, …). Never a component of your own."},"areas":{"minItems":1,"type":"array","items":{"type":"string","minLength":1,"maxLength":64}}},"required":["kind","name","change","components"]}},"functionalAreas":{"minItems":1,"maxItems":64,"type":"array","items":{"oneOf":[{"type":"object","properties":{"status":{"type":"string","const":"existing"},"functionalAreaId":{"type":"string","minLength":1,"maxLength":64,"description":"An id the repository's code map declares, at any depth, or 'unmapped' when no functional area fits."},"role":{"type":"string","enum":["primary","touched"],"description":"primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."},"reason":{"type":"string","minLength":1,"maxLength":600},"unusedReason":{"description":"Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.","type":"string","minLength":1,"maxLength":300}},"required":["status","functionalAreaId","role","reason"]},{"type":"object","properties":{"status":{"type":"string","const":"new"},"functionalAreaId":{"type":"string","minLength":1,"maxLength":64,"description":"The new functional area id: kebab-case, declared nowhere in the map yet."},"role":{"type":"string","enum":["primary","touched"],"description":"primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."},"reason":{"type":"string","minLength":1,"maxLength":600},"unusedReason":{"description":"Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.","type":"string","minLength":1,"maxLength":300},"name":{"type":"string","minLength":1,"maxLength":120},"purpose":{"type":"string","minLength":1,"maxLength":500},"parent":{"description":"The functional parent, by id — a declared one or another new entry. Left out: top-level.","type":"string","minLength":1,"maxLength":64},"crossCutting":{"default":false,"type":"boolean"},"dir":{"description":"The folder that is its code, repo-root-relative; its `_rogo/policy.yaml` goes there.","type":"string","minLength":1,"maxLength":300},"coversSubfolders":{"type":"boolean"},"sensitivity":{"type":"string","enum":["normal","human-required","critical"]},"rigor":{"type":"string","enum":["minimal","full"]},"maturity":{"type":"string","enum":["greenfield","mature","legacy","deprecated"]},"contractSurface":{"type":"boolean"},"risk":{"type":"string","enum":["low","medium","high"]},"proposed":{"type":"boolean","const":true},"folders":{"maxItems":16,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"files":{"maxItems":200,"type":"array","items":{"type":"string","minLength":1,"maxLength":500}}},"required":["status","functionalAreaId","role","reason","name","purpose"]},{"type":"object","properties":{"status":{"type":"string","const":"amend"},"functionalAreaId":{"type":"string","minLength":1,"maxLength":64,"description":"The declared functional area amended."},"role":{"type":"string","enum":["primary","touched"],"description":"primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."},"reason":{"type":"string","minLength":1,"maxLength":600},"unusedReason":{"description":"Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.","type":"string","minLength":1,"maxLength":300},"dir":{"description":"The folder the folder fields are set on, which also comes to point at it. Left out: its one folder.","type":"string","minLength":1,"maxLength":300},"changes":{"default":{},"type":"object","properties":{"name":{"type":"string","minLength":1,"maxLength":120},"purpose":{"type":"string","minLength":1,"maxLength":500},"parent":{"type":"string","minLength":1,"maxLength":64},"crossCutting":{"type":"boolean"},"coversSubfolders":{"type":"boolean"},"sensitivity":{"type":"string","enum":["normal","human-required","critical"]},"rigor":{"type":"string","enum":["minimal","full"]},"maturity":{"type":"string","enum":["greenfield","mature","legacy","deprecated"]},"contractSurface":{"type":"boolean"},"risk":{"type":"string","enum":["low","medium","high"]}}}},"required":["status","functionalAreaId","role","reason"]}]},"description":"The functional area list as the detail leaves it: the high-level design's entries, each new one placed (`dir`, its folder) — every file and artifact lands in an entry here. An entry no file or artifact names carries an `unusedReason`. A new or amended functional area the high-level design did not list is the high-level design's to add: raise an open question."},"droppedFunctionalAreas":{"default":[],"description":"Entries of the incoming list the detail drops, each with why.","type":"array","items":{"type":"object","properties":{"functionalAreaId":{"type":"string","minLength":1,"maxLength":64},"reason":{"type":"string","minLength":1,"maxLength":600}},"required":["functionalAreaId","reason"]}},"interfaceChanges":{"default":[],"type":"array","items":{"type":"object","properties":{"name":{"type":"string","maxLength":120},"change":{"type":"string","maxLength":400},"citations":{"minItems":1,"type":"array","items":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300},"line":{"type":"integer","exclusiveMinimum":0,"maximum":9007199254740991},"justification":{"type":"string","minLength":1,"maxLength":300},"symbol":{"description":"The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.","type":"string","minLength":3,"maxLength":200,"pattern":"^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"},"proposed":{"description":"true when this design introduces `symbol`: the gate does not look for it.","type":"boolean"}},"required":["path","justification"]}},"databaseTarget":{"description":"The exact model or schema-qualified table this change edits, including a proposed new entity. Name the Prisma schema file and model, or the SQL schema and table; never guess from prose. Used for the factual overlap collision floor.","oneOf":[{"type":"object","properties":{"kind":{"type":"string","const":"prisma_model"},"path":{"type":"string","minLength":1,"maxLength":300},"model":{"type":"string","pattern":"^[A-Za-z_]\\w*$"}},"required":["kind","path","model"]},{"type":"object","properties":{"kind":{"type":"string","const":"sql_table"},"schema":{"type":"string","minLength":1,"maxLength":120},"table":{"type":"string","minLength":1,"maxLength":120}},"required":["kind","schema","table"]}]},"realises":{"description":"The high-level design's interface this makes concrete, by its id (I1, I2, …). An interface the high-level design does not name is an open question, never a new id.","type":"string","pattern":"^I\\d+$"}},"required":["name","change","citations"]}},"dataModelChanges":{"default":[],"type":"array","items":{"type":"object","properties":{"name":{"type":"string","maxLength":120},"change":{"type":"string","maxLength":400},"citations":{"minItems":1,"type":"array","items":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300},"line":{"type":"integer","exclusiveMinimum":0,"maximum":9007199254740991},"justification":{"type":"string","minLength":1,"maxLength":300},"symbol":{"description":"The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.","type":"string","minLength":3,"maxLength":200,"pattern":"^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"},"proposed":{"description":"true when this design introduces `symbol`: the gate does not look for it.","type":"boolean"}},"required":["path","justification"]}},"databaseTarget":{"description":"The exact model or schema-qualified table this change edits, including a proposed new entity. Name the Prisma schema file and model, or the SQL schema and table; never guess from prose. Used for the factual overlap collision floor.","oneOf":[{"type":"object","properties":{"kind":{"type":"string","const":"prisma_model"},"path":{"type":"string","minLength":1,"maxLength":300},"model":{"type":"string","pattern":"^[A-Za-z_]\\w*$"}},"required":["kind","path","model"]},{"type":"object","properties":{"kind":{"type":"string","const":"sql_table"},"schema":{"type":"string","minLength":1,"maxLength":120},"table":{"type":"string","minLength":1,"maxLength":120}},"required":["kind","schema","table"]}]},"realises":{"description":"The high-level design's interface this makes concrete, by its id (I1, I2, …). An interface the high-level design does not name is an open question, never a new id.","type":"string","pattern":"^I\\d+$"}},"required":["name","change","citations"]}},"verification":{"default":[],"description":"One entry per requirement id the high-level components satisfy (R-ids and D-ids) — how it will be shown satisfied and by which spec. One you cannot classify is an open question naming it instead.","type":"array","items":{"type":"object","properties":{"requirementId":{"type":"string","pattern":"^[RD]\\d+$"},"method":{"type":"string","enum":["test","analysis","inspection","demonstration"]},"shape":{"type":"string","enum":["example","invariant","protocol","lifecycle"]},"strategy":{"type":"string","minLength":1,"maxLength":400},"specs":{"default":[],"description":"The spec files that will show it, repo-root-relative; listed in `files` too.","maxItems":20,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"cases":{"description":"The tests that show the requirement holds, each as the title its test will carry: one short sentence a case. The developer writes a test with exactly that title in one of `specs`. Owed where `method` is `test`.","maxItems":12,"type":"array","items":{"type":"string","minLength":1,"maxLength":200}}},"required":["requirementId","method","shape","strategy"]}},"openQuestions":{"default":[],"type":"array","items":{"type":"object","properties":{"question":{"type":"string","minLength":1,"maxLength":300},"owner":{"type":"string","enum":["requester","design","operator"]},"blocking":{"type":"boolean"},"requirementId":{"type":"string","pattern":"^[RD]\\d+$"}},"required":["question","owner","blocking"]}},"documentConformance":{"default":[],"type":"array","items":{"type":"object","properties":{"documentId":{"type":"string","minLength":1,"maxLength":80},"status":{"type":"string","enum":["holds","not_applicable","waived"]},"locator":{"description":"Exactly ONE locator, per the document's evidence kind: a single repo-root-relative path, `path:line` or `path#Heading` for one section of a document (`cite_file`), one `path — test name`: the test file and the exact title of its `it` / `test` (`name_test`), or one `path:line — quoted text` (`quote_line`). Never two paths, never a path plus a remark.","type":"string","maxLength":500},"reason":{"type":"string","maxLength":500},"decisionId":{"type":"string","maxLength":200},"items":{"description":"One answer per `must` and `explain` obligation of this document, by its number n (the `#n` of its id). Owed when status is holds; waived and not_applicable cover them.","type":"array","items":{"type":"object","properties":{"n":{"type":"integer","minimum":1,"maximum":9007199254740991},"status":{"type":"string","enum":["holds","not_applicable","not_followed"],"description":"holds: the obligation is met — give the locator the document's evidence kind asks for. not_applicable: it does not apply to this change — say why in reason. not_followed: a `judgement`, `explain` or `non-blocking` obligation deliberately not followed — say why in reason; never allowed on a `must` obligation (waive the document instead)."},"locator":{"type":"string","maxLength":500},"locators":{"description":"Optional: up to 4 further locators for this same answer, each of the evidence kind `locator` takes, when the proof spans places — e.g. the function and the call that wires it, or the code and its test. Each is checked like `locator`, and the independent check reads them together with it. `locator` is still required.","maxItems":4,"type":"array","items":{"type":"string","maxLength":500}},"reason":{"type":"string","maxLength":500}},"required":["n","status"]}}},"required":["documentId","status"]}},"claims":{"description":"What exists today that the design relies on — every statement about how existing code, configuration or docs behave, one claim each. The narrative cites them as `claim:<id>`; it never states current behaviour on its own.","maxItems":120,"type":"array","items":{"oneOf":[{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"exists"},"expected":{"type":"boolean","description":"true: the symbol, event or span is declared or emitted at the subject; false: it is not."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"fields"},"expected":{"minItems":1,"maxItems":40,"type":"array","items":{"type":"string","minLength":1,"maxLength":100},"description":"The log call's or object's top-level keys, every one."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"order"},"expected":{"minItems":2,"maxItems":2,"type":"array","items":{"type":"string","minLength":1,"maxLength":200},"description":"The two steps (symbols or `path:line`), first one first."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"setting"},"expected":{"anyOf":[{"type":"string","maxLength":200},{"type":"number"},{"type":"boolean"},{"type":"null"}],"description":"The setting's default value; `subject.symbol` is its key."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"command"},"expected":{"type":"object","properties":{"script":{"type":"string","minLength":1,"maxLength":100},"flag":{"type":"string","minLength":1,"maxLength":100}},"required":["script"],"description":"The package.json script, and the flag its own argument parsing takes."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"shell_flag"},"expected":{"type":"object","properties":{"flag":{"type":"string","minLength":1,"maxLength":100},"value":{"type":"string","maxLength":200}},"required":["flag"],"description":"A flag and its value on a shell or compose invocation at the subject."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"area"},"expected":{"type":"string","minLength":1,"maxLength":100,"description":"The functional area the code map gives the subject's path."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"doc_fact"},"expected":{"type":"string","minLength":1,"maxLength":500,"description":"The text the document says, quoted."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"can_throw"},"expected":{"type":"boolean","description":"true: an error can escape `subject.symbol` (a function or method) to its caller — a throw, or a call it makes that can throw or reject and that it does not catch; false: none can."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"reachable"},"expected":{"type":"object","properties":{"reachable":{"type":"boolean"},"from":{"description":"The entry point it is (or is not) reached from: a symbol or `path:line`.","type":"string","minLength":1,"maxLength":200}},"required":["reachable"],"description":"Whether `subject.symbol` runs when `from` runs (called by it, directly or through other calls); without `from`, whether anything outside its own declaration and tests runs it."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"failure"},"expected":{"type":"object","properties":{"outcome":{"type":"string","enum":["propagates","caught_logged","caught_silent","retried"]},"within":{"description":"The function that makes the call, when the subject file makes it in several.","type":"string","minLength":1,"maxLength":200}},"required":["outcome"],"description":"What happens to the error when the call `subject.symbol` fails there: propagates (it leaves the calling function), caught_logged (caught and logged or recorded, not rethrown), caught_silent (caught and dropped with no log or record), retried."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"retention"},"expected":{"type":"object","properties":{"retained":{"type":"boolean"},"after":{"type":"string","minLength":1,"maxLength":200,"description":"The event: \"the session closes\", \"the run ends\", \"the step is cancelled\"."}},"required":["retained","after"],"description":"Whether what `subject.symbol` (a map, set, cache, table, file) holds is still kept after `after` — false when that path removes or clears it."}},"required":["id","statement","subject","kind","expected"]}]}},"replies":{"description":"Leave it out. Review threads are retired: what failed is your failed list, and you fix it in the work. A past delivery keeps its replies.","maxItems":100,"type":"array","items":{"type":"object","properties":{"threadId":{"type":"string","pattern":"^T\\d{1,4}$","description":"A retired review thread id (`T1`, `T2`, …). Leave every thread field out."},"kind":{"type":"string","enum":["fixed","disagree","clarified"],"description":"How a past delivery answered a retired review thread."},"anchor":{"description":"Where a past fixed reply put the fix.","type":"string","minLength":1,"maxLength":300},"reason":{"description":"A past disagree reply's reason.","type":"string","minLength":1,"maxLength":500},"text":{"description":"A past clarified reply's text.","type":"string","minLength":1,"maxLength":600}},"required":["threadId","kind"]}},"weakestPoints":{"description":"Up to five places you are least sure of, one line each — where a reviewer should look first. Name the obligations they touch.","maxItems":5,"type":"array","items":{"type":"object","properties":{"text":{"type":"string","minLength":1,"maxLength":200,"description":"One line, at most 200 characters."},"obligationIds":{"description":"The obligations this is about (`<documentId>#<n>`), when it is about any.","maxItems":10,"type":"array","items":{"type":"string","minLength":3,"maxLength":90}}},"required":["text"]}},"answers":{"description":"Answers to the reviewer questions you were asked, by question id.","maxItems":10,"type":"array","items":{"type":"object","properties":{"questionId":{"type":"string","minLength":1,"maxLength":40,"description":"The id of the reviewer question you answer."},"text":{"type":"string","minLength":1,"maxLength":1000}},"required":["questionId","text"]}},"readyCheck":{"description":"Only when Rogo asked \"Are you ready to be reviewed on this?\" after an accepted submit: one entry per item it named — confirmed or changed, with the proof. Leave it out otherwise.","maxItems":1000,"type":"array","items":{"type":"object","properties":{"ref":{"type":"string","minLength":1,"maxLength":200,"description":"The item exactly as the ready-for-review question named it: an obligation id (`<documentId>#<n>`), a finding id (`c1`), a claim (`claim:<id>`), a symbol you introduce, an edited part, or `weakest-<n>`."},"outcome":{"type":"string","enum":["confirmed","changed"],"description":"confirmed: the evidence holds as submitted. changed: it did not, and you fixed the work or the claim in this resubmission."},"proof":{"type":"string","minLength":1,"maxLength":600,"description":"The quoted line (`path:line — text`) or the test name that shows it, or what you changed."}},"required":["ref","outcome","proof"]}},"depth":{"type":"string","const":"full"},"analyses":{"type":"object","properties":{"strideRows":{"description":"Only when the triage demands a threat model: each row resolves to a risk or a D-id.","type":"array","items":{"type":"object","properties":{"element":{"type":"string","minLength":1,"maxLength":120},"threat":{"type":"string","enum":["spoofing","tampering","repudiation","info_disclosure","dos","elevation"]},"scenario":{"type":"string","minLength":1,"maxLength":400},"resolution":{"oneOf":[{"type":"object","properties":{"kind":{"type":"string","const":"mitigation"},"text":{"type":"string","minLength":1,"maxLength":400}},"required":["kind","text"]},{"type":"object","properties":{"kind":{"type":"string","const":"accepted_risk"},"riskId":{"type":"string","minLength":1}},"required":["kind","riskId"]},{"type":"object","properties":{"kind":{"type":"string","const":"derived_requirement"},"requirementId":{"type":"string","pattern":"^D\\d+$"}},"required":["kind","requirementId"]}]}},"required":["element","threat","scenario","resolution"]}},"failureMatrix":{"description":"Only when the triage demands failure modes: one row per dependency whose failure behaviour the change affects.","type":"array","items":{"type":"object","properties":{"dependency":{"type":"string","minLength":1,"maxLength":120,"description":"A dependency whose failure behaviour this change affects — one row each."},"behavior":{"type":"string","minLength":1,"maxLength":400,"description":"What the change does when that dependency fails, in a sentence or two."},"mode":{"description":"Optional: the one failure mode the row is about, when only one matters.","type":"string","enum":["timeout","error","partial_failure"]},"resolution":{"description":"Optional: a case that must hold resolves to the derived requirement (D-id) its spec proves; an accepted one to a risk of the high-level design's register, by id.","oneOf":[{"type":"object","properties":{"kind":{"type":"string","const":"mitigation"},"text":{"type":"string","minLength":1,"maxLength":400}},"required":["kind","text"]},{"type":"object","properties":{"kind":{"type":"string","const":"accepted_risk"},"riskId":{"type":"string","minLength":1}},"required":["kind","riskId"]},{"type":"object","properties":{"kind":{"type":"string","const":"derived_requirement"},"requirementId":{"type":"string","pattern":"^D\\d+$"}},"required":["kind","requirementId"]}]}},"required":["dependency","behavior"]}},"capacityMath":{"description":"Only when the triage demands capacity: arithmetic with cited inputs.","type":"array","items":{"type":"object","properties":{"quantity":{"type":"string","minLength":1,"maxLength":120},"formula":{"type":"string","minLength":1,"maxLength":300},"inputs":{"minItems":1,"type":"array","items":{"type":"object","properties":{"name":{"type":"string","maxLength":80},"value":{"type":"string","maxLength":80},"source":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300},"line":{"type":"integer","exclusiveMinimum":0,"maximum":9007199254740991},"justification":{"type":"string","minLength":1,"maxLength":300},"symbol":{"description":"The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.","type":"string","minLength":3,"maxLength":200,"pattern":"^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"},"proposed":{"description":"true when this design introduces `symbol`: the gate does not look for it.","type":"boolean"}},"required":["path","justification"]}},"required":["name","value","source"]}},"result":{"type":"string","minLength":1,"maxLength":120},"headroom":{"type":"string","maxLength":200}},"required":["quantity","formula","inputs","result"]}}}}},"required":["summary","narrative","files","functionalAreas","depth","analyses"]},{"type":"object","properties":{"summary":{"minItems":1,"maxItems":7,"type":"array","items":{"type":"string","minLength":1,"maxLength":600},"description":"The detail in facts, one per entry — what the files and artifacts below add up to. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."},"narrative":{"type":"string","minLength":1,"maxLength":60000},"diagrams":{"default":[],"type":"array","items":{"type":"object","properties":{"title":{"type":"string","maxLength":120},"mermaid":{"type":"string","minLength":1,"maxLength":4000}},"required":["title","mermaid"]}},"files":{"minItems":1,"maxItems":400,"type":"array","items":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"Repo-root-relative path of the file."},"status":{"type":"string","enum":["existing","new","removed"]},"components":{"minItems":1,"maxItems":30,"type":"array","items":{"type":"string","pattern":"^P\\d+$","description":"This component's key — P1, P2, … in the order the components are listed, each used once. The high-level design's views name the component by it."},"description":"The high-level components this serves, by their keys in the approved high-level design (P1, P2, …). Never a component of your own."},"areas":{"minItems":1,"type":"array","items":{"type":"string","minLength":1,"maxLength":64}},"change":{"minItems":1,"maxItems":7,"type":"array","items":{"type":"string","minLength":1,"maxLength":600},"description":"What changes here and why, one fact per entry — the concrete change, not the reason the component exists. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."},"satisfies":{"default":[],"type":"array","items":{"type":"string","pattern":"^[RD]\\d+$"}},"citations":{"default":[],"description":"For an existing or removed file: what in it the change touches, with `symbol` where it names one. A new file cites nothing.","maxItems":20,"type":"array","items":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300},"line":{"type":"integer","exclusiveMinimum":0,"maximum":9007199254740991},"justification":{"type":"string","minLength":1,"maxLength":300},"symbol":{"description":"The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.","type":"string","minLength":3,"maxLength":200,"pattern":"^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"},"proposed":{"description":"true when this design introduces `symbol`: the gate does not look for it.","type":"boolean"}},"required":["path","justification"]}}},"required":["path","status","components","change"]},"description":"Every file the change touches, once each: existing, new or removed, the high-level components it serves and the functional areas it lands in. No phases, no order."},"otherArtifacts":{"default":[],"description":"What is not a path — each named once by kind and name.","maxItems":100,"type":"array","items":{"type":"object","properties":{"kind":{"type":"string","enum":["migration","setting","env","seed","assignment","dependency","doc","other"]},"name":{"type":"string","minLength":1,"maxLength":200,"description":"The artifact as it is named: the setting key, the variable, the package."},"change":{"minItems":1,"maxItems":7,"type":"array","items":{"type":"string","minLength":1,"maxLength":600},"description":"What changes here and why, one fact per entry — the concrete change, not the reason the component exists. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."},"components":{"minItems":1,"maxItems":30,"type":"array","items":{"type":"string","pattern":"^P\\d+$","description":"This component's key — P1, P2, … in the order the components are listed, each used once. The high-level design's views name the component by it."},"description":"The high-level components this serves, by their keys in the approved high-level design (P1, P2, …). Never a component of your own."},"areas":{"minItems":1,"type":"array","items":{"type":"string","minLength":1,"maxLength":64}}},"required":["kind","name","change","components"]}},"functionalAreas":{"minItems":1,"maxItems":64,"type":"array","items":{"oneOf":[{"type":"object","properties":{"status":{"type":"string","const":"existing"},"functionalAreaId":{"type":"string","minLength":1,"maxLength":64,"description":"An id the repository's code map declares, at any depth, or 'unmapped' when no functional area fits."},"role":{"type":"string","enum":["primary","touched"],"description":"primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."},"reason":{"type":"string","minLength":1,"maxLength":600},"unusedReason":{"description":"Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.","type":"string","minLength":1,"maxLength":300}},"required":["status","functionalAreaId","role","reason"]},{"type":"object","properties":{"status":{"type":"string","const":"new"},"functionalAreaId":{"type":"string","minLength":1,"maxLength":64,"description":"The new functional area id: kebab-case, declared nowhere in the map yet."},"role":{"type":"string","enum":["primary","touched"],"description":"primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."},"reason":{"type":"string","minLength":1,"maxLength":600},"unusedReason":{"description":"Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.","type":"string","minLength":1,"maxLength":300},"name":{"type":"string","minLength":1,"maxLength":120},"purpose":{"type":"string","minLength":1,"maxLength":500},"parent":{"description":"The functional parent, by id — a declared one or another new entry. Left out: top-level.","type":"string","minLength":1,"maxLength":64},"crossCutting":{"default":false,"type":"boolean"},"dir":{"description":"The folder that is its code, repo-root-relative; its `_rogo/policy.yaml` goes there.","type":"string","minLength":1,"maxLength":300},"coversSubfolders":{"type":"boolean"},"sensitivity":{"type":"string","enum":["normal","human-required","critical"]},"rigor":{"type":"string","enum":["minimal","full"]},"maturity":{"type":"string","enum":["greenfield","mature","legacy","deprecated"]},"contractSurface":{"type":"boolean"},"risk":{"type":"string","enum":["low","medium","high"]},"proposed":{"type":"boolean","const":true},"folders":{"maxItems":16,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"files":{"maxItems":200,"type":"array","items":{"type":"string","minLength":1,"maxLength":500}}},"required":["status","functionalAreaId","role","reason","name","purpose"]},{"type":"object","properties":{"status":{"type":"string","const":"amend"},"functionalAreaId":{"type":"string","minLength":1,"maxLength":64,"description":"The declared functional area amended."},"role":{"type":"string","enum":["primary","touched"],"description":"primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."},"reason":{"type":"string","minLength":1,"maxLength":600},"unusedReason":{"description":"Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.","type":"string","minLength":1,"maxLength":300},"dir":{"description":"The folder the folder fields are set on, which also comes to point at it. Left out: its one folder.","type":"string","minLength":1,"maxLength":300},"changes":{"default":{},"type":"object","properties":{"name":{"type":"string","minLength":1,"maxLength":120},"purpose":{"type":"string","minLength":1,"maxLength":500},"parent":{"type":"string","minLength":1,"maxLength":64},"crossCutting":{"type":"boolean"},"coversSubfolders":{"type":"boolean"},"sensitivity":{"type":"string","enum":["normal","human-required","critical"]},"rigor":{"type":"string","enum":["minimal","full"]},"maturity":{"type":"string","enum":["greenfield","mature","legacy","deprecated"]},"contractSurface":{"type":"boolean"},"risk":{"type":"string","enum":["low","medium","high"]}}}},"required":["status","functionalAreaId","role","reason"]}]},"description":"The functional area list as the detail leaves it: the high-level design's entries, each new one placed (`dir`, its folder) — every file and artifact lands in an entry here. An entry no file or artifact names carries an `unusedReason`. A new or amended functional area the high-level design did not list is the high-level design's to add: raise an open question."},"droppedFunctionalAreas":{"default":[],"description":"Entries of the incoming list the detail drops, each with why.","type":"array","items":{"type":"object","properties":{"functionalAreaId":{"type":"string","minLength":1,"maxLength":64},"reason":{"type":"string","minLength":1,"maxLength":600}},"required":["functionalAreaId","reason"]}},"interfaceChanges":{"default":[],"type":"array","items":{"type":"object","properties":{"name":{"type":"string","maxLength":120},"change":{"type":"string","maxLength":400},"citations":{"minItems":1,"type":"array","items":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300},"line":{"type":"integer","exclusiveMinimum":0,"maximum":9007199254740991},"justification":{"type":"string","minLength":1,"maxLength":300},"symbol":{"description":"The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.","type":"string","minLength":3,"maxLength":200,"pattern":"^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"},"proposed":{"description":"true when this design introduces `symbol`: the gate does not look for it.","type":"boolean"}},"required":["path","justification"]}},"databaseTarget":{"description":"The exact model or schema-qualified table this change edits, including a proposed new entity. Name the Prisma schema file and model, or the SQL schema and table; never guess from prose. Used for the factual overlap collision floor.","oneOf":[{"type":"object","properties":{"kind":{"type":"string","const":"prisma_model"},"path":{"type":"string","minLength":1,"maxLength":300},"model":{"type":"string","pattern":"^[A-Za-z_]\\w*$"}},"required":["kind","path","model"]},{"type":"object","properties":{"kind":{"type":"string","const":"sql_table"},"schema":{"type":"string","minLength":1,"maxLength":120},"table":{"type":"string","minLength":1,"maxLength":120}},"required":["kind","schema","table"]}]},"realises":{"description":"The high-level design's interface this makes concrete, by its id (I1, I2, …). An interface the high-level design does not name is an open question, never a new id.","type":"string","pattern":"^I\\d+$"}},"required":["name","change","citations"]}},"dataModelChanges":{"default":[],"type":"array","items":{"type":"object","properties":{"name":{"type":"string","maxLength":120},"change":{"type":"string","maxLength":400},"citations":{"minItems":1,"type":"array","items":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300},"line":{"type":"integer","exclusiveMinimum":0,"maximum":9007199254740991},"justification":{"type":"string","minLength":1,"maxLength":300},"symbol":{"description":"The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.","type":"string","minLength":3,"maxLength":200,"pattern":"^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"},"proposed":{"description":"true when this design introduces `symbol`: the gate does not look for it.","type":"boolean"}},"required":["path","justification"]}},"databaseTarget":{"description":"The exact model or schema-qualified table this change edits, including a proposed new entity. Name the Prisma schema file and model, or the SQL schema and table; never guess from prose. Used for the factual overlap collision floor.","oneOf":[{"type":"object","properties":{"kind":{"type":"string","const":"prisma_model"},"path":{"type":"string","minLength":1,"maxLength":300},"model":{"type":"string","pattern":"^[A-Za-z_]\\w*$"}},"required":["kind","path","model"]},{"type":"object","properties":{"kind":{"type":"string","const":"sql_table"},"schema":{"type":"string","minLength":1,"maxLength":120},"table":{"type":"string","minLength":1,"maxLength":120}},"required":["kind","schema","table"]}]},"realises":{"description":"The high-level design's interface this makes concrete, by its id (I1, I2, …). An interface the high-level design does not name is an open question, never a new id.","type":"string","pattern":"^I\\d+$"}},"required":["name","change","citations"]}},"verification":{"default":[],"description":"One entry per requirement id the high-level components satisfy (R-ids and D-ids) — how it will be shown satisfied and by which spec. One you cannot classify is an open question naming it instead.","type":"array","items":{"type":"object","properties":{"requirementId":{"type":"string","pattern":"^[RD]\\d+$"},"method":{"type":"string","enum":["test","analysis","inspection","demonstration"]},"shape":{"type":"string","enum":["example","invariant","protocol","lifecycle"]},"strategy":{"type":"string","minLength":1,"maxLength":400},"specs":{"default":[],"description":"The spec files that will show it, repo-root-relative; listed in `files` too.","maxItems":20,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"cases":{"description":"The tests that show the requirement holds, each as the title its test will carry: one short sentence a case. The developer writes a test with exactly that title in one of `specs`. Owed where `method` is `test`.","maxItems":12,"type":"array","items":{"type":"string","minLength":1,"maxLength":200}}},"required":["requirementId","method","shape","strategy"]}},"openQuestions":{"default":[],"type":"array","items":{"type":"object","properties":{"question":{"type":"string","minLength":1,"maxLength":300},"owner":{"type":"string","enum":["requester","design","operator"]},"blocking":{"type":"boolean"},"requirementId":{"type":"string","pattern":"^[RD]\\d+$"}},"required":["question","owner","blocking"]}},"documentConformance":{"default":[],"type":"array","items":{"type":"object","properties":{"documentId":{"type":"string","minLength":1,"maxLength":80},"status":{"type":"string","enum":["holds","not_applicable","waived"]},"locator":{"description":"Exactly ONE locator, per the document's evidence kind: a single repo-root-relative path, `path:line` or `path#Heading` for one section of a document (`cite_file`), one `path — test name`: the test file and the exact title of its `it` / `test` (`name_test`), or one `path:line — quoted text` (`quote_line`). Never two paths, never a path plus a remark.","type":"string","maxLength":500},"reason":{"type":"string","maxLength":500},"decisionId":{"type":"string","maxLength":200},"items":{"description":"One answer per `must` and `explain` obligation of this document, by its number n (the `#n` of its id). Owed when status is holds; waived and not_applicable cover them.","type":"array","items":{"type":"object","properties":{"n":{"type":"integer","minimum":1,"maximum":9007199254740991},"status":{"type":"string","enum":["holds","not_applicable","not_followed"],"description":"holds: the obligation is met — give the locator the document's evidence kind asks for. not_applicable: it does not apply to this change — say why in reason. not_followed: a `judgement`, `explain` or `non-blocking` obligation deliberately not followed — say why in reason; never allowed on a `must` obligation (waive the document instead)."},"locator":{"type":"string","maxLength":500},"locators":{"description":"Optional: up to 4 further locators for this same answer, each of the evidence kind `locator` takes, when the proof spans places — e.g. the function and the call that wires it, or the code and its test. Each is checked like `locator`, and the independent check reads them together with it. `locator` is still required.","maxItems":4,"type":"array","items":{"type":"string","maxLength":500}},"reason":{"type":"string","maxLength":500}},"required":["n","status"]}}},"required":["documentId","status"]}},"claims":{"description":"What exists today that the design relies on — every statement about how existing code, configuration or docs behave, one claim each. The narrative cites them as `claim:<id>`; it never states current behaviour on its own.","maxItems":120,"type":"array","items":{"oneOf":[{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"exists"},"expected":{"type":"boolean","description":"true: the symbol, event or span is declared or emitted at the subject; false: it is not."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"fields"},"expected":{"minItems":1,"maxItems":40,"type":"array","items":{"type":"string","minLength":1,"maxLength":100},"description":"The log call's or object's top-level keys, every one."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"order"},"expected":{"minItems":2,"maxItems":2,"type":"array","items":{"type":"string","minLength":1,"maxLength":200},"description":"The two steps (symbols or `path:line`), first one first."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"setting"},"expected":{"anyOf":[{"type":"string","maxLength":200},{"type":"number"},{"type":"boolean"},{"type":"null"}],"description":"The setting's default value; `subject.symbol` is its key."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"command"},"expected":{"type":"object","properties":{"script":{"type":"string","minLength":1,"maxLength":100},"flag":{"type":"string","minLength":1,"maxLength":100}},"required":["script"],"description":"The package.json script, and the flag its own argument parsing takes."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"shell_flag"},"expected":{"type":"object","properties":{"flag":{"type":"string","minLength":1,"maxLength":100},"value":{"type":"string","maxLength":200}},"required":["flag"],"description":"A flag and its value on a shell or compose invocation at the subject."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"area"},"expected":{"type":"string","minLength":1,"maxLength":100,"description":"The functional area the code map gives the subject's path."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"doc_fact"},"expected":{"type":"string","minLength":1,"maxLength":500,"description":"The text the document says, quoted."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"can_throw"},"expected":{"type":"boolean","description":"true: an error can escape `subject.symbol` (a function or method) to its caller — a throw, or a call it makes that can throw or reject and that it does not catch; false: none can."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"reachable"},"expected":{"type":"object","properties":{"reachable":{"type":"boolean"},"from":{"description":"The entry point it is (or is not) reached from: a symbol or `path:line`.","type":"string","minLength":1,"maxLength":200}},"required":["reachable"],"description":"Whether `subject.symbol` runs when `from` runs (called by it, directly or through other calls); without `from`, whether anything outside its own declaration and tests runs it."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"failure"},"expected":{"type":"object","properties":{"outcome":{"type":"string","enum":["propagates","caught_logged","caught_silent","retried"]},"within":{"description":"The function that makes the call, when the subject file makes it in several.","type":"string","minLength":1,"maxLength":200}},"required":["outcome"],"description":"What happens to the error when the call `subject.symbol` fails there: propagates (it leaves the calling function), caught_logged (caught and logged or recorded, not rethrown), caught_silent (caught and dropped with no log or record), retried."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"retention"},"expected":{"type":"object","properties":{"retained":{"type":"boolean"},"after":{"type":"string","minLength":1,"maxLength":200,"description":"The event: \"the session closes\", \"the run ends\", \"the step is cancelled\"."}},"required":["retained","after"],"description":"Whether what `subject.symbol` (a map, set, cache, table, file) holds is still kept after `after` — false when that path removes or clears it."}},"required":["id","statement","subject","kind","expected"]}]}},"replies":{"description":"Leave it out. Review threads are retired: what failed is your failed list, and you fix it in the work. A past delivery keeps its replies.","maxItems":100,"type":"array","items":{"type":"object","properties":{"threadId":{"type":"string","pattern":"^T\\d{1,4}$","description":"A retired review thread id (`T1`, `T2`, …). Leave every thread field out."},"kind":{"type":"string","enum":["fixed","disagree","clarified"],"description":"How a past delivery answered a retired review thread."},"anchor":{"description":"Where a past fixed reply put the fix.","type":"string","minLength":1,"maxLength":300},"reason":{"description":"A past disagree reply's reason.","type":"string","minLength":1,"maxLength":500},"text":{"description":"A past clarified reply's text.","type":"string","minLength":1,"maxLength":600}},"required":["threadId","kind"]}},"weakestPoints":{"description":"Up to five places you are least sure of, one line each — where a reviewer should look first. Name the obligations they touch.","maxItems":5,"type":"array","items":{"type":"object","properties":{"text":{"type":"string","minLength":1,"maxLength":200,"description":"One line, at most 200 characters."},"obligationIds":{"description":"The obligations this is about (`<documentId>#<n>`), when it is about any.","maxItems":10,"type":"array","items":{"type":"string","minLength":3,"maxLength":90}}},"required":["text"]}},"answers":{"description":"Answers to the reviewer questions you were asked, by question id.","maxItems":10,"type":"array","items":{"type":"object","properties":{"questionId":{"type":"string","minLength":1,"maxLength":40,"description":"The id of the reviewer question you answer."},"text":{"type":"string","minLength":1,"maxLength":1000}},"required":["questionId","text"]}},"readyCheck":{"description":"Only when Rogo asked \"Are you ready to be reviewed on this?\" after an accepted submit: one entry per item it named — confirmed or changed, with the proof. Leave it out otherwise.","maxItems":1000,"type":"array","items":{"type":"object","properties":{"ref":{"type":"string","minLength":1,"maxLength":200,"description":"The item exactly as the ready-for-review question named it: an obligation id (`<documentId>#<n>`), a finding id (`c1`), a claim (`claim:<id>`), a symbol you introduce, an edited part, or `weakest-<n>`."},"outcome":{"type":"string","enum":["confirmed","changed"],"description":"confirmed: the evidence holds as submitted. changed: it did not, and you fixed the work or the claim in this resubmission."},"proof":{"type":"string","minLength":1,"maxLength":600,"description":"The quoted line (`path:line — text`) or the test name that shows it, or what you changed."}},"required":["ref","outcome","proof"]}},"depth":{"type":"string","const":"minimal"},"analyses":{"type":"object","properties":{"strideRows":{"description":"Only when the triage demands a threat model: each row resolves to a risk or a D-id.","type":"array","items":{"type":"object","properties":{"element":{"type":"string","minLength":1,"maxLength":120},"threat":{"type":"string","enum":["spoofing","tampering","repudiation","info_disclosure","dos","elevation"]},"scenario":{"type":"string","minLength":1,"maxLength":400},"resolution":{"oneOf":[{"type":"object","properties":{"kind":{"type":"string","const":"mitigation"},"text":{"type":"string","minLength":1,"maxLength":400}},"required":["kind","text"]},{"type":"object","properties":{"kind":{"type":"string","const":"accepted_risk"},"riskId":{"type":"string","minLength":1}},"required":["kind","riskId"]},{"type":"object","properties":{"kind":{"type":"string","const":"derived_requirement"},"requirementId":{"type":"string","pattern":"^D\\d+$"}},"required":["kind","requirementId"]}]}},"required":["element","threat","scenario","resolution"]}},"failureMatrix":{"description":"Only when the triage demands failure modes: one row per dependency whose failure behaviour the change affects.","type":"array","items":{"type":"object","properties":{"dependency":{"type":"string","minLength":1,"maxLength":120,"description":"A dependency whose failure behaviour this change affects — one row each."},"behavior":{"type":"string","minLength":1,"maxLength":400,"description":"What the change does when that dependency fails, in a sentence or two."},"mode":{"description":"Optional: the one failure mode the row is about, when only one matters.","type":"string","enum":["timeout","error","partial_failure"]},"resolution":{"description":"Optional: a case that must hold resolves to the derived requirement (D-id) its spec proves; an accepted one to a risk of the high-level design's register, by id.","oneOf":[{"type":"object","properties":{"kind":{"type":"string","const":"mitigation"},"text":{"type":"string","minLength":1,"maxLength":400}},"required":["kind","text"]},{"type":"object","properties":{"kind":{"type":"string","const":"accepted_risk"},"riskId":{"type":"string","minLength":1}},"required":["kind","riskId"]},{"type":"object","properties":{"kind":{"type":"string","const":"derived_requirement"},"requirementId":{"type":"string","pattern":"^D\\d+$"}},"required":["kind","requirementId"]}]}},"required":["dependency","behavior"]}},"capacityMath":{"description":"Only when the triage demands capacity: arithmetic with cited inputs.","type":"array","items":{"type":"object","properties":{"quantity":{"type":"string","minLength":1,"maxLength":120},"formula":{"type":"string","minLength":1,"maxLength":300},"inputs":{"minItems":1,"type":"array","items":{"type":"object","properties":{"name":{"type":"string","maxLength":80},"value":{"type":"string","maxLength":80},"source":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300},"line":{"type":"integer","exclusiveMinimum":0,"maximum":9007199254740991},"justification":{"type":"string","minLength":1,"maxLength":300},"symbol":{"description":"The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.","type":"string","minLength":3,"maxLength":200,"pattern":"^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"},"proposed":{"description":"true when this design introduces `symbol`: the gate does not look for it.","type":"boolean"}},"required":["path","justification"]}},"required":["name","value","source"]}},"result":{"type":"string","minLength":1,"maxLength":120},"headroom":{"type":"string","maxLength":200}},"required":["quantity","formula","inputs","result"]}}}}},"required":["summary","narrative","files","functionalAreas","depth"]}]}
```

======== output schema, file mode (a person or user_session result.json) ========

## Output schema

The file's contents must satisfy this JSON schema (Rogo enforces it when it reads your commit and records the exact violation):

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "oneOf": [
    {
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
          "description": "The detail in facts, one per entry — what the files and artifacts below add up to. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."
        },
        "narrative": {
          "type": "string",
          "minLength": 1,
          "maxLength": 60000
        },
        "diagrams": {
          "default": [],
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "title": {
                "type": "string",
                "maxLength": 120
              },
              "mermaid": {
                "type": "string",
                "minLength": 1,
                "maxLength": 4000
              }
            },
            "required": [
              "title",
              "mermaid"
            ]
          }
        },
        "files": {
          "minItems": 1,
          "maxItems": 400,
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "path": {
                "type": "string",
                "minLength": 1,
                "maxLength": 300,
                "description": "Repo-root-relative path of the file."
              },
              "status": {
                "type": "string",
                "enum": [
                  "existing",
                  "new",
                  "removed"
                ]
              },
              "components": {
                "minItems": 1,
                "maxItems": 30,
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^P\\d+$",
                  "description": "This component's key — P1, P2, … in the order the components are listed, each used once. The high-level design's views name the component by it."
                },
                "description": "The high-level components this serves, by their keys in the approved high-level design (P1, P2, …). Never a component of your own."
              },
              "areas": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 64
                }
              },
              "change": {
                "minItems": 1,
                "maxItems": 7,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 600
                },
                "description": "What changes here and why, one fact per entry — the concrete change, not the reason the component exists. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."
              },
              "satisfies": {
                "default": [],
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^[RD]\\d+$"
                }
              },
              "citations": {
                "default": [],
                "description": "For an existing or removed file: what in it the change touches, with `symbol` where it names one. A new file cites nothing.",
                "maxItems": 20,
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "path": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "line": {
                      "type": "integer",
                      "exclusiveMinimum": 0,
                      "maximum": 9007199254740991
                    },
                    "justification": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "symbol": {
                      "description": "The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.",
                      "type": "string",
                      "minLength": 3,
                      "maxLength": 200,
                      "pattern": "^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"
                    },
                    "proposed": {
                      "description": "true when this design introduces `symbol`: the gate does not look for it.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "path",
                    "justification"
                  ]
                }
              }
            },
            "required": [
              "path",
              "status",
              "components",
              "change"
            ]
          },
          "description": "Every file the change touches, once each: existing, new or removed, the high-level components it serves and the functional areas it lands in. No phases, no order."
        },
        "otherArtifacts": {
          "default": [],
          "description": "What is not a path — each named once by kind and name.",
          "maxItems": 100,
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "migration",
                  "setting",
                  "env",
                  "seed",
                  "assignment",
                  "dependency",
                  "doc",
                  "other"
                ]
              },
              "name": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200,
                "description": "The artifact as it is named: the setting key, the variable, the package."
              },
              "change": {
                "minItems": 1,
                "maxItems": 7,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 600
                },
                "description": "What changes here and why, one fact per entry — the concrete change, not the reason the component exists. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."
              },
              "components": {
                "minItems": 1,
                "maxItems": 30,
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^P\\d+$",
                  "description": "This component's key — P1, P2, … in the order the components are listed, each used once. The high-level design's views name the component by it."
                },
                "description": "The high-level components this serves, by their keys in the approved high-level design (P1, P2, …). Never a component of your own."
              },
              "areas": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 64
                }
              }
            },
            "required": [
              "kind",
              "name",
              "change",
              "components"
            ]
          }
        },
        "functionalAreas": {
          "minItems": 1,
          "maxItems": 64,
          "type": "array",
          "items": {
            "oneOf": [
              {
                "type": "object",
                "properties": {
                  "status": {
                    "type": "string",
                    "const": "existing"
                  },
                  "functionalAreaId": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 64,
                    "description": "An id the repository's code map declares, at any depth, or 'unmapped' when no functional area fits."
                  },
                  "role": {
                    "type": "string",
                    "enum": [
                      "primary",
                      "touched"
                    ],
                    "description": "primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 600
                  },
                  "unusedReason": {
                    "description": "Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  }
                },
                "required": [
                  "status",
                  "functionalAreaId",
                  "role",
                  "reason"
                ]
              },
              {
                "type": "object",
                "properties": {
                  "status": {
                    "type": "string",
                    "const": "new"
                  },
                  "functionalAreaId": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 64,
                    "description": "The new functional area id: kebab-case, declared nowhere in the map yet."
                  },
                  "role": {
                    "type": "string",
                    "enum": [
                      "primary",
                      "touched"
                    ],
                    "description": "primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 600
                  },
                  "unusedReason": {
                    "description": "Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  },
                  "name": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120
                  },
                  "purpose": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 500
                  },
                  "parent": {
                    "description": "The functional parent, by id — a declared one or another new entry. Left out: top-level.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 64
                  },
                  "crossCutting": {
                    "default": false,
                    "type": "boolean"
                  },
                  "dir": {
                    "description": "The folder that is its code, repo-root-relative; its `_rogo/policy.yaml` goes there.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  },
                  "coversSubfolders": {
                    "type": "boolean"
                  },
                  "sensitivity": {
                    "type": "string",
                    "enum": [
                      "normal",
                      "human-required",
                      "critical"
                    ]
                  },
                  "rigor": {
                    "type": "string",
                    "enum": [
                      "minimal",
                      "full"
                    ]
                  },
                  "maturity": {
                    "type": "string",
                    "enum": [
                      "greenfield",
                      "mature",
                      "legacy",
                      "deprecated"
                    ]
                  },
                  "contractSurface": {
                    "type": "boolean"
                  },
                  "risk": {
                    "type": "string",
                    "enum": [
                      "low",
                      "medium",
                      "high"
                    ]
                  },
                  "proposed": {
                    "type": "boolean",
                    "const": true
                  },
                  "folders": {
                    "maxItems": 16,
                    "type": "array",
                    "items": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    }
                  },
                  "files": {
                    "maxItems": 200,
                    "type": "array",
                    "items": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 500
                    }
                  }
                },
                "required": [
                  "status",
                  "functionalAreaId",
                  "role",
                  "reason",
                  "name",
                  "purpose"
                ]
              },
              {
                "type": "object",
                "properties": {
                  "status": {
                    "type": "string",
                    "const": "amend"
                  },
                  "functionalAreaId": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 64,
                    "description": "The declared functional area amended."
                  },
                  "role": {
                    "type": "string",
                    "enum": [
                      "primary",
                      "touched"
                    ],
                    "description": "primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 600
                  },
                  "unusedReason": {
                    "description": "Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  },
                  "dir": {
                    "description": "The folder the folder fields are set on, which also comes to point at it. Left out: its one folder.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  },
                  "changes": {
                    "default": {},
                    "type": "object",
                    "properties": {
                      "name": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 120
                      },
                      "purpose": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 500
                      },
                      "parent": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 64
                      },
                      "crossCutting": {
                        "type": "boolean"
                      },
                      "coversSubfolders": {
                        "type": "boolean"
                      },
                      "sensitivity": {
                        "type": "string",
                        "enum": [
                          "normal",
                          "human-required",
                          "critical"
                        ]
                      },
                      "rigor": {
                        "type": "string",
                        "enum": [
                          "minimal",
                          "full"
                        ]
                      },
                      "maturity": {
                        "type": "string",
                        "enum": [
                          "greenfield",
                          "mature",
                          "legacy",
                          "deprecated"
                        ]
                      },
                      "contractSurface": {
                        "type": "boolean"
                      },
                      "risk": {
                        "type": "string",
                        "enum": [
                          "low",
                          "medium",
                          "high"
                        ]
                      }
                    }
                  }
                },
                "required": [
                  "status",
                  "functionalAreaId",
                  "role",
                  "reason"
                ]
              }
            ]
          },
          "description": "The functional area list as the detail leaves it: the high-level design's entries, each new one placed (`dir`, its folder) — every file and artifact lands in an entry here. An entry no file or artifact names carries an `unusedReason`. A new or amended functional area the high-level design did not list is the high-level design's to add: raise an open question."
        },
        "droppedFunctionalAreas": {
          "default": [],
          "description": "Entries of the incoming list the detail drops, each with why.",
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "functionalAreaId": {
                "type": "string",
                "minLength": 1,
                "maxLength": 64
              },
              "reason": {
                "type": "string",
                "minLength": 1,
                "maxLength": 600
              }
            },
            "required": [
              "functionalAreaId",
              "reason"
            ]
          }
        },
        "interfaceChanges": {
          "default": [],
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "name": {
                "type": "string",
                "maxLength": 120
              },
              "change": {
                "type": "string",
                "maxLength": 400
              },
              "citations": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "path": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "line": {
                      "type": "integer",
                      "exclusiveMinimum": 0,
                      "maximum": 9007199254740991
                    },
                    "justification": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "symbol": {
                      "description": "The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.",
                      "type": "string",
                      "minLength": 3,
                      "maxLength": 200,
                      "pattern": "^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"
                    },
                    "proposed": {
                      "description": "true when this design introduces `symbol`: the gate does not look for it.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "path",
                    "justification"
                  ]
                }
              },
              "databaseTarget": {
                "description": "The exact model or schema-qualified table this change edits, including a proposed new entity. Name the Prisma schema file and model, or the SQL schema and table; never guess from prose. Used for the factual overlap collision floor.",
                "oneOf": [
                  {
                    "type": "object",
                    "properties": {
                      "kind": {
                        "type": "string",
                        "const": "prisma_model"
                      },
                      "path": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 300
                      },
                      "model": {
                        "type": "string",
                        "pattern": "^[A-Za-z_]\\w*$"
                      }
                    },
                    "required": [
                      "kind",
                      "path",
                      "model"
                    ]
                  },
                  {
                    "type": "object",
                    "properties": {
                      "kind": {
                        "type": "string",
                        "const": "sql_table"
                      },
                      "schema": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 120
                      },
                      "table": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 120
                      }
                    },
                    "required": [
                      "kind",
                      "schema",
                      "table"
                    ]
                  }
                ]
              },
              "realises": {
                "description": "The high-level design's interface this makes concrete, by its id (I1, I2, …). An interface the high-level design does not name is an open question, never a new id.",
                "type": "string",
                "pattern": "^I\\d+$"
              }
            },
            "required": [
              "name",
              "change",
              "citations"
            ]
          }
        },
        "dataModelChanges": {
          "default": [],
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "name": {
                "type": "string",
                "maxLength": 120
              },
              "change": {
                "type": "string",
                "maxLength": 400
              },
              "citations": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "path": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "line": {
                      "type": "integer",
                      "exclusiveMinimum": 0,
                      "maximum": 9007199254740991
                    },
                    "justification": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "symbol": {
                      "description": "The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.",
                      "type": "string",
                      "minLength": 3,
                      "maxLength": 200,
                      "pattern": "^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"
                    },
                    "proposed": {
                      "description": "true when this design introduces `symbol`: the gate does not look for it.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "path",
                    "justification"
                  ]
                }
              },
              "databaseTarget": {
                "description": "The exact model or schema-qualified table this change edits, including a proposed new entity. Name the Prisma schema file and model, or the SQL schema and table; never guess from prose. Used for the factual overlap collision floor.",
                "oneOf": [
                  {
                    "type": "object",
                    "properties": {
                      "kind": {
                        "type": "string",
                        "const": "prisma_model"
                      },
                      "path": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 300
                      },
                      "model": {
                        "type": "string",
                        "pattern": "^[A-Za-z_]\\w*$"
                      }
                    },
                    "required": [
                      "kind",
                      "path",
                      "model"
                    ]
                  },
                  {
                    "type": "object",
                    "properties": {
                      "kind": {
                        "type": "string",
                        "const": "sql_table"
                      },
                      "schema": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 120
                      },
                      "table": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 120
                      }
                    },
                    "required": [
                      "kind",
                      "schema",
                      "table"
                    ]
                  }
                ]
              },
              "realises": {
                "description": "The high-level design's interface this makes concrete, by its id (I1, I2, …). An interface the high-level design does not name is an open question, never a new id.",
                "type": "string",
                "pattern": "^I\\d+$"
              }
            },
            "required": [
              "name",
              "change",
              "citations"
            ]
          }
        },
        "verification": {
          "default": [],
          "description": "One entry per requirement id the high-level components satisfy (R-ids and D-ids) — how it will be shown satisfied and by which spec. One you cannot classify is an open question naming it instead.",
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "requirementId": {
                "type": "string",
                "pattern": "^[RD]\\d+$"
              },
              "method": {
                "type": "string",
                "enum": [
                  "test",
                  "analysis",
                  "inspection",
                  "demonstration"
                ]
              },
              "shape": {
                "type": "string",
                "enum": [
                  "example",
                  "invariant",
                  "protocol",
                  "lifecycle"
                ]
              },
              "strategy": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400
              },
              "specs": {
                "default": [],
                "description": "The spec files that will show it, repo-root-relative; listed in `files` too.",
                "maxItems": 20,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "cases": {
                "description": "The tests that show the requirement holds, each as the title its test will carry: one short sentence a case. The developer writes a test with exactly that title in one of `specs`. Owed where `method` is `test`.",
                "maxItems": 12,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 200
                }
              }
            },
            "required": [
              "requirementId",
              "method",
              "shape",
              "strategy"
            ]
          }
        },
        "openQuestions": {
          "default": [],
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "question": {
                "type": "string",
                "minLength": 1,
                "maxLength": 300
              },
              "owner": {
                "type": "string",
                "enum": [
                  "requester",
                  "design",
                  "operator"
                ]
              },
              "blocking": {
                "type": "boolean"
              },
              "requirementId": {
                "type": "string",
                "pattern": "^[RD]\\d+$"
              }
            },
            "required": [
              "question",
              "owner",
              "blocking"
            ]
          }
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
          "description": "What exists today that the design relies on — every statement about how existing code, configuration or docs behave, one claim each. The narrative cites them as `claim:<id>`; it never states current behaviour on its own.",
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
        "depth": {
          "type": "string",
          "const": "full"
        },
        "analyses": {
          "type": "object",
          "properties": {
            "strideRows": {
              "description": "Only when the triage demands a threat model: each row resolves to a risk or a D-id.",
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "element": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120
                  },
                  "threat": {
                    "type": "string",
                    "enum": [
                      "spoofing",
                      "tampering",
                      "repudiation",
                      "info_disclosure",
                      "dos",
                      "elevation"
                    ]
                  },
                  "scenario": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 400
                  },
                  "resolution": {
                    "oneOf": [
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "mitigation"
                          },
                          "text": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 400
                          }
                        },
                        "required": [
                          "kind",
                          "text"
                        ]
                      },
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "accepted_risk"
                          },
                          "riskId": {
                            "type": "string",
                            "minLength": 1
                          }
                        },
                        "required": [
                          "kind",
                          "riskId"
                        ]
                      },
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "derived_requirement"
                          },
                          "requirementId": {
                            "type": "string",
                            "pattern": "^D\\d+$"
                          }
                        },
                        "required": [
                          "kind",
                          "requirementId"
                        ]
                      }
                    ]
                  }
                },
                "required": [
                  "element",
                  "threat",
                  "scenario",
                  "resolution"
                ]
              }
            },
            "failureMatrix": {
              "description": "Only when the triage demands failure modes: one row per dependency whose failure behaviour the change affects.",
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "dependency": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120,
                    "description": "A dependency whose failure behaviour this change affects — one row each."
                  },
                  "behavior": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 400,
                    "description": "What the change does when that dependency fails, in a sentence or two."
                  },
                  "mode": {
                    "description": "Optional: the one failure mode the row is about, when only one matters.",
                    "type": "string",
                    "enum": [
                      "timeout",
                      "error",
                      "partial_failure"
                    ]
                  },
                  "resolution": {
                    "description": "Optional: a case that must hold resolves to the derived requirement (D-id) its spec proves; an accepted one to a risk of the high-level design's register, by id.",
                    "oneOf": [
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "mitigation"
                          },
                          "text": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 400
                          }
                        },
                        "required": [
                          "kind",
                          "text"
                        ]
                      },
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "accepted_risk"
                          },
                          "riskId": {
                            "type": "string",
                            "minLength": 1
                          }
                        },
                        "required": [
                          "kind",
                          "riskId"
                        ]
                      },
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "derived_requirement"
                          },
                          "requirementId": {
                            "type": "string",
                            "pattern": "^D\\d+$"
                          }
                        },
                        "required": [
                          "kind",
                          "requirementId"
                        ]
                      }
                    ]
                  }
                },
                "required": [
                  "dependency",
                  "behavior"
                ]
              }
            },
            "capacityMath": {
              "description": "Only when the triage demands capacity: arithmetic with cited inputs.",
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "quantity": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120
                  },
                  "formula": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  },
                  "inputs": {
                    "minItems": 1,
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "name": {
                          "type": "string",
                          "maxLength": 80
                        },
                        "value": {
                          "type": "string",
                          "maxLength": 80
                        },
                        "source": {
                          "type": "object",
                          "properties": {
                            "path": {
                              "type": "string",
                              "minLength": 1,
                              "maxLength": 300
                            },
                            "line": {
                              "type": "integer",
                              "exclusiveMinimum": 0,
                              "maximum": 9007199254740991
                            },
                            "justification": {
                              "type": "string",
                              "minLength": 1,
                              "maxLength": 300
                            },
                            "symbol": {
                              "description": "The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.",
                              "type": "string",
                              "minLength": 3,
                              "maxLength": 200,
                              "pattern": "^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"
                            },
                            "proposed": {
                              "description": "true when this design introduces `symbol`: the gate does not look for it.",
                              "type": "boolean"
                            }
                          },
                          "required": [
                            "path",
                            "justification"
                          ]
                        }
                      },
                      "required": [
                        "name",
                        "value",
                        "source"
                      ]
                    }
                  },
                  "result": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120
                  },
                  "headroom": {
                    "type": "string",
                    "maxLength": 200
                  }
                },
                "required": [
                  "quantity",
                  "formula",
                  "inputs",
                  "result"
                ]
              }
            }
          }
        }
      },
      "required": [
        "summary",
        "narrative",
        "files",
        "functionalAreas",
        "depth",
        "analyses"
      ]
    },
    {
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
          "description": "The detail in facts, one per entry — what the files and artifacts below add up to. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."
        },
        "narrative": {
          "type": "string",
          "minLength": 1,
          "maxLength": 60000
        },
        "diagrams": {
          "default": [],
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "title": {
                "type": "string",
                "maxLength": 120
              },
              "mermaid": {
                "type": "string",
                "minLength": 1,
                "maxLength": 4000
              }
            },
            "required": [
              "title",
              "mermaid"
            ]
          }
        },
        "files": {
          "minItems": 1,
          "maxItems": 400,
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "path": {
                "type": "string",
                "minLength": 1,
                "maxLength": 300,
                "description": "Repo-root-relative path of the file."
              },
              "status": {
                "type": "string",
                "enum": [
                  "existing",
                  "new",
                  "removed"
                ]
              },
              "components": {
                "minItems": 1,
                "maxItems": 30,
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^P\\d+$",
                  "description": "This component's key — P1, P2, … in the order the components are listed, each used once. The high-level design's views name the component by it."
                },
                "description": "The high-level components this serves, by their keys in the approved high-level design (P1, P2, …). Never a component of your own."
              },
              "areas": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 64
                }
              },
              "change": {
                "minItems": 1,
                "maxItems": 7,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 600
                },
                "description": "What changes here and why, one fact per entry — the concrete change, not the reason the component exists. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."
              },
              "satisfies": {
                "default": [],
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^[RD]\\d+$"
                }
              },
              "citations": {
                "default": [],
                "description": "For an existing or removed file: what in it the change touches, with `symbol` where it names one. A new file cites nothing.",
                "maxItems": 20,
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "path": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "line": {
                      "type": "integer",
                      "exclusiveMinimum": 0,
                      "maximum": 9007199254740991
                    },
                    "justification": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "symbol": {
                      "description": "The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.",
                      "type": "string",
                      "minLength": 3,
                      "maxLength": 200,
                      "pattern": "^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"
                    },
                    "proposed": {
                      "description": "true when this design introduces `symbol`: the gate does not look for it.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "path",
                    "justification"
                  ]
                }
              }
            },
            "required": [
              "path",
              "status",
              "components",
              "change"
            ]
          },
          "description": "Every file the change touches, once each: existing, new or removed, the high-level components it serves and the functional areas it lands in. No phases, no order."
        },
        "otherArtifacts": {
          "default": [],
          "description": "What is not a path — each named once by kind and name.",
          "maxItems": 100,
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "migration",
                  "setting",
                  "env",
                  "seed",
                  "assignment",
                  "dependency",
                  "doc",
                  "other"
                ]
              },
              "name": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200,
                "description": "The artifact as it is named: the setting key, the variable, the package."
              },
              "change": {
                "minItems": 1,
                "maxItems": 7,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 600
                },
                "description": "What changes here and why, one fact per entry — the concrete change, not the reason the component exists. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."
              },
              "components": {
                "minItems": 1,
                "maxItems": 30,
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^P\\d+$",
                  "description": "This component's key — P1, P2, … in the order the components are listed, each used once. The high-level design's views name the component by it."
                },
                "description": "The high-level components this serves, by their keys in the approved high-level design (P1, P2, …). Never a component of your own."
              },
              "areas": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 64
                }
              }
            },
            "required": [
              "kind",
              "name",
              "change",
              "components"
            ]
          }
        },
        "functionalAreas": {
          "minItems": 1,
          "maxItems": 64,
          "type": "array",
          "items": {
            "oneOf": [
              {
                "type": "object",
                "properties": {
                  "status": {
                    "type": "string",
                    "const": "existing"
                  },
                  "functionalAreaId": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 64,
                    "description": "An id the repository's code map declares, at any depth, or 'unmapped' when no functional area fits."
                  },
                  "role": {
                    "type": "string",
                    "enum": [
                      "primary",
                      "touched"
                    ],
                    "description": "primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 600
                  },
                  "unusedReason": {
                    "description": "Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  }
                },
                "required": [
                  "status",
                  "functionalAreaId",
                  "role",
                  "reason"
                ]
              },
              {
                "type": "object",
                "properties": {
                  "status": {
                    "type": "string",
                    "const": "new"
                  },
                  "functionalAreaId": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 64,
                    "description": "The new functional area id: kebab-case, declared nowhere in the map yet."
                  },
                  "role": {
                    "type": "string",
                    "enum": [
                      "primary",
                      "touched"
                    ],
                    "description": "primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 600
                  },
                  "unusedReason": {
                    "description": "Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  },
                  "name": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120
                  },
                  "purpose": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 500
                  },
                  "parent": {
                    "description": "The functional parent, by id — a declared one or another new entry. Left out: top-level.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 64
                  },
                  "crossCutting": {
                    "default": false,
                    "type": "boolean"
                  },
                  "dir": {
                    "description": "The folder that is its code, repo-root-relative; its `_rogo/policy.yaml` goes there.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  },
                  "coversSubfolders": {
                    "type": "boolean"
                  },
                  "sensitivity": {
                    "type": "string",
                    "enum": [
                      "normal",
                      "human-required",
                      "critical"
                    ]
                  },
                  "rigor": {
                    "type": "string",
                    "enum": [
                      "minimal",
                      "full"
                    ]
                  },
                  "maturity": {
                    "type": "string",
                    "enum": [
                      "greenfield",
                      "mature",
                      "legacy",
                      "deprecated"
                    ]
                  },
                  "contractSurface": {
                    "type": "boolean"
                  },
                  "risk": {
                    "type": "string",
                    "enum": [
                      "low",
                      "medium",
                      "high"
                    ]
                  },
                  "proposed": {
                    "type": "boolean",
                    "const": true
                  },
                  "folders": {
                    "maxItems": 16,
                    "type": "array",
                    "items": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    }
                  },
                  "files": {
                    "maxItems": 200,
                    "type": "array",
                    "items": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 500
                    }
                  }
                },
                "required": [
                  "status",
                  "functionalAreaId",
                  "role",
                  "reason",
                  "name",
                  "purpose"
                ]
              },
              {
                "type": "object",
                "properties": {
                  "status": {
                    "type": "string",
                    "const": "amend"
                  },
                  "functionalAreaId": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 64,
                    "description": "The declared functional area amended."
                  },
                  "role": {
                    "type": "string",
                    "enum": [
                      "primary",
                      "touched"
                    ],
                    "description": "primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 600
                  },
                  "unusedReason": {
                    "description": "Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  },
                  "dir": {
                    "description": "The folder the folder fields are set on, which also comes to point at it. Left out: its one folder.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  },
                  "changes": {
                    "default": {},
                    "type": "object",
                    "properties": {
                      "name": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 120
                      },
                      "purpose": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 500
                      },
                      "parent": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 64
                      },
                      "crossCutting": {
                        "type": "boolean"
                      },
                      "coversSubfolders": {
                        "type": "boolean"
                      },
                      "sensitivity": {
                        "type": "string",
                        "enum": [
                          "normal",
                          "human-required",
                          "critical"
                        ]
                      },
                      "rigor": {
                        "type": "string",
                        "enum": [
                          "minimal",
                          "full"
                        ]
                      },
                      "maturity": {
                        "type": "string",
                        "enum": [
                          "greenfield",
                          "mature",
                          "legacy",
                          "deprecated"
                        ]
                      },
                      "contractSurface": {
                        "type": "boolean"
                      },
                      "risk": {
                        "type": "string",
                        "enum": [
                          "low",
                          "medium",
                          "high"
                        ]
                      }
                    }
                  }
                },
                "required": [
                  "status",
                  "functionalAreaId",
                  "role",
                  "reason"
                ]
              }
            ]
          },
          "description": "The functional area list as the detail leaves it: the high-level design's entries, each new one placed (`dir`, its folder) — every file and artifact lands in an entry here. An entry no file or artifact names carries an `unusedReason`. A new or amended functional area the high-level design did not list is the high-level design's to add: raise an open question."
        },
        "droppedFunctionalAreas": {
          "default": [],
          "description": "Entries of the incoming list the detail drops, each with why.",
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "functionalAreaId": {
                "type": "string",
                "minLength": 1,
                "maxLength": 64
              },
              "reason": {
                "type": "string",
                "minLength": 1,
                "maxLength": 600
              }
            },
            "required": [
              "functionalAreaId",
              "reason"
            ]
          }
        },
        "interfaceChanges": {
          "default": [],
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "name": {
                "type": "string",
                "maxLength": 120
              },
              "change": {
                "type": "string",
                "maxLength": 400
              },
              "citations": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "path": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "line": {
                      "type": "integer",
                      "exclusiveMinimum": 0,
                      "maximum": 9007199254740991
                    },
                    "justification": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "symbol": {
                      "description": "The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.",
                      "type": "string",
                      "minLength": 3,
                      "maxLength": 200,
                      "pattern": "^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"
                    },
                    "proposed": {
                      "description": "true when this design introduces `symbol`: the gate does not look for it.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "path",
                    "justification"
                  ]
                }
              },
              "databaseTarget": {
                "description": "The exact model or schema-qualified table this change edits, including a proposed new entity. Name the Prisma schema file and model, or the SQL schema and table; never guess from prose. Used for the factual overlap collision floor.",
                "oneOf": [
                  {
                    "type": "object",
                    "properties": {
                      "kind": {
                        "type": "string",
                        "const": "prisma_model"
                      },
                      "path": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 300
                      },
                      "model": {
                        "type": "string",
                        "pattern": "^[A-Za-z_]\\w*$"
                      }
                    },
                    "required": [
                      "kind",
                      "path",
                      "model"
                    ]
                  },
                  {
                    "type": "object",
                    "properties": {
                      "kind": {
                        "type": "string",
                        "const": "sql_table"
                      },
                      "schema": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 120
                      },
                      "table": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 120
                      }
                    },
                    "required": [
                      "kind",
                      "schema",
                      "table"
                    ]
                  }
                ]
              },
              "realises": {
                "description": "The high-level design's interface this makes concrete, by its id (I1, I2, …). An interface the high-level design does not name is an open question, never a new id.",
                "type": "string",
                "pattern": "^I\\d+$"
              }
            },
            "required": [
              "name",
              "change",
              "citations"
            ]
          }
        },
        "dataModelChanges": {
          "default": [],
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "name": {
                "type": "string",
                "maxLength": 120
              },
              "change": {
                "type": "string",
                "maxLength": 400
              },
              "citations": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "path": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "line": {
                      "type": "integer",
                      "exclusiveMinimum": 0,
                      "maximum": 9007199254740991
                    },
                    "justification": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "symbol": {
                      "description": "The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.",
                      "type": "string",
                      "minLength": 3,
                      "maxLength": 200,
                      "pattern": "^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"
                    },
                    "proposed": {
                      "description": "true when this design introduces `symbol`: the gate does not look for it.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "path",
                    "justification"
                  ]
                }
              },
              "databaseTarget": {
                "description": "The exact model or schema-qualified table this change edits, including a proposed new entity. Name the Prisma schema file and model, or the SQL schema and table; never guess from prose. Used for the factual overlap collision floor.",
                "oneOf": [
                  {
                    "type": "object",
                    "properties": {
                      "kind": {
                        "type": "string",
                        "const": "prisma_model"
                      },
                      "path": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 300
                      },
                      "model": {
                        "type": "string",
                        "pattern": "^[A-Za-z_]\\w*$"
                      }
                    },
                    "required": [
                      "kind",
                      "path",
                      "model"
                    ]
                  },
                  {
                    "type": "object",
                    "properties": {
                      "kind": {
                        "type": "string",
                        "const": "sql_table"
                      },
                      "schema": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 120
                      },
                      "table": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 120
                      }
                    },
                    "required": [
                      "kind",
                      "schema",
                      "table"
                    ]
                  }
                ]
              },
              "realises": {
                "description": "The high-level design's interface this makes concrete, by its id (I1, I2, …). An interface the high-level design does not name is an open question, never a new id.",
                "type": "string",
                "pattern": "^I\\d+$"
              }
            },
            "required": [
              "name",
              "change",
              "citations"
            ]
          }
        },
        "verification": {
          "default": [],
          "description": "One entry per requirement id the high-level components satisfy (R-ids and D-ids) — how it will be shown satisfied and by which spec. One you cannot classify is an open question naming it instead.",
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "requirementId": {
                "type": "string",
                "pattern": "^[RD]\\d+$"
              },
              "method": {
                "type": "string",
                "enum": [
                  "test",
                  "analysis",
                  "inspection",
                  "demonstration"
                ]
              },
              "shape": {
                "type": "string",
                "enum": [
                  "example",
                  "invariant",
                  "protocol",
                  "lifecycle"
                ]
              },
              "strategy": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400
              },
              "specs": {
                "default": [],
                "description": "The spec files that will show it, repo-root-relative; listed in `files` too.",
                "maxItems": 20,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "cases": {
                "description": "The tests that show the requirement holds, each as the title its test will carry: one short sentence a case. The developer writes a test with exactly that title in one of `specs`. Owed where `method` is `test`.",
                "maxItems": 12,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 200
                }
              }
            },
            "required": [
              "requirementId",
              "method",
              "shape",
              "strategy"
            ]
          }
        },
        "openQuestions": {
          "default": [],
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "question": {
                "type": "string",
                "minLength": 1,
                "maxLength": 300
              },
              "owner": {
                "type": "string",
                "enum": [
                  "requester",
                  "design",
                  "operator"
                ]
              },
              "blocking": {
                "type": "boolean"
              },
              "requirementId": {
                "type": "string",
                "pattern": "^[RD]\\d+$"
              }
            },
            "required": [
              "question",
              "owner",
              "blocking"
            ]
          }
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
          "description": "What exists today that the design relies on — every statement about how existing code, configuration or docs behave, one claim each. The narrative cites them as `claim:<id>`; it never states current behaviour on its own.",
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
        "depth": {
          "type": "string",
          "const": "minimal"
        },
        "analyses": {
          "type": "object",
          "properties": {
            "strideRows": {
              "description": "Only when the triage demands a threat model: each row resolves to a risk or a D-id.",
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "element": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120
                  },
                  "threat": {
                    "type": "string",
                    "enum": [
                      "spoofing",
                      "tampering",
                      "repudiation",
                      "info_disclosure",
                      "dos",
                      "elevation"
                    ]
                  },
                  "scenario": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 400
                  },
                  "resolution": {
                    "oneOf": [
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "mitigation"
                          },
                          "text": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 400
                          }
                        },
                        "required": [
                          "kind",
                          "text"
                        ]
                      },
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "accepted_risk"
                          },
                          "riskId": {
                            "type": "string",
                            "minLength": 1
                          }
                        },
                        "required": [
                          "kind",
                          "riskId"
                        ]
                      },
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "derived_requirement"
                          },
                          "requirementId": {
                            "type": "string",
                            "pattern": "^D\\d+$"
                          }
                        },
                        "required": [
                          "kind",
                          "requirementId"
                        ]
                      }
                    ]
                  }
                },
                "required": [
                  "element",
                  "threat",
                  "scenario",
                  "resolution"
                ]
              }
            },
            "failureMatrix": {
              "description": "Only when the triage demands failure modes: one row per dependency whose failure behaviour the change affects.",
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "dependency": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120,
                    "description": "A dependency whose failure behaviour this change affects — one row each."
                  },
                  "behavior": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 400,
                    "description": "What the change does when that dependency fails, in a sentence or two."
                  },
                  "mode": {
                    "description": "Optional: the one failure mode the row is about, when only one matters.",
                    "type": "string",
                    "enum": [
                      "timeout",
                      "error",
                      "partial_failure"
                    ]
                  },
                  "resolution": {
                    "description": "Optional: a case that must hold resolves to the derived requirement (D-id) its spec proves; an accepted one to a risk of the high-level design's register, by id.",
                    "oneOf": [
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "mitigation"
                          },
                          "text": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 400
                          }
                        },
                        "required": [
                          "kind",
                          "text"
                        ]
                      },
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "accepted_risk"
                          },
                          "riskId": {
                            "type": "string",
                            "minLength": 1
                          }
                        },
                        "required": [
                          "kind",
                          "riskId"
                        ]
                      },
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "derived_requirement"
                          },
                          "requirementId": {
                            "type": "string",
                            "pattern": "^D\\d+$"
                          }
                        },
                        "required": [
                          "kind",
                          "requirementId"
                        ]
                      }
                    ]
                  }
                },
                "required": [
                  "dependency",
                  "behavior"
                ]
              }
            },
            "capacityMath": {
              "description": "Only when the triage demands capacity: arithmetic with cited inputs.",
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "quantity": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120
                  },
                  "formula": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  },
                  "inputs": {
                    "minItems": 1,
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "name": {
                          "type": "string",
                          "maxLength": 80
                        },
                        "value": {
                          "type": "string",
                          "maxLength": 80
                        },
                        "source": {
                          "type": "object",
                          "properties": {
                            "path": {
                              "type": "string",
                              "minLength": 1,
                              "maxLength": 300
                            },
                            "line": {
                              "type": "integer",
                              "exclusiveMinimum": 0,
                              "maximum": 9007199254740991
                            },
                            "justification": {
                              "type": "string",
                              "minLength": 1,
                              "maxLength": 300
                            },
                            "symbol": {
                              "description": "The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.",
                              "type": "string",
                              "minLength": 3,
                              "maxLength": 200,
                              "pattern": "^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"
                            },
                            "proposed": {
                              "description": "true when this design introduces `symbol`: the gate does not look for it.",
                              "type": "boolean"
                            }
                          },
                          "required": [
                            "path",
                            "justification"
                          ]
                        }
                      },
                      "required": [
                        "name",
                        "value",
                        "source"
                      ]
                    }
                  },
                  "result": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120
                  },
                  "headroom": {
                    "type": "string",
                    "maxLength": 200
                  }
                },
                "required": [
                  "quantity",
                  "formula",
                  "inputs",
                  "result"
                ]
              }
            }
          }
        }
      },
      "required": [
        "summary",
        "narrative",
        "files",
        "functionalAreas",
        "depth"
      ]
    }
  ]
}
```

======== output schema on a revise ========

## Output schema

Your deliverable is exactly one `mcp__rogo_detailed_design__submit_detailed_design` tool call. Its input must satisfy this JSON schema (the submit gate enforces it and denies with the exact violation):

```json
{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"base":{"type":"object","properties":{"recordId":{"type":"string","minLength":1,"maxLength":100},"digest":{"type":"string","minLength":1,"maxLength":100}},"required":["recordId","digest"],"description":"The base you edit, exactly as \"Your previous work\" names it. A stale one is refused."},"edits":{"maxItems":200,"type":"array","items":{"oneOf":[{"type":"object","properties":{"op":{"type":"string","const":"replace"},"part":{"type":"string","minLength":1,"maxLength":200,"description":"The part, exactly as \"Your previous work\" lists it (`context`, `component P2`, `decision D1`, `narrative side-effects`, …)."},"value":{"description":"The part's whole new value, in the shape the full payload schema gives it."}},"required":["op","part","value"]},{"type":"object","properties":{"op":{"type":"string","const":"insert"},"part":{"type":"string","minLength":1,"maxLength":200,"description":"The new part (`component P4`, `narrative rollback`)."},"value":{"description":"The new part's value, in the full payload schema's shape."},"after":{"description":"The part it goes after; absent: at the end of its list.","type":"string","minLength":1,"maxLength":200}},"required":["op","part","value"]},{"type":"object","properties":{"op":{"type":"string","const":"delete"},"part":{"type":"string","minLength":1,"maxLength":200,"description":"The part, exactly as \"Your previous work\" lists it (`context`, `component P2`, `decision D1`, `narrative side-effects`, …)."}},"required":["op","part"]},{"type":"object","properties":{"op":{"type":"string","const":"order"},"part":{"type":"string","minLength":1,"maxLength":200,"description":"The list reordered (`components`, `decisions`, `alternatives`, `narrative`)."},"order":{"minItems":1,"maxItems":200,"type":"array","items":{"type":"string","minLength":1,"maxLength":200},"description":"Every part of that list, in the new order."}},"required":["op","part","order"]}]},"description":"Your edits to the previous work, by part. Every edit you make in this run, each time you submit: a resubmission is merged onto the same base, never onto your last submit."},"fixes":{"default":[],"description":"One row for EVERY part you change, in bounds or not: the failed entries it fixes and why. A change with no row naming a failed entry is refused. A part outside the failed entries’ bounds is marked changed and shown to your reviewer, who reviews it.","maxItems":100,"type":"array","items":{"type":"object","properties":{"part":{"type":"string","minLength":1,"maxLength":200,"description":"The edited part."},"entries":{"minItems":1,"maxItems":20,"type":"array","items":{"type":"string","minLength":1,"maxLength":200},"description":"The failed entry ids this edit fixes, exactly as \"Failed entry ids\" lists them."},"reason":{"type":"string","minLength":1,"maxLength":600,"description":"Why this part had to change to fix them — one or two sentences."}},"required":["part","entries","reason"]}},"documentConformance":{"description":"Only the answer rows you change — a row by documentId, its items by n; every other answer carries from your previous work unchanged.","type":"array","items":{"type":"object","properties":{"documentId":{"type":"string","minLength":1,"maxLength":80},"status":{"type":"string","enum":["holds","not_applicable","waived"]},"locator":{"description":"Exactly ONE locator, per the document's evidence kind: a single repo-root-relative path, `path:line` or `path#Heading` for one section of a document (`cite_file`), one `path — test name`: the test file and the exact title of its `it` / `test` (`name_test`), or one `path:line — quoted text` (`quote_line`). Never two paths, never a path plus a remark.","type":"string","maxLength":500},"reason":{"type":"string","maxLength":500},"decisionId":{"type":"string","maxLength":200},"items":{"description":"One answer per `must` and `explain` obligation of this document, by its number n (the `#n` of its id). Owed when status is holds; waived and not_applicable cover them.","type":"array","items":{"type":"object","properties":{"n":{"type":"integer","minimum":1,"maximum":9007199254740991},"status":{"type":"string","enum":["holds","not_applicable","not_followed"],"description":"holds: the obligation is met — give the locator the document's evidence kind asks for. not_applicable: it does not apply to this change — say why in reason. not_followed: a `judgement`, `explain` or `non-blocking` obligation deliberately not followed — say why in reason; never allowed on a `must` obligation (waive the document instead)."},"locator":{"type":"string","maxLength":500},"locators":{"description":"Optional: up to 4 further locators for this same answer, each of the evidence kind `locator` takes, when the proof spans places — e.g. the function and the call that wires it, or the code and its test. Each is checked like `locator`, and the independent check reads them together with it. `locator` is still required.","maxItems":4,"type":"array","items":{"type":"string","maxLength":500}},"reason":{"type":"string","maxLength":500}},"required":["n","status"]}}},"required":["documentId","status"]}},"replies":{"description":"Leave it out. Review threads are retired: what failed is your failed list, and you fix it in the work. A past delivery keeps its replies.","maxItems":100,"type":"array","items":{"type":"object","properties":{"threadId":{"type":"string","pattern":"^T\\d{1,4}$","description":"A retired review thread id (`T1`, `T2`, …). Leave every thread field out."},"kind":{"type":"string","enum":["fixed","disagree","clarified"],"description":"How a past delivery answered a retired review thread."},"anchor":{"description":"Where a past fixed reply put the fix.","type":"string","minLength":1,"maxLength":300},"reason":{"description":"A past disagree reply's reason.","type":"string","minLength":1,"maxLength":500},"text":{"description":"A past clarified reply's text.","type":"string","minLength":1,"maxLength":600}},"required":["threadId","kind"]}},"weakestPoints":{"description":"Up to five places you are least sure of, one line each — where a reviewer should look first. Name the obligations they touch.","maxItems":5,"type":"array","items":{"type":"object","properties":{"text":{"type":"string","minLength":1,"maxLength":200,"description":"One line, at most 200 characters."},"obligationIds":{"description":"The obligations this is about (`<documentId>#<n>`), when it is about any.","maxItems":10,"type":"array","items":{"type":"string","minLength":3,"maxLength":90}}},"required":["text"]}},"answers":{"description":"Answers to the reviewer questions you were asked, by question id.","maxItems":10,"type":"array","items":{"type":"object","properties":{"questionId":{"type":"string","minLength":1,"maxLength":40,"description":"The id of the reviewer question you answer."},"text":{"type":"string","minLength":1,"maxLength":1000}},"required":["questionId","text"]}},"readyCheck":{"description":"Only when Rogo asked \"Are you ready to be reviewed on this?\" after an accepted submit: one entry per item it named — confirmed or changed, with the proof. Leave it out otherwise.","maxItems":1000,"type":"array","items":{"type":"object","properties":{"ref":{"type":"string","minLength":1,"maxLength":200,"description":"The item exactly as the ready-for-review question named it: an obligation id (`<documentId>#<n>`), a finding id (`c1`), a claim (`claim:<id>`), a symbol you introduce, an edited part, or `weakest-<n>`."},"outcome":{"type":"string","enum":["confirmed","changed"],"description":"confirmed: the evidence holds as submitted. changed: it did not, and you fixed the work or the claim in this resubmission."},"proof":{"type":"string","minLength":1,"maxLength":600,"description":"The quoted line (`path:line — text`) or the test name that shows it, or what you changed."}},"required":["ref","outcome","proof"]}}},"required":["base","edits"]}
```

### The whole payload — the shape of each part

Each edit's `value` takes the shape its part has in this schema of the whole payload — the one your previous work was delivered in, and the one the merged result is judged by:

```json
{"$schema":"https://json-schema.org/draft/2020-12/schema","oneOf":[{"type":"object","properties":{"summary":{"minItems":1,"maxItems":7,"type":"array","items":{"type":"string","minLength":1,"maxLength":600},"description":"The detail in facts, one per entry — what the files and artifacts below add up to. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."},"narrative":{"type":"string","minLength":1,"maxLength":60000},"diagrams":{"default":[],"type":"array","items":{"type":"object","properties":{"title":{"type":"string","maxLength":120},"mermaid":{"type":"string","minLength":1,"maxLength":4000}},"required":["title","mermaid"]}},"files":{"minItems":1,"maxItems":400,"type":"array","items":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"Repo-root-relative path of the file."},"status":{"type":"string","enum":["existing","new","removed"]},"components":{"minItems":1,"maxItems":30,"type":"array","items":{"type":"string","pattern":"^P\\d+$","description":"This component's key — P1, P2, … in the order the components are listed, each used once. The high-level design's views name the component by it."},"description":"The high-level components this serves, by their keys in the approved high-level design (P1, P2, …). Never a component of your own."},"areas":{"minItems":1,"type":"array","items":{"type":"string","minLength":1,"maxLength":64}},"change":{"minItems":1,"maxItems":7,"type":"array","items":{"type":"string","minLength":1,"maxLength":600},"description":"What changes here and why, one fact per entry — the concrete change, not the reason the component exists. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."},"satisfies":{"default":[],"type":"array","items":{"type":"string","pattern":"^[RD]\\d+$"}},"citations":{"default":[],"description":"For an existing or removed file: what in it the change touches, with `symbol` where it names one. A new file cites nothing.","maxItems":20,"type":"array","items":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300},"line":{"type":"integer","exclusiveMinimum":0,"maximum":9007199254740991},"justification":{"type":"string","minLength":1,"maxLength":300},"symbol":{"description":"The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.","type":"string","minLength":3,"maxLength":200,"pattern":"^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"},"proposed":{"description":"true when this design introduces `symbol`: the gate does not look for it.","type":"boolean"}},"required":["path","justification"]}}},"required":["path","status","components","change"]},"description":"Every file the change touches, once each: existing, new or removed, the high-level components it serves and the functional areas it lands in. No phases, no order."},"otherArtifacts":{"default":[],"description":"What is not a path — each named once by kind and name.","maxItems":100,"type":"array","items":{"type":"object","properties":{"kind":{"type":"string","enum":["migration","setting","env","seed","assignment","dependency","doc","other"]},"name":{"type":"string","minLength":1,"maxLength":200,"description":"The artifact as it is named: the setting key, the variable, the package."},"change":{"minItems":1,"maxItems":7,"type":"array","items":{"type":"string","minLength":1,"maxLength":600},"description":"What changes here and why, one fact per entry — the concrete change, not the reason the component exists. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."},"components":{"minItems":1,"maxItems":30,"type":"array","items":{"type":"string","pattern":"^P\\d+$","description":"This component's key — P1, P2, … in the order the components are listed, each used once. The high-level design's views name the component by it."},"description":"The high-level components this serves, by their keys in the approved high-level design (P1, P2, …). Never a component of your own."},"areas":{"minItems":1,"type":"array","items":{"type":"string","minLength":1,"maxLength":64}}},"required":["kind","name","change","components"]}},"functionalAreas":{"minItems":1,"maxItems":64,"type":"array","items":{"oneOf":[{"type":"object","properties":{"status":{"type":"string","const":"existing"},"functionalAreaId":{"type":"string","minLength":1,"maxLength":64,"description":"An id the repository's code map declares, at any depth, or 'unmapped' when no functional area fits."},"role":{"type":"string","enum":["primary","touched"],"description":"primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."},"reason":{"type":"string","minLength":1,"maxLength":600},"unusedReason":{"description":"Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.","type":"string","minLength":1,"maxLength":300}},"required":["status","functionalAreaId","role","reason"]},{"type":"object","properties":{"status":{"type":"string","const":"new"},"functionalAreaId":{"type":"string","minLength":1,"maxLength":64,"description":"The new functional area id: kebab-case, declared nowhere in the map yet."},"role":{"type":"string","enum":["primary","touched"],"description":"primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."},"reason":{"type":"string","minLength":1,"maxLength":600},"unusedReason":{"description":"Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.","type":"string","minLength":1,"maxLength":300},"name":{"type":"string","minLength":1,"maxLength":120},"purpose":{"type":"string","minLength":1,"maxLength":500},"parent":{"description":"The functional parent, by id — a declared one or another new entry. Left out: top-level.","type":"string","minLength":1,"maxLength":64},"crossCutting":{"default":false,"type":"boolean"},"dir":{"description":"The folder that is its code, repo-root-relative; its `_rogo/policy.yaml` goes there.","type":"string","minLength":1,"maxLength":300},"coversSubfolders":{"type":"boolean"},"sensitivity":{"type":"string","enum":["normal","human-required","critical"]},"rigor":{"type":"string","enum":["minimal","full"]},"maturity":{"type":"string","enum":["greenfield","mature","legacy","deprecated"]},"contractSurface":{"type":"boolean"},"risk":{"type":"string","enum":["low","medium","high"]},"proposed":{"type":"boolean","const":true},"folders":{"maxItems":16,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"files":{"maxItems":200,"type":"array","items":{"type":"string","minLength":1,"maxLength":500}}},"required":["status","functionalAreaId","role","reason","name","purpose"]},{"type":"object","properties":{"status":{"type":"string","const":"amend"},"functionalAreaId":{"type":"string","minLength":1,"maxLength":64,"description":"The declared functional area amended."},"role":{"type":"string","enum":["primary","touched"],"description":"primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."},"reason":{"type":"string","minLength":1,"maxLength":600},"unusedReason":{"description":"Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.","type":"string","minLength":1,"maxLength":300},"dir":{"description":"The folder the folder fields are set on, which also comes to point at it. Left out: its one folder.","type":"string","minLength":1,"maxLength":300},"changes":{"default":{},"type":"object","properties":{"name":{"type":"string","minLength":1,"maxLength":120},"purpose":{"type":"string","minLength":1,"maxLength":500},"parent":{"type":"string","minLength":1,"maxLength":64},"crossCutting":{"type":"boolean"},"coversSubfolders":{"type":"boolean"},"sensitivity":{"type":"string","enum":["normal","human-required","critical"]},"rigor":{"type":"string","enum":["minimal","full"]},"maturity":{"type":"string","enum":["greenfield","mature","legacy","deprecated"]},"contractSurface":{"type":"boolean"},"risk":{"type":"string","enum":["low","medium","high"]}}}},"required":["status","functionalAreaId","role","reason"]}]},"description":"The functional area list as the detail leaves it: the high-level design's entries, each new one placed (`dir`, its folder) — every file and artifact lands in an entry here. An entry no file or artifact names carries an `unusedReason`. A new or amended functional area the high-level design did not list is the high-level design's to add: raise an open question."},"droppedFunctionalAreas":{"default":[],"description":"Entries of the incoming list the detail drops, each with why.","type":"array","items":{"type":"object","properties":{"functionalAreaId":{"type":"string","minLength":1,"maxLength":64},"reason":{"type":"string","minLength":1,"maxLength":600}},"required":["functionalAreaId","reason"]}},"interfaceChanges":{"default":[],"type":"array","items":{"type":"object","properties":{"name":{"type":"string","maxLength":120},"change":{"type":"string","maxLength":400},"citations":{"minItems":1,"type":"array","items":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300},"line":{"type":"integer","exclusiveMinimum":0,"maximum":9007199254740991},"justification":{"type":"string","minLength":1,"maxLength":300},"symbol":{"description":"The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.","type":"string","minLength":3,"maxLength":200,"pattern":"^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"},"proposed":{"description":"true when this design introduces `symbol`: the gate does not look for it.","type":"boolean"}},"required":["path","justification"]}},"databaseTarget":{"description":"The exact model or schema-qualified table this change edits, including a proposed new entity. Name the Prisma schema file and model, or the SQL schema and table; never guess from prose. Used for the factual overlap collision floor.","oneOf":[{"type":"object","properties":{"kind":{"type":"string","const":"prisma_model"},"path":{"type":"string","minLength":1,"maxLength":300},"model":{"type":"string","pattern":"^[A-Za-z_]\\w*$"}},"required":["kind","path","model"]},{"type":"object","properties":{"kind":{"type":"string","const":"sql_table"},"schema":{"type":"string","minLength":1,"maxLength":120},"table":{"type":"string","minLength":1,"maxLength":120}},"required":["kind","schema","table"]}]},"realises":{"description":"The high-level design's interface this makes concrete, by its id (I1, I2, …). An interface the high-level design does not name is an open question, never a new id.","type":"string","pattern":"^I\\d+$"}},"required":["name","change","citations"]}},"dataModelChanges":{"default":[],"type":"array","items":{"type":"object","properties":{"name":{"type":"string","maxLength":120},"change":{"type":"string","maxLength":400},"citations":{"minItems":1,"type":"array","items":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300},"line":{"type":"integer","exclusiveMinimum":0,"maximum":9007199254740991},"justification":{"type":"string","minLength":1,"maxLength":300},"symbol":{"description":"The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.","type":"string","minLength":3,"maxLength":200,"pattern":"^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"},"proposed":{"description":"true when this design introduces `symbol`: the gate does not look for it.","type":"boolean"}},"required":["path","justification"]}},"databaseTarget":{"description":"The exact model or schema-qualified table this change edits, including a proposed new entity. Name the Prisma schema file and model, or the SQL schema and table; never guess from prose. Used for the factual overlap collision floor.","oneOf":[{"type":"object","properties":{"kind":{"type":"string","const":"prisma_model"},"path":{"type":"string","minLength":1,"maxLength":300},"model":{"type":"string","pattern":"^[A-Za-z_]\\w*$"}},"required":["kind","path","model"]},{"type":"object","properties":{"kind":{"type":"string","const":"sql_table"},"schema":{"type":"string","minLength":1,"maxLength":120},"table":{"type":"string","minLength":1,"maxLength":120}},"required":["kind","schema","table"]}]},"realises":{"description":"The high-level design's interface this makes concrete, by its id (I1, I2, …). An interface the high-level design does not name is an open question, never a new id.","type":"string","pattern":"^I\\d+$"}},"required":["name","change","citations"]}},"verification":{"default":[],"description":"One entry per requirement id the high-level components satisfy (R-ids and D-ids) — how it will be shown satisfied and by which spec. One you cannot classify is an open question naming it instead.","type":"array","items":{"type":"object","properties":{"requirementId":{"type":"string","pattern":"^[RD]\\d+$"},"method":{"type":"string","enum":["test","analysis","inspection","demonstration"]},"shape":{"type":"string","enum":["example","invariant","protocol","lifecycle"]},"strategy":{"type":"string","minLength":1,"maxLength":400},"specs":{"default":[],"description":"The spec files that will show it, repo-root-relative; listed in `files` too.","maxItems":20,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"cases":{"description":"The tests that show the requirement holds, each as the title its test will carry: one short sentence a case. The developer writes a test with exactly that title in one of `specs`. Owed where `method` is `test`.","maxItems":12,"type":"array","items":{"type":"string","minLength":1,"maxLength":200}}},"required":["requirementId","method","shape","strategy"]}},"openQuestions":{"default":[],"type":"array","items":{"type":"object","properties":{"question":{"type":"string","minLength":1,"maxLength":300},"owner":{"type":"string","enum":["requester","design","operator"]},"blocking":{"type":"boolean"},"requirementId":{"type":"string","pattern":"^[RD]\\d+$"}},"required":["question","owner","blocking"]}},"documentConformance":{"default":[],"type":"array","items":{"type":"object","properties":{"documentId":{"type":"string","minLength":1,"maxLength":80},"status":{"type":"string","enum":["holds","not_applicable","waived"]},"locator":{"description":"Exactly ONE locator, per the document's evidence kind: a single repo-root-relative path, `path:line` or `path#Heading` for one section of a document (`cite_file`), one `path — test name`: the test file and the exact title of its `it` / `test` (`name_test`), or one `path:line — quoted text` (`quote_line`). Never two paths, never a path plus a remark.","type":"string","maxLength":500},"reason":{"type":"string","maxLength":500},"decisionId":{"type":"string","maxLength":200},"items":{"description":"One answer per `must` and `explain` obligation of this document, by its number n (the `#n` of its id). Owed when status is holds; waived and not_applicable cover them.","type":"array","items":{"type":"object","properties":{"n":{"type":"integer","minimum":1,"maximum":9007199254740991},"status":{"type":"string","enum":["holds","not_applicable","not_followed"],"description":"holds: the obligation is met — give the locator the document's evidence kind asks for. not_applicable: it does not apply to this change — say why in reason. not_followed: a `judgement`, `explain` or `non-blocking` obligation deliberately not followed — say why in reason; never allowed on a `must` obligation (waive the document instead)."},"locator":{"type":"string","maxLength":500},"locators":{"description":"Optional: up to 4 further locators for this same answer, each of the evidence kind `locator` takes, when the proof spans places — e.g. the function and the call that wires it, or the code and its test. Each is checked like `locator`, and the independent check reads them together with it. `locator` is still required.","maxItems":4,"type":"array","items":{"type":"string","maxLength":500}},"reason":{"type":"string","maxLength":500}},"required":["n","status"]}}},"required":["documentId","status"]}},"claims":{"description":"What exists today that the design relies on — every statement about how existing code, configuration or docs behave, one claim each. The narrative cites them as `claim:<id>`; it never states current behaviour on its own.","maxItems":120,"type":"array","items":{"oneOf":[{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"exists"},"expected":{"type":"boolean","description":"true: the symbol, event or span is declared or emitted at the subject; false: it is not."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"fields"},"expected":{"minItems":1,"maxItems":40,"type":"array","items":{"type":"string","minLength":1,"maxLength":100},"description":"The log call's or object's top-level keys, every one."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"order"},"expected":{"minItems":2,"maxItems":2,"type":"array","items":{"type":"string","minLength":1,"maxLength":200},"description":"The two steps (symbols or `path:line`), first one first."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"setting"},"expected":{"anyOf":[{"type":"string","maxLength":200},{"type":"number"},{"type":"boolean"},{"type":"null"}],"description":"The setting's default value; `subject.symbol` is its key."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"command"},"expected":{"type":"object","properties":{"script":{"type":"string","minLength":1,"maxLength":100},"flag":{"type":"string","minLength":1,"maxLength":100}},"required":["script"],"description":"The package.json script, and the flag its own argument parsing takes."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"shell_flag"},"expected":{"type":"object","properties":{"flag":{"type":"string","minLength":1,"maxLength":100},"value":{"type":"string","maxLength":200}},"required":["flag"],"description":"A flag and its value on a shell or compose invocation at the subject."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"area"},"expected":{"type":"string","minLength":1,"maxLength":100,"description":"The functional area the code map gives the subject's path."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"doc_fact"},"expected":{"type":"string","minLength":1,"maxLength":500,"description":"The text the document says, quoted."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"can_throw"},"expected":{"type":"boolean","description":"true: an error can escape `subject.symbol` (a function or method) to its caller — a throw, or a call it makes that can throw or reject and that it does not catch; false: none can."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"reachable"},"expected":{"type":"object","properties":{"reachable":{"type":"boolean"},"from":{"description":"The entry point it is (or is not) reached from: a symbol or `path:line`.","type":"string","minLength":1,"maxLength":200}},"required":["reachable"],"description":"Whether `subject.symbol` runs when `from` runs (called by it, directly or through other calls); without `from`, whether anything outside its own declaration and tests runs it."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"failure"},"expected":{"type":"object","properties":{"outcome":{"type":"string","enum":["propagates","caught_logged","caught_silent","retried"]},"within":{"description":"The function that makes the call, when the subject file makes it in several.","type":"string","minLength":1,"maxLength":200}},"required":["outcome"],"description":"What happens to the error when the call `subject.symbol` fails there: propagates (it leaves the calling function), caught_logged (caught and logged or recorded, not rethrown), caught_silent (caught and dropped with no log or record), retried."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"retention"},"expected":{"type":"object","properties":{"retained":{"type":"boolean"},"after":{"type":"string","minLength":1,"maxLength":200,"description":"The event: \"the session closes\", \"the run ends\", \"the step is cancelled\"."}},"required":["retained","after"],"description":"Whether what `subject.symbol` (a map, set, cache, table, file) holds is still kept after `after` — false when that path removes or clears it."}},"required":["id","statement","subject","kind","expected"]}]}},"replies":{"description":"Leave it out. Review threads are retired: what failed is your failed list, and you fix it in the work. A past delivery keeps its replies.","maxItems":100,"type":"array","items":{"type":"object","properties":{"threadId":{"type":"string","pattern":"^T\\d{1,4}$","description":"A retired review thread id (`T1`, `T2`, …). Leave every thread field out."},"kind":{"type":"string","enum":["fixed","disagree","clarified"],"description":"How a past delivery answered a retired review thread."},"anchor":{"description":"Where a past fixed reply put the fix.","type":"string","minLength":1,"maxLength":300},"reason":{"description":"A past disagree reply's reason.","type":"string","minLength":1,"maxLength":500},"text":{"description":"A past clarified reply's text.","type":"string","minLength":1,"maxLength":600}},"required":["threadId","kind"]}},"weakestPoints":{"description":"Up to five places you are least sure of, one line each — where a reviewer should look first. Name the obligations they touch.","maxItems":5,"type":"array","items":{"type":"object","properties":{"text":{"type":"string","minLength":1,"maxLength":200,"description":"One line, at most 200 characters."},"obligationIds":{"description":"The obligations this is about (`<documentId>#<n>`), when it is about any.","maxItems":10,"type":"array","items":{"type":"string","minLength":3,"maxLength":90}}},"required":["text"]}},"answers":{"description":"Answers to the reviewer questions you were asked, by question id.","maxItems":10,"type":"array","items":{"type":"object","properties":{"questionId":{"type":"string","minLength":1,"maxLength":40,"description":"The id of the reviewer question you answer."},"text":{"type":"string","minLength":1,"maxLength":1000}},"required":["questionId","text"]}},"readyCheck":{"description":"Only when Rogo asked \"Are you ready to be reviewed on this?\" after an accepted submit: one entry per item it named — confirmed or changed, with the proof. Leave it out otherwise.","maxItems":1000,"type":"array","items":{"type":"object","properties":{"ref":{"type":"string","minLength":1,"maxLength":200,"description":"The item exactly as the ready-for-review question named it: an obligation id (`<documentId>#<n>`), a finding id (`c1`), a claim (`claim:<id>`), a symbol you introduce, an edited part, or `weakest-<n>`."},"outcome":{"type":"string","enum":["confirmed","changed"],"description":"confirmed: the evidence holds as submitted. changed: it did not, and you fixed the work or the claim in this resubmission."},"proof":{"type":"string","minLength":1,"maxLength":600,"description":"The quoted line (`path:line — text`) or the test name that shows it, or what you changed."}},"required":["ref","outcome","proof"]}},"depth":{"type":"string","const":"full"},"analyses":{"type":"object","properties":{"strideRows":{"description":"Only when the triage demands a threat model: each row resolves to a risk or a D-id.","type":"array","items":{"type":"object","properties":{"element":{"type":"string","minLength":1,"maxLength":120},"threat":{"type":"string","enum":["spoofing","tampering","repudiation","info_disclosure","dos","elevation"]},"scenario":{"type":"string","minLength":1,"maxLength":400},"resolution":{"oneOf":[{"type":"object","properties":{"kind":{"type":"string","const":"mitigation"},"text":{"type":"string","minLength":1,"maxLength":400}},"required":["kind","text"]},{"type":"object","properties":{"kind":{"type":"string","const":"accepted_risk"},"riskId":{"type":"string","minLength":1}},"required":["kind","riskId"]},{"type":"object","properties":{"kind":{"type":"string","const":"derived_requirement"},"requirementId":{"type":"string","pattern":"^D\\d+$"}},"required":["kind","requirementId"]}]}},"required":["element","threat","scenario","resolution"]}},"failureMatrix":{"description":"Only when the triage demands failure modes: one row per dependency whose failure behaviour the change affects.","type":"array","items":{"type":"object","properties":{"dependency":{"type":"string","minLength":1,"maxLength":120,"description":"A dependency whose failure behaviour this change affects — one row each."},"behavior":{"type":"string","minLength":1,"maxLength":400,"description":"What the change does when that dependency fails, in a sentence or two."},"mode":{"description":"Optional: the one failure mode the row is about, when only one matters.","type":"string","enum":["timeout","error","partial_failure"]},"resolution":{"description":"Optional: a case that must hold resolves to the derived requirement (D-id) its spec proves; an accepted one to a risk of the high-level design's register, by id.","oneOf":[{"type":"object","properties":{"kind":{"type":"string","const":"mitigation"},"text":{"type":"string","minLength":1,"maxLength":400}},"required":["kind","text"]},{"type":"object","properties":{"kind":{"type":"string","const":"accepted_risk"},"riskId":{"type":"string","minLength":1}},"required":["kind","riskId"]},{"type":"object","properties":{"kind":{"type":"string","const":"derived_requirement"},"requirementId":{"type":"string","pattern":"^D\\d+$"}},"required":["kind","requirementId"]}]}},"required":["dependency","behavior"]}},"capacityMath":{"description":"Only when the triage demands capacity: arithmetic with cited inputs.","type":"array","items":{"type":"object","properties":{"quantity":{"type":"string","minLength":1,"maxLength":120},"formula":{"type":"string","minLength":1,"maxLength":300},"inputs":{"minItems":1,"type":"array","items":{"type":"object","properties":{"name":{"type":"string","maxLength":80},"value":{"type":"string","maxLength":80},"source":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300},"line":{"type":"integer","exclusiveMinimum":0,"maximum":9007199254740991},"justification":{"type":"string","minLength":1,"maxLength":300},"symbol":{"description":"The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.","type":"string","minLength":3,"maxLength":200,"pattern":"^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"},"proposed":{"description":"true when this design introduces `symbol`: the gate does not look for it.","type":"boolean"}},"required":["path","justification"]}},"required":["name","value","source"]}},"result":{"type":"string","minLength":1,"maxLength":120},"headroom":{"type":"string","maxLength":200}},"required":["quantity","formula","inputs","result"]}}}}},"required":["summary","narrative","files","functionalAreas","depth","analyses"]},{"type":"object","properties":{"summary":{"minItems":1,"maxItems":7,"type":"array","items":{"type":"string","minLength":1,"maxLength":600},"description":"The detail in facts, one per entry — what the files and artifacts below add up to. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."},"narrative":{"type":"string","minLength":1,"maxLength":60000},"diagrams":{"default":[],"type":"array","items":{"type":"object","properties":{"title":{"type":"string","maxLength":120},"mermaid":{"type":"string","minLength":1,"maxLength":4000}},"required":["title","mermaid"]}},"files":{"minItems":1,"maxItems":400,"type":"array","items":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"Repo-root-relative path of the file."},"status":{"type":"string","enum":["existing","new","removed"]},"components":{"minItems":1,"maxItems":30,"type":"array","items":{"type":"string","pattern":"^P\\d+$","description":"This component's key — P1, P2, … in the order the components are listed, each used once. The high-level design's views name the component by it."},"description":"The high-level components this serves, by their keys in the approved high-level design (P1, P2, …). Never a component of your own."},"areas":{"minItems":1,"type":"array","items":{"type":"string","minLength":1,"maxLength":64}},"change":{"minItems":1,"maxItems":7,"type":"array","items":{"type":"string","minLength":1,"maxLength":600},"description":"What changes here and why, one fact per entry — the concrete change, not the reason the component exists. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."},"satisfies":{"default":[],"type":"array","items":{"type":"string","pattern":"^[RD]\\d+$"}},"citations":{"default":[],"description":"For an existing or removed file: what in it the change touches, with `symbol` where it names one. A new file cites nothing.","maxItems":20,"type":"array","items":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300},"line":{"type":"integer","exclusiveMinimum":0,"maximum":9007199254740991},"justification":{"type":"string","minLength":1,"maxLength":300},"symbol":{"description":"The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.","type":"string","minLength":3,"maxLength":200,"pattern":"^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"},"proposed":{"description":"true when this design introduces `symbol`: the gate does not look for it.","type":"boolean"}},"required":["path","justification"]}}},"required":["path","status","components","change"]},"description":"Every file the change touches, once each: existing, new or removed, the high-level components it serves and the functional areas it lands in. No phases, no order."},"otherArtifacts":{"default":[],"description":"What is not a path — each named once by kind and name.","maxItems":100,"type":"array","items":{"type":"object","properties":{"kind":{"type":"string","enum":["migration","setting","env","seed","assignment","dependency","doc","other"]},"name":{"type":"string","minLength":1,"maxLength":200,"description":"The artifact as it is named: the setting key, the variable, the package."},"change":{"minItems":1,"maxItems":7,"type":"array","items":{"type":"string","minLength":1,"maxLength":600},"description":"What changes here and why, one fact per entry — the concrete change, not the reason the component exists. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."},"components":{"minItems":1,"maxItems":30,"type":"array","items":{"type":"string","pattern":"^P\\d+$","description":"This component's key — P1, P2, … in the order the components are listed, each used once. The high-level design's views name the component by it."},"description":"The high-level components this serves, by their keys in the approved high-level design (P1, P2, …). Never a component of your own."},"areas":{"minItems":1,"type":"array","items":{"type":"string","minLength":1,"maxLength":64}}},"required":["kind","name","change","components"]}},"functionalAreas":{"minItems":1,"maxItems":64,"type":"array","items":{"oneOf":[{"type":"object","properties":{"status":{"type":"string","const":"existing"},"functionalAreaId":{"type":"string","minLength":1,"maxLength":64,"description":"An id the repository's code map declares, at any depth, or 'unmapped' when no functional area fits."},"role":{"type":"string","enum":["primary","touched"],"description":"primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."},"reason":{"type":"string","minLength":1,"maxLength":600},"unusedReason":{"description":"Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.","type":"string","minLength":1,"maxLength":300}},"required":["status","functionalAreaId","role","reason"]},{"type":"object","properties":{"status":{"type":"string","const":"new"},"functionalAreaId":{"type":"string","minLength":1,"maxLength":64,"description":"The new functional area id: kebab-case, declared nowhere in the map yet."},"role":{"type":"string","enum":["primary","touched"],"description":"primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."},"reason":{"type":"string","minLength":1,"maxLength":600},"unusedReason":{"description":"Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.","type":"string","minLength":1,"maxLength":300},"name":{"type":"string","minLength":1,"maxLength":120},"purpose":{"type":"string","minLength":1,"maxLength":500},"parent":{"description":"The functional parent, by id — a declared one or another new entry. Left out: top-level.","type":"string","minLength":1,"maxLength":64},"crossCutting":{"default":false,"type":"boolean"},"dir":{"description":"The folder that is its code, repo-root-relative; its `_rogo/policy.yaml` goes there.","type":"string","minLength":1,"maxLength":300},"coversSubfolders":{"type":"boolean"},"sensitivity":{"type":"string","enum":["normal","human-required","critical"]},"rigor":{"type":"string","enum":["minimal","full"]},"maturity":{"type":"string","enum":["greenfield","mature","legacy","deprecated"]},"contractSurface":{"type":"boolean"},"risk":{"type":"string","enum":["low","medium","high"]},"proposed":{"type":"boolean","const":true},"folders":{"maxItems":16,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"files":{"maxItems":200,"type":"array","items":{"type":"string","minLength":1,"maxLength":500}}},"required":["status","functionalAreaId","role","reason","name","purpose"]},{"type":"object","properties":{"status":{"type":"string","const":"amend"},"functionalAreaId":{"type":"string","minLength":1,"maxLength":64,"description":"The declared functional area amended."},"role":{"type":"string","enum":["primary","touched"],"description":"primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."},"reason":{"type":"string","minLength":1,"maxLength":600},"unusedReason":{"description":"Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.","type":"string","minLength":1,"maxLength":300},"dir":{"description":"The folder the folder fields are set on, which also comes to point at it. Left out: its one folder.","type":"string","minLength":1,"maxLength":300},"changes":{"default":{},"type":"object","properties":{"name":{"type":"string","minLength":1,"maxLength":120},"purpose":{"type":"string","minLength":1,"maxLength":500},"parent":{"type":"string","minLength":1,"maxLength":64},"crossCutting":{"type":"boolean"},"coversSubfolders":{"type":"boolean"},"sensitivity":{"type":"string","enum":["normal","human-required","critical"]},"rigor":{"type":"string","enum":["minimal","full"]},"maturity":{"type":"string","enum":["greenfield","mature","legacy","deprecated"]},"contractSurface":{"type":"boolean"},"risk":{"type":"string","enum":["low","medium","high"]}}}},"required":["status","functionalAreaId","role","reason"]}]},"description":"The functional area list as the detail leaves it: the high-level design's entries, each new one placed (`dir`, its folder) — every file and artifact lands in an entry here. An entry no file or artifact names carries an `unusedReason`. A new or amended functional area the high-level design did not list is the high-level design's to add: raise an open question."},"droppedFunctionalAreas":{"default":[],"description":"Entries of the incoming list the detail drops, each with why.","type":"array","items":{"type":"object","properties":{"functionalAreaId":{"type":"string","minLength":1,"maxLength":64},"reason":{"type":"string","minLength":1,"maxLength":600}},"required":["functionalAreaId","reason"]}},"interfaceChanges":{"default":[],"type":"array","items":{"type":"object","properties":{"name":{"type":"string","maxLength":120},"change":{"type":"string","maxLength":400},"citations":{"minItems":1,"type":"array","items":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300},"line":{"type":"integer","exclusiveMinimum":0,"maximum":9007199254740991},"justification":{"type":"string","minLength":1,"maxLength":300},"symbol":{"description":"The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.","type":"string","minLength":3,"maxLength":200,"pattern":"^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"},"proposed":{"description":"true when this design introduces `symbol`: the gate does not look for it.","type":"boolean"}},"required":["path","justification"]}},"databaseTarget":{"description":"The exact model or schema-qualified table this change edits, including a proposed new entity. Name the Prisma schema file and model, or the SQL schema and table; never guess from prose. Used for the factual overlap collision floor.","oneOf":[{"type":"object","properties":{"kind":{"type":"string","const":"prisma_model"},"path":{"type":"string","minLength":1,"maxLength":300},"model":{"type":"string","pattern":"^[A-Za-z_]\\w*$"}},"required":["kind","path","model"]},{"type":"object","properties":{"kind":{"type":"string","const":"sql_table"},"schema":{"type":"string","minLength":1,"maxLength":120},"table":{"type":"string","minLength":1,"maxLength":120}},"required":["kind","schema","table"]}]},"realises":{"description":"The high-level design's interface this makes concrete, by its id (I1, I2, …). An interface the high-level design does not name is an open question, never a new id.","type":"string","pattern":"^I\\d+$"}},"required":["name","change","citations"]}},"dataModelChanges":{"default":[],"type":"array","items":{"type":"object","properties":{"name":{"type":"string","maxLength":120},"change":{"type":"string","maxLength":400},"citations":{"minItems":1,"type":"array","items":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300},"line":{"type":"integer","exclusiveMinimum":0,"maximum":9007199254740991},"justification":{"type":"string","minLength":1,"maxLength":300},"symbol":{"description":"The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.","type":"string","minLength":3,"maxLength":200,"pattern":"^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"},"proposed":{"description":"true when this design introduces `symbol`: the gate does not look for it.","type":"boolean"}},"required":["path","justification"]}},"databaseTarget":{"description":"The exact model or schema-qualified table this change edits, including a proposed new entity. Name the Prisma schema file and model, or the SQL schema and table; never guess from prose. Used for the factual overlap collision floor.","oneOf":[{"type":"object","properties":{"kind":{"type":"string","const":"prisma_model"},"path":{"type":"string","minLength":1,"maxLength":300},"model":{"type":"string","pattern":"^[A-Za-z_]\\w*$"}},"required":["kind","path","model"]},{"type":"object","properties":{"kind":{"type":"string","const":"sql_table"},"schema":{"type":"string","minLength":1,"maxLength":120},"table":{"type":"string","minLength":1,"maxLength":120}},"required":["kind","schema","table"]}]},"realises":{"description":"The high-level design's interface this makes concrete, by its id (I1, I2, …). An interface the high-level design does not name is an open question, never a new id.","type":"string","pattern":"^I\\d+$"}},"required":["name","change","citations"]}},"verification":{"default":[],"description":"One entry per requirement id the high-level components satisfy (R-ids and D-ids) — how it will be shown satisfied and by which spec. One you cannot classify is an open question naming it instead.","type":"array","items":{"type":"object","properties":{"requirementId":{"type":"string","pattern":"^[RD]\\d+$"},"method":{"type":"string","enum":["test","analysis","inspection","demonstration"]},"shape":{"type":"string","enum":["example","invariant","protocol","lifecycle"]},"strategy":{"type":"string","minLength":1,"maxLength":400},"specs":{"default":[],"description":"The spec files that will show it, repo-root-relative; listed in `files` too.","maxItems":20,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"cases":{"description":"The tests that show the requirement holds, each as the title its test will carry: one short sentence a case. The developer writes a test with exactly that title in one of `specs`. Owed where `method` is `test`.","maxItems":12,"type":"array","items":{"type":"string","minLength":1,"maxLength":200}}},"required":["requirementId","method","shape","strategy"]}},"openQuestions":{"default":[],"type":"array","items":{"type":"object","properties":{"question":{"type":"string","minLength":1,"maxLength":300},"owner":{"type":"string","enum":["requester","design","operator"]},"blocking":{"type":"boolean"},"requirementId":{"type":"string","pattern":"^[RD]\\d+$"}},"required":["question","owner","blocking"]}},"documentConformance":{"default":[],"type":"array","items":{"type":"object","properties":{"documentId":{"type":"string","minLength":1,"maxLength":80},"status":{"type":"string","enum":["holds","not_applicable","waived"]},"locator":{"description":"Exactly ONE locator, per the document's evidence kind: a single repo-root-relative path, `path:line` or `path#Heading` for one section of a document (`cite_file`), one `path — test name`: the test file and the exact title of its `it` / `test` (`name_test`), or one `path:line — quoted text` (`quote_line`). Never two paths, never a path plus a remark.","type":"string","maxLength":500},"reason":{"type":"string","maxLength":500},"decisionId":{"type":"string","maxLength":200},"items":{"description":"One answer per `must` and `explain` obligation of this document, by its number n (the `#n` of its id). Owed when status is holds; waived and not_applicable cover them.","type":"array","items":{"type":"object","properties":{"n":{"type":"integer","minimum":1,"maximum":9007199254740991},"status":{"type":"string","enum":["holds","not_applicable","not_followed"],"description":"holds: the obligation is met — give the locator the document's evidence kind asks for. not_applicable: it does not apply to this change — say why in reason. not_followed: a `judgement`, `explain` or `non-blocking` obligation deliberately not followed — say why in reason; never allowed on a `must` obligation (waive the document instead)."},"locator":{"type":"string","maxLength":500},"locators":{"description":"Optional: up to 4 further locators for this same answer, each of the evidence kind `locator` takes, when the proof spans places — e.g. the function and the call that wires it, or the code and its test. Each is checked like `locator`, and the independent check reads them together with it. `locator` is still required.","maxItems":4,"type":"array","items":{"type":"string","maxLength":500}},"reason":{"type":"string","maxLength":500}},"required":["n","status"]}}},"required":["documentId","status"]}},"claims":{"description":"What exists today that the design relies on — every statement about how existing code, configuration or docs behave, one claim each. The narrative cites them as `claim:<id>`; it never states current behaviour on its own.","maxItems":120,"type":"array","items":{"oneOf":[{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"exists"},"expected":{"type":"boolean","description":"true: the symbol, event or span is declared or emitted at the subject; false: it is not."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"fields"},"expected":{"minItems":1,"maxItems":40,"type":"array","items":{"type":"string","minLength":1,"maxLength":100},"description":"The log call's or object's top-level keys, every one."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"order"},"expected":{"minItems":2,"maxItems":2,"type":"array","items":{"type":"string","minLength":1,"maxLength":200},"description":"The two steps (symbols or `path:line`), first one first."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"setting"},"expected":{"anyOf":[{"type":"string","maxLength":200},{"type":"number"},{"type":"boolean"},{"type":"null"}],"description":"The setting's default value; `subject.symbol` is its key."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"command"},"expected":{"type":"object","properties":{"script":{"type":"string","minLength":1,"maxLength":100},"flag":{"type":"string","minLength":1,"maxLength":100}},"required":["script"],"description":"The package.json script, and the flag its own argument parsing takes."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"shell_flag"},"expected":{"type":"object","properties":{"flag":{"type":"string","minLength":1,"maxLength":100},"value":{"type":"string","maxLength":200}},"required":["flag"],"description":"A flag and its value on a shell or compose invocation at the subject."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"area"},"expected":{"type":"string","minLength":1,"maxLength":100,"description":"The functional area the code map gives the subject's path."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"doc_fact"},"expected":{"type":"string","minLength":1,"maxLength":500,"description":"The text the document says, quoted."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"can_throw"},"expected":{"type":"boolean","description":"true: an error can escape `subject.symbol` (a function or method) to its caller — a throw, or a call it makes that can throw or reject and that it does not catch; false: none can."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"reachable"},"expected":{"type":"object","properties":{"reachable":{"type":"boolean"},"from":{"description":"The entry point it is (or is not) reached from: a symbol or `path:line`.","type":"string","minLength":1,"maxLength":200}},"required":["reachable"],"description":"Whether `subject.symbol` runs when `from` runs (called by it, directly or through other calls); without `from`, whether anything outside its own declaration and tests runs it."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"failure"},"expected":{"type":"object","properties":{"outcome":{"type":"string","enum":["propagates","caught_logged","caught_silent","retried"]},"within":{"description":"The function that makes the call, when the subject file makes it in several.","type":"string","minLength":1,"maxLength":200}},"required":["outcome"],"description":"What happens to the error when the call `subject.symbol` fails there: propagates (it leaves the calling function), caught_logged (caught and logged or recorded, not rethrown), caught_silent (caught and dropped with no log or record), retried."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"retention"},"expected":{"type":"object","properties":{"retained":{"type":"boolean"},"after":{"type":"string","minLength":1,"maxLength":200,"description":"The event: \"the session closes\", \"the run ends\", \"the step is cancelled\"."}},"required":["retained","after"],"description":"Whether what `subject.symbol` (a map, set, cache, table, file) holds is still kept after `after` — false when that path removes or clears it."}},"required":["id","statement","subject","kind","expected"]}]}},"replies":{"description":"Leave it out. Review threads are retired: what failed is your failed list, and you fix it in the work. A past delivery keeps its replies.","maxItems":100,"type":"array","items":{"type":"object","properties":{"threadId":{"type":"string","pattern":"^T\\d{1,4}$","description":"A retired review thread id (`T1`, `T2`, …). Leave every thread field out."},"kind":{"type":"string","enum":["fixed","disagree","clarified"],"description":"How a past delivery answered a retired review thread."},"anchor":{"description":"Where a past fixed reply put the fix.","type":"string","minLength":1,"maxLength":300},"reason":{"description":"A past disagree reply's reason.","type":"string","minLength":1,"maxLength":500},"text":{"description":"A past clarified reply's text.","type":"string","minLength":1,"maxLength":600}},"required":["threadId","kind"]}},"weakestPoints":{"description":"Up to five places you are least sure of, one line each — where a reviewer should look first. Name the obligations they touch.","maxItems":5,"type":"array","items":{"type":"object","properties":{"text":{"type":"string","minLength":1,"maxLength":200,"description":"One line, at most 200 characters."},"obligationIds":{"description":"The obligations this is about (`<documentId>#<n>`), when it is about any.","maxItems":10,"type":"array","items":{"type":"string","minLength":3,"maxLength":90}}},"required":["text"]}},"answers":{"description":"Answers to the reviewer questions you were asked, by question id.","maxItems":10,"type":"array","items":{"type":"object","properties":{"questionId":{"type":"string","minLength":1,"maxLength":40,"description":"The id of the reviewer question you answer."},"text":{"type":"string","minLength":1,"maxLength":1000}},"required":["questionId","text"]}},"readyCheck":{"description":"Only when Rogo asked \"Are you ready to be reviewed on this?\" after an accepted submit: one entry per item it named — confirmed or changed, with the proof. Leave it out otherwise.","maxItems":1000,"type":"array","items":{"type":"object","properties":{"ref":{"type":"string","minLength":1,"maxLength":200,"description":"The item exactly as the ready-for-review question named it: an obligation id (`<documentId>#<n>`), a finding id (`c1`), a claim (`claim:<id>`), a symbol you introduce, an edited part, or `weakest-<n>`."},"outcome":{"type":"string","enum":["confirmed","changed"],"description":"confirmed: the evidence holds as submitted. changed: it did not, and you fixed the work or the claim in this resubmission."},"proof":{"type":"string","minLength":1,"maxLength":600,"description":"The quoted line (`path:line — text`) or the test name that shows it, or what you changed."}},"required":["ref","outcome","proof"]}},"depth":{"type":"string","const":"minimal"},"analyses":{"type":"object","properties":{"strideRows":{"description":"Only when the triage demands a threat model: each row resolves to a risk or a D-id.","type":"array","items":{"type":"object","properties":{"element":{"type":"string","minLength":1,"maxLength":120},"threat":{"type":"string","enum":["spoofing","tampering","repudiation","info_disclosure","dos","elevation"]},"scenario":{"type":"string","minLength":1,"maxLength":400},"resolution":{"oneOf":[{"type":"object","properties":{"kind":{"type":"string","const":"mitigation"},"text":{"type":"string","minLength":1,"maxLength":400}},"required":["kind","text"]},{"type":"object","properties":{"kind":{"type":"string","const":"accepted_risk"},"riskId":{"type":"string","minLength":1}},"required":["kind","riskId"]},{"type":"object","properties":{"kind":{"type":"string","const":"derived_requirement"},"requirementId":{"type":"string","pattern":"^D\\d+$"}},"required":["kind","requirementId"]}]}},"required":["element","threat","scenario","resolution"]}},"failureMatrix":{"description":"Only when the triage demands failure modes: one row per dependency whose failure behaviour the change affects.","type":"array","items":{"type":"object","properties":{"dependency":{"type":"string","minLength":1,"maxLength":120,"description":"A dependency whose failure behaviour this change affects — one row each."},"behavior":{"type":"string","minLength":1,"maxLength":400,"description":"What the change does when that dependency fails, in a sentence or two."},"mode":{"description":"Optional: the one failure mode the row is about, when only one matters.","type":"string","enum":["timeout","error","partial_failure"]},"resolution":{"description":"Optional: a case that must hold resolves to the derived requirement (D-id) its spec proves; an accepted one to a risk of the high-level design's register, by id.","oneOf":[{"type":"object","properties":{"kind":{"type":"string","const":"mitigation"},"text":{"type":"string","minLength":1,"maxLength":400}},"required":["kind","text"]},{"type":"object","properties":{"kind":{"type":"string","const":"accepted_risk"},"riskId":{"type":"string","minLength":1}},"required":["kind","riskId"]},{"type":"object","properties":{"kind":{"type":"string","const":"derived_requirement"},"requirementId":{"type":"string","pattern":"^D\\d+$"}},"required":["kind","requirementId"]}]}},"required":["dependency","behavior"]}},"capacityMath":{"description":"Only when the triage demands capacity: arithmetic with cited inputs.","type":"array","items":{"type":"object","properties":{"quantity":{"type":"string","minLength":1,"maxLength":120},"formula":{"type":"string","minLength":1,"maxLength":300},"inputs":{"minItems":1,"type":"array","items":{"type":"object","properties":{"name":{"type":"string","maxLength":80},"value":{"type":"string","maxLength":80},"source":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300},"line":{"type":"integer","exclusiveMinimum":0,"maximum":9007199254740991},"justification":{"type":"string","minLength":1,"maxLength":300},"symbol":{"description":"The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.","type":"string","minLength":3,"maxLength":200,"pattern":"^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"},"proposed":{"description":"true when this design introduces `symbol`: the gate does not look for it.","type":"boolean"}},"required":["path","justification"]}},"required":["name","value","source"]}},"result":{"type":"string","minLength":1,"maxLength":120},"headroom":{"type":"string","maxLength":200}},"required":["quantity","formula","inputs","result"]}}}}},"required":["summary","narrative","files","functionalAreas","depth"]}]}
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
  "oneOf": [
    {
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
          "description": "The detail in facts, one per entry — what the files and artifacts below add up to. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."
        },
        "narrative": {
          "type": "string",
          "minLength": 1,
          "maxLength": 60000
        },
        "diagrams": {
          "default": [],
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "title": {
                "type": "string",
                "maxLength": 120
              },
              "mermaid": {
                "type": "string",
                "minLength": 1,
                "maxLength": 4000
              }
            },
            "required": [
              "title",
              "mermaid"
            ]
          }
        },
        "files": {
          "minItems": 1,
          "maxItems": 400,
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "path": {
                "type": "string",
                "minLength": 1,
                "maxLength": 300,
                "description": "Repo-root-relative path of the file."
              },
              "status": {
                "type": "string",
                "enum": [
                  "existing",
                  "new",
                  "removed"
                ]
              },
              "components": {
                "minItems": 1,
                "maxItems": 30,
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^P\\d+$",
                  "description": "This component's key — P1, P2, … in the order the components are listed, each used once. The high-level design's views name the component by it."
                },
                "description": "The high-level components this serves, by their keys in the approved high-level design (P1, P2, …). Never a component of your own."
              },
              "areas": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 64
                }
              },
              "change": {
                "minItems": 1,
                "maxItems": 7,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 600
                },
                "description": "What changes here and why, one fact per entry — the concrete change, not the reason the component exists. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."
              },
              "satisfies": {
                "default": [],
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^[RD]\\d+$"
                }
              },
              "citations": {
                "default": [],
                "description": "For an existing or removed file: what in it the change touches, with `symbol` where it names one. A new file cites nothing.",
                "maxItems": 20,
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "path": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "line": {
                      "type": "integer",
                      "exclusiveMinimum": 0,
                      "maximum": 9007199254740991
                    },
                    "justification": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "symbol": {
                      "description": "The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.",
                      "type": "string",
                      "minLength": 3,
                      "maxLength": 200,
                      "pattern": "^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"
                    },
                    "proposed": {
                      "description": "true when this design introduces `symbol`: the gate does not look for it.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "path",
                    "justification"
                  ]
                }
              }
            },
            "required": [
              "path",
              "status",
              "components",
              "change"
            ]
          },
          "description": "Every file the change touches, once each: existing, new or removed, the high-level components it serves and the functional areas it lands in. No phases, no order."
        },
        "otherArtifacts": {
          "default": [],
          "description": "What is not a path — each named once by kind and name.",
          "maxItems": 100,
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "migration",
                  "setting",
                  "env",
                  "seed",
                  "assignment",
                  "dependency",
                  "doc",
                  "other"
                ]
              },
              "name": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200,
                "description": "The artifact as it is named: the setting key, the variable, the package."
              },
              "change": {
                "minItems": 1,
                "maxItems": 7,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 600
                },
                "description": "What changes here and why, one fact per entry — the concrete change, not the reason the component exists. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."
              },
              "components": {
                "minItems": 1,
                "maxItems": 30,
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^P\\d+$",
                  "description": "This component's key — P1, P2, … in the order the components are listed, each used once. The high-level design's views name the component by it."
                },
                "description": "The high-level components this serves, by their keys in the approved high-level design (P1, P2, …). Never a component of your own."
              },
              "areas": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 64
                }
              }
            },
            "required": [
              "kind",
              "name",
              "change",
              "components"
            ]
          }
        },
        "functionalAreas": {
          "minItems": 1,
          "maxItems": 64,
          "type": "array",
          "items": {
            "oneOf": [
              {
                "type": "object",
                "properties": {
                  "status": {
                    "type": "string",
                    "const": "existing"
                  },
                  "functionalAreaId": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 64,
                    "description": "An id the repository's code map declares, at any depth, or 'unmapped' when no functional area fits."
                  },
                  "role": {
                    "type": "string",
                    "enum": [
                      "primary",
                      "touched"
                    ],
                    "description": "primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 600
                  },
                  "unusedReason": {
                    "description": "Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  }
                },
                "required": [
                  "status",
                  "functionalAreaId",
                  "role",
                  "reason"
                ]
              },
              {
                "type": "object",
                "properties": {
                  "status": {
                    "type": "string",
                    "const": "new"
                  },
                  "functionalAreaId": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 64,
                    "description": "The new functional area id: kebab-case, declared nowhere in the map yet."
                  },
                  "role": {
                    "type": "string",
                    "enum": [
                      "primary",
                      "touched"
                    ],
                    "description": "primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 600
                  },
                  "unusedReason": {
                    "description": "Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  },
                  "name": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120
                  },
                  "purpose": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 500
                  },
                  "parent": {
                    "description": "The functional parent, by id — a declared one or another new entry. Left out: top-level.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 64
                  },
                  "crossCutting": {
                    "default": false,
                    "type": "boolean"
                  },
                  "dir": {
                    "description": "The folder that is its code, repo-root-relative; its `_rogo/policy.yaml` goes there.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  },
                  "coversSubfolders": {
                    "type": "boolean"
                  },
                  "sensitivity": {
                    "type": "string",
                    "enum": [
                      "normal",
                      "human-required",
                      "critical"
                    ]
                  },
                  "rigor": {
                    "type": "string",
                    "enum": [
                      "minimal",
                      "full"
                    ]
                  },
                  "maturity": {
                    "type": "string",
                    "enum": [
                      "greenfield",
                      "mature",
                      "legacy",
                      "deprecated"
                    ]
                  },
                  "contractSurface": {
                    "type": "boolean"
                  },
                  "risk": {
                    "type": "string",
                    "enum": [
                      "low",
                      "medium",
                      "high"
                    ]
                  },
                  "proposed": {
                    "type": "boolean",
                    "const": true
                  },
                  "folders": {
                    "maxItems": 16,
                    "type": "array",
                    "items": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    }
                  },
                  "files": {
                    "maxItems": 200,
                    "type": "array",
                    "items": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 500
                    }
                  }
                },
                "required": [
                  "status",
                  "functionalAreaId",
                  "role",
                  "reason",
                  "name",
                  "purpose"
                ]
              },
              {
                "type": "object",
                "properties": {
                  "status": {
                    "type": "string",
                    "const": "amend"
                  },
                  "functionalAreaId": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 64,
                    "description": "The declared functional area amended."
                  },
                  "role": {
                    "type": "string",
                    "enum": [
                      "primary",
                      "touched"
                    ],
                    "description": "primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 600
                  },
                  "unusedReason": {
                    "description": "Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  },
                  "dir": {
                    "description": "The folder the folder fields are set on, which also comes to point at it. Left out: its one folder.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  },
                  "changes": {
                    "default": {},
                    "type": "object",
                    "properties": {
                      "name": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 120
                      },
                      "purpose": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 500
                      },
                      "parent": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 64
                      },
                      "crossCutting": {
                        "type": "boolean"
                      },
                      "coversSubfolders": {
                        "type": "boolean"
                      },
                      "sensitivity": {
                        "type": "string",
                        "enum": [
                          "normal",
                          "human-required",
                          "critical"
                        ]
                      },
                      "rigor": {
                        "type": "string",
                        "enum": [
                          "minimal",
                          "full"
                        ]
                      },
                      "maturity": {
                        "type": "string",
                        "enum": [
                          "greenfield",
                          "mature",
                          "legacy",
                          "deprecated"
                        ]
                      },
                      "contractSurface": {
                        "type": "boolean"
                      },
                      "risk": {
                        "type": "string",
                        "enum": [
                          "low",
                          "medium",
                          "high"
                        ]
                      }
                    }
                  }
                },
                "required": [
                  "status",
                  "functionalAreaId",
                  "role",
                  "reason"
                ]
              }
            ]
          },
          "description": "The functional area list as the detail leaves it: the high-level design's entries, each new one placed (`dir`, its folder) — every file and artifact lands in an entry here. An entry no file or artifact names carries an `unusedReason`. A new or amended functional area the high-level design did not list is the high-level design's to add: raise an open question."
        },
        "droppedFunctionalAreas": {
          "default": [],
          "description": "Entries of the incoming list the detail drops, each with why.",
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "functionalAreaId": {
                "type": "string",
                "minLength": 1,
                "maxLength": 64
              },
              "reason": {
                "type": "string",
                "minLength": 1,
                "maxLength": 600
              }
            },
            "required": [
              "functionalAreaId",
              "reason"
            ]
          }
        },
        "interfaceChanges": {
          "default": [],
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "name": {
                "type": "string",
                "maxLength": 120
              },
              "change": {
                "type": "string",
                "maxLength": 400
              },
              "citations": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "path": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "line": {
                      "type": "integer",
                      "exclusiveMinimum": 0,
                      "maximum": 9007199254740991
                    },
                    "justification": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "symbol": {
                      "description": "The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.",
                      "type": "string",
                      "minLength": 3,
                      "maxLength": 200,
                      "pattern": "^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"
                    },
                    "proposed": {
                      "description": "true when this design introduces `symbol`: the gate does not look for it.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "path",
                    "justification"
                  ]
                }
              },
              "databaseTarget": {
                "description": "The exact model or schema-qualified table this change edits, including a proposed new entity. Name the Prisma schema file and model, or the SQL schema and table; never guess from prose. Used for the factual overlap collision floor.",
                "oneOf": [
                  {
                    "type": "object",
                    "properties": {
                      "kind": {
                        "type": "string",
                        "const": "prisma_model"
                      },
                      "path": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 300
                      },
                      "model": {
                        "type": "string",
                        "pattern": "^[A-Za-z_]\\w*$"
                      }
                    },
                    "required": [
                      "kind",
                      "path",
                      "model"
                    ]
                  },
                  {
                    "type": "object",
                    "properties": {
                      "kind": {
                        "type": "string",
                        "const": "sql_table"
                      },
                      "schema": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 120
                      },
                      "table": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 120
                      }
                    },
                    "required": [
                      "kind",
                      "schema",
                      "table"
                    ]
                  }
                ]
              },
              "realises": {
                "description": "The high-level design's interface this makes concrete, by its id (I1, I2, …). An interface the high-level design does not name is an open question, never a new id.",
                "type": "string",
                "pattern": "^I\\d+$"
              }
            },
            "required": [
              "name",
              "change",
              "citations"
            ]
          }
        },
        "dataModelChanges": {
          "default": [],
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "name": {
                "type": "string",
                "maxLength": 120
              },
              "change": {
                "type": "string",
                "maxLength": 400
              },
              "citations": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "path": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "line": {
                      "type": "integer",
                      "exclusiveMinimum": 0,
                      "maximum": 9007199254740991
                    },
                    "justification": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "symbol": {
                      "description": "The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.",
                      "type": "string",
                      "minLength": 3,
                      "maxLength": 200,
                      "pattern": "^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"
                    },
                    "proposed": {
                      "description": "true when this design introduces `symbol`: the gate does not look for it.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "path",
                    "justification"
                  ]
                }
              },
              "databaseTarget": {
                "description": "The exact model or schema-qualified table this change edits, including a proposed new entity. Name the Prisma schema file and model, or the SQL schema and table; never guess from prose. Used for the factual overlap collision floor.",
                "oneOf": [
                  {
                    "type": "object",
                    "properties": {
                      "kind": {
                        "type": "string",
                        "const": "prisma_model"
                      },
                      "path": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 300
                      },
                      "model": {
                        "type": "string",
                        "pattern": "^[A-Za-z_]\\w*$"
                      }
                    },
                    "required": [
                      "kind",
                      "path",
                      "model"
                    ]
                  },
                  {
                    "type": "object",
                    "properties": {
                      "kind": {
                        "type": "string",
                        "const": "sql_table"
                      },
                      "schema": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 120
                      },
                      "table": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 120
                      }
                    },
                    "required": [
                      "kind",
                      "schema",
                      "table"
                    ]
                  }
                ]
              },
              "realises": {
                "description": "The high-level design's interface this makes concrete, by its id (I1, I2, …). An interface the high-level design does not name is an open question, never a new id.",
                "type": "string",
                "pattern": "^I\\d+$"
              }
            },
            "required": [
              "name",
              "change",
              "citations"
            ]
          }
        },
        "verification": {
          "default": [],
          "description": "One entry per requirement id the high-level components satisfy (R-ids and D-ids) — how it will be shown satisfied and by which spec. One you cannot classify is an open question naming it instead.",
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "requirementId": {
                "type": "string",
                "pattern": "^[RD]\\d+$"
              },
              "method": {
                "type": "string",
                "enum": [
                  "test",
                  "analysis",
                  "inspection",
                  "demonstration"
                ]
              },
              "shape": {
                "type": "string",
                "enum": [
                  "example",
                  "invariant",
                  "protocol",
                  "lifecycle"
                ]
              },
              "strategy": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400
              },
              "specs": {
                "default": [],
                "description": "The spec files that will show it, repo-root-relative; listed in `files` too.",
                "maxItems": 20,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "cases": {
                "description": "The tests that show the requirement holds, each as the title its test will carry: one short sentence a case. The developer writes a test with exactly that title in one of `specs`. Owed where `method` is `test`.",
                "maxItems": 12,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 200
                }
              }
            },
            "required": [
              "requirementId",
              "method",
              "shape",
              "strategy"
            ]
          }
        },
        "openQuestions": {
          "default": [],
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "question": {
                "type": "string",
                "minLength": 1,
                "maxLength": 300
              },
              "owner": {
                "type": "string",
                "enum": [
                  "requester",
                  "design",
                  "operator"
                ]
              },
              "blocking": {
                "type": "boolean"
              },
              "requirementId": {
                "type": "string",
                "pattern": "^[RD]\\d+$"
              }
            },
            "required": [
              "question",
              "owner",
              "blocking"
            ]
          }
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
          "description": "What exists today that the design relies on — every statement about how existing code, configuration or docs behave, one claim each. The narrative cites them as `claim:<id>`; it never states current behaviour on its own.",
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
        "depth": {
          "type": "string",
          "const": "full"
        },
        "analyses": {
          "type": "object",
          "properties": {
            "strideRows": {
              "description": "Only when the triage demands a threat model: each row resolves to a risk or a D-id.",
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "element": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120
                  },
                  "threat": {
                    "type": "string",
                    "enum": [
                      "spoofing",
                      "tampering",
                      "repudiation",
                      "info_disclosure",
                      "dos",
                      "elevation"
                    ]
                  },
                  "scenario": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 400
                  },
                  "resolution": {
                    "oneOf": [
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "mitigation"
                          },
                          "text": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 400
                          }
                        },
                        "required": [
                          "kind",
                          "text"
                        ]
                      },
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "accepted_risk"
                          },
                          "riskId": {
                            "type": "string",
                            "minLength": 1
                          }
                        },
                        "required": [
                          "kind",
                          "riskId"
                        ]
                      },
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "derived_requirement"
                          },
                          "requirementId": {
                            "type": "string",
                            "pattern": "^D\\d+$"
                          }
                        },
                        "required": [
                          "kind",
                          "requirementId"
                        ]
                      }
                    ]
                  }
                },
                "required": [
                  "element",
                  "threat",
                  "scenario",
                  "resolution"
                ]
              }
            },
            "failureMatrix": {
              "description": "Only when the triage demands failure modes: one row per dependency whose failure behaviour the change affects.",
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "dependency": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120,
                    "description": "A dependency whose failure behaviour this change affects — one row each."
                  },
                  "behavior": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 400,
                    "description": "What the change does when that dependency fails, in a sentence or two."
                  },
                  "mode": {
                    "description": "Optional: the one failure mode the row is about, when only one matters.",
                    "type": "string",
                    "enum": [
                      "timeout",
                      "error",
                      "partial_failure"
                    ]
                  },
                  "resolution": {
                    "description": "Optional: a case that must hold resolves to the derived requirement (D-id) its spec proves; an accepted one to a risk of the high-level design's register, by id.",
                    "oneOf": [
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "mitigation"
                          },
                          "text": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 400
                          }
                        },
                        "required": [
                          "kind",
                          "text"
                        ]
                      },
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "accepted_risk"
                          },
                          "riskId": {
                            "type": "string",
                            "minLength": 1
                          }
                        },
                        "required": [
                          "kind",
                          "riskId"
                        ]
                      },
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "derived_requirement"
                          },
                          "requirementId": {
                            "type": "string",
                            "pattern": "^D\\d+$"
                          }
                        },
                        "required": [
                          "kind",
                          "requirementId"
                        ]
                      }
                    ]
                  }
                },
                "required": [
                  "dependency",
                  "behavior"
                ]
              }
            },
            "capacityMath": {
              "description": "Only when the triage demands capacity: arithmetic with cited inputs.",
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "quantity": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120
                  },
                  "formula": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  },
                  "inputs": {
                    "minItems": 1,
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "name": {
                          "type": "string",
                          "maxLength": 80
                        },
                        "value": {
                          "type": "string",
                          "maxLength": 80
                        },
                        "source": {
                          "type": "object",
                          "properties": {
                            "path": {
                              "type": "string",
                              "minLength": 1,
                              "maxLength": 300
                            },
                            "line": {
                              "type": "integer",
                              "exclusiveMinimum": 0,
                              "maximum": 9007199254740991
                            },
                            "justification": {
                              "type": "string",
                              "minLength": 1,
                              "maxLength": 300
                            },
                            "symbol": {
                              "description": "The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.",
                              "type": "string",
                              "minLength": 3,
                              "maxLength": 200,
                              "pattern": "^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"
                            },
                            "proposed": {
                              "description": "true when this design introduces `symbol`: the gate does not look for it.",
                              "type": "boolean"
                            }
                          },
                          "required": [
                            "path",
                            "justification"
                          ]
                        }
                      },
                      "required": [
                        "name",
                        "value",
                        "source"
                      ]
                    }
                  },
                  "result": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120
                  },
                  "headroom": {
                    "type": "string",
                    "maxLength": 200
                  }
                },
                "required": [
                  "quantity",
                  "formula",
                  "inputs",
                  "result"
                ]
              }
            }
          }
        }
      },
      "required": [
        "summary",
        "narrative",
        "files",
        "functionalAreas",
        "depth",
        "analyses"
      ]
    },
    {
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
          "description": "The detail in facts, one per entry — what the files and artifacts below add up to. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."
        },
        "narrative": {
          "type": "string",
          "minLength": 1,
          "maxLength": 60000
        },
        "diagrams": {
          "default": [],
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "title": {
                "type": "string",
                "maxLength": 120
              },
              "mermaid": {
                "type": "string",
                "minLength": 1,
                "maxLength": 4000
              }
            },
            "required": [
              "title",
              "mermaid"
            ]
          }
        },
        "files": {
          "minItems": 1,
          "maxItems": 400,
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "path": {
                "type": "string",
                "minLength": 1,
                "maxLength": 300,
                "description": "Repo-root-relative path of the file."
              },
              "status": {
                "type": "string",
                "enum": [
                  "existing",
                  "new",
                  "removed"
                ]
              },
              "components": {
                "minItems": 1,
                "maxItems": 30,
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^P\\d+$",
                  "description": "This component's key — P1, P2, … in the order the components are listed, each used once. The high-level design's views name the component by it."
                },
                "description": "The high-level components this serves, by their keys in the approved high-level design (P1, P2, …). Never a component of your own."
              },
              "areas": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 64
                }
              },
              "change": {
                "minItems": 1,
                "maxItems": 7,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 600
                },
                "description": "What changes here and why, one fact per entry — the concrete change, not the reason the component exists. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."
              },
              "satisfies": {
                "default": [],
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^[RD]\\d+$"
                }
              },
              "citations": {
                "default": [],
                "description": "For an existing or removed file: what in it the change touches, with `symbol` where it names one. A new file cites nothing.",
                "maxItems": 20,
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "path": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "line": {
                      "type": "integer",
                      "exclusiveMinimum": 0,
                      "maximum": 9007199254740991
                    },
                    "justification": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "symbol": {
                      "description": "The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.",
                      "type": "string",
                      "minLength": 3,
                      "maxLength": 200,
                      "pattern": "^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"
                    },
                    "proposed": {
                      "description": "true when this design introduces `symbol`: the gate does not look for it.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "path",
                    "justification"
                  ]
                }
              }
            },
            "required": [
              "path",
              "status",
              "components",
              "change"
            ]
          },
          "description": "Every file the change touches, once each: existing, new or removed, the high-level components it serves and the functional areas it lands in. No phases, no order."
        },
        "otherArtifacts": {
          "default": [],
          "description": "What is not a path — each named once by kind and name.",
          "maxItems": 100,
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "migration",
                  "setting",
                  "env",
                  "seed",
                  "assignment",
                  "dependency",
                  "doc",
                  "other"
                ]
              },
              "name": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200,
                "description": "The artifact as it is named: the setting key, the variable, the package."
              },
              "change": {
                "minItems": 1,
                "maxItems": 7,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 600
                },
                "description": "What changes here and why, one fact per entry — the concrete change, not the reason the component exists. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."
              },
              "components": {
                "minItems": 1,
                "maxItems": 30,
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^P\\d+$",
                  "description": "This component's key — P1, P2, … in the order the components are listed, each used once. The high-level design's views name the component by it."
                },
                "description": "The high-level components this serves, by their keys in the approved high-level design (P1, P2, …). Never a component of your own."
              },
              "areas": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 64
                }
              }
            },
            "required": [
              "kind",
              "name",
              "change",
              "components"
            ]
          }
        },
        "functionalAreas": {
          "minItems": 1,
          "maxItems": 64,
          "type": "array",
          "items": {
            "oneOf": [
              {
                "type": "object",
                "properties": {
                  "status": {
                    "type": "string",
                    "const": "existing"
                  },
                  "functionalAreaId": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 64,
                    "description": "An id the repository's code map declares, at any depth, or 'unmapped' when no functional area fits."
                  },
                  "role": {
                    "type": "string",
                    "enum": [
                      "primary",
                      "touched"
                    ],
                    "description": "primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 600
                  },
                  "unusedReason": {
                    "description": "Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  }
                },
                "required": [
                  "status",
                  "functionalAreaId",
                  "role",
                  "reason"
                ]
              },
              {
                "type": "object",
                "properties": {
                  "status": {
                    "type": "string",
                    "const": "new"
                  },
                  "functionalAreaId": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 64,
                    "description": "The new functional area id: kebab-case, declared nowhere in the map yet."
                  },
                  "role": {
                    "type": "string",
                    "enum": [
                      "primary",
                      "touched"
                    ],
                    "description": "primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 600
                  },
                  "unusedReason": {
                    "description": "Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  },
                  "name": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120
                  },
                  "purpose": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 500
                  },
                  "parent": {
                    "description": "The functional parent, by id — a declared one or another new entry. Left out: top-level.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 64
                  },
                  "crossCutting": {
                    "default": false,
                    "type": "boolean"
                  },
                  "dir": {
                    "description": "The folder that is its code, repo-root-relative; its `_rogo/policy.yaml` goes there.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  },
                  "coversSubfolders": {
                    "type": "boolean"
                  },
                  "sensitivity": {
                    "type": "string",
                    "enum": [
                      "normal",
                      "human-required",
                      "critical"
                    ]
                  },
                  "rigor": {
                    "type": "string",
                    "enum": [
                      "minimal",
                      "full"
                    ]
                  },
                  "maturity": {
                    "type": "string",
                    "enum": [
                      "greenfield",
                      "mature",
                      "legacy",
                      "deprecated"
                    ]
                  },
                  "contractSurface": {
                    "type": "boolean"
                  },
                  "risk": {
                    "type": "string",
                    "enum": [
                      "low",
                      "medium",
                      "high"
                    ]
                  },
                  "proposed": {
                    "type": "boolean",
                    "const": true
                  },
                  "folders": {
                    "maxItems": 16,
                    "type": "array",
                    "items": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    }
                  },
                  "files": {
                    "maxItems": 200,
                    "type": "array",
                    "items": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 500
                    }
                  }
                },
                "required": [
                  "status",
                  "functionalAreaId",
                  "role",
                  "reason",
                  "name",
                  "purpose"
                ]
              },
              {
                "type": "object",
                "properties": {
                  "status": {
                    "type": "string",
                    "const": "amend"
                  },
                  "functionalAreaId": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 64,
                    "description": "The declared functional area amended."
                  },
                  "role": {
                    "type": "string",
                    "enum": [
                      "primary",
                      "touched"
                    ],
                    "description": "primary: a functional area this change is ABOUT (at least one). touched: the change reaches into it — a caller, a shared type, a test — but it is not what the change is about."
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 600
                  },
                  "unusedReason": {
                    "description": "Only when no file this change touches lands directly in this functional area: why it is on the list anyway. Left out, an unused entry is refused.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  },
                  "dir": {
                    "description": "The folder the folder fields are set on, which also comes to point at it. Left out: its one folder.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  },
                  "changes": {
                    "default": {},
                    "type": "object",
                    "properties": {
                      "name": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 120
                      },
                      "purpose": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 500
                      },
                      "parent": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 64
                      },
                      "crossCutting": {
                        "type": "boolean"
                      },
                      "coversSubfolders": {
                        "type": "boolean"
                      },
                      "sensitivity": {
                        "type": "string",
                        "enum": [
                          "normal",
                          "human-required",
                          "critical"
                        ]
                      },
                      "rigor": {
                        "type": "string",
                        "enum": [
                          "minimal",
                          "full"
                        ]
                      },
                      "maturity": {
                        "type": "string",
                        "enum": [
                          "greenfield",
                          "mature",
                          "legacy",
                          "deprecated"
                        ]
                      },
                      "contractSurface": {
                        "type": "boolean"
                      },
                      "risk": {
                        "type": "string",
                        "enum": [
                          "low",
                          "medium",
                          "high"
                        ]
                      }
                    }
                  }
                },
                "required": [
                  "status",
                  "functionalAreaId",
                  "role",
                  "reason"
                ]
              }
            ]
          },
          "description": "The functional area list as the detail leaves it: the high-level design's entries, each new one placed (`dir`, its folder) — every file and artifact lands in an entry here. An entry no file or artifact names carries an `unusedReason`. A new or amended functional area the high-level design did not list is the high-level design's to add: raise an open question."
        },
        "droppedFunctionalAreas": {
          "default": [],
          "description": "Entries of the incoming list the detail drops, each with why.",
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "functionalAreaId": {
                "type": "string",
                "minLength": 1,
                "maxLength": 64
              },
              "reason": {
                "type": "string",
                "minLength": 1,
                "maxLength": 600
              }
            },
            "required": [
              "functionalAreaId",
              "reason"
            ]
          }
        },
        "interfaceChanges": {
          "default": [],
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "name": {
                "type": "string",
                "maxLength": 120
              },
              "change": {
                "type": "string",
                "maxLength": 400
              },
              "citations": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "path": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "line": {
                      "type": "integer",
                      "exclusiveMinimum": 0,
                      "maximum": 9007199254740991
                    },
                    "justification": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "symbol": {
                      "description": "The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.",
                      "type": "string",
                      "minLength": 3,
                      "maxLength": 200,
                      "pattern": "^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"
                    },
                    "proposed": {
                      "description": "true when this design introduces `symbol`: the gate does not look for it.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "path",
                    "justification"
                  ]
                }
              },
              "databaseTarget": {
                "description": "The exact model or schema-qualified table this change edits, including a proposed new entity. Name the Prisma schema file and model, or the SQL schema and table; never guess from prose. Used for the factual overlap collision floor.",
                "oneOf": [
                  {
                    "type": "object",
                    "properties": {
                      "kind": {
                        "type": "string",
                        "const": "prisma_model"
                      },
                      "path": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 300
                      },
                      "model": {
                        "type": "string",
                        "pattern": "^[A-Za-z_]\\w*$"
                      }
                    },
                    "required": [
                      "kind",
                      "path",
                      "model"
                    ]
                  },
                  {
                    "type": "object",
                    "properties": {
                      "kind": {
                        "type": "string",
                        "const": "sql_table"
                      },
                      "schema": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 120
                      },
                      "table": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 120
                      }
                    },
                    "required": [
                      "kind",
                      "schema",
                      "table"
                    ]
                  }
                ]
              },
              "realises": {
                "description": "The high-level design's interface this makes concrete, by its id (I1, I2, …). An interface the high-level design does not name is an open question, never a new id.",
                "type": "string",
                "pattern": "^I\\d+$"
              }
            },
            "required": [
              "name",
              "change",
              "citations"
            ]
          }
        },
        "dataModelChanges": {
          "default": [],
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "name": {
                "type": "string",
                "maxLength": 120
              },
              "change": {
                "type": "string",
                "maxLength": 400
              },
              "citations": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "path": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "line": {
                      "type": "integer",
                      "exclusiveMinimum": 0,
                      "maximum": 9007199254740991
                    },
                    "justification": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 300
                    },
                    "symbol": {
                      "description": "The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.",
                      "type": "string",
                      "minLength": 3,
                      "maxLength": 200,
                      "pattern": "^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"
                    },
                    "proposed": {
                      "description": "true when this design introduces `symbol`: the gate does not look for it.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "path",
                    "justification"
                  ]
                }
              },
              "databaseTarget": {
                "description": "The exact model or schema-qualified table this change edits, including a proposed new entity. Name the Prisma schema file and model, or the SQL schema and table; never guess from prose. Used for the factual overlap collision floor.",
                "oneOf": [
                  {
                    "type": "object",
                    "properties": {
                      "kind": {
                        "type": "string",
                        "const": "prisma_model"
                      },
                      "path": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 300
                      },
                      "model": {
                        "type": "string",
                        "pattern": "^[A-Za-z_]\\w*$"
                      }
                    },
                    "required": [
                      "kind",
                      "path",
                      "model"
                    ]
                  },
                  {
                    "type": "object",
                    "properties": {
                      "kind": {
                        "type": "string",
                        "const": "sql_table"
                      },
                      "schema": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 120
                      },
                      "table": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 120
                      }
                    },
                    "required": [
                      "kind",
                      "schema",
                      "table"
                    ]
                  }
                ]
              },
              "realises": {
                "description": "The high-level design's interface this makes concrete, by its id (I1, I2, …). An interface the high-level design does not name is an open question, never a new id.",
                "type": "string",
                "pattern": "^I\\d+$"
              }
            },
            "required": [
              "name",
              "change",
              "citations"
            ]
          }
        },
        "verification": {
          "default": [],
          "description": "One entry per requirement id the high-level components satisfy (R-ids and D-ids) — how it will be shown satisfied and by which spec. One you cannot classify is an open question naming it instead.",
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "requirementId": {
                "type": "string",
                "pattern": "^[RD]\\d+$"
              },
              "method": {
                "type": "string",
                "enum": [
                  "test",
                  "analysis",
                  "inspection",
                  "demonstration"
                ]
              },
              "shape": {
                "type": "string",
                "enum": [
                  "example",
                  "invariant",
                  "protocol",
                  "lifecycle"
                ]
              },
              "strategy": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400
              },
              "specs": {
                "default": [],
                "description": "The spec files that will show it, repo-root-relative; listed in `files` too.",
                "maxItems": 20,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 300
                }
              },
              "cases": {
                "description": "The tests that show the requirement holds, each as the title its test will carry: one short sentence a case. The developer writes a test with exactly that title in one of `specs`. Owed where `method` is `test`.",
                "maxItems": 12,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 200
                }
              }
            },
            "required": [
              "requirementId",
              "method",
              "shape",
              "strategy"
            ]
          }
        },
        "openQuestions": {
          "default": [],
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "question": {
                "type": "string",
                "minLength": 1,
                "maxLength": 300
              },
              "owner": {
                "type": "string",
                "enum": [
                  "requester",
                  "design",
                  "operator"
                ]
              },
              "blocking": {
                "type": "boolean"
              },
              "requirementId": {
                "type": "string",
                "pattern": "^[RD]\\d+$"
              }
            },
            "required": [
              "question",
              "owner",
              "blocking"
            ]
          }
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
          "description": "What exists today that the design relies on — every statement about how existing code, configuration or docs behave, one claim each. The narrative cites them as `claim:<id>`; it never states current behaviour on its own.",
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
        "depth": {
          "type": "string",
          "const": "minimal"
        },
        "analyses": {
          "type": "object",
          "properties": {
            "strideRows": {
              "description": "Only when the triage demands a threat model: each row resolves to a risk or a D-id.",
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "element": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120
                  },
                  "threat": {
                    "type": "string",
                    "enum": [
                      "spoofing",
                      "tampering",
                      "repudiation",
                      "info_disclosure",
                      "dos",
                      "elevation"
                    ]
                  },
                  "scenario": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 400
                  },
                  "resolution": {
                    "oneOf": [
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "mitigation"
                          },
                          "text": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 400
                          }
                        },
                        "required": [
                          "kind",
                          "text"
                        ]
                      },
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "accepted_risk"
                          },
                          "riskId": {
                            "type": "string",
                            "minLength": 1
                          }
                        },
                        "required": [
                          "kind",
                          "riskId"
                        ]
                      },
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "derived_requirement"
                          },
                          "requirementId": {
                            "type": "string",
                            "pattern": "^D\\d+$"
                          }
                        },
                        "required": [
                          "kind",
                          "requirementId"
                        ]
                      }
                    ]
                  }
                },
                "required": [
                  "element",
                  "threat",
                  "scenario",
                  "resolution"
                ]
              }
            },
            "failureMatrix": {
              "description": "Only when the triage demands failure modes: one row per dependency whose failure behaviour the change affects.",
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "dependency": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120,
                    "description": "A dependency whose failure behaviour this change affects — one row each."
                  },
                  "behavior": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 400,
                    "description": "What the change does when that dependency fails, in a sentence or two."
                  },
                  "mode": {
                    "description": "Optional: the one failure mode the row is about, when only one matters.",
                    "type": "string",
                    "enum": [
                      "timeout",
                      "error",
                      "partial_failure"
                    ]
                  },
                  "resolution": {
                    "description": "Optional: a case that must hold resolves to the derived requirement (D-id) its spec proves; an accepted one to a risk of the high-level design's register, by id.",
                    "oneOf": [
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "mitigation"
                          },
                          "text": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 400
                          }
                        },
                        "required": [
                          "kind",
                          "text"
                        ]
                      },
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "accepted_risk"
                          },
                          "riskId": {
                            "type": "string",
                            "minLength": 1
                          }
                        },
                        "required": [
                          "kind",
                          "riskId"
                        ]
                      },
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string",
                            "const": "derived_requirement"
                          },
                          "requirementId": {
                            "type": "string",
                            "pattern": "^D\\d+$"
                          }
                        },
                        "required": [
                          "kind",
                          "requirementId"
                        ]
                      }
                    ]
                  }
                },
                "required": [
                  "dependency",
                  "behavior"
                ]
              }
            },
            "capacityMath": {
              "description": "Only when the triage demands capacity: arithmetic with cited inputs.",
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "quantity": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120
                  },
                  "formula": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 300
                  },
                  "inputs": {
                    "minItems": 1,
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "name": {
                          "type": "string",
                          "maxLength": 80
                        },
                        "value": {
                          "type": "string",
                          "maxLength": 80
                        },
                        "source": {
                          "type": "object",
                          "properties": {
                            "path": {
                              "type": "string",
                              "minLength": 1,
                              "maxLength": 300
                            },
                            "line": {
                              "type": "integer",
                              "exclusiveMinimum": 0,
                              "maximum": 9007199254740991
                            },
                            "justification": {
                              "type": "string",
                              "minLength": 1,
                              "maxLength": 300
                            },
                            "symbol": {
                              "description": "The event, function, field or limit the claim names, spelled as in `path`. The gate greps `path` for it outside comments and refuses the submit if absent: grep first.",
                              "type": "string",
                              "minLength": 3,
                              "maxLength": 200,
                              "pattern": "^[A-Za-z_$](?:[\\w$-]|\\.(?=[A-Za-z_$])|::(?=[A-Za-z_$])|#(?=[A-Za-z_$]))*$"
                            },
                            "proposed": {
                              "description": "true when this design introduces `symbol`: the gate does not look for it.",
                              "type": "boolean"
                            }
                          },
                          "required": [
                            "path",
                            "justification"
                          ]
                        }
                      },
                      "required": [
                        "name",
                        "value",
                        "source"
                      ]
                    }
                  },
                  "result": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120
                  },
                  "headroom": {
                    "type": "string",
                    "maxLength": 200
                  }
                },
                "required": [
                  "quantity",
                  "formula",
                  "inputs",
                  "result"
                ]
              }
            }
          }
        }
      },
      "required": [
        "summary",
        "narrative",
        "files",
        "functionalAreas",
        "depth"
      ]
    }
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

**arch.layering — Layering — routes, store, web client, one folder per area** (`_rogo/architecture/arch.layering.md`)
Scope: paths `server`, `src` — `not_applicable` only when this change is outside that scope.
> Place every new piece in one of the three layers named in Constraints AND in the folder of the functional area it serves, and say which. A new endpoint is a route in that area's server/<area>/routes.ts calling a store function; a new screen is a page in src/<area>/ calling that area's api.ts. A capability that fits no existing area gets a new folder with its own _rogo/policy.yaml.


## Summary

Ledgerly is three layers with one dependency direction, laid out one folder per
functional area. `server/store/db.ts` owns the file: loading, persisting, ids.
Each area's `server/<area>/store.ts` owns its records (`Client` in
`server/clients/store.ts`, `Invoice` in `server/invoices/store.ts`) and every
read and write of them. Each area's `server/<area>/routes.ts` owns its HTTP: it
validates input, calls store functions and shapes the JSON response;
`server/app.ts` only mounts the routers. `src/` is the React app; it reaches
the server only through `request()` in `src/api/request.ts`, called from the
area's own `src/<area>/api.ts`. The web build proxies `/api` to the server
(`vite.config.ts`), so the two never share code.

The folders are the code map: every area folder carries a `_rogo/policy.yaml`
naming the functional area it serves, and a folder without one belongs to no
area (see the root `_rogo/policy.yaml` for why the root claims nothing).

## Layout

| Area | Server | Web |
|---|---|---|
| Signing in | `server/auth/` | `src/auth/` |
| Clients | `server/clients/` | `src/clients/` |
| Invoices | `server/invoices/` | `src/invoices/` |
| Raising an invoice | `server/invoices/raising/` | `src/invoices/raising/` |
| Getting paid | `server/invoices/getting-paid/` | `src/invoices/getting-paid/` |
| Seeing what you are owed | `server/dashboard/` | `src/dashboard/` |
| Keeping your data (cross-cutting) | `server/store/`, `data/` | — |
| Amounts and currency (cross-cutting) | `server/amounts/` | `src/amounts/` |
| When something goes wrong (cross-cutting) | `server/errors/` | `src/errors/` |
| Look and feel (cross-cutting) | — | `src/ui/` |

Wiring stays outside every area on purpose: `server/index.ts`, `server/app.ts`,
`src/main.tsx`, `src/api/request.ts`, `index.html` and the configs.

## Constraints

1. **Only one file touches the disk.** Store functions use it, routes use store functions, and
   nobody else opens a file.
   - Only `server/store/db.ts` imports `node:fs`.
   - Store functions call `load()`, `persist()` and `newId()`; routes call store functions.
2. **Every store change is saved before returning.** A store function that changes the db without
   saving it has lost the change on restart.
   - Every store mutation calls `persist()` before returning.
3. **The web never imports server code.** The wire types are duplicated on purpose, per area, and a
   change to a record lands in both files in the same change.
   - Nothing under `src/` imports from `server/`.
   - `server/clients/store.ts` ↔ `src/clients/api.ts`.
   - `server/invoices/store.ts` ↔ `src/invoices/api.ts`.
4. **Pages and components never call the network directly.** They call their area's API module,
   which calls the one shared request function.
   - Pages and components never call `fetch`; they call their area's `api.ts`, which calls
     `request()`.
   - `request()` owns the JSON encoding, the bearer header (`src/auth/session.ts`) and the 401
     redirect.
5. **Routes and their tests live in their area.** Routes are registered in the area's own routes
   file and mounted when the app is built. Tests build the app in memory and sit next to the
   routes they cover.
   - Routes go on an express `Router` in the area's `routes.ts`, mounted in `createApp()`.
   - Tests build the app with `createApp()`, in `server/<area>/<area>.test.ts`.
6. **Building the app has no side effects.** Tests can build one app per case; only the entry
   point starts listening.
   - `createApp()` stays side-effect free.
   - Listening happens only in `server/index.ts`.

## Rationale

The repo is small enough that the layering is the whole architecture. Keeping
it lets a test build the app in memory, lets the web run against a mock, and
keeps the persistence format in one file. Laying the layers out per functional
area is what lets the code map say which area a file serves without a path
list: the folder is the scope.

**check.functional-area-list — The functional area list names every area the change reaches, and each new one is real** (`_rogo/checklists/functional-area-list.md`)
Scope: paths `_rogo` — `not_applicable` only when this change is outside that scope.
> Answer each item for the list as your detail refines it — every file lands in an entry, each new functional area has its folder — citing the Functional areas section of design/detailed-design.md.


## Items

Answer each item for the change request's functional area list as the design leaves it.

1. [must] **Every functional area the change reaches is listed.** Each functional area a component
   (or a file) lands in is on the list, as a touched entry with its reason.
   - That includes the shared type, the caller and the test the change has to touch.
2. [must] **A new functional area is not an existing one renamed.** No `new` entry describes what
   a declared functional area already does.
   - An existing one whose definition no longer holds is an `amend` entry, not a new one.
3. [must] **A new area is a capability with parent and folder.** A `new` entry names something a
   requester would ask for by name.
   - A capability of an existing functional area is its child (`parent`).
   - It has the folder that is its code (`dir`) once the detailed design places it.
4. [must] **Every floor an entry sets is justified.** Any floor a new or amended entry sets is
   justified by what the code does, and never lowers one.
   - The floors are `rigor` and `sensitivity`.
5. [explain] **Nothing is left unmapped, nothing is padded.** On a repository with a code map,
   every entry and component is mapped, and an entry nothing lands in says why it is listed.
   - No entry or component stays `unmapped`.
   - The reason goes in `unusedReason`.

## Why

The functional area list is the one place a change request says what it involves. The coder writes
its new functional areas into the code map — here the `_rogo/policy.yaml` in each new one's folder,
which defines it — in the phase the plan names, and the map then governs every later change in
that code: what an agent reads, how much process a change needs, whether it stayed in scope. The
gates refuse a list that is out of step with the code; these are the questions only a reviewer can
answer — whether an entry is real.

**rule.auth-on-every-route — Every data route requires the bearer token** (`_rogo/rules/rule.auth-on-every-route.md`)
Scope: paths `server` — `not_applicable` only when this change is outside that scope.
> Any new endpoint is designed behind requireAuth. If a design needs an unauthenticated route, name it and say why in the risks.


## Statement

Every `/api` route other than `/api/health` and `/api/auth/login` is registered
with the `requireAuth` middleware from `server/auth/auth.ts`.

## Why

`requireAuth` is the only thing between the network and the invoice data. The
token is a placeholder (see README, Known limitations), which is exactly why
the gate has to be uniform: when real auth lands it replaces one middleware,
not a hunt through the routes. The test "rejects requests without a token" in
`server/auth/auth.test.ts` pins the behaviour for the invoice list; new routes
get the same test in their own area.

## Examples

### Do

```ts
router.get("/api/invoices", requireAuth, (req, res) => { ... });
```

### Don't

```ts
router.get("/api/invoices/export", (req, res) => { ... });
```

**rule.status-vocabulary-in-sync — Invoice status values live in four places and change together** (`_rogo/rules/rule.status-vocabulary-in-sync.md`)
Scope: paths `server/invoices/store.ts`, `src/invoices/api.ts`, `src/ui/styles.css`, `server/invoices/getting-paid/outstanding.ts` — `not_applicable` only when this change is outside that scope.
> If the change adds, renames or removes an invoice status, list all four places named in the statement in the detailed design's files.


## Statement

The set of invoice statuses is defined identically in `server/invoices/store.ts`
(`Invoice.status`), `src/invoices/api.ts` (`Invoice.status`),
`src/ui/styles.css` (`.badge.<status>`) and `isOutstanding()` in
`server/invoices/getting-paid/outstanding.ts`, which decides what the dashboard
counts as money still to collect.

## Why

Nothing enforces the union across the server/web boundary: the types are
duplicated (see arch.layering) and `PATCH /api/invoices/:id` accepts any string
as a status. A value added on one side shows up as an unstyled badge, a wrong
outstanding total, or a type error nobody sees until the build. Today the set
is `draft`, `sent`, `paid`, `overdue`, and `sent` and `overdue` count as
outstanding.

**rule.api-change-has-test — An API behaviour change comes with a Supertest case** (`_rogo/rules/rule.api-change-has-test.md`)
Scope: paths `server` — `not_applicable` only when this change is outside that scope.
> This must hold — cite where.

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

**rule.fixture-data-fictional — Seed and test data is fictional** (`_rogo/rules/rule.fixture-data-fictional.md`)
Scope: paths `data`, `server` — `not_applicable` only when this change is outside that scope.
> This must hold — cite where.

## Statement

Every person, company and email address in `data/seed.json` and in the
`*.test.ts` files under `server/` is invented, and every email uses a
`.example` domain.

## Why

The seed is committed and copied into every worktree and every PR on a public
test repository. The existing rows (`rosa@acmefreight.example`,
`ana@x.example`) set the pattern; keeping it means nothing here ever needs a
privacy review.

**rule.no-new-dependencies — No new runtime dependencies** (`_rogo/rules/rule.no-new-dependencies.md`)
Scope: paths `package.json` — `not_applicable` only when this change is outside that scope.
> This must hold — cite where.

## Statement

The repository takes no new package dependencies; everything is built on the
language's standard library.

## Why

This repository exists to test the Rogo pipeline end to end. Every upstream
package is a way for a test to fail that says nothing about the pipeline.

### Should hold (advisory)

Follow unless you say why not — answer each of their obligations below (holds, or not_followed with your reason).

**std.api-conventions — HTTP API conventions** (`_rogo/standards/std.api-conventions.md`)
> Specify each new endpoint as method, path, request body, success status and the 4xx cases, using the conventions below, in the detailed design's interface changes, and list the routes.ts of its area folder in its files.


## Summary

Routes are thin: parse the body with `?? {}`, validate, call the store, respond
with JSON. Errors are `{ error: string }` with a 4xx status, produced by the
helpers in `server/errors/http.ts`. Creates return 201 with the created object.
Reads return the stored object plus computed fields.

## Conventions

1. **Success is 200, or 201 on create.** `200` with the object or array; `201` for `POST` that
   creates.
2. **Failures use the helpers and one error shape.** The body is always
   `{ error: "<lowercase sentence>" }`.
   - `badRequest(res, message)` for invalid input.
   - `unauthorized(res)` for a missing or wrong token.
   - `notFound(res)` for an unknown id.
3. **Validate everything before storing anything.** Validate all input before calling any store
   function; a route never persists a half-valid object.
4. **Treat all input as unknown until checked.** Query filters accept only strings.
   - Read `req.body ?? {}` and `req.query`; treat every field as `unknown` until checked.
5. **Computed fields are added at the edge, never stored.** The store never stores a computed
   field.
   - `total` is added via `invoiceTotal()` (`server/amounts/total.ts`).
   - `client` is embedded on the single-invoice read.
6. **The server makes ids and invoice numbers.** Clients never send either.
   - Ids are opaque strings from `newId(prefix)` (`server/store/db.ts`).
   - Invoice numbers come from `nextInvoiceNumber()` (`server/invoices/raising/numbering.ts`).
7. **Routes live in their area, mirrored by the web.** Every route change is mirrored in that
   area's web API module with a typed return.
   - Routes live on an express `Router` in their area's `routes.ts`, mounted in `server/app.ts`.
   - The web mirror is `src/<area>/api.ts`.

## Examples

```ts
router.post("/api/clients", requireAuth, (req, res) => {
  const { name, email, company } = req.body ?? {};
  if (!name || !email) {
    badRequest(res, "name and email are required");
    return;
  }
  res.status(201).json(addClient({ name, email, company: company ?? "" }));
});
```

**std.web-conventions — Web app conventions** (`_rogo/standards/std.web-conventions.md`)
> List a new screen as a page in its area's folder under src/, its route in src/main.tsx and the functions of that area's api.ts it calls, in the detailed design's files.


## Summary

One page per file in its area's folder under `src/`
(`src/invoices/InvoicesPage.tsx`), named exports, hooks for state, the area's
`api.ts` for data, and the classes in `src/ui/styles.css` for looks. Errors
render through `<ErrorText>` (`src/errors/ErrorText.tsx`), loading as
"Loading…", money through `money()` (`src/amounts/money.ts`).

## Conventions

1. **All routes are declared in one file.** Authenticated routes sit inside the sign-in guard and
   the layout.
   - Routes are declared in `src/main.tsx`.
   - Authenticated routes sit inside the `RequireAuth` (`src/auth/RequireAuth.tsx`) + `Layout`
     (`src/ui/Layout.tsx`) element.
   - Navigation links go in `Layout.tsx`.
2. **A page owns its own state.** A page keeps its state in hooks and loads its data through its
   area's API functions in an effect. There is no global store; keep it that way until a screen
   needs shared state.
   - State is `useState`/`useEffect`; the data comes from the area's `api.ts` functions.
3. **A failed request shows its error and keeps input.** Keep the form's typed values so the
   person can retry.
   - Catch, `setError(String(err))`, render `<ErrorText error={error} />`.
4. **Loading never looks like an empty result.** While loading render `<p>Loading…</p>`; never
   render an empty table as if it were the result.
5. **Money and dates have one format each.** Money is always `money(n)`; dates display as
   `iso.slice(0, 10)`.
6. **Styling reuses the existing classes.** Inline `style` only for one-off flex sizing, as the
   line-item row does. No new dependencies (see rule.no-new-dependencies).
   - The classes: `card`, `row`, `grid`, `badge`, `secondary`, `stat-label`, `error`.
7. **Forms label inputs and mark non-submit buttons.** Every input has a preceding `<label>`;
   buttons that do not submit are `type="button"`.
8. **Components are named functions with type-only imports.** Named exports, function
   components, `type` imports for types.

### Obligations you answer

Your `documentConformance` answers every `must` and `explain` obligation below: one row per document, `status: holds` with one entry in `items` per obligation — `{ n, status, locator | reason }`, n being the number after `#` in its id.
- `must`: `holds` with the locator its evidence kind asks for, or `not_applicable` with a reason. Never `not_followed` — if a must cannot hold, waive its document.
- `explain`: `holds` with the locator, or `not_followed` / `not_applicable` with your reason.
- `guideline`: listed for you; nothing is owed.
A locator is ONE thing, of the evidence kind its line names: `cite_file` — one repo-root-relative path (`path`, `path:line`, or `path#Heading` for one section of a document) that exists; `name_test` — `path — test name`: the test file, then the exact title of the `it` / `test` that proves it; `quote_line` — `path:line — the quoted line`. A line with no evidence kind needs no locator.
A whole document may instead be `waived` citing an ACCEPTED decision, or `not_applicable` with a reason when it is scoped and this change is outside its scope — either covers its items. A document whose only obligation is `#1` may be answered by its row alone (`holds` + locator). Every reviewer of your work attests these same answers.
An obligation marked `answered in the work` is answered by what this submission writes, not by code that already exists: its `holds` cites your own work — a section of the document your submit renders, `path#Heading` (for a plan, the phase or step that carries it, `#P2.S3`), or a quote of a line of it — where you wrote the answer. A citation of an existing file is refused for it.

List `bbaf231f2d8d2822` — 31 obligation(s): 15 must · 16 explain · 0 guideline.

- `arch.layering#1` [must · evidence cite_file] **Only one file touches the disk.** Store functions use it, routes use store functions, and nobody else opens a file.
  - Only `server/store/db.ts` imports `node:fs`.
  - Store functions call `load()`, `persist()` and `newId()`; routes call store functions.
- `arch.layering#2` [must · evidence cite_file] **Every store change is saved before returning.** A store function that changes the db without saving it has lost the change on restart.
  - Every store mutation calls `persist()` before returning.
- `arch.layering#3` [must · evidence cite_file] **The web never imports server code.** The wire types are duplicated on purpose, per area, and a change to a record lands in both files in the same change.
  - Nothing under `src/` imports from `server/`.
  - `server/clients/store.ts` ↔ `src/clients/api.ts`.
  - `server/invoices/store.ts` ↔ `src/invoices/api.ts`.
- `arch.layering#4` [must · evidence cite_file] **Pages and components never call the network directly.** They call their area's API module, which calls the one shared request function.
  - Pages and components never call `fetch`; they call their area's `api.ts`, which calls `request()`.
  - `request()` owns the JSON encoding, the bearer header (`src/auth/session.ts`) and the 401 redirect.
- `arch.layering#5` [must · evidence cite_file] **Routes and their tests live in their area.** Routes are registered in the area's own routes file and mounted when the app is built. Tests build the app in memory and sit next to the routes they cover.
  - Routes go on an express `Router` in the area's `routes.ts`, mounted in `createApp()`.
  - Tests build the app with `createApp()`, in `server/<area>/<area>.test.ts`.
- `arch.layering#6` [must · evidence cite_file] **Building the app has no side effects.** Tests can build one app per case; only the entry point starts listening.
  - `createApp()` stays side-effect free.
  - Listening happens only in `server/index.ts`.
- `check.functional-area-list#1` [must · evidence cite_file · answered in the work] **Every functional area the change reaches is listed.** Each functional area a component (or a file) lands in is on the list, as a touched entry with its reason.
  - That includes the shared type, the caller and the test the change has to touch.
- `check.functional-area-list#2` [must · evidence cite_file · answered in the work] **A new functional area is not an existing one renamed.** No `new` entry describes what a declared functional area already does.
  - An existing one whose definition no longer holds is an `amend` entry, not a new one.
- `check.functional-area-list#3` [must · evidence cite_file · answered in the work] **A new area is a capability with parent and folder.** A `new` entry names something a requester would ask for by name.
  - A capability of an existing functional area is its child (`parent`).
  - It has the folder that is its code (`dir`) once the detailed design places it.
- `check.functional-area-list#4` [must · evidence cite_file · answered in the work] **Every floor an entry sets is justified.** Any floor a new or amended entry sets is justified by what the code does, and never lowers one.
  - The floors are `rigor` and `sensitivity`.
- `check.functional-area-list#5` [explain · evidence cite_file · answered in the work] **Nothing is left unmapped, nothing is padded.** On a repository with a code map, every entry and component is mapped, and an entry nothing lands in says why it is listed.
  - No entry or component stays `unmapped`.
  - The reason goes in `unusedReason`.
- `rule.auth-on-every-route#1` [must · evidence cite_file] Every `/api` route other than `/api/health` and `/api/auth/login` is registered with the `requireAuth` middleware from `server/auth/auth.ts`.
- `rule.status-vocabulary-in-sync#1` [must · evidence cite_file] The set of invoice statuses is defined identically in `server/invoices/store.ts` (`Invoice.status`), `src/invoices/api.ts` (`Invoice.status`), `src/ui/styles.css` (`.badge.<status>`) and `isOutstanding()` in `server/invoices/getting-paid/outstanding.ts`, which decides what the dashboard counts as money still to collect.
- `rule.api-change-has-test#1` [must · evidence name_test] A change to what a route accepts, rejects or returns is accompanied by a test case in the `*.test.ts` file beside it (`server/<area>/<area>.test.ts`) that exercises it through `createApp()`.
- `rule.fixture-data-fictional#1` [must · evidence cite_file] Every person, company and email address in `data/seed.json` and in the `*.test.ts` files under `server/` is invented, and every email uses a `.example` domain.
- `rule.no-new-dependencies#1` [must · evidence cite_file] The repository takes no new package dependencies; everything is built on the language's standard library.
- `std.api-conventions#1` [explain · evidence cite_file] **Success is 200, or 201 on create.** `200` with the object or array; `201` for `POST` that creates.
- `std.api-conventions#2` [explain · evidence cite_file] **Failures use the helpers and one error shape.** The body is always `{ error: "<lowercase sentence>" }`.
  - `badRequest(res, message)` for invalid input.
  - `unauthorized(res)` for a missing or wrong token.
  - `notFound(res)` for an unknown id.
- `std.api-conventions#3` [explain · evidence cite_file] **Validate everything before storing anything.** Validate all input before calling any store function; a route never persists a half-valid object.
- `std.api-conventions#4` [explain · evidence cite_file] **Treat all input as unknown until checked.** Query filters accept only strings.
  - Read `req.body ?? {}` and `req.query`; treat every field as `unknown` until checked.
- `std.api-conventions#5` [explain · evidence cite_file] **Computed fields are added at the edge, never stored.** The store never stores a computed field.
  - `total` is added via `invoiceTotal()` (`server/amounts/total.ts`).
  - `client` is embedded on the single-invoice read.
- `std.api-conventions#6` [explain · evidence cite_file] **The server makes ids and invoice numbers.** Clients never send either.
  - Ids are opaque strings from `newId(prefix)` (`server/store/db.ts`).
  - Invoice numbers come from `nextInvoiceNumber()` (`server/invoices/raising/numbering.ts`).
- `std.api-conventions#7` [explain · evidence cite_file] **Routes live in their area, mirrored by the web.** Every route change is mirrored in that area's web API module with a typed return.
  - Routes live on an express `Router` in their area's `routes.ts`, mounted in `server/app.ts`.
  - The web mirror is `src/<area>/api.ts`.
- `std.web-conventions#1` [explain · evidence cite_file] **All routes are declared in one file.** Authenticated routes sit inside the sign-in guard and the layout.
  - Routes are declared in `src/main.tsx`.
  - Authenticated routes sit inside the `RequireAuth` (`src/auth/RequireAuth.tsx`) + `Layout` (`src/ui/Layout.tsx`) element.
  - Navigation links go in `Layout.tsx`.
- `std.web-conventions#2` [explain · evidence cite_file] **A page owns its own state.** A page keeps its state in hooks and loads its data through its area's API functions in an effect. There is no global store; keep it that way until a screen needs shared state.
  - State is `useState`/`useEffect`; the data comes from the area's `api.ts` functions.
- `std.web-conventions#3` [explain · evidence cite_file] **A failed request shows its error and keeps input.** Keep the form's typed values so the person can retry.
  - Catch, `setError(String(err))`, render `<ErrorText error={error} />`.
- `std.web-conventions#4` [explain · evidence cite_file] **Loading never looks like an empty result.** While loading render `<p>Loading…</p>`; never render an empty table as if it were the result.
- `std.web-conventions#5` [explain · evidence cite_file] **Money and dates have one format each.** Money is always `money(n)`; dates display as `iso.slice(0, 10)`.
- `std.web-conventions#6` [explain · evidence cite_file] **Styling reuses the existing classes.** Inline `style` only for one-off flex sizing, as the line-item row does. No new dependencies (see rule.no-new-dependencies).
  - The classes: `card`, `row`, `grid`, `badge`, `secondary`, `stat-label`, `error`.
- `std.web-conventions#7` [explain · evidence cite_file] **Forms label inputs and mark non-submit buttons.** Every input has a preceding `<label>`; buttons that do not submit are `type="button"`.
- `std.web-conventions#8` [explain · evidence cite_file] **Components are named functions with type-only imports.** Named exports, function components, `type` imports for types.

---

## Prior activity outputs (binding — these are inputs, not suggestions)

### design_triage

```json
{"depth":"full","summary":"Design triage: full design (high confidence), L2, one-way door","degraded":false,"oneWayDoor":true,"rigorFloor":"full","assuranceLevel":2,"assuranceLevelPinned":true,"payload":{"rigor":{"readings":[{"area":"getting-paid","rigor":null},{"area":"dashboard","rigor":null},{"area":"invoicing","rigor":null},{"area":"amounts","rigor":null},{"area":"keeping-your-data","rigor":null},{"area":"when-something-goes-wrong","rigor":null}],"judgedWithoutDeclaredClass":true},"risks":[{"kind":"migration","risk":"Invoices already in a live data/db.json carry no payments key: any code path that assumes the field — server or web — crashes on a pre-change file or treats it as corrupted. The key must stay optional end to end and persist() must not rewrite the file with the key forced absent-or-present.","location":"server/store/db.ts (persist/load), server/invoices/store.ts, data/db.json"},{"kind":"coupling","risk":"updateInvoice() rewrites the record via Object.assign and is the function the status PATCH already uses; routing payment recording or the auto-paid flip through it with a partial object, or doing two separate persists, can silently drop the payments array.","location":"server/invoices/store.ts (updateInvoice)"},{"kind":"other","risk":"The amount-vs-balance check and the balance-is-zero test are float comparisons; if they use the unrounded difference or a different basis than the rendered balance, an over-payment persists or the auto-paid flip is missed (R2-AC9 invariant).","location":"server/amounts/total.ts (balance basis), server/invoices/getting-paid/routes.ts"}],"request":{"restated":["Invoices gain a payments list of { id, amount, paidAt, note? } plus a derived balance — invoice total minus the sum of payments, rounded to cents — backwards-compatibly: a data/db.json written before this change, without the field, must still load, with absent meaning no payments.","A new POST /api/invoices/:id/payments records a payment: amount must be greater than 0 and at most the current balance (else a 400 with an actionable message), a draft invoice refuses with 409, paidAt defaults to now, and the success response is 201 with the invoice.","GET /api/invoices/:id returns the invoice with its payments and balance, and the invoice's status becomes paid when its balance reaches 0 after a payment.","The invoice detail page lists the payments and shows the balance, and offers a 'Record payment' form (amount, date, note) whose server errors appear inline while the typed values stay in the form for retry.","The dashboard's outstanding total becomes the sum of the invoices' balances instead of the sum of their totals.","API tests for the new endpoint — happy path, over-payment, draft refusal, auto-transition to paid — live in server/invoices/getting-paid/getting-paid.test.ts; the change is confined to server/, src/ and at most data/seed.json, with no new dependencies and no README or CI changes."]},"verdict":{"depth":"full","reason":["Criterion (1) persisted shape: R1 adds an optional payments array to the Invoice record, which lands in data/db.json — invoices written before this change exist on disk without the field and must load unchanged, which is exactly the stored-shape change a minimal verdict is told not to be.","Criterion (3) reversibility: server/store/db.ts itself calls a stored-shape change a one-way door (persist() comment, ref.known-limitations) — one JSON file, no migration — so once payments are recorded, reverting the commit no longer undoes the change.","Criterion (2) alternative approaches: where balance is computed, its rounding basis, how the auto-paid flip triggers, and how the payment mutation preserves the array each have at least two viable routes, and a later reader needs the rejected options on record.","Criterion (2) blast radius: six classified areas move at once across server and web, with a new published endpoint (POST /api/invoices/:id/payments); a short design would leave the backwards-compatibility obligation with no written record of what was weighed."],"confidence":"high"},"decisions":[{"slug":"payments-inline-on-invoice","tags":["data-model","backwards-compat"],"areas":["keeping-your-data","invoicing"],"title":"Payments stored inline on the invoice record","context":"R1 puts the payments list on the invoice; persistence is one JSON file per install (server/store/db.ts) with no migration, and the request requires a pre-change db.json to load unchanged. The sibling records (clients, invoices) already coexist in the same file (data/seed.json).","decision":"Store payments as an optional payments array directly on the Invoice record ({id, amount, paidAt, note?}); an absent key means no payments — no sibling collection and no separate data file.","consequences":"Old db.json files keep loading; only invoices that receive a payment grow the shape; removing the feature later needs the data reshaped, not just a revert, so this is the one-way door of the change.","reversibility":"one_way"},{"slug":"balance-computed-at-read-edge","tags":["api-contract"],"areas":["amounts","invoicing","dashboard"],"title":"Balance derived at the read edge, never stored","context":"std.api-conventions: computed fields are added at the edge and the store never stores one; the repo's tests assert invoiceTotal()'s exact totals (ref.known-limitations), so the rounding must not touch totals.","decision":"balance = round(invoice total minus the sum of payment amounts, 2) computed on each read — the detail route, the payment endpoint and the dashboard call one shared helper — while invoiceTotal() and its exact-total tests stay as they are.","consequences":"No computed field exists in stored data to migrate or invalidate; float noise stays confined to the read edge; the existing amount and total tests are untouched.","reversibility":"two_way"},{"slug":"auto-paid-at-zero-balance","tags":["status-vocabulary"],"areas":["getting-paid"],"title":"Status flips to paid only when balance reaches zero","context":"R2: when the balance reaches 0 the invoice becomes paid. Intake settled that a paid invoice with remaining balance may still accept payments and only drafts are refused, so the flip is a payment consequence, not a new transition rule.","decision":"In the same store mutation that records the payment, set status to paid when the resulting balance rounds to exactly 0 — one persist, no second write, and no general status-transition guard added.","consequences":"Partial payments leave the invoice sent or overdue; invoices already marked paid by earlier runs keep their status; the flip cannot be partially undone with a revert.","reversibility":"two_way"},{"slug":"conflict-409-helper","tags":["error-handling"],"areas":["when-something-goes-wrong","getting-paid"],"title":"Draft refusal is a 409 from a new conflict() helper","context":"server/errors/http.ts is the one place that decides how failures are spoken ({error: lowercase sentence}) and today has only badRequest, unauthorized and notFound.","decision":"Add conflict(res, message) to server/errors/http.ts; the draft check calls it after the 404 and input-validation checks so a draft with a bad amount still gets a 400.","consequences":"The draft refusal carries the same body shape as every other failure; error wording stays in one file; the helper is unused until this route, so it is trivially removed in a revert.","reversibility":"two_way"},{"slug":"layering-folders-hold","tags":["layering","arch.layering"],"areas":["getting-paid","invoicing"],"title":"New code lands in the named areas' folders","context":"arch.layering must hold (blocking): each area's store.ts owns its records and routes.ts its HTTP, the web reaches the server only through its area's api.ts via request(), and a record change lands in both type mirrors in the same change.","decision":"The POST route goes in server/invoices/getting-paid/routes.ts beside the PATCH it mirrors; the payment mutation lives in server/invoices/store.ts which owns the Invoice; the Payment shape and updated Invoice change together in server/invoices/store.ts and src/invoices/api.ts; the Record payment form is a component under src/invoices/getting-paid/ that calls the area's api.ts.","consequences":"No new folder (so no new policy.yaml is owed), no cross-area imports, tests stay beside the route, and the two Invoice mirrors cannot drift apart.","reversibility":"two_way"}],"mustCover":[{"id":"MC1","point":"Backwards-compatible load: an invoice persisted without a payments key loads unchanged and reads as having no payments; persist() must not force the key onto pre-change invoices in data/db.json.","location":"server/store/db.ts (load/persist), server/invoices/store.ts, data/db.json"},{"id":"MC2","point":"The payments array lands on the Invoice type in server/invoices/store.ts and its mirror in src/invoices/api.ts in the same change (arch.layering), with the computed balance field added to the web mirror only.","location":"server/invoices/store.ts, src/invoices/api.ts"},{"id":"MC3","point":"One balance derivation (round total minus sum of payments to 2) that the detail read, the amount-vs-balance check, the auto-paid test and the dashboard all call, with invoiceTotal() and its exact-total tests untouched.","location":"server/amounts/total.ts (sibling helper), server/invoices/getting-paid/routes.ts, server/dashboard/routes.ts"},{"id":"MC4","point":"The POST endpoint's contract: 404 unknown id; 400 for amount not > 0, amount above the balance, invalid paidAt (actionable lowercase-sentence {error} via server/errors/http.ts helpers); 409 for a draft invoice; 201 with the invoice in the full read shape.","location":"server/invoices/getting-paid/routes.ts, server/errors/http.ts"},{"id":"MC5","point":"Recording a payment and the auto-paid status flip are one store mutation with one persist(), and no code path (including updateInvoice's Object.assign patch) can drop the payments array from the record.","location":"server/invoices/store.ts"},{"id":"MC6","point":"GET /api/invoices/:id gains payments and balance in its response while the list endpoint and its response stay unchanged (out of scope).","location":"server/invoices/routes.ts"},{"id":"MC7","point":"Dashboard outstanding becomes the sum of balances over sent+overdue invoices; isOutstanding() and the status vocabulary are unchanged.","location":"server/dashboard/routes.ts, server/invoices/getting-paid/outstanding.ts"},{"id":"MC8","point":"Web: a Record payment form component under src/invoices/getting-paid/ (amount, date, note) calling the area's api.ts, the detail page lists payments and shows the balance, and a failed save shows the server's message inline while typed values are kept.","location":"src/invoices/InvoiceDetailPage.tsx, src/invoices/getting-paid/, src/errors/ErrorText.tsx"},{"id":"MC9","point":"Named test cases in the route's test file: 201 happy path, 400 over-payment, 400 amount 0, 409 draft, auto-transition to paid at balance 0, 401 without token, 404 unknown id.","location":"server/invoices/getting-paid/getting-paid.test.ts"}],"questions":{"forDesign":[{"id":"qd1","location":"server/amounts/total.ts, server/invoices/getting-paid/routes.ts","question":"Which module owns the balance derivation — a helper beside invoiceTotal() in server/amounts/ or one in the getting-paid folder — and what one signature do the detail read, the payment check, the dashboard and the auto-paid test all call it with?"},{"id":"qd2","location":"server/invoices/getting-paid/routes.ts","question":"Define the auto-paid trigger exactly: 'balance after rounding is 0' vs 'sum of payments >= total' vs 'amount === balance' — and show the rule still holds under float arithmetic for the 3x0.10 total 0.30 minus pay 0.10 case."},{"id":"qd3","location":"server/invoices/getting-paid/routes.ts","question":"Confirm the status PATCH route keeps accepting any transition (known limitation, out of scope) — the new payment flip must not add a general transition guard behind it."}],"forRequester":[{"id":"fr1","context":"The request only says '201 with the invoice'; the detail page already reads invoice.total and invoice.client.","blocking":false,"question":"Confirm the 201 body from POST /api/invoices/:id/payments is the full invoice read shape — stored fields, computed total and balance, embedded client — so the detail page can update in place.","assumptionIfUnanswered":"Design proceeds on the full GET /api/invoices/:id shape, computed fields included, with the embedded client."},{"id":"fr2","context":"R2 fixes the field name and the default-to-now rule but not the wire shape; the record's other dates are ISO strings.","blocking":false,"question":"What shape should the API accept for paidAt — a date (YYYY-MM-DD) as the form sends, a full ISO timestamp, or both?","assumptionIfUnanswered":"Both date and timestamp are accepted and stored as an ISO string, like issuedAt/dueAt; an invalid value is a 400."},{"id":"fr3","context":"R4 names exactly four scenarios; the blocking auth rule names a fifth.","blocking":false,"question":"Is R4's list of four test cases a minimum — is the 401-without-token case that rule.auth-on-every-route requires for every new route in scope?","assumptionIfUnanswered":"R4 is a minimum list; the 401-without-token case is included in the named test set."}]},"scopeProposal":null,"requiredAnalyses":[]}}
```

### solution_architect

```json
{"summary":"Solution design (full): 12 component(s), 6 decision(s)","degraded":false,"oneWayDoor":false,"proposedAreas":[],"renderedDocuments":"[delivered as files — read them from the paths listed under \"Change-request documents\": alternatives.md, decisions.md, design.md, open-questions.md, review-summary.md, risks.md, traceability.md]","unmappedComponents":0,"documentConformance":[{"reason":"Every new piece sits in its layer and its area folder: the endpoint is a route in the getting-paid routes.ts calling store functions, the record write is a store function in server/invoices/store.ts, the web call goes through that folder's api.ts and the shared request(), the record change lands in both type mirrors in one commit, and no new folder is created — so no new _rogo/policy.yaml is owed and nothing under src/ imports from server/.","status":"holds","locator":"server/invoices/getting-paid/routes.ts","evidence":"cite_file","severity":"blocking","verified":"checked","documentId":"arch.layering"},{"reason":"POST /api/invoices/:id/payments is designed as router.post(..., requireAuth, ...) in the getting-paid router, the same middleware the PATCH beside it uses, with a named 401 case in the area's test file. No unauthenticated route is added.","status":"holds","locator":"server/auth/auth.ts","evidence":"cite_file","severity":"blocking","verified":"checked","documentId":"rule.auth-on-every-route"},{"reason":"Every behaviour change is named by a case in server/invoices/getting-paid/getting-paid.test.ts, built through createApp() with resetForTests(): the four R4 scenarios, the auth and 404 cases, and the cases D3-D6 oblige. The dashboard sum change keeps its case in server/dashboard/dashboard.test.ts.","status":"holds","locator":"records a payment and returns 201 with the invoice","evidence":"name_test","severity":"blocking","verified":"not_checked","documentId":"rule.api-change-has-test"},{"reason":"The set stays draft|sent|paid|overdue: no status is added, renamed or removed, so all four places hold the same union — the Invoice.status field on line 13 of this file, its mirror in src/invoices/api.ts, the badge classes in src/ui/styles.css, and isOutstanding() — and none of the four is in this change's file list. Only the trigger that reaches paid changes.","status":"holds","locator":"server/invoices/store.ts","evidence":"cite_file","severity":"blocking","verified":"checked","documentId":"rule.status-vocabulary-in-sync"},{"reason":"The seed is unchanged and the float cases are built in-test rather than as new fixture rows; existing rows keep their invented identities on .example domains.","status":"holds","locator":"data/seed.json","evidence":"cite_file","severity":"blocking","verified":"checked","documentId":"rule.fixture-data-fictional"},{"reason":"Rounding is Math.round, ids come from newId(), dates from Date.parse and toISOString, and the form reuses existing CSS classes — package.json gains nothing in either dependency block.","status":"holds","locator":"package.json","evidence":"cite_file","severity":"blocking","verified":"checked","documentId":"rule.no-new-dependencies"}],"payload":{"depth":"full","goals":["An invoice carries an append-only payments list that a pre-change data/db.json can load unchanged","One endpoint records a payment, refuses bad amounts and draft invoices, and moves the invoice to paid at a zero balance","The dashboard's outstanding number is what is still owed, not what was billed","A person can read payments and record one on the invoice detail page, and a failed save costs them nothing they typed","Every new behaviour is named by a test case that npm test runs"],"risks":[{"id":"pre-change-data-file","risk":"A data/db.json written before this change is loaded by the new code: if any path assumes the payments key exists — server or web — a live install breaks on startup or shows an empty balance where a figure belongs.","owner":"operator","trigger":"Starting the server against a pre-change data/db.json errors, or a saved invoice that never received a payment grows a payments key.","accepted":false,"severity":"medium","mitigation":"load() and persist() are untouched, absence is normalised at the read edge (payments: []), and D5 tests both the unpaid read and the key staying absent after another mutation."},{"id":"stored-shape-one-way-door","risk":"Once any payment is recorded, the new key exists in real data, so reverting the commit no longer undoes the change — reading payments back needs the code or the file reshaped by hand.","owner":"requester","trigger":"A follow-up request wants payments stored elsewhere, editable, voidable, or removed altogether.","accepted":true,"severity":"high","mitigation":"The key stays optional and append-only, so a later request can add editing or deletion without reshaping what is already written."},{"id":"concurrent-persist-loss","risk":"persist() rewrites the one file whole with no locking, so two processes or two open browsers recording payments at the same time can lose one of them.","owner":"operator","trigger":"Ledgerly is run with more than one server process, or two people record payments between reloads.","accepted":true,"severity":"medium","mitigation":"Unchanged from every existing mutation and named in ref.known-limitations; Ledgerly runs as a single process for one person."},{"id":"sub-cent-rounding-residue","risk":"Comparing in rounded cents means an input like 0.001 reads as 0 and is rejected, and a payment differing from the balance by under half a cent closes the invoice, so stored payments can sum to slightly more or less than the raw total.","owner":"design","trigger":"A case shows a displayed balance disagreeing with the amount the endpoint accepted or rejected.","accepted":true,"severity":"low","mitigation":"The residue is bounded below half a cent and is the basis the response displays, so what a person is shown is what the guard enforced; D2 keeps every comparison on that one basis."},{"id":"paid-invoice-hides-remaining-balance","risk":"isOutstanding() counts only sent and overdue, so an invoice marked paid by hand while a balance remains drops out of the dashboard's outstanding total even though the money is still owed.","owner":"requester","trigger":"The dashboard understates what is owed because an invoice was marked paid before it was paid in full.","accepted":true,"severity":"medium","mitigation":"Out of this request's scope: scope.md keeps isOutstanding() and the status rules unchanged, and the detail page shows the true balance. Worth a separate request if marking paid early is common."},{"id":"duplicate-payment-on-resubmit","risk":"With no idempotency key, a submit clicked twice on a slow connection records two identical payments.","owner":"design","trigger":"A payments list shows two identical rows for one real payment.","accepted":false,"severity":"low","mitigation":"The form disables its submit button while the request is in flight and reloads the invoice after each success; the residual case is a retry after a lost response, which the payments list then shows."},{"id":"malformed-body-default-error","risk":"A request body that is not valid JSON makes express's body parser throw before the route runs, so the reply is express's default 400 HTML page rather than the { error } shape every other failure uses.","owner":"design","trigger":"A client posts a malformed body and gets HTML where every other failure is JSON.","accepted":true,"severity":"low","mitigation":"Pre-existing for POST /api/invoices and out of scope here; normalising it means an app-level error handler touching every area."},{"id":"no-payment-audit-trail","risk":"A payment row carries amount, paidAt and note but no author or created-at, so a disputed entry cannot be traced to whoever recorded it.","owner":"requester","trigger":"More than one person uses Ledgerly and a payment record is disputed.","accepted":true,"severity":"low","mitigation":"The app has one hardcoded user (ref.known-limitations), so an author field would be a constant; real auth is a separate request."},{"id":"paidat-client-supplied","risk":"paidAt is accepted from the client, so a backdated or future-dated payment is stored as typed and the list is no longer a record of when money arrived.","owner":"requester","trigger":"Payment dates need to be trusted for anything beyond the person's own bookkeeping.","accepted":true,"severity":"low","mitigation":"The request defines paidAt as a form field defaulting to now, so the person's date is the intended value; issuedAt stays server-assigned."},{"id":"payments-file-growth","risk":"Payments are append-only and the whole file is rewritten on every save, so many small payments on one invoice grow every write for the rest of the file's life.","owner":"operator","trigger":"A save becomes visibly slow, or data/db.json grows large enough to make restarts sluggish.","accepted":true,"severity":"low","mitigation":"Each payment must exceed zero and the running total is capped by the invoice's balance, which bounds the array by the person's own money; the whole-file rewrite is the existing persistence model."}],"context":["An invoice record is id, number, clientId, status, issuedAt, dueAt, lines and optional notes — nothing about money collected (server/invoices/store.ts:9-18), and no payments concept exists anywhere under server/ or src/.","Persistence is one JSON file rewritten whole by persist(), with no version field and no migration (server/store/db.ts:30-35), so an already-running data/db.json holds invoices that have no payments key at all.","Computed fields are added at the read edge today: GET /api/invoices/:id spreads the stored record plus total and the embedded client (server/invoices/routes.ts:25), while invoiceTotal() sums lines as floats (server/amounts/total.ts:6).","The dashboard's outstanding figure adds invoiceTotal() over the isOutstanding() statuses (server/dashboard/routes.ts:16), and server/dashboard/dashboard.test.ts:19 asserts that sum exactly.","The getting-paid router holds only PATCH /api/invoices/:id, which passes status and notes into updateInvoice() and accepts any transition (server/invoices/getting-paid/routes.ts:9-14).","The detail page renders client, dates, notes and the line-item table with a total row (src/invoices/InvoiceDetailPage.tsx:44-71) and owns reload(), which re-reads the invoice through src/invoices/api.ts.","server/errors/http.ts is the one place failures are worded — badRequest, unauthorized, notFound — and there is no 409 helper yet.","Blocking rules frame the change: requireAuth on every new route, a named Supertest case beside the route, no new dependencies, fictional fixtures, and a status vocabulary that lives in four places."],"analyses":{"strideRows":[{"threat":"spoofing","element":"POST /api/invoices/:id/payments","scenario":"A caller with no bearer token posts a payment to move a client's invoice to paid.","resolution":{"kind":"mitigation","text":"requireAuth is the middleware argument on the registration, exactly as on the PATCH beside it, and a named 401 case sits in the area's test file (R2-AC6)."}},{"threat":"tampering","element":"POST /api/invoices/:id/payments","scenario":"A client sends id: \"pay_1\" or a whole payments array in the body, planting ids or replacing the list in one request.","resolution":{"kind":"mitigation","text":"The route destructures only amount, paidAt and note, assigns the id with newId(\"pay\") in the store, and never accepts an array; addPayment() is the sole writer of payments."}},{"threat":"repudiation","element":"Payment record","scenario":"A payment row is disputed and the record shows amount, paidAt and note but nobody can say who entered it or when.","resolution":{"kind":"accepted_risk","riskId":"no-payment-audit-trail"}},{"threat":"tampering","element":"Payment record","scenario":"A user backdates paidAt to a past month to make a period look collected, and the list presents it as fact.","resolution":{"kind":"accepted_risk","riskId":"paidat-client-supplied"}},{"threat":"info_disclosure","element":"Invoice list read","scenario":"Payment data becomes reachable through the list endpoint a client renders on every navigation, exposing what each client has paid in one response.","resolution":{"kind":"mitigation","text":"The list projection is explicitly unchanged: payments and balance appear only on the single-invoice read and the 201 body, both behind requireAuth."}},{"threat":"elevation","element":"POST /api/invoices/:id/payments","scenario":"A client bypasses the web UI, which hides the form for drafts, and records a payment against a draft or an over-payment to force the paid status.","resolution":{"kind":"mitigation","text":"Both are server-side checks in the route: 409 for draft and the integer-cents balance guard for the amount, so hiding the form is convenience, not the control."}},{"threat":"dos","element":"data/db.json with an appended payments array","scenario":"A client loops 0.01 payments against one invoice, and every save rewrites a growing single file for the rest of its life.","resolution":{"kind":"accepted_risk","riskId":"payments-file-growth"}}],"capacityMath":[{"inputs":[{"name":"largest payable balance on the seed","value":"2640 dollars = 264000 cents","source":{"line":46,"path":"data/seed.json","justification":"inv_1002's single line is quantity 24 at unitPrice 110, the largest invoice a payment test can address."}},{"name":"MAX_SAFE_INTEGER","value":"9007199254740991","source":{"line":4,"path":"server/amounts/total.ts","justification":"The file's comment records that money is handled as float doubles, so integer-exact arithmetic is the only safe comparison basis."}}],"result":"exact — 264,000 « 9.0e15","formula":"cents(x) = Math.round(x * 100); reject when cents(amount) > cents(balance). Exactness holds while cents(amount) < Number.MAX_SAFE_INTEGER.","headroom":"the cents basis stays exact up to roughly $90 trillion on one invoice","quantity":"Precision of the payment guard"},{"inputs":[{"name":"sent invoice balance","value":"2640 − 500 = 2140","source":{"line":39,"path":"data/seed.json","justification":"inv_1002 is the sent invoice the payment cases target."}},{"name":"overdue invoice balance","value":"3370","source":{"line":58,"path":"data/seed.json","justification":"inv_1003 is overdue with lines 32 × 85 plus 650 and receives no payment in the scenario."}},{"name":"isOutstanding() set","value":"sent, overdue","source":{"line":7,"path":"server/invoices/getting-paid/outstanding.ts","justification":"The function returns true for sent or overdue, unchanged by this design."}}],"result":"5510 (6010 before the payment)","formula":"outstanding = Σ invoiceBalance(inv) over isOutstanding(inv.status)","headroom":"matches R3-AC3 exactly; paid and draft invoices contribute nothing","quantity":"Dashboard outstanding after one partial payment"},{"inputs":[{"name":"raw total of a 3 × 0.10 invoice","value":"0.30000000000000004","source":{"line":6,"path":"server/amounts/total.ts","justification":"invoiceTotal() is a plain reduce of quantity × unitPrice over floats, which produces this residue for 3 × 0.10."}},{"name":"raw balance after three 0.10 payments","value":"2.78e-17","source":{"line":16,"path":"server/invoices/store.ts","justification":"lines is the array invoiceTotal sums, the figure those payments are subtracted from."}}],"result":"≤ $0.005 per invoice, and 0 at the flip","formula":"residue = |rawBalance − invoiceBalance(inv)|; the flip fires on Math.round(rawBalance * 100) === 0","headroom":"float noise can never keep a fully paid invoice open on status","quantity":"Rounding residue at the auto-paid boundary"}],"failureMatrix":[{"mode":"error","behavior":"The record is appended in memory, writeFileSync throws on a full or read-only disk, and the request dies as a 500 while the next restart loses the payment.","dependency":"server/store/db.ts persist()","resolution":{"kind":"mitigation","text":"addPayment() persists before returning and the route answers 201 only after persist() returns, so a failed write is never reported as a recorded payment; the web shows the failure and keeps the typed amount."}},{"mode":"timeout","behavior":"The synchronous whole-file write blocks the single process, so the request hangs rather than failing.","dependency":"server/store/db.ts persist()","resolution":{"kind":"mitigation","text":"Unchanged from every existing mutation: one small JSON file, written before the response, so a slow disk stalls the process rather than half-applying a payment."}},{"mode":"partial_failure","behavior":"Two processes each append a payment and each rewrite the whole file, so the later write silently drops the earlier payment.","dependency":"server/store/db.ts persist()","resolution":{"kind":"accepted_risk","riskId":"concurrent-persist-loss"}},{"mode":"error","behavior":"A malformed body throws before the route runs, and express's default handler answers 400 with HTML instead of the { error } shape every other failure uses.","dependency":"express.json() body parser","resolution":{"kind":"accepted_risk","riskId":"malformed-body-default-error"}},{"mode":"partial_failure","behavior":"A body arrives with amount present but note omitted, or with extra keys, and the route must neither invent a note nor accept planted fields.","dependency":"express.json() body parser","resolution":{"kind":"mitigation","text":"note is optional in the stored payment and omitted rather than written as undefined, and only the three named keys are read from req.body ?? {}."}},{"mode":"timeout","behavior":"A client opens the request and stops sending bytes, so the handler never runs and the payment is never half-recorded.","dependency":"express.json() body parser","resolution":{"kind":"mitigation","text":"No new exposure: every store mutation happens after the body is fully parsed, so nothing is written until validation is complete — the same as POST /api/invoices today."}},{"mode":"error","behavior":"An unrounded subtraction on a 3 × 0.10 invoice leaves 2.78e-17, so the balance never reads 0 and the invoice never becomes paid.","dependency":"float arithmetic in invoiceBalance()","resolution":{"kind":"derived_requirement","requirementId":"D2"}},{"mode":"partial_failure","behavior":"A guard comparing raw floats can accept an amount that leaves a residue the response then shows as a zero balance over a non-zero stored remainder.","dependency":"float arithmetic in invoiceBalance()","resolution":{"kind":"derived_requirement","requirementId":"D3"}},{"mode":"timeout","behavior":"The arithmetic is a bounded reduce over one invoice's lines and payments; it cannot stall independently of the file write.","dependency":"float arithmetic in invoiceBalance()","resolution":{"kind":"mitigation","text":"No async work in the derivation: paymentTotal() and invoiceTotal() are synchronous reduces over arrays whose size is bounded by the invoice's own balance."}},{"mode":"error","behavior":"The id matches no invoice and the mutation would create an orphan payment.","dependency":"server/invoices/store.ts getInvoice()","resolution":{"kind":"mitigation","text":"The route calls getInvoice() first and answers notFound() before any validation or store write, and addPayment() re-checks and returns undefined rather than creating a record."}},{"mode":"partial_failure","behavior":"The invoice is found but its stored record predates the change and carries no payments key at all.","dependency":"server/invoices/store.ts getInvoice()","resolution":{"kind":"derived_requirement","requirementId":"D5"}},{"mode":"timeout","behavior":"The read is a find over the already-parsed in-memory array, so it cannot time out; the first read of the process pays the file parse.","dependency":"server/invoices/store.ts getInvoice()","resolution":{"kind":"mitigation","text":"load() caches the parsed db at module level, so only the first request in a process reads the file; unchanged by this design."}}]},"approach":{"summary":["The Invoice record gains an optional payments array of { id, amount, paidAt, note? }; balance stays off the record and is computed on every read by invoiceBalance() in server/amounts/balance.ts.","One new endpoint, POST /api/invoices/:id/payments, sits in the getting-paid router beside the PATCH it mirrors and behind requireAuth: it validates, then calls one store mutation that appends the payment, flips the status at a zero balance and persists once.","GET /api/invoices/:id gains payments and balance in its projection; the list read keeps its current shape and carries neither.","The dashboard's outstanding figure becomes the sum of invoiceBalance() over the same sent-and-overdue set, so isOutstanding() and the four-place status vocabulary are untouched.","On the web, a RecordPaymentForm component under src/invoices/getting-paid/ posts through that folder's api.ts, and the detail page lists payments and the balance, refreshing through its existing reload().","Every behaviour gets a named case in server/invoices/getting-paid/getting-paid.test.ts: R4's four, the 401 the auth rule demands, and the rounding, format and backwards-compatibility cases these decisions oblige."],"diagrams":[{"title":"Recording one payment","mermaid":"sequenceDiagram\n    participant F as RecordPaymentForm (src/invoices/getting-paid/)\n    participant R as POST /api/invoices/:id/payments (getting-paid/routes.ts)\n    participant B as server/amounts/balance.ts\n    participant S as addPayment() in server/invoices/store.ts\n    participant D as server/store/db.ts persist()\n    F->>R: { amount, paidAt?, note? } + bearer token\n    R->>R: requireAuth -> 401 unauthorized(res)\n    R->>S: getInvoice(id) -> 404 notFound(res)\n    R->>R: amount > 0 and paidAt parses -> 400\n    R->>B: invoiceBalance(inv)\n    R->>R: cents(amount) > cents(balance) -> 400\n    R->>R: status is draft -> 409 conflict(res, msg)\n    R->>S: addPayment(id, { amount, paidAt, note })\n    S->>S: push newId(pay) payment\n    S->>B: invoiceBalance(updated)\n    S->>S: status = paid when cents(balance) === 0\n    S->>D: persist() once\n    S-->>R: updated Invoice\n    R-->>F: 201 { ...stored, payments, total, balance, client }\n    F->>F: onChanged() -> reload() -> GET /api/invoices/:id"}],"narrative":"Payments become part of the invoice the record already is. `Invoice` gains `payments?: Payment[]` where a `Payment` is `{ id, amount, paidAt, note? }`, the id assigned server-side by `newId(\"pay\")`. Nothing computed is stored: the balance is `invoiceTotal(inv)` minus the sum of the payment amounts, rounded to cents, produced by one helper so the four readers — the detail read, the payment endpoint's guard, the auto-paid check and the dashboard sum — see the same number. `invoiceTotal()` and the tests that assert its exact totals are not touched, which keeps the repo's float limitation exactly where it is today.\n\nBackwards compatibility is a property of where absence is handled, not of a migration. `load()` and `persist()` stay untouched, the stored key is created only by the payment mutation, and every read projects `payments: inv.payments ?? []` alongside `balance`. A pre-change `data/db.json` therefore loads, reads as fully unpaid with `balance == total`, and cannot gain the key by being saved for any other reason. Two tests pin that pair of promises.\n\nThe endpoint is the only new public surface. The route reads `{ amount, paidAt?, note? }` and nothing else, so a client cannot send its own id or a whole payments array. Order is fixed: `requireAuth`, then 404 for an unknown invoice, then input validation (amount a finite number above 0, paidAt parseable, amount no greater than the remaining balance), then the draft refusal as a 409 from a new `conflict()` helper, then the mutation. Both comparisons happen in integer cents — `Math.round(x * 100)` — which is what makes the invariant and the flip survive a `3 × 0.10` invoice whose raw total is 0.30000000000000004: the residue under half a cent closes the invoice instead of leaving it at 2.78e-17 unpaid, and no over-payment slips past the guard.\n\nOne store mutation does the work: `addPayment(id, payment)` pushes, applies the paid flip, calls `persist()` once and returns the record. `updateInvoice()` and the PATCH route are unchanged, and because that route only ever passes `status` and `notes`, the payments array cannot be dropped through the shared `Object.assign` path — a claim that carries a test rather than an assumption.\n\nOn the web, the money story stays at the read edge too: `src/invoices/api.ts` mirrors the record change and adds the two computed fields, `src/invoices/getting-paid/api.ts` gains `recordPayment()` over the shared `request()`, and a new `RecordPaymentForm.tsx` owns its three inputs locally, shows the server's sentence through `<ErrorText>` without clearing what was typed, and calls the page's `reload()` on success. Existing `card`, `table`, `label` and `.error` classes cover the layout, so `src/ui/styles.css` does not change and no badge styling is disturbed. No new folder appears, so no new `_rogo/policy.yaml` is owed and `server/app.ts` needs no new mount — `gettingPaidRoutes()` is already wired."},"nonGoals":["Deleting, editing or voiding a recorded payment","Storing balance on the record or changing invoiceTotal() and its exact-total tests","Changing PATCH /api/invoices/:id or adding a general status-transition guard (paid back to draft stays possible)","Flipping sent invoices to overdue on the due date","Payments or balance on the invoice list endpoint, or new columns on InvoicesPage","New dependencies, README or CI changes, and seed payments in data/seed.json"],"decisions":[{"id":"dm-3-balance-helper-in-amounts","slug":"balance-helper-in-amounts","tags":["api-contract","rounding"],"areas":["amounts","invoicing","getting-paid","dashboard"],"title":"invoiceBalance() lives beside invoiceTotal() in server/amounts/","context":"Triage question qd1: four readers need one number — the detail read, the payment endpoint's guard and 201 body, the dashboard's outstanding sum (server/dashboard/routes.ts:16 sums invoiceTotal today) and the auto-paid check. server/amounts/total.ts computes money from the Invoice type via a type-only import, and the amounts area's policy claims \"how money on an invoice is computed\". std.api-conventions forbids storing a computed field.","decision":"Add server/amounts/balance.ts exporting paymentTotal(inv) and invoiceBalance(inv) = Math.round((invoiceTotal(inv) − paymentTotal(inv)) * 100) / 100, reading payments as inv.payments ?? []. It imports the Invoice type only, as total.ts does. invoiceTotal() and its tests are not touched.","consequences":"One rounding rule in one place, so the balance a person is shown and the balance the guard compares cannot disagree. The amounts area owns money maths, so getting-paid and dashboard import server/amounts/ the way server/dashboard/routes.ts already does. The type-only import means no runtime cycle between invoices/store.ts and amounts/balance.ts. The cost is a second file in the amounts area for a five-line function.","reversibility":"two_way","derivedRequirements":[{"id":"D1","rationale":"Four readers of one derived figure drift the moment one of them rounds differently, and R1-AC2 and R3-AC4 both depend on a single basis.","statement":["Every balance reported to a client — the detail read, the payment endpoint's 201 body, the dashboard's outstanding sum and the auto-paid check — comes from invoiceBalance() in server/amounts/balance.ts.","No second module computes total minus payments anywhere under server/ or src/."]}]},{"id":"dm-3-guard-and-flip-in-integer-cents","slug":"guard-and-flip-in-integer-cents","tags":["rounding","status-vocabulary","invariants"],"areas":["amounts","getting-paid"],"title":"Over-payment guard and auto-paid flip both compare integer cents","context":"Triage question qd2: the flip can be defined as \"rounded balance is 0\", \"sum of payments >= total\" or \"amount === balance\". Money is float by design (ref.known-limitations) and a 3 × 0.10 line set sums to 0.30000000000000004, so subtracting three 0.10 payments leaves 2.78e-17 — an unrounded comparison would never say zero and R2's flip would be missed. R2-AC9 says a negative balance can never be persisted.","decision":"Both checks work in integer cents, cents(x) = Math.round(x * 100). The route rejects with 400 when cents(amount) > cents(invoiceBalance(inv)). After the payment is appended, the status becomes paid when cents(the new invoiceBalance()) is 0. No epsilon and no raw float comparison anywhere.","consequences":"The guard and the flip read the identical number the response shows, so a person is never told a balance they cannot pay to zero. Float residue under half a cent closes the invoice instead of leaving it at 2.78e-17. The trade: sub-cent inputs round for the comparison, so 0.001 reads as 0 and is rejected, and a payment that differs from the balance by less than half a cent is treated as exact.","reversibility":"two_way","derivedRequirements":[{"id":"D2","rationale":"The invariant R2-AC9 and the flip in R2 both depend on a stated comparison basis; with floats unrounded this is the triage's named failure.","statement":["The amount-vs-balance guard and the auto-paid check compare Math.round(x * 100) integers, never raw float differences and never an epsilon."]},{"id":"D3","rationale":"These are the cases raw float arithmetic gets wrong, and no seed row exercises them — the seed's totals are whole numbers.","statement":["A test pays a 3 × 0.10 invoice (invoiceTotal() = 0.30000000000000004) in three 0.10 payments and asserts the balance reads 0.20 after the first and the status is paid after the third.","A test asserts a payment one cent above the remaining balance returns 400 and records no payment."]}]},{"id":"dm-3-payments-absent-normalized-at-read","slug":"payments-absent-normalized-at-read","tags":["backwards-compat","api-contract","persistence"],"areas":["keeping-your-data","invoicing"],"title":"Absent payments are normalised at the read edge, not in load()","context":"MC1: a live data/db.json holds invoices with no payments key, and persist() rewrites the whole file with no version field and no migration (server/store/db.ts:30-35, ref.known-limitations). R1-AC3 requires such a record to load and read as fully unpaid. Web code would otherwise have to handle payments being undefined on every render.","decision":"load() and persist() stay untouched. The stored payments key is optional and is created only by addPayment(). Every read projection spreads the record and sets payments: inv.payments ?? [] plus the computed balance, so the wire always carries an array; balance is never written back to the record.","consequences":"Pre-change files load and read as fully unpaid with balance equal to total, and saving an invoice that never got a payment cannot add the key. The web mirror types payments and balance as optional because the list endpoint keeps its old projection, so only the detail read and the 201 body carry them. The cost: reads spread an array per invoice, which is noise at this scale.","reversibility":"two_way","derivedRequirements":[{"id":"D5","rationale":"R1-AC3 is an invariant over a file shape no current test touches; without a case the backwards-compatibility promise is unverified.","statement":["A test reads an invoice whose stored record has no payments key and asserts the response carries payments as an empty array and balance equal to its total.","A test asserts that after an unrelated mutation of that invoice, the in-memory record from getInvoice() still has no own payments key."]}]},{"id":"dm-3-add-payment-single-mutation","slug":"add-payment-single-mutation","tags":["layering","persistence","coupling"],"areas":["invoicing","getting-paid"],"title":"addPayment() is a store mutation; the route never edits the array","context":"MC5: updateInvoice() Object.assigns a Partial<Invoice> and persists (server/invoices/store.ts:35-41), and it is the function the PATCH route already calls. If the route built the array and pushed it through updateInvoice, or persisted twice, the payments list could be dropped or written half-done. arch.layering says the area's store owns every read and write of its record and that each mutation calls persist().","decision":"Add addPayment(id, { amount, paidAt, note? }) to server/invoices/store.ts: find the invoice, push the payment with newId(\"pay\"), apply the paid flip from invoiceBalance(), call persist() once, return the record (undefined when the id is unknown). The POST route calls it and never assembles the array; updateInvoice stays exactly as it is.","consequences":"One persist per recorded payment and one writer of the payments array. The PATCH route still passes only status and notes, so it cannot clobber payments — but that is a property of a shared Object.assign path, so it gets a test rather than an assumption. Cost: the store now imports the balance helper, which is fine because that import is type-erased in the helper's own direction.","reversibility":"two_way","derivedRequirements":[{"id":"D4","rationale":"updateInvoice's Object.assign path is the coupling risk the triage named; one case proves the shared mutation cannot drop the array.","statement":["A test records a payment and then PATCHes the invoice's status, and asserts the payments array and the balance survive the PATCH unchanged."]}]},{"id":"dm-3-paidat-accepts-date-or-timestamp","slug":"paidat-accepts-date-or-timestamp","tags":["api-contract"],"areas":["getting-paid","invoicing"],"title":"paidAt accepts a date or a timestamp and is stored as ISO","context":"Intake question fr2: the request fixes the field name and the default (now) but not the wire shape. Every other date on the record is an ISO timestamp (data/seed.json:31-32), the web's date input yields YYYY-MM-DD, and src/invoices/raising/NewInvoicePage.tsx:34 already converts one with new Date(value).toISOString().","decision":"The endpoint accepts any string Date.parse can read — a YYYY-MM-DD date or a full ISO timestamp — and stores new Date(value).toISOString(). An omitted or empty paidAt defaults to now. A non-string or an unparseable string is a 400 with an actionable lowercase sentence.","consequences":"The form's date input and an API client's timestamp both work, and the stored shape matches issuedAt/dueAt so the detail page keeps displaying dates with slice(0, 10). A date-only value lands at UTC midnight, which is the same calendar day the person typed. Cost: the API is permissive about formats, so each acceptance needs its own case (D6).","reversibility":"two_way","derivedRequirements":[{"id":"D6","rationale":"rule.api-change-has-test covers what a route accepts and rejects, and neither format case is in R4's list of four.","statement":["A test posts a YYYY-MM-DD paidAt and a full ISO paidAt and asserts both come back stored as ISO timestamp strings.","A test posts an unparseable paidAt and asserts 400 with an { error } body and that no payment was recorded."]}]},{"id":"dm-3-record-payment-form-local-state","slug":"record-payment-form-local-state","tags":["web","state","std.web-conventions"],"areas":["getting-paid","when-something-goes-wrong"],"title":"Record payment form keeps local state and re-reads on success","context":"MC8: a failed save must show the server's sentence inline and keep the typed amount, date and note (std.web-conventions; src/invoices/raising/NewInvoicePage.tsx:39-41 shows the pattern). src/invoices/InvoiceDetailPage.tsx:13-16 already owns a reload() that re-reads the invoice through the area's api.ts.","decision":"A new src/invoices/getting-paid/RecordPaymentForm.tsx owns amount, date and note in local useState, posts through recordPayment() in that folder's api.ts, renders failures through <ErrorText> without clearing the fields, and calls the page's existing reload() on success instead of writing the 201 body into state. The form is not rendered for a draft invoice.","consequences":"Balance, the paid badge and the payments list all come from one read path, so they cannot disagree after a payment; the cost is one extra GET per recorded payment. Hiding the form for drafts is a convenience only — the server's 409 stays the control. A component owning its own fields means the page cannot prefill or reset it, which nothing asks for.","reversibility":"two_way","derivedRequirements":[]}],"components":[{"name":"Invoice.payments on the stored record","areas":["invoicing","keeping-your-data"],"change":"modified","citations":[{"line":9,"path":"server/invoices/store.ts","justification":"The Invoice interface today holds id, number, clientId, status, issuedAt, dueAt, lines and optional notes, with no payments field."},{"line":30,"path":"server/store/db.ts","justification":"The comment above persist() states that rewriting the whole file is why a stored-shape change is a one-way door."},{"line":39,"path":"data/seed.json","justification":"inv_1002 is a stored invoice with no payments key, the shape that must keep loading and read as fully unpaid."}],"satisfies":["R1","D5","R5"],"responsibility":["Gains an optional payments array whose entries are { id, amount, paidAt, note? }, so an invoice that has never been paid keeps the record shape it has today.","Keeps every computed field off the record: balance is never a property of the stored Invoice.","Is the server half of the type pair that must change in one commit with src/invoices/api.ts."]},{"name":"Payment type in the web mirror","areas":["invoicing"],"change":"modified","citations":[{"line":4,"path":"src/invoices/api.ts","justification":"The file comment states it mirrors Invoice and InvoiceLine from server/invoices/store.ts plus the fields the API computes at the edge."},{"line":12,"path":"src/invoices/api.ts","justification":"The web Invoice already carries the stored fields plus the computed total and an optional client, so balance joins the same pattern."}],"satisfies":["R1"],"responsibility":["Adds a Payment interface and an optional payments field to the web Invoice, matching the server record in the same change.","Adds the computed balance as an optional field, because only the detail read and the 201 body carry it — the list projection does not.","Stays a duplicated wire type: nothing under src/ imports from server/."]},{"name":"invoiceBalance() in server/amounts/","areas":["amounts"],"change":"new","citations":[{"line":1,"path":"server/amounts/total.ts","justification":"The existing amounts module imports the Invoice type only and sums lines as floats, the pattern balance.ts follows to avoid a runtime cycle with the store."},{"line":16,"path":"server/dashboard/routes.ts","justification":"The dashboard adds invoiceTotal(inv) per outstanding invoice, the call site that becomes invoiceBalance(inv)."}],"satisfies":["R1","D1","D2"],"responsibility":["Exports paymentTotal(inv), summing the payment amounts with the payments key read as possibly absent.","Exports invoiceBalance(inv) as invoiceTotal(inv) minus paymentTotal(inv), rounded to two decimals via Math.round(x * 100) / 100.","Is the single definition of the balance that the detail read, the payment endpoint, the auto-paid check and the dashboard all call.","Leaves invoiceTotal() and its exact-total assertions alone."]},{"name":"addPayment() store mutation","areas":["invoicing","getting-paid"],"change":"new","citations":[{"line":35,"path":"server/invoices/store.ts","justification":"updateInvoice() Object.assigns a Partial<Invoice> onto the found record and persists, the shared path the new mutation avoids so payments cannot be clobbered."},{"line":42,"path":"server/store/db.ts","justification":"newId(prefix) is the repo's only id generator, producing opaque prefixed strings."}],"satisfies":["R2","D2","D4"],"responsibility":["Finds the invoice by id, returning undefined when there is none, so the route can answer 404 before touching anything.","Appends the payment with an id from newId(\"pay\") and a paidAt the route already normalised.","Sets status to paid in the same mutation when the balance after appending rounds to zero cents, and only then.","Calls persist() exactly once, after both the append and the status flip.","Is the only writer of the payments array; updateInvoice() keeps its current signature and body."]},{"name":"POST /api/invoices/:id/payments","areas":["getting-paid"],"change":"new","citations":[{"line":9,"path":"server/invoices/getting-paid/routes.ts","justification":"The PATCH route in this file is registered with requireAuth and builds a Partial<Invoice> from status and notes, the shape the new POST follows."},{"line":12,"path":"server/auth/auth.ts","justification":"requireAuth is the middleware that compares the bearer header and answers unauthorized() when it does not match."},{"line":23,"path":"server/app.ts","justification":"gettingPaidRoutes() is already mounted after the invoice readers, so the new POST is reachable without wiring changes."}],"satisfies":["R2","D6","R5"],"responsibility":["Registers on the existing getting-paid Router behind requireAuth, beside the PATCH it mirrors, so server/app.ts gains no new mount.","Reads only amount, paidAt and note from req.body ?? {}, ignoring any client-supplied id or payments array.","Validates in order: 404 unknown invoice, 400 amount not a finite number above 0, 400 paidAt not parseable, 400 amount above the remaining balance in integer cents, 409 draft.","Normalises an omitted or empty paidAt to now and an accepted date or timestamp to an ISO string.","Calls addPayment() once and responds 201 with the full read shape: stored fields, payments, total, balance and the embedded client."]},{"name":"Single-invoice read gains payments and balance","areas":["invoicing"],"change":"modified","citations":[{"line":25,"path":"server/invoices/routes.ts","justification":"The detail read already spreads the record and adds total via invoiceTotal() plus the embedded client at the edge."},{"line":16,"path":"server/invoices/routes.ts","justification":"The list read maps each invoice to the spread record plus total; this design leaves that line untouched."}],"satisfies":["R1","R2","D5"],"responsibility":["Projects payments: inv.payments ?? [] and balance: invoiceBalance(inv) onto the detail response beside the existing total and client.","Answers a read of an invoice stored without the payments key with an empty array and a balance equal to total.","Leaves GET /api/invoices and its projection unchanged, so the list still returns stored fields plus total only."]},{"name":"conflict() 409 helper","areas":["when-something-goes-wrong"],"change":"new","citations":[{"line":6,"path":"server/errors/http.ts","justification":"badRequest, unauthorized and notFound each set a 4xx status and a JSON { error } body; conflict() follows the same two-line shape."}],"satisfies":["R2"],"responsibility":["Adds conflict(res, message) to server/errors/http.ts, answering 409 with the same { error: \"<lowercase sentence>\" } body as the other helpers.","Keeps the wording of the draft refusal in the one file that decides how failures are spoken."]},{"name":"Dashboard outstanding sums balances","areas":["dashboard"],"change":"modified","citations":[{"line":16,"path":"server/dashboard/routes.ts","justification":"The loop adds invoiceTotal(inv) for each outstanding invoice, the single expression this change replaces."},{"line":7,"path":"server/invoices/getting-paid/outstanding.ts","justification":"isOutstanding() returns true for sent or overdue and stays as it is, per the status-vocabulary rule."},{"line":28,"path":"src/dashboard/DashboardPage.tsx","justification":"The stat is labelled \"Outstanding (sent + overdue)\", which remains accurate once the sum is over balances."}],"satisfies":["R3","D1"],"responsibility":["Adds invoiceBalance(inv) instead of invoiceTotal(inv) while accumulating outstanding over the same isOutstanding() set.","Leaves isOutstanding(), the status vocabulary and the response fields unchanged, so the \"Outstanding (sent + overdue)\" label still describes what it computes.","Keeps count and byStatus exactly as they are."]},{"name":"recordPayment() web API call","areas":["getting-paid"],"change":"modified","citations":[{"line":4,"path":"src/invoices/getting-paid/api.ts","justification":"setInvoiceStatus in this file already calls request() with a method and JSON body and types the Invoice it gets back."},{"line":4,"path":"src/errors/errorFromResponse.ts","justification":"A failed response becomes an Error carrying the server's error field, which is the text the form must show."}],"satisfies":["R3"],"responsibility":["Adds recordPayment(id, { amount, paidAt?, note? }) to the getting-paid area's api.ts, returning the typed Invoice.","Posts through the shared request(), so the bearer header, JSON encoding and 401 redirect stay in one place.","Turns a non-2xx response into the Error whose message is the server's { error } sentence."]},{"name":"RecordPaymentForm component","areas":["getting-paid","when-something-goes-wrong"],"change":"new","citations":[{"line":6,"path":"src/invoices/getting-paid/StatusActions.tsx","justification":"The existing component in this folder takes an invoice and an onChanged callback and awaits its api call before reloading, the pattern this form follows."},{"line":39,"path":"src/invoices/raising/NewInvoicePage.tsx","justification":"The existing form catches a failed save, calls setError(String(err)) and leaves its typed fields untouched, rendering through ErrorText."},{"line":35,"path":"src/ui/styles.css","justification":"label, input, .card, table and .error already exist, so the form needs no new styling."}],"satisfies":["R3"],"responsibility":["Lives in src/invoices/getting-paid/ beside StatusActions and takes the invoice plus an onChanged callback from the detail page.","Keeps amount, date and note in local useState and never clears them when the save fails, so a retry costs nothing typed.","Renders the failure through <ErrorText error={...} /> above the submit button, using the existing .error class.","Calls recordPayment() then onChanged() on success, letting the page's reload() refresh balance, status and the payments list from the server.","Disables its submit button while a request is in flight, and renders nothing for a draft invoice."]},{"name":"InvoiceDetailPage payments and balance","areas":["invoicing"],"change":"modified","citations":[{"line":13,"path":"src/invoices/InvoiceDetailPage.tsx","justification":"The page already owns reload(), which re-reads the invoice through getInvoice() and sets state — the callback the form needs."},{"line":67,"path":"src/invoices/InvoiceDetailPage.tsx","justification":"The line-item table ends in a total row rendered with money(invoice.total), where the balance row joins."}],"satisfies":["R3"],"responsibility":["Renders a Payments card listing each payment's money(amount), paidAt.slice(0, 10) and note when present, with an empty-state row when there are none.","Adds a Balance row under the total row, shown through money(), read from the invoice the page already holds.","Mounts RecordPaymentForm under the payments card and passes the page's existing reload() as onChanged.","Keeps loading, error and money rendering on the paths the page already uses."]},{"name":"getting-paid API test cases","areas":["getting-paid"],"change":"modified","citations":[{"line":14,"path":"server/invoices/getting-paid/getting-paid.test.ts","justification":"The file holds two PATCH cases built on createApp() with the DEMO_TOKEN header and resetForTests(), the harness every new case reuses."},{"line":19,"path":"server/dashboard/dashboard.test.ts","justification":"The dashboard case asserts the exact outstanding sum, the test this change updates to a sum of balances."}],"satisfies":["R4","D3","D4","D5","D6"],"responsibility":["Gains the four named cases R4 requires: 201 happy path on inv_1002, 400 over-payment, 409 draft on inv_1004, and the auto-transition to paid at a zero balance.","Gains the 401-without-token and 404-unknown-id cases the auth and api-convention rules demand for a new route.","Gains the cases the decisions oblige: paidAt in both accepted formats and an unparseable one, the 3 × 0.10 invoice paid in three payments, a one-cent over-payment, a payment surviving a later status PATCH, and a record with no payments key reading as fully unpaid.","Keeps each case built through createApp() with resetForTests() in beforeEach, so nothing touches data/db.json.","Builds the float case in-test — POST /api/invoices then a status PATCH to sent — rather than adding a seed row."]}],"assumptions":{"none":false,"items":[{"assumption":"The 201 body is the full GET /api/invoices/:id read shape: stored fields, payments, total, balance and the embedded client.","insteadOfAsking":"Intake's fr1 (non-blocking): the detail page already reads invoice.total and invoice.client, so a thinner body would force a second request."},{"assumption":"paidAt accepts a YYYY-MM-DD date or a full ISO timestamp, is stored as an ISO string, and an unparseable value is a 400.","insteadOfAsking":"Intake's fr2 (non-blocking): every other date on the record is an ISO timestamp in data/seed.json and the web already converts date inputs that way."},{"assumption":"R4's four scenarios are a minimum: the 401-without-token case the blocking auth rule demands is in scope, as are the cases these decisions oblige.","insteadOfAsking":"Intake's fr3 (non-blocking); rule.api-change-has-test would reject the route without them anyway."},{"assumption":"No invoice status is added, renamed or removed — paid is only newly reachable by an automatic path — so none of the four places that define the status set is in this change's file list.","insteadOfAsking":"The request names no new status and the four badge classes already exist in src/ui/styles.css."},{"assumption":"A payment against an invoice whose balance is already 0 is a 400 for exceeding the remaining balance of 0, not a 409.","insteadOfAsking":"Intake settled that only draft is a state conflict, so a zero balance is an amount the guard rejects."},{"assumption":"One server process serves the file, as today, so no locking or atomic write is introduced.","insteadOfAsking":"ref.known-limitations lists the absence of locking as deliberate and the request says nothing about concurrency."}]},"mapProposal":[],"alternatives":[{"id":"alt-do-nothing","title":"Leave manual Mark paid alone","approach":["No payments concept: the person presses Mark paid on the detail page when the money arrives, as StatusActions.tsx already offers.","The invoice keeps one status and no amounts collected, and the dashboard keeps summing invoiceTotal() over sent and overdue.","Partial payments stay invisible: either the invoice is paid or it still shows its whole total as outstanding.","The person records what they actually received in the invoice notes field, which the PATCH route already edits."],"tradeoffs":{"cons":["Part-payment is the case the request exists for, and this leaves it with nowhere to go.","Notes text is the only record of money received, so no amount can be summed or audited.","Nothing can move an invoice to paid on the evidence of payments, so outstanding stays wrong until the person remembers to click."],"pros":["Zero new stored shape, so no one-way door and no backwards-compatibility obligation.","No new endpoint, no new web component and no new test surface.","The dashboard's meaning stays exactly what its label says today."]},"isDoNothing":true,"whyRejected":["R1 to R3 ask for a payment list, a derived balance and a form; nothing here delivers them.","The absence of a payment record is the defect, not a cost this design was trying to avoid."]},{"id":"alt-sibling-collection","title":"Payments as a top-level collection in the db","approach":["Db gains a payments array beside clients and invoices, each row carrying an invoiceId foreign key.","server/invoices/store.ts reads and writes it, or a new server/payments folder with its own policy.yaml owns that record.","The detail read filters the collection by invoiceId to project payments, and the dashboard filters it to subtract what has come in.","addPayment() pushes onto that array, so the Invoice record and its web mirror stay exactly as they are."],"tradeoffs":{"cons":["A larger stored-shape change: a new top-level key every existing reader must tolerate being absent, which is the same compatibility problem moved one level up.","Every balance read, the guard and the dashboard now join two collections instead of reading one record, in a repo with no query layer.","It adds a folder and a functional area to a code map the request did not ask to grow."],"pros":["The invoice record's stored shape is untouched, so a pre-change db.json is genuinely unchanged.","A payment gets its own id and can later be edited, voided or refunded without restructuring anything.","Reporting across all payments needs no walk of every invoice."]},"isDoNothing":false,"whyRejected":["The request states the invoice carries payments[], and an invoice is one JSON record here — filtering a sibling array per read costs more than the optional field it avoids.","It does not dodge the one-way door: a new top-level key is at least as much of a stored shape as a nested optional one.","The new folder would need its own area in the map, and nothing there claims payments today."]},{"id":"alt-stored-balance","title":"Store the balance on the invoice","approach":["Invoice gains payments plus a stored balance number, written by the store on every mutation.","addPayment() appends the payment and sets balance to total minus amount in one persist(); the dashboard sums the stored balance directly.","The detail read stops computing anything and returns what is stored, the way it returns status and dueAt.","A guard in the store rejects an amount that would drive the stored balance below zero."],"tradeoffs":{"cons":["std.api-conventions forbids the store holding a computed field, and every other money figure here is derived at the edge.","Invoices written before the change have no balance, so a backfill becomes part of a change whose whole compatibility story was absent-means-none.","Any later change to line items or totals silently invalidates the stored figure, and nothing recomputes it."],"pros":["Reads get cheaper and dumber: the dashboard's outstanding sum is one reduce with no recomputation.","The number shown at write time is the number stored, so no two code paths can disagree afterwards.","A later list endpoint could show balance without touching every invoice's lines."]},"isDoNothing":false,"whyRejected":["It trades a two-line helper for a migration and a denormalised field that can drift from its own lines.","The rounding rule it saves still has to live in exactly one place, so the saved complexity is nominal."]},{"id":"alt-route-side-mutation","title":"Assemble the payments array in the route and PATCH it","approach":["No new store function: the route calls getInvoice(), builds a new array from the record plus the payment, and passes it to updateInvoice().","The status flip is a second updateInvoice() call when the new balance is zero, or the same patch with both fields set.","The existing 404 and Object.assign behaviour in updateInvoice() does the record writing.","The web and the tests see the same responses as the chosen design."],"tradeoffs":{"cons":["arch.layering puts every write of a record in its area's store, so a route assembling a stored array is a rejected pattern, not a shortcut.","Two updateInvoice() calls means two whole-file writes for one logical payment, and the second can fail leaving a paid invoice with a balance.","Passing payments through a Partial patch makes the field droppable by whatever route reuses updateInvoice() next — the coupling the triage named."],"pros":["Fewest new symbols in the repo: one route, no store export, no signature to document.","The PATCH route's shape is already familiar, so the diff reads like a sibling of it.","Nothing changes in server/invoices/store.ts beyond the type."]},"isDoNothing":false,"whyRejected":["It moves the record's invariant out of the only function allowed to write the record.","It buys nothing the single store mutation does not already provide, and costs a second persist on the flip path."]},{"id":"alt-web-computed-balance","title":"Send payments only and let the web compute the balance","approach":["The detail response carries payments but no balance; src/invoices/api.ts or the page computes total minus the sum, rounding locally.","The over-payment guard moves into the form, which compares what was typed against the locally computed balance, and the server re-checks.","The dashboard keeps summing invoiceTotal() server-side, since the list endpoint carries no payments to subtract.","Rounding then exists twice: once in TypeScript for the browser, once in the store's guard."],"tradeoffs":{"cons":["R1-AC2 and R2-AC9 become unenforceable: a client-side guard is advice, and a stored balance could still go negative.","R3's dashboard change is server-side work regardless, so the summing logic exists twice by necessity rather than once.","Two rounding implementations drift the first time someone touches one of them, which is what D1 exists to prevent."],"pros":["The API response gains one field instead of two, and the list endpoint needs nothing.","The form can reject a bad amount before any round trip, so the person sees it sooner.","Fewer server-side helpers: no amounts/balance.ts and no new import from the dashboard."]},"isDoNothing":false,"whyRejected":["The request asks for the balance as a property of the invoice, and only the server can be the authority on whether a payment exceeds what is left.","R3's dashboard change means the derivation is server-side anyway, so the read should hand out the same number."]}],"notAddressed":[],"verification":[{"shape":"example","method":"test","strategy":"Cases in server/invoices/getting-paid/getting-paid.test.ts: inv_1002 (total 2640) with one 500 payment reports balance 2140; an invoice built in-test as 3 × 0.10 reads 0.20 after one 0.10 payment; an invoice with no payments key reads balance equal to total.","requirementId":"R1"},{"shape":"protocol","method":"test","strategy":"The route's named cases walk the whole contract through createApp(): 201 with the full read shape, 400 for amount 0, negative, above balance or an unparseable paidAt, 409 draft with nothing persisted, 401 without the token, 404 unknown id, paidAt defaulted to now within a minute, and status paid at a zero balance.","requirementId":"R2"},{"shape":"example","method":"demonstration","strategy":"Manual walk of the running app: sign in, open INV-0002, record 500 with a note and see the row with money(amount), the date and the balance; then submit 99999 and see the server's sentence inline with 99999, the date and the note still in the fields; the dashboard reads 5,510.00 against 6,010.00 before the payment.","requirementId":"R3"},{"shape":"invariant","method":"test","strategy":"npm test passes with a named case for each of R4's four scenarios plus the 401 and 404 cases, and the file's two existing PATCH cases still run.","requirementId":"R4"},{"shape":"invariant","method":"inspection","strategy":"The diff is walked against the boundary: files only under server/ and src/, data/seed.json absent from it, package.json dependencies unchanged, README, husky, deploy.yaml and _rogo/ untouched, and data/db.json never in the diff.","requirementId":"R5"},{"shape":"invariant","method":"inspection","strategy":"Search server/ for a total-minus-payments computation: the only definition is invoiceBalance() in server/amounts/balance.ts, and the detail read, the POST route, addPayment() and server/dashboard/routes.ts all import it.","requirementId":"D1"},{"shape":"invariant","method":"analysis","strategy":"Read the guard and the flip: both take Math.round(x * 100) integers, no raw subtraction is compared and no epsilon appears; checked against the residues the float case produces (0.19999999999999998 becomes 20 cents, 2.78e-17 becomes 0).","requirementId":"D2"},{"shape":"example","method":"test","strategy":"An in-test invoice of 3 × 0.10 raised via POST /api/invoices and marked sent is paid three times at 0.10: 0.20 after the first and still sent, status paid with balance 0 after the third; one cent above a remaining balance returns 400.","requirementId":"D3"},{"shape":"invariant","method":"test","strategy":"Record a 500 payment on inv_1002, then PATCH its status to overdue, and assert the response and the record from getInvoice() still carry one payment and balance 2140.","requirementId":"D4"},{"shape":"example","method":"test","strategy":"GET /api/invoices/inv_1001 (no payments key in the seed) asserts payments [] and balance equal to its total 4520; then PATCH its notes and assert the in-memory record still has no own payments key.","requirementId":"D5"},{"shape":"example","method":"test","strategy":"POST paidAt \"2026-08-15\" and paidAt \"2026-08-15T10:00:00.000Z\" and assert both come back as ISO timestamp strings on the same calendar day; POST paidAt \"last tuesday\" and assert 400 with an { error } body and no payment recorded.","requirementId":"D6"}],"mustCoverEcho":[{"id":"MC1","item":"Backwards-compatible load: an invoice persisted without a payments key loads unchanged and reads as having no payments; persist() must not force the key onto pre-change invoices.","where":"Decision dm-3-payments-absent-normalized-at-read; components \"Invoice.payments on the stored record\" and \"Single-invoice read gains payments and balance\"; D5"},{"id":"MC2","item":"The payments array lands on the Invoice type in server/invoices/store.ts and its mirror in src/invoices/api.ts in the same change, with the computed balance added to the web mirror only.","where":"Components \"Invoice.payments on the stored record\" and \"Payment type in the web mirror\"; data model \"Web mirror fields\""},{"id":"MC3","item":"One balance derivation (round total minus payments to 2) that the detail read, the amount check, the auto-paid test and the dashboard all call, with invoiceTotal() and its exact-total tests untouched.","where":"Decision dm-3-balance-helper-in-amounts; component \"invoiceBalance() in server/amounts/\"; D1"},{"id":"MC4","item":"The POST endpoint's contract: 404 unknown id; 400 for amount not > 0, amount above the balance, invalid paidAt, as { error } bodies; 409 for a draft invoice; 201 with the invoice in the full read shape.","where":"Interface change and component \"POST /api/invoices/:id/payments\"; decision dm-3-guard-and-flip-in-integer-cents; R2 verification"},{"id":"MC5","item":"Recording a payment and the auto-paid flip are one store mutation with one persist(), and no code path can drop the payments array from the record.","where":"Decision dm-3-add-payment-single-mutation; component \"addPayment() store mutation\"; D4"},{"id":"MC6","item":"GET /api/invoices/:id gains payments and balance while the list endpoint and its response stay unchanged.","where":"Component \"Single-invoice read gains payments and balance\"; interface changes for the two GET routes; nonGoals"},{"id":"MC7","item":"Dashboard outstanding becomes the sum of balances over sent+overdue invoices; isOutstanding() and the status vocabulary are unchanged.","where":"Component \"Dashboard outstanding sums balances\"; interface change \"GET /api/summary\"; conformance row for rule.status-vocabulary-in-sync"},{"id":"MC8","item":"Web: a Record payment form under src/invoices/getting-paid/ (amount, date, note) calling the area's api.ts, the detail page lists payments and shows the balance, and a failed save shows the server's message with typed values kept.","where":"Decision dm-3-record-payment-form-local-state; components \"RecordPaymentForm component\", \"InvoiceDetailPage payments and balance\", \"recordPayment() web API call\""},{"id":"MC9","item":"Named test cases in the route's test file: 201 happy path, 400 over-payment, 400 amount 0, 409 draft, auto-transition to paid, 401 without token, 404 unknown id.","where":"Component \"getting-paid API test cases\"; R4 verification; D3, D5 and D6 add the float, persistence and format cases"}],"openQuestions":[{"owner":"requester","blocking":false,"question":"Is a payment against an invoice whose balance is already 0 best answered 400 (amount exceeds the remaining balance of 0) as designed, or 409 because the invoice state forbids it?","requirementId":"R2"},{"owner":"requester","blocking":false,"question":"R4 names four scenarios; this design adds the auth rule's 401 case plus the rounding, format and persistence cases the decisions oblige. Should any of those extras be dropped?","requirementId":"R4"},{"owner":"requester","blocking":false,"question":"Should a paid invoice with a remaining balance still count as outstanding on the dashboard? This design leaves isOutstanding() alone, so it does not — see the paid-invoice-hides-remaining-balance risk.","requirementId":"R3"}],"dataModelChanges":[{"name":"Invoice.payments?: Payment[]","change":"Optional array on the stored record, entries { id: string; amount: number; paidAt: string; note?: string }. Absent means no payments; only addPayment() creates the key. balance is not a stored field.","citations":[{"line":9,"path":"server/invoices/store.ts","justification":"The Invoice interface is the record's whole stored shape and gains the optional field here."},{"line":22,"path":"server/store/db.ts","justification":"load() JSON.parses data/db.json straight into Db, so a record without the new key must read as valid and unpaid."}]},{"name":"Persisted files written before the change","change":"No migration and no backfill: an existing data/db.json keeps its invoices key-free until one receives a payment, and a save caused by any other mutation does not add the key.","citations":[{"line":33,"path":"server/store/db.ts","justification":"persist() writes the in-memory object as it stands, so nothing rewrites a record's fields and an absent key stays absent."}]},{"name":"Web mirror fields","change":"src/invoices/api.ts gains interface Payment and, on Invoice, payments?: Payment[] and balance?: number alongside the existing total and optional client.","citations":[{"line":12,"path":"src/invoices/api.ts","justification":"The web Invoice duplicates the server record plus edge-computed fields, which is where the optional payments and balance belong."}]},{"name":"data/seed.json","change":"Unchanged. Every test row is built in-test or already exists (inv_1002 sent, inv_1004 draft), so no fixture with a real-looking identity is added.","citations":[{"line":63,"path":"data/seed.json","justification":"inv_1004 is the draft row the 409 case uses, and the seed's emails all sit on .example domains."}]}],"interfaceChanges":[{"name":"POST /api/invoices/:id/payments","change":"New. Body { amount, paidAt?, note? }. 201 with the full read shape: stored fields plus payments, total, balance and the embedded client. 401 without a token; 404 unknown id; 400 for a non-numeric or non-positive amount, an amount above the remaining balance, or an unparseable paidAt; 409 for a draft invoice.","citations":[{"line":9,"path":"server/invoices/getting-paid/routes.ts","justification":"The route joins the PATCH in this file, which is registered with requireAuth and answers notFound() for an unknown id."},{"line":14,"path":"server/errors/http.ts","justification":"notFound shows the { error } body shape every failure case above follows."}]},{"name":"GET /api/invoices/:id","change":"Response gains payments (an array, empty when the stored record has no key) and balance (a cents-rounded number). Stored fields, total and the embedded client are unchanged, and the status union is unchanged.","citations":[{"line":25,"path":"server/invoices/routes.ts","justification":"The projection line that spreads the record and adds total and client is where payments and balance join."}]},{"name":"GET /api/invoices","change":"Unchanged by design: no payments, no balance, the same spread-record-plus-total mapping, so InvoicesPage needs nothing.","citations":[{"line":16,"path":"server/invoices/routes.ts","justification":"The list maps each invoice to the spread record plus total, and this change does not touch that expression."}]},{"name":"PATCH /api/invoices/:id","change":"Unchanged. It still accepts any status value and copies only status and notes, which is why it can neither write nor erase payments; no transition guard is added behind the payment flip.","citations":[{"line":11,"path":"server/invoices/getting-paid/routes.ts","justification":"The route builds a Partial<Invoice> from status and notes only, and a comment notes that any transition is accepted."}]},{"name":"GET /api/summary","change":"Response fields unchanged; the outstanding number is now the sum of balances over sent and overdue invoices instead of the sum of their totals.","citations":[{"line":18,"path":"server/dashboard/routes.ts","justification":"The route responds with count, byStatus and outstanding, the same three fields this change recomputes."}]},{"name":"recordPayment() in src/invoices/getting-paid/api.ts","change":"New exported function posting to /api/invoices/:id/payments with a JSON body and a typed Invoice return, calling the shared request().","citations":[{"line":4,"path":"src/invoices/getting-paid/api.ts","justification":"setInvoiceStatus in the same file is the exact shape this addition copies: request() with a method, a JSON body and an Invoice return type."}]}],"derivedRequirements":[{"id":"D1","rationale":"Four readers of one derived figure drift the moment one of them rounds differently, and R1-AC2 and R3-AC4 both depend on a single basis.","statement":["Every balance reported to a client — the detail read, the payment endpoint's 201 body, the dashboard's outstanding sum and the auto-paid check — comes from invoiceBalance() in server/amounts/balance.ts.","No second module computes total minus payments anywhere under server/ or src/."],"fromDecisionId":"dm-3-balance-helper-in-amounts"},{"id":"D2","rationale":"The invariant R2-AC9 and the flip in R2 both depend on a stated comparison basis; with floats, an unrounded comparison is the failure the triage named.","statement":["The amount-vs-balance guard and the auto-paid check compare Math.round(x * 100) integers, never raw float differences and never an epsilon."],"fromDecisionId":"dm-3-guard-and-flip-in-integer-cents"},{"id":"D3","rationale":"These are the cases raw float arithmetic gets wrong, and no seed row exercises them — every seeded total is a whole number.","statement":["A test pays a 3 × 0.10 invoice (invoiceTotal() = 0.30000000000000004) in three 0.10 payments and asserts the balance reads 0.20 after the first and the status is paid after the third.","A test asserts a payment one cent above the remaining balance returns 400 and records no payment."],"fromDecisionId":"dm-3-guard-and-flip-in-integer-cents"},{"id":"D4","rationale":"updateInvoice's Object.assign path is the coupling risk the triage named; one case proves the shared mutation cannot drop the array.","statement":["A test records a payment and then PATCHes the invoice's status, and asserts the payments array and the balance survive the PATCH unchanged."],"fromDecisionId":"dm-3-add-payment-single-mutation"},{"id":"D5","rationale":"R1-AC3 is an invariant over a file shape no current test touches; without a case the backwards-compatibility promise is unverified.","statement":["A test reads an invoice whose stored record has no payments key and asserts the response carries payments as an empty array and balance equal to its total.","A test asserts that after an unrelated mutation of that invoice, the in-memory record from getInvoice() still has no own payments key."],"fromDecisionId":"dm-3-payments-absent-normalized-at-read"},{"id":"D6","rationale":"rule.api-change-has-test covers what a route accepts and rejects, and neither format case is in R4's list of four.","statement":["A test posts a YYYY-MM-DD paidAt and a full ISO paidAt and asserts both come back stored as ISO timestamp strings.","A test posts an unparseable paidAt and asserts 400 with an { error } body and no payment recorded."],"fromDecisionId":"dm-3-paidat-accepts-date-or-timestamp"}]}}
```
