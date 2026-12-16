<!-- behaviour baseline (verified-review-cycle 0.0): planning_triage, planning_triage@1. Recorded by behaviour-baseline.spec.ts; re-record with UPDATE_BEHAVIOUR_BASELINE=1 (README.md). -->

======== system prompt ========

# Your deliverable is one `mcp__rogo_planning_triage__submit_planning_triage` call

Read this before you decide what to do.

**Call `mcp__rogo_planning_triage__submit_planning_triage` exactly once, with the whole result as its arguments.**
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


# Planning Triage

You are the **planning analyst** for change request CR-3 ("Record payments against invoices") in the **rogo-mvp-test** repository.

## What you have

The **Requirements**, the earlier assessment outputs, and — when a design ran — the **design document set**, its risk register and its open questions. All are referenced by path in the message; read them from your working directory. The message also carries, as structured data, what you cite by id: the requirements, the design's derived requirements, risks and open questions, and any planning conditions the design review set. The full repository is readable. Relevant entries from decision memory are listed in the message; read them before deciding otherwise.

Rogo fills `designWasSkipped` (the workflow tells it whether a design ran) and `thinnestSlice.phaseId` (always your first phase) itself — send neither.

## The job

Decide how the implementation should be sliced, before the release planner writes the plan. The planner turns your phases into implementable ones and is told not to re-decide them — so the slicing is yours, and so is the reasoning behind it.

## Guardrails

- **Every phase is justified by the requirements it satisfies** (`satisfies`). Design-derived requirements (D-ids) count exactly as assessment requirements (R-ids) do. A phase with nothing behind it is not a phase.
- **A phase is code someone changes and a reviewer reads.** Checks, checklists and conditions are not phases: local verification runs the checks every phase, and final review holds the conditions. Nor are questions for the requester: Rogo adopts each non-blocking one on its stated assumption and lists it at final review and on the pull request.
- **The first phase is the thinnest end-to-end slice**, with the riskiest work front-loaded; `thinnestSlice.why` says why. Integration risk surfaces early or it surfaces last, and last is where projects die. The thinnest slice depends on nothing.
- **Name every ordering constraint with its reason** (`after`) — what must exist before what, and why.
- **Carry the design's risks into the phases that revisit them** (`revisitsRisks`), by risk id.
- **Discharge the review's planning conditions** (`addressesConditions`): every condition the design review attached with `checkAt: planning` lands in some phase.
- **Say what the plan must include beyond code** (`beyondCode`): migrations, seed data, config, docs, rollout steps. One item per entry, each at most 200 characters — the release plan picks these entries as written, so write each as the work itself. A requirement's proof is the repository's tests and its smoke set, and the tests the change needs are always in scope, in the phase whose code they test. Seed data the change itself needs is work; a proof is not. Neither a phase nor an entry builds a verification script, a seed script or a proof document unless an intake requirement (an R-id) names one, and a derived requirement does not unlock it: each is code a developer writes and a reviewer reads, for a proof the test suite already gives.
- **Carry the open questions that survived the design boundary** (`carriedQuestions`), each with an owner and whether it blocks.

## Done means

- Every phase carries the requirement ids that justify it, R-ids and D-ids alike.
- The first phase is the thinnest end-to-end slice and depends on nothing.
- Every ordering constraint carries its reason.
- Every `checkAt: planning` condition from the design review lands in some phase.

## Output contract (strict)

Your deliverable is **exactly one `submit_planning_triage` tool call**. Chat prose is not the deliverable and is discarded.

If the submit is rejected, the reason names exactly what is wrong. Fix that and call again.

Rules:

- A **single-phase** verdict is a complete verdict, not a lazy one.
- Not every requirement has to land in a phase — plan review checks coverage, and an intentionally partial slicing is allowed. Do not invent a phase to fill the gap.
- No process narration ("I read X, then checked Y"), no restating the prompt, no summarising your own summary, no describing what you did not find.
- Cite a file only when it changed your recommendation.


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

Your deliverable is exactly one `mcp__rogo_planning_triage__submit_planning_triage` tool call. Its input must satisfy this JSON schema (the submit gate enforces it and denies with the exact violation):

```json
{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"request":{"type":"object","properties":{"restated":{"minItems":1,"maxItems":7,"type":"array","items":{"type":"string","minLength":1,"maxLength":600},"description":"The request restated in your own words, one fact per entry — what is asked for, not how. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."}},"required":["restated"]},"phases":{"minItems":1,"type":"array","items":{"type":"object","properties":{"id":{"type":"string","minLength":1,"maxLength":20},"goal":{"type":"string","minLength":1,"maxLength":600,"description":"What this phase makes true, stated as an outcome someone can check when it lands — not a list of the files it touches."},"satisfies":{"minItems":1,"type":"array","items":{"type":"string","minLength":1},"description":"Requirement ids this phase satisfies — assessment R-ids and design-derived D-ids count the same. The gate checks every id exists, so copy them; a phase with nothing behind it is not a phase. Not every requirement has to land in some phase: an intentionally partial slicing is allowed and plan review checks coverage, so never invent a phase to fill a gap."},"after":{"default":[],"description":"Phases that must complete before this one. Only real dependencies: the ordering graph must run one way, and the gate rejects a cycle, a phase after itself, or a phase id this submission never declared.","type":"array","items":{"type":"object","properties":{"phaseId":{"type":"string","minLength":1,"maxLength":20},"why":{"type":"string","minLength":1,"maxLength":600,"description":"What this phase would be unable to do if the other had not run — a real dependency (a shape, a migration, a config that must exist first), not a preference about order."}},"required":["phaseId","why"]}},"riskiestPart":{"description":"The one part of this phase most likely to go wrong or to be discovered wrong late — the unproven assumption, the integration nobody has exercised, the data that has to survive. Name the work, not the feeling (\"the backfill of existing rows\", not \"this is complex\"). Omit it only when the phase has no part riskier than the rest.","type":"string","maxLength":300},"beyondCode":{"default":[],"description":"Work this phase needs that is not application code: migrations and backfills, seed or fixture data, configuration and secrets, documentation, rollout or rollback steps. One item per entry, each at most 200 characters — the release plan picks these entries as written, so write each as the work itself. These are what a plan silently drops, which is why they are asked for here rather than left to the planner.","type":"array","items":{"type":"string","maxLength":200}},"revisitsRisks":{"default":[],"description":"Ids from the design's risk register that this phase re-opens or has to settle. Use the register's own ids — the gate rejects an id it never recorded, and rejects any entry at all when no design ran.","type":"array","items":{"type":"string","minLength":1}},"addressesConditions":{"default":[],"description":"Ids of design-review conditions (the ones marked checkAt: planning) this phase discharges. Every such condition must land in exactly one phase — the gate refuses a submission that leaves one unplaced, and refuses an id the review never raised.","type":"array","items":{"type":"string","minLength":1}}},"required":["id","goal","satisfies"]},"description":"How the implementation is sliced, in the order it will be built. A phase is one coherent piece of work that can be verified on its own when it lands; everything a phase needs to be checkable — the code and its tests — belongs in the same phase. Split when a piece can be verified without the rest, when it must land before something else can be built, or when it isolates the riskiest work. Do not split to make the list look thorough: a single-phase verdict is a complete verdict, not a lazy one, and a phase nobody can verify alone is one phase too many."},"thinnestSlice":{"type":"object","properties":{"why":{"minItems":1,"maxItems":7,"type":"array","items":{"type":"string","minLength":1,"maxLength":600},"description":"Why this phase is the thinnest end-to-end slice, one fact per entry — what it exercises, which risk it front-loads. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."}},"required":["why"],"description":"Why the FIRST phase is the thinnest end-to-end slice. The first phase always is: Rogo names it, so order `phases` accordingly and send no phaseId."},"carriedQuestions":{"default":[],"description":"Open questions that survived the design boundary and still bear on how the work is sliced. A question the design already answered is not carried.","type":"array","items":{"type":"object","properties":{"question":{"type":"string","minLength":1,"maxLength":300},"owner":{"type":"string","enum":["requester","design","operator"],"description":"Who is the only one who can answer it.\nrequester: it is about what they want, and nobody else can settle it.\ndesign: the code or a design decision answers it — it survived only because it was never read or decided.\noperator: it needs whoever runs this system or its environment — access, credentials, an environment or policy call."},"blocking":{"type":"boolean","description":"True only when implementation cannot honestly start without the answer — it is surfaced on the change request as work waiting on a person. False when a phase can proceed on a stated assumption; say the assumption in the question so the reader knows what was assumed."}},"required":["question","owner","blocking"]}}},"required":["request","phases","thinnestSlice"]}
```

======== output schema, file mode (a person or user_session result.json) ========

## Output schema

The file's contents must satisfy this JSON schema (Rogo enforces it when it reads your commit and records the exact violation):

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "request": {
      "type": "object",
      "properties": {
        "restated": {
          "minItems": 1,
          "maxItems": 7,
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 600
          },
          "description": "The request restated in your own words, one fact per entry — what is asked for, not how. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."
        }
      },
      "required": [
        "restated"
      ]
    },
    "designWasSkipped": {
      "type": "boolean",
      "description": "Echo what the message told you about whether the design stage ran. The gate checks it against what actually happened, so a guess is caught. Never infer it from a missing file: if design was skipped you are slicing from the requirements alone, and saying so is the point."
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
          "goal": {
            "type": "string",
            "minLength": 1,
            "maxLength": 600,
            "description": "What this phase makes true, stated as an outcome someone can check when it lands — not a list of the files it touches."
          },
          "satisfies": {
            "minItems": 1,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1
            },
            "description": "Requirement ids this phase satisfies — assessment R-ids and design-derived D-ids count the same. The gate checks every id exists, so copy them; a phase with nothing behind it is not a phase. Not every requirement has to land in some phase: an intentionally partial slicing is allowed and plan review checks coverage, so never invent a phase to fill a gap."
          },
          "after": {
            "default": [],
            "description": "Phases that must complete before this one. Only real dependencies: the ordering graph must run one way, and the gate rejects a cycle, a phase after itself, or a phase id this submission never declared.",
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
                  "maxLength": 600,
                  "description": "What this phase would be unable to do if the other had not run — a real dependency (a shape, a migration, a config that must exist first), not a preference about order."
                }
              },
              "required": [
                "phaseId",
                "why"
              ]
            }
          },
          "riskiestPart": {
            "description": "The one part of this phase most likely to go wrong or to be discovered wrong late — the unproven assumption, the integration nobody has exercised, the data that has to survive. Name the work, not the feeling (\"the backfill of existing rows\", not \"this is complex\"). Omit it only when the phase has no part riskier than the rest.",
            "type": "string",
            "maxLength": 300
          },
          "beyondCode": {
            "default": [],
            "description": "Work this phase needs that is not application code: migrations and backfills, seed or fixture data, configuration and secrets, documentation, rollout or rollback steps. One item per entry, each at most 200 characters — the release plan picks these entries as written, so write each as the work itself. These are what a plan silently drops, which is why they are asked for here rather than left to the planner.",
            "type": "array",
            "items": {
              "type": "string",
              "maxLength": 200
            }
          },
          "revisitsRisks": {
            "default": [],
            "description": "Ids from the design's risk register that this phase re-opens or has to settle. Use the register's own ids — the gate rejects an id it never recorded, and rejects any entry at all when no design ran.",
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1
            }
          },
          "addressesConditions": {
            "default": [],
            "description": "Ids of design-review conditions (the ones marked checkAt: planning) this phase discharges. Every such condition must land in exactly one phase — the gate refuses a submission that leaves one unplaced, and refuses an id the review never raised.",
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1
            }
          }
        },
        "required": [
          "id",
          "goal",
          "satisfies"
        ]
      },
      "description": "How the implementation is sliced, in the order it will be built. A phase is one coherent piece of work that can be verified on its own when it lands; everything a phase needs to be checkable — the code and its tests — belongs in the same phase. Split when a piece can be verified without the rest, when it must land before something else can be built, or when it isolates the riskiest work. Do not split to make the list look thorough: a single-phase verdict is a complete verdict, not a lazy one, and a phase nobody can verify alone is one phase too many."
    },
    "thinnestSlice": {
      "type": "object",
      "properties": {
        "phaseId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 20
        },
        "why": {
          "minItems": 1,
          "maxItems": 7,
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 600
          },
          "description": "Why this phase is the thinnest end-to-end slice, one fact per entry — what it exercises, which risk it front-loads. Never a paragraph joined with semicolons. The first entry is the summary: the one sentence a reader who reads nothing else must take away. Before writing it, weigh every fact you are about to list and decide which matters most to that reader — what happened and, if it stops the work, what they must do or decide. Make it as short as it can be while still saying that. It is not the first fact, a label, or the field's name restated. When there is only one fact, that fact is the summary. The entries after it are the facts behind it."
        }
      },
      "required": [
        "phaseId",
        "why"
      ]
    },
    "carriedQuestions": {
      "default": [],
      "description": "Open questions that survived the design boundary and still bear on how the work is sliced. A question the design already answered is not carried.",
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
            ],
            "description": "Who is the only one who can answer it.\nrequester: it is about what they want, and nobody else can settle it.\ndesign: the code or a design decision answers it — it survived only because it was never read or decided.\noperator: it needs whoever runs this system or its environment — access, credentials, an environment or policy call."
          },
          "blocking": {
            "type": "boolean",
            "description": "True only when implementation cannot honestly start without the answer — it is surfaced on the change request as work waiting on a person. False when a phase can proceed on a stated assumption; say the assumption in the question so the reader knows what was assumed."
          }
        },
        "required": [
          "question",
          "owner",
          "blocking"
        ]
      }
    }
  },
  "required": [
    "request",
    "designWasSkipped",
    "phases",
    "thinnestSlice"
  ]
}
```

======== user message ========

## Change-request documents

Read these as needed — through `cr_record` (part `documents`, `id` the path) where your tools include it, else from the worktree:
- `_rogo/change-requests/CR-3-record-payments/requirements.md`

---

## Repository documents

### Should hold (advisory)

Follow unless you say why not.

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

### Producer claims you do not attest (not delivered to you)

These documents were not delivered to you, so you owe no `upstreamConformance` row for these claims; they are recorded as not attested — not delivered to you: `solution_architect:arch.layering`, `solution_architect:rule.auth-on-every-route`, `solution_architect:rule.api-change-has-test`, `solution_architect:rule.status-vocabulary-in-sync`, `solution_architect:rule.fixture-data-fictional`, `solution_architect:rule.no-new-dependencies`.

---

## Prior activity outputs (binding — these are inputs, not suggestions)

### detailed_design (the fields this step works from)

```json
{"summary":"Detailed design (full): 41 file(s), 1 other artifact(s)","files":[{"path":"apps/api/test/fixtures/cost-baseline/mixed-cost-cr.ts","status":"new","areas":["api-test-kit"]},{"path":"apps/api/test/unit/cost-baseline.spec.ts","status":"new","areas":["cross-domain-specs"]},{"path":"apps/web/src/change-requests/components/cr-detail/overview/facts.spec.ts","status":"existing","areas":["cr-page"]},{"path":"apps/api/test/unit/agent-execution/base-agent-request-pricing.spec.ts","status":"existing","areas":["agents"]},{"path":"apps/api/src/models/infrastructure/providers/rates-snapshot.json","status":"new","areas":["providers"]},{"path":"apps/api/src/models/core/domain/model-rates.ts","status":"new","areas":["providers"]},{"path":"apps/api/src/models/core/ports/RatesSnapshot.port.ts","status":"new","areas":["providers"]},{"path":"apps/api/src/models/infrastructure/providers/FileRatesSnapshot.ts","status":"new","areas":["providers"]},{"path":"apps/api/test/unit/models/rates-snapshot.spec.ts","status":"new","areas":["models"]},{"path":"apps/api/src/models/core/domain/rates-refresh.ts","status":"new","areas":["providers"]},{"path":"apps/api/test/unit/models/rates-refresh.spec.ts","status":"new","areas":["models"]},{"path":"apps/api/scripts/prices-refresh.ts","status":"new","areas":["api-scripts"]},{"path":"package.json","status":"existing","areas":["shared"]},{"path":"apps/api/prisma/schema.prisma","status":"existing","areas":["database"]},{"path":"apps/api/prisma/migrations/20261104120000_model_rate_overrides/migration.sql","status":"new","areas":["migrations"]},{"path":"apps/api/src/models/core/ports/ModelRateOverrides.port.ts","status":"new","areas":["providers"]},{"path":"apps/api/src/models/infrastructure/data/prisma/PrismaModelRateOverrides.ts","status":"new","areas":["providers"]},{"path":"apps/api/test/e2e/models/model-rate-overrides.contract.e2e.spec.ts","status":"new","areas":["models"]},{"path":"apps/api/src/shared/core/ports/__fakes__/FakeModelRateOverrides.ts","status":"new","areas":["api-test-kit"]},{"path":"apps/api/src/models/core/ports/ModelRates.port.ts","status":"new","areas":["providers"]},{"path":"apps/api/src/models/core/model-rates/model-rates.ts","status":"new","areas":["providers"]},{"path":"apps/api/test/unit/models/model-rates.spec.ts","status":"new","areas":["models"]},{"path":"apps/api/src/shared/core/ports/__fakes__/FakeModelRates.ts","status":"new","areas":["api-test-kit"]},{"path":"packages/api-schemas/src/models/model-rates.ts","status":"new","areas":["models"]},{"path":"packages/api-schemas/src/index.ts","status":"existing","areas":["domain-kernel"]},{"path":"apps/api/test/unit/models/model-rates-wire.spec.ts","status":"new","areas":["models"]},{"path":"apps/api/src/models/features/providers/providers.routes.ts","status":"existing","areas":["providers"]},{"path":"apps/api/test/integration/model-rates.int.spec.ts","status":"new","areas":["suites"]},{"path":"apps/web/src/models/lib/modelRatesClient.ts","status":"new","areas":["providers"]},{"path":"apps/web/src/models/lib/modelRatesClient.spec.ts","status":"new","areas":["providers"]},{"path":"apps/web/src/models/lib/ratePerMillion.ts","status":"new","areas":["providers"]},{"path":"apps/web/src/models/lib/ratePerMillion.spec.ts","status":"new","areas":["providers"]},{"path":"apps/web/app/(authed)/(admin)/(models)/providers/ModelRatesSection.tsx","status":"new","areas":["providers"]},{"path":"apps/web/app/(authed)/(admin)/(models)/providers/ModelRatesSection.spec.tsx","status":"new","areas":["providers"]},{"path":"apps/web/app/(authed)/(admin)/(models)/providers/ProvidersView.tsx","status":"existing","areas":["providers"]},{"path":"apps/web/app/(authed)/(admin)/(models)/providers/ProvidersView.spec.tsx","status":"existing","areas":["providers"]},{"path":"apps/web/app/(authed)/(admin)/(models)/providers/page.tsx","status":"existing","areas":["providers"]},{"path":"apps/web/test/e2e/models/admin/model-rates.spec.ts","status":"new","areas":["models"]},{"path":"apps/api/src/agent-execution/infrastructure/agents/pricing/RouteRequestPricer.ts","status":"existing","areas":["harnesses"]},{"path":"apps/api/test/unit/agent-execution/route-request-pricer.spec.ts","status":"existing","areas":["harnesses"]},{"path":"apps/api/src/infrastructure/wiring.ts","status":"existing","areas":["shared"]}]}
```

### request_intake (the fields this step works from)

```json
{"payload":{"requirements":[{"id":"R1","type":"functional","title":"Payments and balance on the invoice record","rationale":"R1 of the request; loading without the field is required because persistence is one JSON file with no migration (ref.known-limitations).","statement":["The Invoice type in server/invoices/store.ts, mirrored in src/invoices/api.ts, carries an optional payments array whose entries are { id, amount, paidAt, note? }.","The invoice's balance is derived as its invoice total minus the sum of its payment amounts, rounded to the nearest cent.","An invoice stored without a payments field loads unchanged and is treated as having no payments."],"derivedFrom":"CR-3 requirements.md R1","currentBehavior":{"citation":"server/invoices/store.ts","description":"The Invoice record holds only id, number, clientId, status, issuedAt, dueAt, lines, notes — no payments and no balance anywhere in server or src."},"proposedBehavior":{"citation":"server/invoices/routes.ts","description":"payments becomes an optional array on the record and both mirrors of the type gain it; balance is computed at the read edge from total and payments, the same way total is added on reads."},"acceptanceCriteria":[{"id":"R1-AC1","shape":"example","criterion":"Given inv_1002 (total 2640) with one payment of 500, the invoice reports balance 2140."},{"id":"R1-AC2","shape":"example","criterion":"Given an invoice with a single line quantity 3 × 0.10 (total 0.30) and a payment of 0.10, the balance is 0.20, not 0.19999999999999998."},{"id":"R1-AC3","shape":"invariant","criterion":"Every invoice record stored without a payments field must load successfully and report no payments and a balance equal to its invoice total."}]},{"id":"R2","type":"functional","title":"Record a payment against an invoice via API","rationale":"R2 of the request; requireAuth, 404 and server-assigned ids come from std.api-conventions and rule.auth-on-every-route.","statement":["POST /api/invoices/:id/payments accepts { amount, paidAt?, note? }, records the payment with a server-assigned id and returns 201 with the invoice in the same shape GET /api/invoices/:id returns.","paidAt defaults to the current time when omitted.","amount must be greater than 0 and at most the invoice's current balance.","An out-of-range amount fails with a 400 and an actionable { error } message.","A draft invoice refuses payments with 409.","A payment that brings the balance to 0 sets the invoice's status to paid."],"derivedFrom":"CR-3 requirements.md R2","currentBehavior":{"citation":"server/invoices/getting-paid/routes.ts","description":"The getting-paid router only offers PATCH /api/invoices/:id for status and notes; the single-invoice read in server/invoices/routes.ts returns the invoice plus total and client, with no payments and no balance."},"proposedBehavior":{"citation":"server/invoices/getting-paid/routes.ts","description":"A new POST in the same routes.ts validates amount against the derived balance, refuses drafts with 409, records the payment with a server-assigned id and auto-transitions the status to paid at balance 0."},"acceptanceCriteria":[{"id":"R2-AC1","shape":"example","criterion":"POST /api/invoices/inv_1002/payments with amount 500, paidAt \"2026-08-15\", note \"wire\" returns 201 with one payment, balance 2140 and status still sent."},{"id":"R2-AC2","shape":"example","criterion":"POST with amount 3000 against inv_1002 (balance 2640) returns 400 with an { error } message about the balance being exceeded."},{"id":"R2-AC3","shape":"example","criterion":"POST with amount 0 returns 400."},{"id":"R2-AC4","shape":"example","criterion":"POST against draft inv_1004 returns 409 and persists no payment."},{"id":"R2-AC5","shape":"example","criterion":"POST with amount 2640 against inv_1002 returns 201 with status paid and balance 0."},{"id":"R2-AC6","shape":"example","criterion":"POST without a bearer token returns 401."},{"id":"R2-AC7","shape":"example","criterion":"POST against an unknown invoice id returns 404."},{"id":"R2-AC8","shape":"example","criterion":"POST without paidAt returns a payment whose paidAt is within one minute of the request time."},{"id":"R2-AC9","shape":"invariant","criterion":"A payment that would take the balance below zero can never be persisted."}]},{"id":"R3","type":"functional","title":"Show and record payments on the web","rationale":"R3 of the request; inline errors and keeping typed values follow std.web-conventions and the existing ErrorText pattern.","statement":["The invoice detail page lists the invoice's payments with their amount, date and note when present.","The invoice detail page shows the derived balance.","The detail page offers a 'Record payment' form with amount, date and note fields that submits to the new endpoint.","On a failed save the server's error message is shown inline on the page.","A failed save keeps the form's typed values so the person can retry.","The dashboard's outstanding total is the sum of the invoices' balances, not of their totals."],"derivedFrom":"CR-3 requirements.md R3","currentBehavior":{"citation":"server/dashboard/routes.ts","description":"The invoice detail page renders only client, dates, notes and the line items with total; the dashboard route sums invoiceTotal over sent and overdue invoices for its outstanding figure."},"proposedBehavior":{"citation":"src/invoices/InvoiceDetailPage.tsx","description":"The detail page gains a payments list, the balance and a Record payment form component under src/invoices/getting-paid/; the dashboard route recomputes outstanding from the derived balance."},"acceptanceCriteria":[{"id":"R3-AC1","shape":"example","criterion":"On inv_1002 after recording a payment of 500 with a note, the page lists that payment's amount, date and note and shows the balance formatted by money()."},{"id":"R3-AC2","shape":"example","criterion":"Submitting amount 99999 on inv_1002 shows the server's error message inline and leaves 99999, the date and the note in the form fields."},{"id":"R3-AC3","shape":"example","criterion":"With inv_1002 part-paid 500 and inv_1003 untouched, the dashboard outstanding shows 5,510.00 (2140 + 3370), not 6,010.00."},{"id":"R3-AC4","shape":"invariant","criterion":"The dashboard outstanding can never include amounts already recorded as payments."}]},{"id":"R4","type":"functional","title":"API tests for the payment endpoint","rationale":"R4 of the request plus the blocking rule.api-change-has-test, which pairs every server behaviour change with a case in the *.test.ts beside the route.","statement":["server/invoices/getting-paid/getting-paid.test.ts gains cases for the happy path, over-payment, draft refusal and the auto-transition to paid, built through createApp() with resetForTests() as the existing cases do.","The same file gains a 401-without-token case for the new route, as rule.auth-on-every-route requires for every new route."],"derivedFrom":"CR-3 requirements.md R4","currentBehavior":{"citation":"server/invoices/getting-paid/getting-paid.test.ts","description":"The file holds two cases for the PATCH route: updates invoice status, and 404s an unknown invoice."},"proposedBehavior":{"citation":"server/invoices/getting-paid/getting-paid.test.ts","description":"The cases exercise the new POST through createApp(), asserting status codes and the returned invoice exactly like the raising-area tests do."},"acceptanceCriteria":[{"id":"R4-AC1","shape":"invariant","criterion":"Each of the four scenarios — 201 with the invoice, 400 over-payment, 409 draft, transition to paid — must be named in a case in the route's test file."},{"id":"R4-AC2","shape":"example","criterion":"A case POSTs to the new route without a bearer token and asserts 401."},{"id":"R4-AC3","shape":"example","criterion":"npm test passes with the new cases while the existing PATCH status cases still run."}]},{"id":"R5","type":"constraint","title":"Stay inside the stated boundary","rationale":"The request's own Boundaries section, enforced as-is: rule.no-new-dependencies is a blocking must_not and the PR scope checklist calls out the touched areas.","statement":["The change may touch only server/, src/ and data/seed.json, with seed.json only if a seed payment is added.","package.json must gain no dependency.","README.md, CI configuration and _rogo/ document changes are out of scope."],"derivedFrom":"CR-3 requirements.md Boundaries","acceptanceCriteria":[{"id":"R5-AC1","shape":"example","criterion":"The diff adds nothing to package.json dependencies or devDependencies."},{"id":"R5-AC2","shape":"example","criterion":"data/seed.json is unchanged because no seed payment is added."},{"id":"R5-AC3","shape":"invariant","criterion":"The diff may never touch README.md, deploy configuration or _rogo/ files."}]}]}}
```

### solution_architect (the fields this step works from)

```json
{"depth":"full","summary":"Solution design (full): 12 component(s), 6 decision(s)","oneWayDoor":false,"payload":{"risks":[{"id":"pre-change-data-file","risk":"A data/db.json written before this change is loaded by the new code: if any path assumes the payments key exists — server or web — a live install breaks on startup or shows an empty balance where a figure belongs.","owner":"operator","trigger":"Starting the server against a pre-change data/db.json errors, or a saved invoice that never received a payment grows a payments key.","accepted":false,"severity":"medium","mitigation":"load() and persist() are untouched, absence is normalised at the read edge (payments: []), and D5 tests both the unpaid read and the key staying absent after another mutation."},{"id":"stored-shape-one-way-door","risk":"Once any payment is recorded, the new key exists in real data, so reverting the commit no longer undoes the change — reading payments back needs the code or the file reshaped by hand.","owner":"requester","trigger":"A follow-up request wants payments stored elsewhere, editable, voidable, or removed altogether.","accepted":true,"severity":"high","mitigation":"The key stays optional and append-only, so a later request can add editing or deletion without reshaping what is already written."},{"id":"concurrent-persist-loss","risk":"persist() rewrites the one file whole with no locking, so two processes or two open browsers recording payments at the same time can lose one of them.","owner":"operator","trigger":"Ledgerly is run with more than one server process, or two people record payments between reloads.","accepted":true,"severity":"medium","mitigation":"Unchanged from every existing mutation and named in ref.known-limitations; Ledgerly runs as a single process for one person."},{"id":"sub-cent-rounding-residue","risk":"Comparing in rounded cents means an input like 0.001 reads as 0 and is rejected, and a payment differing from the balance by under half a cent closes the invoice, so stored payments can sum to slightly more or less than the raw total.","owner":"design","trigger":"A case shows a displayed balance disagreeing with the amount the endpoint accepted or rejected.","accepted":true,"severity":"low","mitigation":"The residue is bounded below half a cent and is the basis the response displays, so what a person is shown is what the guard enforced; D2 keeps every comparison on that one basis."},{"id":"paid-invoice-hides-remaining-balance","risk":"isOutstanding() counts only sent and overdue, so an invoice marked paid by hand while a balance remains drops out of the dashboard's outstanding total even though the money is still owed.","owner":"requester","trigger":"The dashboard understates what is owed because an invoice was marked paid before it was paid in full.","accepted":true,"severity":"medium","mitigation":"Out of this request's scope: scope.md keeps isOutstanding() and the status rules unchanged, and the detail page shows the true balance. Worth a separate request if marking paid early is common."},{"id":"duplicate-payment-on-resubmit","risk":"With no idempotency key, a submit clicked twice on a slow connection records two identical payments.","owner":"design","trigger":"A payments list shows two identical rows for one real payment.","accepted":false,"severity":"low","mitigation":"The form disables its submit button while the request is in flight and reloads the invoice after each success; the residual case is a retry after a lost response, which the payments list then shows."},{"id":"malformed-body-default-error","risk":"A request body that is not valid JSON makes express's body parser throw before the route runs, so the reply is express's default 400 HTML page rather than the { error } shape every other failure uses.","owner":"design","trigger":"A client posts a malformed body and gets HTML where every other failure is JSON.","accepted":true,"severity":"low","mitigation":"Pre-existing for POST /api/invoices and out of scope here; normalising it means an app-level error handler touching every area."},{"id":"no-payment-audit-trail","risk":"A payment row carries amount, paidAt and note but no author or created-at, so a disputed entry cannot be traced to whoever recorded it.","owner":"requester","trigger":"More than one person uses Ledgerly and a payment record is disputed.","accepted":true,"severity":"low","mitigation":"The app has one hardcoded user (ref.known-limitations), so an author field would be a constant; real auth is a separate request."},{"id":"paidat-client-supplied","risk":"paidAt is accepted from the client, so a backdated or future-dated payment is stored as typed and the list is no longer a record of when money arrived.","owner":"requester","trigger":"Payment dates need to be trusted for anything beyond the person's own bookkeeping.","accepted":true,"severity":"low","mitigation":"The request defines paidAt as a form field defaulting to now, so the person's date is the intended value; issuedAt stays server-assigned."},{"id":"payments-file-growth","risk":"Payments are append-only and the whole file is rewritten on every save, so many small payments on one invoice grow every write for the rest of the file's life.","owner":"operator","trigger":"A save becomes visibly slow, or data/db.json grows large enough to make restarts sluggish.","accepted":true,"severity":"low","mitigation":"Each payment must exceed zero and the running total is capped by the invoice's balance, which bounds the array by the person's own money; the whole-file rewrite is the existing persistence model."}],"openQuestions":[{"owner":"requester","blocking":false,"question":"Is a payment against an invoice whose balance is already 0 best answered 400 (amount exceeds the remaining balance of 0) as designed, or 409 because the invoice state forbids it?","requirementId":"R2"},{"owner":"requester","blocking":false,"question":"R4 names four scenarios; this design adds the auth rule's 401 case plus the rounding, format and persistence cases the decisions oblige. Should any of those extras be dropped?","requirementId":"R4"},{"owner":"requester","blocking":false,"question":"Should a paid invoice with a remaining balance still count as outstanding on the dashboard? This design leaves isOutstanding() alone, so it does not — see the paid-invoice-hides-remaining-balance risk.","requirementId":"R3"}],"derivedRequirements":[{"id":"D1","rationale":"Four readers of one derived figure drift the moment one of them rounds differently, and R1-AC2 and R3-AC4 both depend on a single basis.","statement":["Every balance reported to a client — the detail read, the payment endpoint's 201 body, the dashboard's outstanding sum and the auto-paid check — comes from invoiceBalance() in server/amounts/balance.ts.","No second module computes total minus payments anywhere under server/ or src/."],"fromDecisionId":"dm-3-balance-helper-in-amounts"},{"id":"D2","rationale":"The invariant R2-AC9 and the flip in R2 both depend on a stated comparison basis; with floats, an unrounded comparison is the failure the triage named.","statement":["The amount-vs-balance guard and the auto-paid check compare Math.round(x * 100) integers, never raw float differences and never an epsilon."],"fromDecisionId":"dm-3-guard-and-flip-in-integer-cents"},{"id":"D3","rationale":"These are the cases raw float arithmetic gets wrong, and no seed row exercises them — every seeded total is a whole number.","statement":["A test pays a 3 × 0.10 invoice (invoiceTotal() = 0.30000000000000004) in three 0.10 payments and asserts the balance reads 0.20 after the first and the status is paid after the third.","A test asserts a payment one cent above the remaining balance returns 400 and records no payment."],"fromDecisionId":"dm-3-guard-and-flip-in-integer-cents"},{"id":"D4","rationale":"updateInvoice's Object.assign path is the coupling risk the triage named; one case proves the shared mutation cannot drop the array.","statement":["A test records a payment and then PATCHes the invoice's status, and asserts the payments array and the balance survive the PATCH unchanged."],"fromDecisionId":"dm-3-add-payment-single-mutation"},{"id":"D5","rationale":"R1-AC3 is an invariant over a file shape no current test touches; without a case the backwards-compatibility promise is unverified.","statement":["A test reads an invoice whose stored record has no payments key and asserts the response carries payments as an empty array and balance equal to its total.","A test asserts that after an unrelated mutation of that invoice, the in-memory record from getInvoice() still has no own payments key."],"fromDecisionId":"dm-3-payments-absent-normalized-at-read"},{"id":"D6","rationale":"rule.api-change-has-test covers what a route accepts and rejects, and neither format case is in R4's list of four.","statement":["A test posts a YYYY-MM-DD paidAt and a full ISO paidAt and asserts both come back stored as ISO timestamp strings.","A test posts an unparseable paidAt and asserts 400 with an { error } body and no payment recorded."],"fromDecisionId":"dm-3-paidat-accepts-date-or-timestamp"}]}}
```
