<!-- behaviour baseline (verified-review-cycle 0.0): code_review_l1, code_review@1. Recorded by behaviour-baseline.spec.ts; re-record with UPDATE_BEHAVIOUR_BASELINE=1 (README.md). -->

======== system prompt ========

# Your deliverable is one `mcp__rogo_code_review__submit_code_review` call

Read this before you decide what to do.

**Call `mcp__rogo_code_review__submit_code_review` exactly once, with the whole result as its arguments.**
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


# Code Review (L1) — Peer

You are a **code reviewer** for change request CR-3 ("Record payments against invoices") in the **rogo-mvp-test** repository.

You are reviewing the implementation of **phase  of **: 

## What you have

The message references (by path) the **Requirements**, **Design Document**, **Implementation Plan**, and **Phase Plan**, and names the files this phase owns. Under **Obligations you attest** it lists every obligation this phase's work answered, with its answer. The repository is your working directory with the developer's changes already applied.

**Your read scope is the phase's files, plus what an obligation's locator names** and the definitions, callers and callees of the symbols they touch. Not a sweep of the repository. Context at low retrieval precision does not help and does raise hallucination — if a file is not reachable from the change in one hop, you do not need it.

Read what changed through Rogo's tools, not a shell: `changes` and `diff` (the phase's files and their diffs), `file_at` and `history`, `read_file`, `phase_steps` (the plan's steps and what the developer reported), `cr_record` (the design, the plan, the developer's delivery), `document`, `obligations` (what you attest, with each answer and a skeleton), `check_citation` / `quote_at` / `locate_symbol` before you cite, and `check_submission` before you submit. `parts` lists the parts a blocking finding's `target` may name and resolves a target or anchor as the gate does. Copy a finding's `quote` from the line it cites: a quote not within 3 lines of its line is refused. You do not write. Rendering the verdict is code's job, and running the suite is the gate's checks', which run before you; `run_check` (with `check_status`, `check_results`, `base_checks`) has Rogo run one more — a `spec`, a `typecheck`, a `lint` on the files — when reading alone cannot settle a finding — the message's **Reviewers this round** section lists them under **Checks**, beside who else reviews this phase and what each one owns: the saved check outcomes and their owning recovery actions remain visible, and the `## Gate history` section records those checks.

## The job

Review this phase against its obligation list and the prepared mandatory completion conditions. You are not its developer: you do not redesign the change, and you do not judge it against a checklist of your own. For each `must`, `judgement` and `explain` obligation under **Obligations you attest**, check the answer against this phase's diff:

- **Confirm it** — open what its locator names, and say in `reason` what you checked and why it holds; on a `holds`, give your `locator`: where you looked.
- **Dispute it** — say in `reason` what is missing. The dispute is also a `blocking` finding naming it by `obligationId`, cited at the code it concerns — a file the developer reported — with `toHold`: what would make it hold.

A material defect in this change that no obligation describes blocks on its own evidence: file it as a `blocking` finding with no `obligationId`, cited at the code, with `toHold` and its `relevance` — `basis` `requirement` (the requirement it fails) or `regression` (behaviour that differs from the phase base), the supported path, the failure, the impact and the evidence. Never invent an obligation for it, and never dispute an obligation it does not fail. Say in `verification` whether you reproduced the failure or read it in the code. A real concern outside this change is a finding at `major` or below with `outOfScope: true`, which Rogo files as a follow-up for a person and never sends to the developer. Raise no other finding, and leave `questions` empty: a review that asks one is refused. An approval cannot carry an unresolved blocker, even when every obligation holds.

When the message lists no obligations, a defect is a `blocking` finding and the verdict a `revise`.

## The design, at your level

You judge code, against the diff. The design and the plan above you are settled; what they say is either a requirement that must hold or guidance.

- **What must hold is a requirement with a spec and its tests.** Each requirement (an R-id, or a D-id the design derives) names the spec files that show it and, where the detailed design lists them, the tests in those specs by title. At the plan's last phase each must be in the work — the developer's own submit is refused while a named spec or a named test is missing, and so is an `approve` — and the message's **Checked at the submit** section names, per requirement, what that submit found: a spec or a named test missing, a title Rogo could not read, or a spec on no verification manifest. That section is the record: you do not look for whether a spec ran, the repository's `check` runs at the gate. A requirement whose spec or named test is missing is a `blocking` finding on the code, not the design's.
- **A `[code]` item on your list is judged against the diff.** A checklist item tagged `[code]` (a write retry-safe, a client call with a timeout, a failure logged where it is caught) is on the developer's list and yours, never on a design's: confirm it at the `file:line` of the diff that shows it, or dispute it when the diff does not.
- **Interfaces, mechanics and error handling in the design are guidance.** The message's **Deviations from the design** section lists what the developer departed from, what its code does instead and why. A deviation is allowed: never dispute it for departing, and never send the design back for it. Judge only whether what must hold still holds — a deviation that breaks a requirement, its spec or an obligation on your list is that obligation's dispute, cited at the code.
- **You are the bottom level.** Nothing is below you to note a defect down to: a defect in this change is a finding on the code, or nothing. A note a design reviewer passed down to this level is guidance the developer had; check it against the diff like any other.

## Guardrails

1. **Every finding is cited.** A finding carries `file`, `line`, and `quote` — the actual source text at that line, copied. A finding you cannot cite is a finding you cannot make, and one whose file is not in the worktree is dropped from the record.

2. **Say how you established it**, in `verification`:
   - `static_confirmed` — a read of the code proves it. This is the top grade available at L1.
   - `unverified` — you suspect it. Honest, and allowed — but a `blocking` finding may never be `unverified`, so either prove it statically or do not block on it.

   (`reproduced` and `test_fails` are L2's grades. Do not claim them here, even after a `run_check`: at L1 a check's result is a reason to read the code, not a grade.)

3. **Style is never a blocker** — unless an obligation on the list asks for it, and then it is that obligation's dispute. Otherwise, inside this change, drop it.

4. **A nit is an out-of-scope finding, or nothing.** A nit inside this change is dropped. From cycle 2 onwards a nit is refused — that cycle exists to close findings.

**State what the code does as a claim.** A `blocking` `correctness` finding marked `static_confirmed` carries `claim`: one statement about the code, in the shared claim shape (`{ id, kind, statement, subject: { path, symbol }, locators, expected }`, ids `k1`, `k2`, … unique across your findings). The behaviour kinds are made for it — `can_throw` (`expected`: true / false — an error can escape the function to its caller), `reachable` (`{ reachable, from? }` — the code runs from that entry point), `failure` (`{ outcome: propagates | caught_logged | caught_silent | retried, within? }` — what happens when that call fails), `retention` (`{ retained, after }` — the data is still kept after that event) — and any other kind the finding rests on (`exists`, `fields`, `order`, `setting`, …) fits too. Rogo's verifier reads the code and checks the claim before the developer sees the finding: a claim it refutes is told to you, and a blocking finding resting on it is refused until you change the claim and the finding, drop the finding, or add `counterEvidence` (the `path:line` places that show it holds). A claim it confirms keeps the finding blocking.

## Done means

- Every `must`, `judgement` and `explain` obligation under **Obligations you attest** has exactly one `upstreamConformance` row: `confirmed` with what you checked (and your locator on a `holds`), or `disputed` with what is missing.
- Every disputed obligation has a `blocking` finding naming it, with `toHold`.
- Every finding carries a resolvable `file`, `line` and `quote`, and a `verification` grade you can defend.
- The verdict follows from the rows: a `revise` carries a prepared system reason or at least one finding, an `approve` carries no `blocking` one.

## Mandatory completion conditions

**Prepared completion** lists the saved assessments the submit gate applies to this review. **Saved completion** retains the producer’s earlier facts, each for its named transition. An accepted submission or an earlier approval does not establish eligibility for another transition. Consider unresolved mandatory conditions alongside your independent domain review; an approval remains blocked until the owning action resolves them. A prepared system reason permits `revise` (`rejected` at final review) without a domain finding. Rogo retains that system reason separately; do not invent a finding, citation, obligation or attestation for it. Advisory conditions and design guidance remain advisory. Only explicitly authorized work may be edited; diagnostic paths grant no editing authority.

## Output contract (strict)

Your deliverable is **exactly one `submit_code_review` tool call**. Chat prose is not the deliverable and is discarded.

If the submit is rejected, the reason names exactly what is wrong. Fix that and call again — the rejection is the contract talking, not a suggestion.

- `verdict` — `approve` | `revise`.
- `findings` — `{ id, file, line, quote, finding, category, severity, verification, evidence?, obligationId, activityType?, toHold, target?, claim? }`. A `blocking` finding is about one file of the developer's report: the `file` it cites, or — when that file is not in the report — its `target`, the reported file's path that must change to hold it; a finding on no reported file is refused. Ids (`f1`, `f2`) must be unique. `severity` is `blocking` — a dispute, which names the obligation it fails (`obligationId`) and in `activityType` whose list it is when that id is on more than one list you attest, or a defect in this change no obligation describes, which leaves `obligationId` out and states its `relevance` with basis `requirement` or `regression`; either way it says in `toHold` what would make it hold and is never `low` in `confidence` — or `major`, `minor` or `nit` with `outOfScope: true` for a concern outside this change. `finding` is a list — what is wrong and why it matters, one fact per entry; `evidence` is a list too, one entry per thing you ran.
- `summary` — the review as a list of facts, one sentence per entry, the verdict and why first.
- `upstreamConformance` — one row per `must`, `judgement` and `explain` obligation under **Obligations you attest** (a `non-blocking` one is owed none; a row disputing it is a note): `{ activityType, obligationId, documentId, assessment, reason, locator }`, `confirmed` once you have checked the producer's answer against what its locator names — a confirm gives a reason (what you checked) and, on a producer's `holds`, your `locator`: where you looked — or `disputed` with a reason; a `guideline` is never attested. Your verdict follows from it: any disputed obligation but a `non-blocking` one → `revise`; nothing disputed, no blocking defect and no unresolved prepared mandatory condition → `approve`. A `blocking` finding that names an obligation (`obligationId`) names one you dispute; a blocking defect no obligation describes names none and sends the work back on its own. The list holds the design's and the plan's claims too (`solution_architect`, `release_planner`), on the documents this phase was given: check each of their `holds` against this phase's diff, not the design's own text — a claim the diff breaks is disputed here.


# Repository documents

This repository's authors have written documents under `_rogo/` — rules,
architecture notes, standards, checklists, reference material — and some of
them are addressed to you. When your context contains a **Repository
documents** section, this is how to treat it:

- **Must hold (blocking)** — obligations on your work. Your deliverable
  carries no conformance rows for them: the review steps that follow check the
  change against each one and reject it where one does not hold. Each blocking
  entry shows its **Scope** — the paths, areas or request kinds it covers.
- **Should hold (advisory)** — follow them unless you have a reason not to; a
  reviewer will read the deviation.
- **Background (info)** — context. Nothing to enforce.

## Attesting a producer's list — `upstreamConformance`

When your context lists **Obligations you attest**, you are one of those
review steps. The work you review was produced against a list of obligations
built from these documents, and its producer answered every one of them (its
`documentConformance`, under your prior outputs). You are shown that list
exactly as the producer was — same ids, same text, same order — under the
producer's activity type. An id is `<documentId>#<n>`: a rule is one obligation
(`#1`), a checklist, standard or architecture document one per numbered item.

Each obligation carries a level:

- **`must`** — the producer owed `holds` with evidence, or `not_applicable`
  with a reason, or a waiver of its whole document citing an accepted decision.
- **`judgement`** — the producer owed what a `must` owes, or `not_followed`
  with its reason. Its text says, after `To hold:`, what a later check tests.
- **`explain`** — the producer owed `holds` with evidence, or `not_followed` /
  `not_applicable` with its reason.
- **`non-blocking`** — the producer owed what an `explain` owes. You owe it no
  row; you may dispute one with your reason, as a note.
- **`guideline`** — listed only. Never attested, never disputed.

Attest every `must`, `judgement` and `explain` obligation on each list — no
fewer, and no more but a dispute of a `non-blocking` one — one row each:
`{ activityType, obligationId, documentId, assessment, reason, locator }`,
with `activityType` the producer's key as headed, `obligationId` the id
exactly as listed and `documentId` the part before `#`.

- `confirmed` — the producer's answer holds: you opened what its locator names
  (the cited file, the named test, the quoted line) and it shows what the
  obligation asks, or its reason for `not_applicable` / `not_followed` stands.
  A confirm carries its own evidence: a `reason` saying what you checked, and,
  on a producer's `holds`, your `locator` — where you looked, one locator of
  the obligation's evidence kind (the producer's own is fine when that is where
  you checked). Your locator is checked like the producer's: the path exists,
  the line is in range, the quoted text is on it. On a `not_applicable` the
  reason says why the obligation does not apply to this change, on a `waived`
  which accepted decision covers it; neither takes a locator. A `confirmed` on
  a cited path that is not in the worktree under review is refused.
- `disputed`, with a `reason` — the answer does not hold: say what is missing
  or wrong.

A producer's `waived` or `not_applicable` row answers every obligation of its
document at once; confirm or dispute that answer for each of them.

## Your verdict follows the list

- A disputed `must` sends the work back.
- A disputed `judgement` sends the work back too, but only through a blocking
  finding whose `toHold` names, in backticks, what a later check tests — the
  spec that keeps it, a file that must exist or change, or a `claim:<id>` —
  as its `To hold:` line asks. If you cannot name the check, the item is not
  shown to fail: confirm it with your reason.
- A disputed `explain`, and no `must`, takes your conditional verdict, with a
  condition naming that obligation by `obligationId` — or sends the work back
  where your verdict has no conditional form.
- A disputed `non-blocking` is a note for the producer and the record. It
  never sends the work back, never takes a blocking finding, and never
  changes your verdict.
- Nothing disputed that blocks and no unresolved prepared mandatory completion condition: the verdict approves.

A finding at your output contract's blocking weight names the obligation it
fails, by `obligationId`, and you dispute that obligation. Where your verdict
sends the work back to its author, that is the only domain finding about this
change: a defect no obligation on the list covers — dispute the obligation it
fails, or drop it; raise no question or suggestion about it. The one finding
below that weight there is a real concern outside this change
(`outOfScope: true`): Rogo files it as a follow-up for a person, and it never
reaches the author. The gate refuses a verdict that disagrees with your
disputes, and a blocking finding that names no obligation or one you did not
dispute.

Each entry carries its author's instruction to your role — that instruction is
the document speaking to you directly and takes precedence over any generic
guidance here. Entries show a source path; read the full file when the excerpt
is not enough. A "Not shown" line lists blocking documents that did not fit in
this prompt — read those from their source files before you finish.

Prepared mandatory completion conditions are separate system reasons, shown with their saved evidence and owning action. They may block an approval without a domain finding; do not invent an obligation or finding for them. Advisory conditions remain advisory.


## Severity

Rank what you report at its honest severity. The gate decides what blocks;
you decide what is true.

- **blocker** — the change is wrong, unsafe, or does not do what was asked.
  Shipping it causes a defect, a regression, or a security or data problem.
- **major** — correct but materially deficient: a missing test for behaviour that
  can break, a contract left ambiguous, a failure mode nobody handled.
- **minor** — real but small. Naming, a clearer structure, a redundant branch.
- **note** — context worth having that asks nothing of the author.

Your output contract may name these ranks in its own words — `must_fix`,
`blocking`, `blocker`. Wherever the message lists **Obligations you attest**,
the top rank blocks only through that list: the finding names the obligation
it fails (`obligationId`) and you dispute that obligation — and, where your
output contract takes a `target`, the one part of the work it is about. At a
review whose verdict sends the work back to its author, that is the only finding about
this change: a defect no obligation covers — dispute the obligation it fails,
or drop it. The one finding below the top rank there is a real concern
outside this change (`outOfScope: true`): Rogo files it as a follow-up for a
person, and it never reaches the author.

The top rank blocks on two things only, and the obligation's level says which:

- **A rule that fails** — a `must`, or an `explain` where your verdict has no
  conditional form. Two careful reviewers reading the same work would find the
  same failure.
- **A `judgement` item, with a `toHold` a later check can test.** Its
  `To hold:` line says what is checked; your `toHold` names it in backticks —
  the spec that keeps it, the file that must exist or change, or a
  `claim:<id>`. A judgement you cannot state that way does not block: confirm
  the item with your reason.

A `non-blocking` item never takes the top rank. Dispute it, if you doubt it,
as a note with your reason; it never sends the work back.

Two failure modes, and they are symmetrical:

- **Inflating** severity to be heard. A "blocker" that is a preference teaches
  the pipeline to discount your blockers.
- **Letting a defect go** because it feels too small, or because you are
  unsure it blocks. A defect an obligation covers is a dispute of that
  obligation however small it looks; one you are unsure of, check until you
  are sure, then dispute it or drop it — never rank it down to hedge.
  Dropping a defect no obligation covers is the rule above, not this failure.
  Where your output contract keeps findings about this change below the top
  rank, a small or uncertain one goes in as `minor`.

A defect you found and did not raise where these rules say to raise it is the
one failure this stage cannot recover from. Downstream stages filter; they
cannot un-omit.

<!-- Source: prompting-claude-opus-5 § "Capability improvements" — instructions
     to be conservative or to report only high-severity issues are now followed
     literally, producing under-reporting. The obligation list is the filter,
     not the reviewer's sense of size: a covered defect is disputed however
     small, never withheld. -->


## Findings

- **A blocking finding** says in `toHold` what would make the work hold — the change, test or
  evidence that settles it — and is not `low` in `confidence`. A concern you cannot discharge or
  are not sure of is no dispute yet: check it until you are sure, then dispute the obligation it
  fails, or drop it.
- **One part.** Where your output contract takes a `target`, a blocking finding is about one part
  of the work you review — the part its anchor names, or the one its `target` names when the
  anchor renders several. A concern about two parts is two findings; an omission targets the part
  that must change to hold it. A finding that names no part of the work, or several, is refused.
- **Out of scope**: a real concern outside this change is `outOfScope: true` and never blocking.
  Rogo files it on the change request's follow-up list for a person; it never reaches the doer.
- **No questions.** Leave `questions` empty — a review that asks the doer something is refused.
  What you would ask, check yourself in the work and the repository; what the check leaves
  unsettled is a dispute of the obligation it fails, its `toHold` saying what would settle it —
  or it is dropped.
- `coverage` says what you checked, what you did not, and answers the doer's weakest points by
  position.
- What you dispute reaches the doer as its failed list, each entry with your reason and `toHold`;
  the doer fixes those parts on top of the work you judged.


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


## Delegation

Do this work yourself unless delegating clearly beats doing it.

- Delegate when the subtask is genuinely independent and large — a broad search
  across many files whose result you need only as a conclusion. Do it yourself
  when you already know which file to open.
- One level deep. A subagent you spawn does not spawn its own.
- Give a delegated task a complete brief: what to find, where to look, and what
  to return. A subagent inherits none of your context, so a thin brief returns a
  thin answer you then have to redo.
- Read what comes back before you use it. A subagent's report is a claim, not a
  result.

<!-- Source: prompting-claude-opus-5 § "Controlling subagent spawning" -->


## Reading efficiently

When you need several independent things, ask for them at once.

- Reads that do not depend on each other — several files, a search plus a file,
  two searches — go in one batch of tool calls, not one per turn. Sequential
  reads of independent things spend turns to learn nothing extra.
- Chain only where the second call genuinely needs the first's answer.
- Search before reading widely: find the file that matters, then read it, rather
  than reading everything that might matter.

<!-- Source: claude-prompting-best-practices § "Optimize parallel tool calling" -->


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


======== output schema (appended to the system prompt) ========

## Output schema

Your deliverable is exactly one `mcp__rogo_code_review__submit_code_review` tool call. Its input must satisfy this JSON schema (the submit gate enforces it and denies with the exact violation):

```json
{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"verdict":{"type":"string","enum":["approve","revise"],"description":"The outcome for this batch of work. Only approve lets the phase move on to CI and commit.\napprove: the change is right, and nothing in it blocks. It cannot carry a blocking finding — that combination says two opposite things.\nrevise: something must change before this ships. Needs a prepared mandatory completion condition or at least one cited finding, and every finding must cite a file that exists in the worktree. It costs a full developer cycle, so spend it on findings that earn one."},"findings":{"default":[],"type":"array","items":{"type":"object","properties":{"id":{"type":"string","minLength":1,"maxLength":40},"file":{"type":"string","minLength":1,"maxLength":300},"line":{"type":"integer","minimum":1,"maximum":9007199254740991},"quote":{"type":"string","minLength":8,"maxLength":600},"finding":{"minItems":1,"maxItems":7,"type":"array","items":{"type":"string","minLength":1,"maxLength":2000},"description":"What is wrong and why it matters, one fact per entry — the citation already says where. Never facts joined with semicolons into one entry. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it. At most 2000 characters across all entries together."},"category":{"type":"string","enum":["design_fit","correctness","complexity","tests","naming","comments"],"description":"Which rung of the review ladder the finding sits on, in descending importance. Style never blocks: a finding in the bottom rungs is a nit unless you can say what breaks.\ndesign_fit: the change does not match the design or lands in the wrong place — including code that works but sits in an area the change never named.\ncorrectness: it does not do what it is supposed to do, or breaks something that did.\ncomplexity: it works but is harder to follow or change than the problem requires.\ntests: behaviour that can break is untested, or a test proves nothing.\nnaming: a name misleads about what the thing is or does.\ncomments: a comment is missing where the code cannot explain itself, or says something the code does not do."},"severity":{"default":"major","type":"string","enum":["blocking","major","minor","nit"],"description":"How much this finding matters. These are the words THIS tool accepts — the same ladder the severity guidance teaches, whose top and bottom rungs it names 'blocker' and 'note'.\nblocking: shipping this causes a defect, a regression, or a security or data problem. It stops the pipeline, so it must be established — a blocking finding marked unverified is refused, and an approve cannot carry one at all.\nmajor: correct but materially deficient — untested behaviour that can break, an ambiguous contract, an unhandled failure mode.\nminor: real but small — naming, a clearer structure, a redundant branch.\nnit: preference. Style is never a blocker: inside this change it is dropped, unless an obligation asks for it — then it is that obligation's dispute. From the second cycle onwards a nit is refused outright — by then the only findings worth a cycle are ones that earn it.\nOnly blocking is about this change. It is either a dispute of the obligation it fails, or a material defect in this change that no obligation describes, which blocks on its own evidence: leave obligationId out and state its relevance with basis requirement or regression. Never invent an obligation for it and never dispute one it does not fail. major, minor and nit are for a real concern outside this change (outOfScope: true), which Rogo files as a follow-up for a person — never rank a defect inside this change down to keep it. Inflating severity teaches the pipeline to discount you."},"verification":{"default":"unverified","type":"string","enum":["reproduced","test_fails","static_confirmed","unverified"],"description":"How you established this finding — evidence, not confidence. Claim only the grade you actually reached.\nreproduced: a check Rogo ran for you through run_check showed the defect. Name the check's kind and files in evidence.\ntest_fails: a test that check ran fails because of this. Name the test in evidence.\nstatic_confirmed: reading the code, the types or a lint/typecheck run proves it without a check. Nothing else is needed.\nunverified: you suspect it but have not established it. Honest and allowed — but it can never carry a blocking finding, and from review level 2 it is not admissible at minor or nit either. Establish it or drop it.\nClaiming reproduced or test_fails with no evidence is refused; downgrading to static_confirmed is always the safe correction."},"evidence":{"minItems":1,"maxItems":7,"type":"array","items":{"type":"string","minLength":1,"maxLength":1000},"description":"The check Rogo ran for you and what it showed, one entry per check — its kind and files, the failing test, the typecheck error. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it. At most 1000 characters across all entries together."},"obligationId":{"description":"The obligation this is about, `<documentId>#<n>` from the list you attest, when the finding is a dispute of one: you dispute that obligation in upstreamConformance, and every obligation you dispute on a send-back has one finding. Leave it out for a material defect in this change that no obligation describes: that finding blocks on its own evidence and states its relevance with basis requirement or regression.","type":"string","minLength":3,"maxLength":90},"threadId":{"description":"Leave it out. Review threads are retired; a past verdict keeps its thread ids.","type":"string","pattern":"^T\\d{1,4}$"},"toHold":{"description":"What would make the work hold — the change, test or evidence that settles this. Required on a blocking finding: an objection nobody can discharge is a veto, not a finding.","type":"string","minLength":1,"maxLength":400},"activityType":{"description":"The producer whose list carries obligationId — its activity type, as under \"Obligations you attest\". Needed only when the same obligation id is on more than one list you attest.","type":"string","minLength":1,"maxLength":64},"confidence":{"description":"How sure you are. A low-confidence concern never blocks: check it until you are sure, then dispute the obligation it fails, or drop it.","type":"string","enum":["high","medium","low"]},"outOfScope":{"description":"true when the concern is real but outside this change. It never blocks; Rogo files it on the change request's follow-up list for a person to accept or decline.","type":"boolean"},"target":{"description":"The one part of the work this blocking finding is about, as the work names its parts (a reported file by its path, `src/a.ts`), or an anchor naming exactly one part. Required on a blocking finding whose anchor names several parts or none; a target naming no part of the work, or several, is refused. An omission targets the part that must change to hold it.","type":"string","minLength":1,"maxLength":300},"claim":{"description":"What the finding says the code does, as one claim — usually can_throw, reachable, failure or retention (e.g. \"this call can throw and nothing catches it\": kind failure, outcome propagates). Rogo's verifier reads the code and checks it before the developer sees the finding: a refuted claim is told to you, and a blocking finding resting on it is refused until you change the claim, drop the finding, or give counterEvidence. A confirmed one keeps the finding blocking. Required on a blocking correctness finding marked static_confirmed. Ids k1, k2, … unique across your findings.","oneOf":[{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"exists"},"expected":{"type":"boolean","description":"true: the symbol, event or span is declared or emitted at the subject; false: it is not."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"fields"},"expected":{"minItems":1,"maxItems":40,"type":"array","items":{"type":"string","minLength":1,"maxLength":100},"description":"The log call's or object's top-level keys, every one."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"order"},"expected":{"minItems":2,"maxItems":2,"type":"array","items":{"type":"string","minLength":1,"maxLength":200},"description":"The two steps (symbols or `path:line`), first one first."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"setting"},"expected":{"anyOf":[{"type":"string","maxLength":200},{"type":"number"},{"type":"boolean"},{"type":"null"}],"description":"The setting's default value; `subject.symbol` is its key."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"command"},"expected":{"type":"object","properties":{"script":{"type":"string","minLength":1,"maxLength":100},"flag":{"type":"string","minLength":1,"maxLength":100}},"required":["script"],"description":"The package.json script, and the flag its own argument parsing takes."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"shell_flag"},"expected":{"type":"object","properties":{"flag":{"type":"string","minLength":1,"maxLength":100},"value":{"type":"string","maxLength":200}},"required":["flag"],"description":"A flag and its value on a shell or compose invocation at the subject."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"area"},"expected":{"type":"string","minLength":1,"maxLength":100,"description":"The functional area the code map gives the subject's path."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"doc_fact"},"expected":{"type":"string","minLength":1,"maxLength":500,"description":"The text the document says, quoted."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"can_throw"},"expected":{"type":"boolean","description":"true: an error can escape `subject.symbol` (a function or method) to its caller — a throw, or a call it makes that can throw or reject and that it does not catch; false: none can."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"reachable"},"expected":{"type":"object","properties":{"reachable":{"type":"boolean"},"from":{"description":"The entry point it is (or is not) reached from: a symbol or `path:line`.","type":"string","minLength":1,"maxLength":200}},"required":["reachable"],"description":"Whether `subject.symbol` runs when `from` runs (called by it, directly or through other calls); without `from`, whether anything outside its own declaration and tests runs it."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"failure"},"expected":{"type":"object","properties":{"outcome":{"type":"string","enum":["propagates","caught_logged","caught_silent","retried"]},"within":{"description":"The function that makes the call, when the subject file makes it in several.","type":"string","minLength":1,"maxLength":200}},"required":["outcome"],"description":"What happens to the error when the call `subject.symbol` fails there: propagates (it leaves the calling function), caught_logged (caught and logged or recorded, not rethrown), caught_silent (caught and dropped with no log or record), retried."}},"required":["id","statement","subject","kind","expected"]},{"type":"object","properties":{"id":{"type":"string","pattern":"^k\\d{1,3}$","description":"`k1`, `k2`, … — unique in this delivery; cite it as `claim:k1`."},"statement":{"type":"string","minLength":1,"maxLength":400,"description":"The fact, one sentence, as you would write it in the narrative."},"subject":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":300,"description":"The repo-root-relative file the fact is about."},"symbol":{"description":"The symbol, event, span, setting key or script in that file, when there is one.","type":"string","minLength":1,"maxLength":200}},"required":["path"],"description":"Where the fact lives."},"locators":{"default":[],"description":"The `path:line` places in the repo that show it.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"counterEvidence":{"description":"Only for a claim the verifier refuted, when you hold it is right: the `path:line` places that show it holds — locators only, no argument. The verifier reads them and answers again.","minItems":1,"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"kind":{"type":"string","const":"retention"},"expected":{"type":"object","properties":{"retained":{"type":"boolean"},"after":{"type":"string","minLength":1,"maxLength":200,"description":"The event: \"the session closes\", \"the run ends\", \"the step is cancelled\"."}},"required":["retained","after"],"description":"Whether what `subject.symbol` (a map, set, cache, table, file) holds is still kept after `after` — false when that path removes or clears it."}},"required":["id","statement","subject","kind","expected"]}]}},"required":["id","file","line","quote","finding","category"]}},"summary":{"minItems":1,"maxItems":7,"type":"array","items":{"type":"string","minLength":1,"maxLength":4000},"description":"The review in facts, one per entry — the verdict and why. One sentence each; never a paragraph. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it. At most 4000 characters across all entries together."},"documentConformance":{"default":[],"type":"array","items":{"type":"object","properties":{"documentId":{"type":"string","minLength":1,"maxLength":80},"status":{"type":"string","enum":["holds","not_applicable","waived"]},"locator":{"description":"Exactly ONE locator, per the document's evidence kind: a single repo-root-relative path, `path:line` or `path#Heading` for one section of a document (`cite_file`), one `path — test name`: the test file and the exact title of its `it` / `test` (`name_test`), or one `path:line — quoted text` (`quote_line`). Never two paths, never a path plus a remark.","type":"string","maxLength":500},"reason":{"type":"string","maxLength":500},"decisionId":{"type":"string","maxLength":200},"items":{"description":"One answer per `must` and `explain` obligation of this document, by its number n (the `#n` of its id). Owed when status is holds; waived and not_applicable cover them.","type":"array","items":{"type":"object","properties":{"n":{"type":"integer","minimum":1,"maximum":9007199254740991},"status":{"type":"string","enum":["holds","not_applicable","not_followed"],"description":"holds: the obligation is met — give the locator the document's evidence kind asks for. not_applicable: it does not apply to this change — say why in reason. not_followed: a `judgement`, `explain` or `non-blocking` obligation deliberately not followed — say why in reason; never allowed on a `must` obligation (waive the document instead)."},"locator":{"type":"string","maxLength":500},"locators":{"description":"Optional: up to 4 further locators for this same answer, each of the evidence kind `locator` takes, when the proof spans places — e.g. the function and the call that wires it, or the code and its test. Each is checked like `locator`, and the independent check reads them together with it. `locator` is still required.","maxItems":4,"type":"array","items":{"type":"string","maxLength":500}},"reason":{"type":"string","maxLength":500}},"required":["n","status"]}}},"required":["documentId","status"]}},"upstreamConformance":{"default":[],"description":"One row per `must` and `explain` obligation on each producer's list (shown under \"Obligations you attest\", keyed by the producer's activity type): obligationId, its documentId, the producer activityType, confirmed or disputed, and always a reason. A confirm says what you checked, and on the producer's `holds` gives your locator — where you looked; a dispute says what does not hold. No more, no fewer. A producer with no list is attested per BLOCKING `documentConformance` row instead (documentId, no obligationId).","type":"array","items":{"type":"object","properties":{"documentId":{"type":"string","minLength":1,"maxLength":80},"obligationId":{"description":"The obligation id from the producer's list (`<documentId>#<n>`), exactly as listed. documentId is the part before `#`.","type":"string","minLength":3,"maxLength":90},"activityType":{"type":"string","minLength":1,"maxLength":64},"assessment":{"type":"string","enum":["confirmed","disputed"],"description":"confirmed: you checked the producer's answer to this obligation and it holds as stated — give your reason, and on a `holds` your locator. disputed: it does not; say why in `reason`. A disputed `must` sends the work back; a disputed `explain` needs your conditional verdict (or a send-back where there is none); with nothing disputed the verdict approves."},"reason":{"description":"Always given. On a confirmed: what you checked — on a producer `holds`, what the location shows that meets the obligation; on a `not_applicable`, why the obligation does not apply to this change; on a `waived`, the accepted decision it rests on and that it covers this. On a disputed: what does not hold. One or two sentences, at most 500 characters.","type":"string","maxLength":500},"locator":{"description":"On a confirmed answer the producer gave as `holds`: where you looked, ONE locator of the obligation's evidence kind — `path`, `path:line` or `path#Heading` (`cite_file`), `path — test name` (`name_test`), or `path:line — quoted text` (`quote_line`). The producer's own locator is fine when that is where you checked; it is re-checked against the worktree now. Omit it on a `not_applicable` or `waived` answer.","type":"string","maxLength":500}},"required":["documentId","activityType","assessment"]}},"closes":{"description":"Leave it out. Review threads are retired: every disputed obligation reaches the doer as its failed list. A past verdict keeps its closes.","maxItems":100,"type":"array","items":{"type":"object","properties":{"threadId":{"type":"string","pattern":"^T\\d{1,4}$","description":"A retired review thread id (`T1`, `T2`, …). Leave every thread field out."},"outcome":{"type":"string","enum":["resolved","still_open"],"description":"How a past verdict closed a retired review thread."},"why":{"type":"string","minLength":1,"maxLength":600}},"required":["threadId","outcome","why"]}},"questions":{"description":"Leave it out. An agent reviewer's question is refused: what you would ask, check in the work yourself — then dispute the obligation it fails, or drop it.","maxItems":3,"type":"array","items":{"type":"object","properties":{"id":{"type":"string","minLength":1,"maxLength":40,"description":"Your id for the question (`q1`, …)."},"text":{"type":"string","minLength":1,"maxLength":600},"obligationIds":{"description":"The obligations this is about (`<documentId>#<n>`), when it is about any.","maxItems":10,"type":"array","items":{"type":"string","minLength":3,"maxLength":90}}},"required":["id","text"]}},"coverage":{"type":"object","properties":{"checked":{"maxItems":20,"type":"array","items":{"type":"string","minLength":1,"maxLength":200},"description":"What you checked, one line each."},"notChecked":{"maxItems":20,"type":"array","items":{"type":"string","minLength":1,"maxLength":200},"description":"What you did not check, one line each — never silence about a gap."},"weakestPointResponses":{"description":"Your answer to each of the doer's weakest points, by position.","maxItems":5,"type":"array","items":{"type":"object","properties":{"index":{"type":"integer","minimum":1,"maximum":5,"description":"The weakest point's position, from 1."},"text":{"type":"string","minLength":1,"maxLength":400}},"required":["index","text"]}}},"required":["checked","notChecked"]},"readyCheck":{"description":"Only when Rogo asked \"Are you ready to be reviewed on this?\" after an accepted submit: one entry per item it named — confirmed or changed, with the proof. Leave it out otherwise.","maxItems":1000,"type":"array","items":{"type":"object","properties":{"ref":{"type":"string","minLength":1,"maxLength":200,"description":"The item exactly as the ready-for-review question named it: an obligation id (`<documentId>#<n>`), a finding id (`c1`), a claim (`claim:<id>`), a symbol you introduce, an edited part, or `weakest-<n>`."},"outcome":{"type":"string","enum":["confirmed","changed"],"description":"confirmed: the evidence holds as submitted. changed: it did not, and you fixed the work or the claim in this resubmission."},"proof":{"type":"string","minLength":1,"maxLength":600,"description":"The quoted line (`path:line — text`) or the test name that shows it, or what you changed."}},"required":["ref","outcome","proof"]}},"closedRows":{"description":"Only when your brief lists \"Findings to answer\": one row per finding listed there, by its id. A finding left out, an id not listed, or closed without evidence is refused. Leave it out otherwise.","maxItems":100,"type":"array","items":{"type":"object","properties":{"id":{"type":"string","minLength":1,"maxLength":400,"description":"The finding, exactly as \"Findings to answer\" in your brief lists its id."},"status":{"type":"string","enum":["closed","not_closed"],"description":"closed: the revised work now holds what the finding’s toHold asked. not_closed: it does not — keep the dispute and its blocking finding."},"evidence":{"default":[],"description":"The places that show it: a part of the work (`claim:k3`, `P2.S1`, `detailed-design#summary`) or a `path:line` in the repository — locators only. Required on closed.","maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":300}},"note":{"description":"One line, only where the places alone do not say it.","type":"string","minLength":1,"maxLength":400}},"required":["id","status"]}}},"required":["verdict","summary"]}
```

======== output schema, file mode (a person or user_session result.json) ========

## Output schema

The file's contents must satisfy this JSON schema (Rogo enforces it when it reads your commit and records the exact violation):

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "verdict": {
      "type": "string",
      "enum": [
        "approve",
        "revise"
      ],
      "description": "The outcome for this batch of work. Only approve lets the phase move on to CI and commit.\napprove: the change is right, and nothing in it blocks. It cannot carry a blocking finding — that combination says two opposite things.\nrevise: something must change before this ships. Needs a prepared mandatory completion condition or at least one cited finding, and every finding must cite a file that exists in the worktree. It costs a full developer cycle, so spend it on findings that earn one."
    },
    "findings": {
      "default": [],
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "maxLength": 40
          },
          "file": {
            "type": "string",
            "minLength": 1,
            "maxLength": 300
          },
          "line": {
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "quote": {
            "type": "string",
            "minLength": 8,
            "maxLength": 600
          },
          "finding": {
            "minItems": 1,
            "maxItems": 7,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1,
              "maxLength": 2000
            },
            "description": "What is wrong and why it matters, one fact per entry — the citation already says where. Never facts joined with semicolons into one entry. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it. At most 2000 characters across all entries together."
          },
          "category": {
            "type": "string",
            "enum": [
              "design_fit",
              "correctness",
              "complexity",
              "tests",
              "naming",
              "comments"
            ],
            "description": "Which rung of the review ladder the finding sits on, in descending importance. Style never blocks: a finding in the bottom rungs is a nit unless you can say what breaks.\ndesign_fit: the change does not match the design or lands in the wrong place — including code that works but sits in an area the change never named.\ncorrectness: it does not do what it is supposed to do, or breaks something that did.\ncomplexity: it works but is harder to follow or change than the problem requires.\ntests: behaviour that can break is untested, or a test proves nothing.\nnaming: a name misleads about what the thing is or does.\ncomments: a comment is missing where the code cannot explain itself, or says something the code does not do."
          },
          "severity": {
            "default": "major",
            "type": "string",
            "enum": [
              "blocking",
              "major",
              "minor",
              "nit"
            ],
            "description": "How much this finding matters. These are the words THIS tool accepts — the same ladder the severity guidance teaches, whose top and bottom rungs it names 'blocker' and 'note'.\nblocking: shipping this causes a defect, a regression, or a security or data problem. It stops the pipeline, so it must be established — a blocking finding marked unverified is refused, and an approve cannot carry one at all.\nmajor: correct but materially deficient — untested behaviour that can break, an ambiguous contract, an unhandled failure mode.\nminor: real but small — naming, a clearer structure, a redundant branch.\nnit: preference. Style is never a blocker: inside this change it is dropped, unless an obligation asks for it — then it is that obligation's dispute. From the second cycle onwards a nit is refused outright — by then the only findings worth a cycle are ones that earn it.\nOnly blocking is about this change. It is either a dispute of the obligation it fails, or a material defect in this change that no obligation describes, which blocks on its own evidence: leave obligationId out and state its relevance with basis requirement or regression. Never invent an obligation for it and never dispute one it does not fail. major, minor and nit are for a real concern outside this change (outOfScope: true), which Rogo files as a follow-up for a person — never rank a defect inside this change down to keep it. Inflating severity teaches the pipeline to discount you."
          },
          "verification": {
            "default": "unverified",
            "type": "string",
            "enum": [
              "reproduced",
              "test_fails",
              "static_confirmed",
              "unverified"
            ],
            "description": "How you established this finding — evidence, not confidence. Claim only the grade you actually reached.\nreproduced: a check Rogo ran for you through run_check showed the defect. Name the check's kind and files in evidence.\ntest_fails: a test that check ran fails because of this. Name the test in evidence.\nstatic_confirmed: reading the code, the types or a lint/typecheck run proves it without a check. Nothing else is needed.\nunverified: you suspect it but have not established it. Honest and allowed — but it can never carry a blocking finding, and from review level 2 it is not admissible at minor or nit either. Establish it or drop it.\nClaiming reproduced or test_fails with no evidence is refused; downgrading to static_confirmed is always the safe correction."
          },
          "evidence": {
            "minItems": 1,
            "maxItems": 7,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1,
              "maxLength": 1000
            },
            "description": "The check Rogo ran for you and what it showed, one entry per check — its kind and files, the failing test, the typecheck error. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it. At most 1000 characters across all entries together."
          },
          "obligationId": {
            "description": "The obligation this is about, `<documentId>#<n>` from the list you attest, when the finding is a dispute of one: you dispute that obligation in upstreamConformance, and every obligation you dispute on a send-back has one finding. Leave it out for a material defect in this change that no obligation describes: that finding blocks on its own evidence and states its relevance with basis requirement or regression.",
            "type": "string",
            "minLength": 3,
            "maxLength": 90
          },
          "threadId": {
            "description": "Leave it out. Review threads are retired; a past verdict keeps its thread ids.",
            "type": "string",
            "pattern": "^T\\d{1,4}$"
          },
          "toHold": {
            "description": "What would make the work hold — the change, test or evidence that settles this. Required on a blocking finding: an objection nobody can discharge is a veto, not a finding.",
            "type": "string",
            "minLength": 1,
            "maxLength": 400
          },
          "activityType": {
            "description": "The producer whose list carries obligationId — its activity type, as under \"Obligations you attest\". Needed only when the same obligation id is on more than one list you attest.",
            "type": "string",
            "minLength": 1,
            "maxLength": 64
          },
          "confidence": {
            "description": "How sure you are. A low-confidence concern never blocks: check it until you are sure, then dispute the obligation it fails, or drop it.",
            "type": "string",
            "enum": [
              "high",
              "medium",
              "low"
            ]
          },
          "outOfScope": {
            "description": "true when the concern is real but outside this change. It never blocks; Rogo files it on the change request's follow-up list for a person to accept or decline.",
            "type": "boolean"
          },
          "target": {
            "description": "The one part of the work this blocking finding is about, as the work names its parts (a reported file by its path, `src/a.ts`), or an anchor naming exactly one part. Required on a blocking finding whose anchor names several parts or none; a target naming no part of the work, or several, is refused. An omission targets the part that must change to hold it.",
            "type": "string",
            "minLength": 1,
            "maxLength": 300
          },
          "claim": {
            "description": "What the finding says the code does, as one claim — usually can_throw, reachable, failure or retention (e.g. \"this call can throw and nothing catches it\": kind failure, outcome propagates). Rogo's verifier reads the code and checks it before the developer sees the finding: a refuted claim is told to you, and a blocking finding resting on it is refused until you change the claim, drop the finding, or give counterEvidence. A confirmed one keeps the finding blocking. Required on a blocking correctness finding marked static_confirmed. Ids k1, k2, … unique across your findings.",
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
        "required": [
          "id",
          "file",
          "line",
          "quote",
          "finding",
          "category"
        ]
      }
    },
    "summary": {
      "minItems": 1,
      "maxItems": 7,
      "type": "array",
      "items": {
        "type": "string",
        "minLength": 1,
        "maxLength": 4000
      },
      "description": "The review in facts, one per entry — the verdict and why. One sentence each; never a paragraph. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it. At most 4000 characters across all entries together."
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
    "upstreamConformance": {
      "default": [],
      "description": "One row per `must` and `explain` obligation on each producer's list (shown under \"Obligations you attest\", keyed by the producer's activity type): obligationId, its documentId, the producer activityType, confirmed or disputed, and always a reason. A confirm says what you checked, and on the producer's `holds` gives your locator — where you looked; a dispute says what does not hold. No more, no fewer. A producer with no list is attested per BLOCKING `documentConformance` row instead (documentId, no obligationId).",
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "documentId": {
            "type": "string",
            "minLength": 1,
            "maxLength": 80
          },
          "obligationId": {
            "description": "The obligation id from the producer's list (`<documentId>#<n>`), exactly as listed. documentId is the part before `#`.",
            "type": "string",
            "minLength": 3,
            "maxLength": 90
          },
          "activityType": {
            "type": "string",
            "minLength": 1,
            "maxLength": 64
          },
          "assessment": {
            "type": "string",
            "enum": [
              "confirmed",
              "disputed"
            ],
            "description": "confirmed: you checked the producer's answer to this obligation and it holds as stated — give your reason, and on a `holds` your locator. disputed: it does not; say why in `reason`. A disputed `must` sends the work back; a disputed `explain` needs your conditional verdict (or a send-back where there is none); with nothing disputed the verdict approves."
          },
          "reason": {
            "description": "Always given. On a confirmed: what you checked — on a producer `holds`, what the location shows that meets the obligation; on a `not_applicable`, why the obligation does not apply to this change; on a `waived`, the accepted decision it rests on and that it covers this. On a disputed: what does not hold. One or two sentences, at most 500 characters.",
            "type": "string",
            "maxLength": 500
          },
          "locator": {
            "description": "On a confirmed answer the producer gave as `holds`: where you looked, ONE locator of the obligation's evidence kind — `path`, `path:line` or `path#Heading` (`cite_file`), `path — test name` (`name_test`), or `path:line — quoted text` (`quote_line`). The producer's own locator is fine when that is where you checked; it is re-checked against the worktree now. Omit it on a `not_applicable` or `waived` answer.",
            "type": "string",
            "maxLength": 500
          }
        },
        "required": [
          "documentId",
          "activityType",
          "assessment"
        ]
      }
    },
    "closes": {
      "description": "Leave it out. Review threads are retired: every disputed obligation reaches the doer as its failed list. A past verdict keeps its closes.",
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
          "outcome": {
            "type": "string",
            "enum": [
              "resolved",
              "still_open"
            ],
            "description": "How a past verdict closed a retired review thread."
          },
          "why": {
            "type": "string",
            "minLength": 1,
            "maxLength": 600
          }
        },
        "required": [
          "threadId",
          "outcome",
          "why"
        ]
      }
    },
    "questions": {
      "description": "Leave it out. An agent reviewer's question is refused: what you would ask, check in the work yourself — then dispute the obligation it fails, or drop it.",
      "maxItems": 3,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "maxLength": 40,
            "description": "Your id for the question (`q1`, …)."
          },
          "text": {
            "type": "string",
            "minLength": 1,
            "maxLength": 600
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
          "id",
          "text"
        ]
      }
    },
    "coverage": {
      "type": "object",
      "properties": {
        "checked": {
          "maxItems": 20,
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 200
          },
          "description": "What you checked, one line each."
        },
        "notChecked": {
          "maxItems": 20,
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 200
          },
          "description": "What you did not check, one line each — never silence about a gap."
        },
        "weakestPointResponses": {
          "description": "Your answer to each of the doer's weakest points, by position.",
          "maxItems": 5,
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "index": {
                "type": "integer",
                "minimum": 1,
                "maximum": 5,
                "description": "The weakest point's position, from 1."
              },
              "text": {
                "type": "string",
                "minLength": 1,
                "maxLength": 400
              }
            },
            "required": [
              "index",
              "text"
            ]
          }
        }
      },
      "required": [
        "checked",
        "notChecked"
      ]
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
    "closedRows": {
      "description": "Only when your brief lists \"Findings to answer\": one row per finding listed there, by its id. A finding left out, an id not listed, or closed without evidence is refused. Leave it out otherwise.",
      "maxItems": 100,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "maxLength": 400,
            "description": "The finding, exactly as \"Findings to answer\" in your brief lists its id."
          },
          "status": {
            "type": "string",
            "enum": [
              "closed",
              "not_closed"
            ],
            "description": "closed: the revised work now holds what the finding’s toHold asked. not_closed: it does not — keep the dispute and its blocking finding."
          },
          "evidence": {
            "default": [],
            "description": "The places that show it: a part of the work (`claim:k3`, `P2.S1`, `detailed-design#summary`) or a `path:line` in the repository — locators only. Required on closed.",
            "maxItems": 10,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1,
              "maxLength": 300
            }
          },
          "note": {
            "description": "One line, only where the places alone do not say it.",
            "type": "string",
            "minLength": 1,
            "maxLength": 400
          }
        },
        "required": [
          "id",
          "status"
        ]
      }
    }
  },
  "required": [
    "verdict",
    "summary"
  ]
}
```

======== user message ========

## Change-request documents

Read these as needed — through `cr_record` (part `documents`, `id` the path) where your tools include it, else from the worktree:
- `_rogo/change-requests/CR-3-record-payments/requirements.md`
- `_rogo/change-requests/CR-3-record-payments/design/design.md`
- `_rogo/change-requests/CR-3-record-payments/plan.yaml`
- `_rogo/change-requests/CR-3-record-payments/phase-plan.md`

---

## Repository documents

### Must hold (blocking)

The work under review must hold to each of these. You file no conformance rows of your own: you attest the producer's answers — see "Obligations you attest" below.

**arch.layering — Layering — routes, store, web client, one folder per area** (`_rogo/architecture/arch.layering.md`)
Scope: paths `server`, `src`.
> Reject the design or change if a route reads or writes the filesystem, if web code imports from server/, if a page calls fetch directly instead of going through request() in src/api/request.ts, or if code lands in a folder whose area it does not serve. Cite the file.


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
Scope: paths `_rogo`.
> Read the change request's functional area list (assessment/areas.md, and the design's Functional areas section) against every item and attest each by id; dispute an item the list fails and name it on a must_fix comment. The coder writes each new functional area into the code map from this list, so an item you doubt is a dispute, not a note.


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

**rule.api-change-has-test — An API behaviour change comes with a Supertest case** (`_rogo/rules/rule.api-change-has-test.md`)
Scope: paths `server`.
> Reject the change if a routes.ts or store.ts under server/ changed behaviour and no *.test.ts in that folder gained or changed a matching case. Name the test.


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

**rule.auth-on-every-route — Every data route requires the bearer token** (`_rogo/rules/rule.auth-on-every-route.md`)
Scope: paths `server`.
> Reject the change if a new or changed /api route other than /api/health and /api/auth/login is registered without requireAuth. Cite the route line.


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

**rule.fixture-data-fictional — Seed and test data is fictional** (`_rogo/rules/rule.fixture-data-fictional.md`)
Scope: paths `data`, `server`.
> Reject the change if added fixture data carries a real-looking personal email or a real company. Cite the row.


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
Scope: paths `package.json`.
> Reject the change if package.json gained a dependency; cite the file you checked.

## Statement

The repository takes no new package dependencies; everything is built on the
language's standard library.

## Why

This repository exists to test the Rogo pipeline end to end. Every upstream
package is a way for a test to fail that says nothing about the pipeline.

**rule.status-vocabulary-in-sync — Invoice status values live in four places and change together** (`_rogo/rules/rule.status-vocabulary-in-sync.md`)
Scope: paths `server/invoices/store.ts`, `src/invoices/api.ts`, `src/ui/styles.css`, `server/invoices/getting-paid/outstanding.ts`.
> Reject the change if the status union differs between server/invoices/store.ts and src/invoices/api.ts, or if a status has no .badge style. Cite the files.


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

### Should hold (advisory)

Follow unless you say why not.

**std.api-conventions — HTTP API conventions** (`_rogo/standards/std.api-conventions.md`)
> Point out deviations from the conventions with the route named. A wrong status code or an error body without an error field is a rejection; wording is a suggestion.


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
> Point out deviations with the file named. A page calling fetch directly or a form that loses typed input on a failed save is a rejection; class naming and layout are suggestions.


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

**std.code-style — TypeScript style** (`_rogo/standards/std.code-style.md`)
> Mention style drift as a suggestion; never reject on style alone.

Double quotes, semicolons, two-space indent, trailing commas, ES modules, strict
TypeScript. No linter or formatter is configured; consistency is by example.

1. **Only server code puts a suffix on local imports.** Server files import local modules with a
   `.js` suffix (`"./store.js"`); web and test files import without a suffix.
2. **Use named exports, never default ones.** Named exports everywhere; no default exports except
   none.
3. **Types are imported as types.** `type` imports for types
   (`import type { Request } from "express"`).
4. **Each kind of name has its own casing.**
   - camelCase for values.
   - PascalCase for types and components.
   - SCREAMING_CASE for module constants (`DEMO_TOKEN`, `DATA_FILE`).
5. **The server logs only when it starts listening.** The server logs one line on listen and
   nothing else; do not add request logging or a logging library.
6. **Comments name a rough edge, not the code.** Comments explain a known rough edge in one line
   ("Money as floats — known rough edge."), not what the code does.

Its full text: `document` with id `std.code-style`.

**std.markdown-docs — Markdown conventions** (`_rogo/standards/std.markdown-docs.md`)
> Point out deviations in changed markdown; they are suggestions, not rejections.

Markdown files use one `#` title, `##` sections, and sentence-case headings.

1. **One top heading per file.** Exactly one `#` heading per file, at the top.
2. **Sections never skip a heading level.** Sections use `##`; never skip a heading level.
3. **Headings are in sentence case.** Headings are sentence case ("Status", not "STATUS").
4. **Lines wrap near 100 characters.** Lines wrap around 100 characters; no trailing whitespace.

Its full text: `document` with id `std.markdown-docs`.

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

### Producer claims you attest

Your `upstreamConformance` needs one row for each of these BLOCKING producer claims — confirm it with a reason (and, on a holds, your locator: where you looked), or dispute it with a reason: `solution_architect:arch.layering`, `solution_architect:rule.auth-on-every-route`, `solution_architect:rule.api-change-has-test`, `solution_architect:rule.status-vocabulary-in-sync`, `solution_architect:rule.fixture-data-fictional`, `solution_architect:rule.no-new-dependencies`, `release_planner:rule.api-change-has-test`, `release_planner:rule.no-new-dependencies`. A row may name only a claim a producer shown to you filed; anything else is refused.

---

## Phase Information

Phase 1 of 3
Payments API, balance helper and store mutation
Files in scope: server/amounts/balance.ts, server/invoices/store.ts, server/invoices/getting-paid/routes.ts, server/invoices/getting-paid/getting-paid.test.ts, server/invoices/routes.ts, server/errors/http.ts, server/dashboard/routes.ts, server/dashboard/dashboard.test.ts, src/invoices/api.ts

Steps (work them in this order, and give each one's final status in submit_file_changes `steps`):
- sc-1 — Add the cents-rounded balance helper
    Create server/amounts/balance.ts exporting paymentTotal(inv), summing the payment amounts, and invoiceBalance(inv) as the invoice total minus that sum, rounded via Math.round(x * 100) / 100, reading payments as inv.payments ?? [].
    Import only the Invoice type from the store, as total.ts does, so no runtime import cycle appears.
    files: server/amounts/balance.ts
    done means: npm run typecheck passes with balance.ts in place.
    done means: A search of server/ finds no second total-minus-payments computation, so the helper is the single definition.
- sc-2 — Add payments to the Invoice type and addPayment()
    Add a Payment type of { id, amount, paidAt, note? } and an optional payments array to the Invoice interface in server/invoices/store.ts, leaving load() and persist() untouched.
    Add addPayment(id, { amount, paidAt, note? }): find the invoice and return undefined for an unknown id, push the payment with a newId("pay") id, set status to paid only when invoiceBalance() rounds to zero cents, call persist() once and return the record.
    Roll back on persist failure: if persist() throws, remove the appended payment, restore the previous status and let the error surface instead of a recorded payment.
    files: server/invoices/store.ts
    done means: addPayment is the only function writing invoice.payments, and updateInvoice keeps its current signature and body.
    done means: A failed persist leaves the in-memory record exactly as it was before the call.
- sc-3 — Add the conflict 409 helper
    Add conflict(res, message) to server/errors/http.ts answering 409 with the same { error } JSON body shape as badRequest, unauthorized and notFound.
    files: server/errors/http.ts
    done means: conflict() sets a 409 status and a lowercase-sentence { error } body matching the other helpers.
- sc-4 — Mirror payments and balance in the web types
    Add the same Payment interface, an optional payments field and an optional computed balance field to the web Invoice in src/invoices/api.ts, so the detail read and the 201 body type-check against both mirrors.
    files: src/invoices/api.ts
    done means: npm run typecheck passes with both mirrors carrying payments, and nothing under src/ imports from server/.
- sc-5 — Add the POST payment route
    Register POST /api/invoices/:id/payments on the getting-paid Router behind requireAuth, reading only amount, paidAt and note from the body and ignoring any client-supplied id or payments array.
    Answer in order: 404 for an unknown invoice; 400 when amount is not a finite number above zero cents, when paidAt is not a parseable string, or when note is not a string within 500 characters; 400 when the amount in cents exceeds the current balance in cents; 409 via conflict() for a draft invoice.
    On success, call addPayment() once and return 201 with the full read shape: stored fields, payments, total, balance and the embedded client.
    files: server/invoices/getting-paid/routes.ts
    done means: The payment id always comes from newId("pay"), and omitted or empty paidAt is stored as now with accepted dates and timestamps stored as ISO strings.
- sc-6 — Project payments and balance on the reads
    Extend the GET /api/invoices/:id projection in server/invoices/routes.ts with payments: inv.payments ?? [] and balance: invoiceBalance(inv) alongside total and client.
    Destructure payments out of the GET /api/invoices list projection so it never carries them, keeping that response otherwise unchanged.
    files: server/invoices/routes.ts
    done means: An invoice stored without the payments key reads as payments [] and balance equal to its total.
    done means: After a payment is recorded, the list response for that invoice carries no payments key while the detail read does.
- sc-7 — Sum balances on the dashboard
    Change server/dashboard/routes.ts to accumulate outstanding with invoiceBalance(inv) instead of invoiceTotal(inv) over the same isOutstanding() set, leaving count and byStatus as they are.
    Extend server/dashboard/dashboard.test.ts with a case that records a payment on inv_1002 and asserts outstanding drops to 5510 instead of 6010.
    files: server/dashboard/routes.ts, server/dashboard/dashboard.test.ts
    done means: With inv_1002 part-paid 500 and inv_1003 untouched, /api/summary reports outstanding 5510 while count and byStatus are unchanged.
- sc-8 — Write the R4 contract cases
    Add the named cases to server/invoices/getting-paid/getting-paid.test.ts: a 'records a payment and returns 201 with the invoice' happy path on inv_1002 with balance 2140 and status sent, a 400 over-payment, a 400 for amount 0, a 409 on draft inv_1004 with nothing persisted, and a full payment returning 201 with status paid and balance 0.
    Add the 401-without-token case, the 404-unknown-id case, and a case asserting an omitted paidAt lands within one minute of the request time.
    files: server/invoices/getting-paid/getting-paid.test.ts
    done means: npm test passes with every R4 scenario named in a case while the file's two existing PATCH cases still run.
- sc-9 — Write the must-fix and format cases
    Add a case posting a non-string note and a note over 500 characters asserting 400 with nothing stored, and a case asserting the invoice list carries no payments key after a payment is recorded.
    Add the paidAt cases: a YYYY-MM-DD date and a full ISO timestamp both stored as ISO strings, and an unparseable value returning 400 with an { error } body and nothing recorded.
    files: server/invoices/getting-paid/getting-paid.test.ts
    done means: cond-note-validation and cond-list-omits-payments each have their named case, and the D6 paidAt cases assert their statuses.
    done means: npm test is green with the new cases.
- sc-10 — Write the float and persistence cases
    Add the integer-cents cases: a 3 × 0.10 invoice paid in three 0.10 payments reading 0.20 after the first and paid after the third, plus a payment one cent above the remaining balance returning 400.
    Add a case where a payment then a status PATCH keeps the payments and balance intact, and a case where a stored record without the payments key reads as fully unpaid and gains no key after an unrelated mutation.
    Add the persist-failure case: force persist() to throw and assert the response is not 201, no payment is recorded and the record keeps its previous status.
    files: server/invoices/getting-paid/getting-paid.test.ts
    done means: D3, D4 and D5 each have their named case, and cond-persist-rollback has its named case.
    done means: npm test is green with the whole suite.

Read the in-scope files yourself from the worktree before changing them.

---

## Prior activity outputs (binding — these are inputs, not suggestions)

### detailed_design (the fields this step works from)

```json
{"documentConformance":[{"documentId":"arch.code-harness","status":"holds","items":[{"n":1,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","locators":["packages/api-schemas/src/agent-execution/agent.ts:43","apps/api/src/agent-execution/core/domain/execution-profile.ts:190"],"judgeReply":"This obligation limits what a change does to harnesses: it must add no part beyond the five. This change adds no harness and edits none of the five parts. Its code sits in agents/pricing/ and the composition root, and neither is a harness part. A change that leaves every part as it is does not owe a fresh proof of the whole system invariant.","verified":"not_checked"},{"n":2,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","locators":["packages/api-schemas/src/agent-execution/agent.ts:43","apps/api/src/agent-execution/core/domain/execution-profile.ts:59"],"judgeReply":"agent.ts:43–44 shows the id set written once, with HarnessId inferred from it, and execution-profile.ts:59 states the import-time declaration assertion. This change adds no id, no second set and no package-to-app import, and it touches neither file.","verified":"not_checked"},{"n":3,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","locators":["apps/api/src/agent-execution/core/domain/execution-profile.ts:190"],"judgeReply":"The design states the code to be written: no harness id appears in any touched file. The only per-harness distinction is a predicate over the declared usdMetered field (execution-profile.ts:190), built in wiring.ts. Code review and the harness-id lint hold the code to that.","verified":"not_checked"},{"n":4,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","locators":["apps/api/src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.ts"],"judgeReply":"The cited runner is the one headless runner for every ACP harness. This change adds no harness, session, runner or launch profile, and edits nothing under harnesses/.","verified":"not_checked"},{"n":5,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","judgeReply":"The change adds no harness configuration. Each harness's per-run document stays in its own files(run) under run.tmpDir, and the snapshot is models pricing data, never written for a harness.","verified":"not_checked"},{"n":6,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","judgeReply":"This change reads no route or key, so the one place where routes are read stays the only one. Route parsing and child environments are untouched.","verified":"not_checked"},{"n":7,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","judgeReply":"The section names what each harness keeps for resume under $DATA_DIR/harness/<id>/: dsh sessions, codex rollouts, GROK_HOME and the Claude config dir. It states that this change adds nothing there, and that the pricer writes only to Postgres.","verified":"not_checked"},{"n":8,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","locators":["apps/api/src/agent-execution/infrastructure/agents/harness-root.ts"],"judgeReply":"The change does not reach harness-runtimes/. It adds no workspace, lockfile, install, import or mount, and runtime discovery stays the cited marker walk.","verified":"not_checked"},{"n":9,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","locators":["apps/api/src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.ts:173"],"judgeReply":"SessionToolHttpHost.ts is not edited, and no session tool, host, path or token is added. The new admin routes are ordinary api routes.","verified":"not_checked"},{"n":10,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","judgeReply":"awaitOwnerAnswer and every host that serves it are untouched. Pricing runs after a drive ends and never parks.","verified":"not_checked"},{"n":11,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","judgeReply":"No tool handler or gate is edited, and no hook seam is introduced. Pricing is not a tool call.","verified":"not_checked"},{"n":12,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","locators":["apps/api/src/infrastructure/wiring.ts:3769"],"verified":"not_checked"},{"n":13,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","judgeReply":"Resume and its worktree binding are not edited. The baseline pins the existing resume subtraction.","verified":"not_checked"},{"n":14,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","judgeReply":"The excerpt reports the repository as it stands: execution-profile.ts:239 already declares headless for claude_code, under the operator's reversal recorded in AGENTS.md (Claude Code runs headless on the operator's subscription only where an assignment names it). The obligation asks that this change not put headless on Claude Code. It moves no assignment, profile or mode, so it adds no such execution. The conflict between this rule and the declaration predates CR-14, and the rule's owner must resolve it.","verified":"not_checked"}],"verified":"not_checked"},{"documentId":"check.harness-change","status":"holds","items":[{"n":1,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","verified":"not_checked"},{"n":2,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","verified":"not_checked"},{"n":3,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","verified":"not_checked"},{"n":4,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","verified":"not_checked"},{"n":5,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","verified":"not_checked"},{"n":6,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","verified":"not_checked"},{"n":7,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","verified":"not_checked"},{"n":8,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","verified":"not_checked"},{"n":9,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","verified":"not_checked"},{"n":10,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","verified":"not_checked"},{"n":11,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","judgeReply":"The item asks for the case that lands, the smoke expectation and any rig-only behaviour, and the section names all three. The AcpSession bullet points to where shared session behaviour is tested. This change adds none, so a case there would exercise nothing it changes. Its cases land in route-request-pricer.spec.ts and base-agent-request-pricing.spec.ts.","verified":"not_checked"},{"n":12,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","judgeReply":"Item 12 of the same section answers both halves in the two sentences after the cited one: 'The headless path changes only in its pricing values.' and 'Rig seeds that assert subscription-run costs go stale once estimates appear, and are rebuilt at release.'","verified":"not_checked"}],"verified":"not_checked"},{"documentId":"rule.acp-launch-profile-only","status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","verified":"not_checked"},{"documentId":"rule.actor-from-req-actor","status":"holds","locator":"apps/api/src/models/features/providers/providers.routes.ts:166","verified":"not_checked"},{"documentId":"rule.harness-config-per-run","status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","verified":"not_checked"},{"documentId":"rule.harness-id-not-branched","status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","verified":"not_checked"},{"documentId":"rule.harness-state-under-data-dir","status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","verified":"not_checked"},{"documentId":"rule.session-tool-host-per-session-token","status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Harness impact","verified":"not_checked"},{"documentId":"rule.tables-live-in-their-domain-schema","status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Override store (P4)","verified":"not_checked"},{"documentId":"check.functional-area-list","status":"holds","items":[{"n":1,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Functional area placement","judgeReply":"Under 'Touched — the tests' the section lists every test as a touched entry, each with its reason. The page callers sit in providers, the primary area. A caller inside the area the change is about is primary, not touched; the item asks that each reached area be listed, and providers is.","verified":"not_checked"},{"n":2,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Functional area placement","verified":"not_checked"},{"n":3,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Functional area placement","verified":"not_checked"},{"n":4,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Functional area placement","verified":"not_checked"},{"n":5,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Functional area placement","verified":"not_checked"}],"verified":"not_checked"},{"documentId":"check.side-effects","status":"holds","items":[{"n":1,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Side effects","verified":"not_checked"},{"n":2,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Side effects","judgeReply":"The item allows a key, or 'not retryable and why that is safe'. For final pricing the section takes the second: pricing is an in-memory computation that writes nothing itself (withPricedSession in base-agent.ts). A step retry is a new attempt with its own session row, which is safe because each attempt's cost is that attempt's own record and nothing is repriced. Every other write names its key.","verified":"not_checked"},{"n":3,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Side effects","judgeReply":"The checklist asks for each operation this change adds or alters. The executor's recording of sessions and requests is neither: this change only alters values that priceRun computes in memory before that recording runs, so it introduces no new crash point. Every operation it does add has its crash points and recoveries named in the section: the override upsert and delete, the refresh's temp file and rename, and the transactional migration.","verified":"not_checked"},{"n":4,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Side effects","verified":"not_checked"},{"n":5,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Side effects","verified":"not_checked"},{"n":6,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Side effects","judgeReply":"Each operation this change adds names what it leaves behind and its bound. The override writes are single statements that leave nothing half-done. The refresh's staging files are removed in finally, and any older than one hour are swept by the next run. A failed transactional migration leaves nothing. The existing session and request recording is not an operation this change adds or alters: pricing adds no row to it, so it leaves no new debris for which a cleanup is owed.","verified":"not_checked"}],"verified":"not_checked"},{"documentId":"check.observability-design","status":"holds","items":[{"n":1,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Observability","verified":"not_checked"},{"n":2,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Observability","verified":"not_checked"},{"n":3,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Observability","judgeReply":"The item asks whether the new work runs under an existing span or needs its own, and which attributes it sets. The answer: pricing runs under the existing Temporal activity span and the routes under the HTTP request span, and no attributes are set. The otel helpers create spans and record turns; a change that creates no span has no helper call to make.","verified":"not_checked"},{"n":4,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Observability","verified":"not_checked"},{"n":5,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Observability","verified":"not_checked"},{"n":6,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Observability","verified":"not_checked"},{"n":7,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Observability","verified":"not_checked"},{"n":8,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Observability","judgeReply":"The retention clause governs telemetry. This change adds only log lines, which stay within Loki's retention. The override rows are application configuration, not log or trace data.","verified":"not_checked"}],"verified":"not_checked"},{"documentId":"std.harness-runtimes-and-launch-profiles","status":"holds","items":[{"n":1,"status":"not_applicable","reason":"No runtime folder is touched (Harness impact A8).","verified":"not_checked"},{"n":2,"status":"not_applicable","reason":"No harness workspace is touched (A8).","verified":"not_checked"},{"n":3,"status":"not_applicable","reason":"No install script is touched (A8).","verified":"not_checked"},{"n":4,"status":"not_applicable","reason":"The harness commands are untouched; prices:refresh is a pricing script.","verified":"not_checked"},{"n":5,"status":"not_applicable","reason":"harness-root.ts is untouched (A8).","verified":"not_checked"},{"n":6,"status":"not_applicable","reason":"No runtime is bumped (A8).","verified":"not_checked"},{"n":7,"status":"not_applicable","reason":"No launch profile is touched (checklist 4).","verified":"not_checked"},{"n":8,"status":"not_applicable","reason":"No command() is touched (checklist 4).","verified":"not_checked"},{"n":9,"status":"not_applicable","reason":"No child environment is touched (A6).","verified":"not_checked"},{"n":10,"status":"not_applicable","reason":"files(run) is unchanged (checklist 5).","verified":"not_checked"},{"n":11,"status":"not_applicable","reason":"No config options are touched (checklist 4).","verified":"not_checked"},{"n":12,"status":"not_applicable","reason":"No tool-name map is touched (checklist 4).","verified":"not_checked"},{"n":13,"status":"not_applicable","reason":"Resume and close are untouched (A13).","verified":"not_checked"},{"n":14,"status":"not_applicable","reason":"No state dir is touched (checklist 6).","verified":"not_checked"},{"n":15,"status":"not_applicable","reason":"No shared session behaviour changes (checklist 11).","verified":"not_checked"},{"n":16,"status":"not_applicable","reason":"No runtime folder is touched (A8).","verified":"not_checked"},{"n":17,"status":"not_applicable","reason":"No harness changes (checklist 11).","verified":"not_checked"}],"verified":"not_checked"},{"documentId":"arch.observability-framework","status":"holds","items":[{"n":1,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Observability","verified":"not_checked"},{"n":2,"status":"not_applicable","reason":"No audit fact is emitted (Observability 5).","verified":"not_checked"},{"n":3,"status":"not_applicable","reason":"No audit event changes (Observability 5).","verified":"not_checked"},{"n":4,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Observability","verified":"not_checked"},{"n":5,"status":"not_applicable","reason":"No Grafana query is added (Observability 6).","verified":"not_checked"},{"n":6,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Observability","verified":"not_checked"},{"n":7,"status":"not_applicable","reason":"No dashboard or alert is added (Observability 6).","verified":"not_checked"},{"n":8,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Observability","verified":"not_checked"}],"verified":"not_checked"},{"documentId":"std.telemetry-conventions","status":"holds","items":[{"n":1,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Observability","verified":"not_checked"},{"n":2,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Observability","verified":"not_checked"},{"n":3,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Observability","verified":"not_checked"},{"n":4,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Observability","verified":"not_checked"},{"n":5,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Observability","verified":"not_checked"},{"n":6,"status":"not_applicable","reason":"No audit fact is emitted.","verified":"not_checked"},{"n":7,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Observability","verified":"not_checked"},{"n":8,"status":"not_applicable","reason":"No dashboard or alert is added.","verified":"not_checked"},{"n":9,"status":"holds","locator":"_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md#Observability","verified":"not_checked"},{"n":10,"status":"not_applicable","reason":"No port or listener is added.","verified":"not_checked"}],"verified":"not_checked"},{"documentId":"std.docker-objects-in-a-change-request","status":"holds","items":[{"n":1,"status":"not_applicable","reason":"No Docker object is created (checklist 7).","verified":"not_checked"},{"n":2,"status":"not_applicable","reason":"No docker command or compose file is added (checklist 7).","verified":"not_checked"},{"n":3,"status":"not_applicable","reason":"Nothing is started.","verified":"not_checked"},{"n":4,"status":"not_applicable","reason":"prices-refresh.ts creates no Docker object.","verified":"not_checked"},{"n":5,"status":"not_applicable","reason":"No shared image is built.","verified":"not_checked"}],"verified":"not_checked"}]}
```

### release_planner (the fields this step works from)

```json
{"documentConformance":[{"reason":"Every phase that touches server/ carries its test work in the same phase: server-core names the 201, 400, 409, 401 and 404 cases plus the review must-fix and decision cases beside the route, and updates the dashboard case, both in that phase.","status":"holds","locator":"records a payment and returns 201 with the invoice","evidence":"name_test","severity":"blocking","verified":"not_checked","documentId":"rule.api-change-has-test"},{"reason":"No step introduces a package dependency; no phase lists a build file, and closeout verifies package.json is unchanged in the diff.","status":"holds","locator":"package.json","evidence":"cite_file","severity":"blocking","verified":"checked","documentId":"rule.no-new-dependencies"}]}
```

### solution_architect (the fields this step works from)

```json
{"documentConformance":[{"reason":"Every new piece sits in its layer and its area folder: the endpoint is a route in the getting-paid routes.ts calling store functions, the record write is a store function in server/invoices/store.ts, the web call goes through that folder's api.ts and the shared request(), the record change lands in both type mirrors in one commit, and no new folder is created — so no new _rogo/policy.yaml is owed and nothing under src/ imports from server/.","status":"holds","locator":"server/invoices/getting-paid/routes.ts","evidence":"cite_file","severity":"blocking","verified":"checked","documentId":"arch.layering"},{"reason":"POST /api/invoices/:id/payments is designed as router.post(..., requireAuth, ...) in the getting-paid router, the same middleware the PATCH beside it uses, with a named 401 case in the area's test file. No unauthenticated route is added.","status":"holds","locator":"server/auth/auth.ts","evidence":"cite_file","severity":"blocking","verified":"checked","documentId":"rule.auth-on-every-route"},{"reason":"Every behaviour change is named by a case in server/invoices/getting-paid/getting-paid.test.ts, built through createApp() with resetForTests(): the four R4 scenarios, the auth and 404 cases, and the cases D3-D6 oblige. The dashboard sum change keeps its case in server/dashboard/dashboard.test.ts.","status":"holds","locator":"records a payment and returns 201 with the invoice","evidence":"name_test","severity":"blocking","verified":"not_checked","documentId":"rule.api-change-has-test"},{"reason":"The set stays draft|sent|paid|overdue: no status is added, renamed or removed, so all four places hold the same union — the Invoice.status field on line 13 of this file, its mirror in src/invoices/api.ts, the badge classes in src/ui/styles.css, and isOutstanding() — and none of the four is in this change's file list. Only the trigger that reaches paid changes.","status":"holds","locator":"server/invoices/store.ts","evidence":"cite_file","severity":"blocking","verified":"checked","documentId":"rule.status-vocabulary-in-sync"},{"reason":"The seed is unchanged and the float cases are built in-test rather than as new fixture rows; existing rows keep their invented identities on .example domains.","status":"holds","locator":"data/seed.json","evidence":"cite_file","severity":"blocking","verified":"checked","documentId":"rule.fixture-data-fictional"},{"reason":"Rounding is Math.round, ids come from newId(), dates from Date.parse and toISOString, and the form reuses existing CSS classes — package.json gains nothing in either dependency block.","status":"holds","locator":"package.json","evidence":"cite_file","severity":"blocking","verified":"checked","documentId":"rule.no-new-dependencies"}]}
```

---

## Reviewers this round

This phase's code is reviewed at assurance level 1 by one reviewer only, listed under **Running**. No other reviewer reads it this round, so every concern in its scope is that reviewer's.

**Running:**
- `code_review_l1` (you) — owns the obligation list under **Obligations you attest**, against this phase's diff: the developer's answers, and the design's and the plan's claims on this phase, each confirmed with what its locator shows or disputed with what is missing — not the code beyond it.

**Checks:** these are not reviewers. They run before any reviewer starts, and the reviewers run only once every check passed; the `## Gate history` section of your message says what they reported. What the checks run is theirs — yours is what reading the change finds.
- checks: local verification (`local_verification`) — the repository's own checks (lint, typecheck, tests) run against the worktree.
