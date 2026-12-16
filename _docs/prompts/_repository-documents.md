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
