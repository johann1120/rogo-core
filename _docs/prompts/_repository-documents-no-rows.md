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
