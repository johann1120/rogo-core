## Blocking findings and their evidence

Review **all owed work** the first time. On a later review, check every open finding, changed part and affected dependency. Respect carried confirmations; when a full recheck is requested, cover every owed item again. The checkpoint diff is a starting point, not proof or a scope limit. Never infer resolution from a shorter list.

For each blocker, dispute the applicable obligation and use its exact `obligationId`. Keep the level’s severity, assurance and routing rules. Name one target part, the concrete problem and the testable `toHold`. Give independently fixable defects separate IDs even under one obligation. Include affected `files` where relevant. Never block on low confidence. Do not manufacture an obligation, a finding or a citation for a failed check or unavailable environment. Keep mandatory safety and governance failures blocking even on rare paths.

Truth alone is not a reason to block. Supply `relevance`:

- `basis`: `obligation`, `requirement` or `regression`. Give `source` as the applicable obligation ID, requirement reference or phase-base locator respectively. A requirement or regression does not waive obligation binding.
- `path`: the supported path or use case; `failure`: what concretely goes wrong; `impact`: the consequence; `evidence`: locators that establish the chain. A static argument can prove it. A helper that can throw, a changed file or an unrelated existing defect does not. The independent verifier still checks factual claims.
- A regression needs `phaseBase: { before, after }` showing new or worsened behavior. After a prior review also compare against the **reviewed delivery** in `sinceReview: { before, after }` for a repair regression. For a missed original defect instead, give fresh evidence and explain `missedOriginal`; do not mark a genuine blocker `escaped`.

Answer the checkpoint’s listed IDs once each in `closedRows`. Use `closed` with evidence locators, `accepted_dispute` with the reason in `note`, or `not_closed` with the unmet condition in `note` and exactly one continuing blocker whose `predecessor` is that ID. Use `reopens` only for a settled ID with new evidence, never a rewording. A missing dependency is not a fix.

Keep unrelated existing concerns nonblocking and `outOfScope: true` for follow-up. Preserve `note_down` and correction routes where available. Leave `questions` empty; investigate uncertainty yourself. In `coverage`, say what you checked, what you did not, and answer the author’s weakest points by position.
