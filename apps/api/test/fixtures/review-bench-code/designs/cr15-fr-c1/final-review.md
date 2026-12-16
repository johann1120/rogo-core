# Final review — CR-15 Codex: one priced model request per rollout token_usage_record

## Verdict

**Merge blocked**

- Rejected: a complete null JSON line still destroys Codex accounting, and the reported unused-area failures still require a structured CR-list revision.
- The approved managed live-verification handoff is a release follow-up rather than a developer blocker at this merge review.
- pnpm check passed 12 stages but failed two unchanged deploy-lock tests, with 14,636 API tests passing and one skipped.

## Issues

- **blocker**
  - A complete null JSON line aborts the entire rollout scan and loses the valid requests around it.
  - Prepending null plus a newline to the fixture throws instead of returning its eleven requests, and the shared recorded-session catch consequently leaves the session unpriced.
- **blocker**
  - The supplied functional-area gate still rejects the structured decisions entry for lacking unusedReason.
  - The design explains the governance record in prose, but its structured decisions object omits that field and the developer's add-touched tool cannot revise an existing entry.
- **blocker**
  - The supplied functional-area gate still rejects work-items-screen as a structured entry without unusedReason.
  - The developer already withdrew the web change, so correcting the stale CR metadata requires a list revision rather than restoring that rejected change.
- **note**
  - The real Codex smoke and scratch-CR accounting proof remain with managed verification under the approved handoff.
  - Standard item 17 requires the real run before the release gate and does not make its execution a developer prerequisite at this merge review.
