# Obligation ledger baseline — the documents, frozen

Step 0.1 of `_plans/obligation-readability.md`. `test/unit/governance/obligation-ledger-baseline.spec.ts`
compiles these documents with the real compiler, builds the obligation ledger over them and checks
every obligation's id, level and digest and the ledger digest against inline values.

- `rogo-mvp/` — this repository's `_rogo/` architecture, standards, checklists and rules.
- `rogo-mvp-test/` — the rig's `_rogo/` (same folders), at `origin/main` (`9e69044c` since 4.7).

Each folder holds what `_rogo/` holds; it is not named `_rogo` so no compiler or lint reads it as
a repository's catalog.

Phases 1–3 left the spec green as it was. Step 4.7 refreshed the fixtures from the documents
rewritten to the readable shape: all 282 ids and levels stayed, and a digest moved only where an
item's text was rewritten (206 of 233 in rogo-mvp, 44 of 49 in the rig).

To refresh again: copy each repository's `_rogo/{architecture,standards,checklists,rules}/*.md`
over its folder, run the spec, and replace the inline values with what it now computes; regenerate
`work-chains-ledger.json` the same way (`obligation-ledger.spec.ts` keeps it equal to the fixture).
Every id must stay; a digest may move only for an item whose text was rewritten.
