## Failed list (fix every entry)

The last review round failed on these. Fix each one in your own work, on top of your previous work; what is not listed here stands. Where an entry says what would make it hold, that is what it takes.

1. `reviewer:detailed_design:check.harness-change#10` — `check.harness-change#10` (detailed_design), disputed by detailed_design_review_l3: The hosted field inventory contradicts AcpSession.ts:337, :441 and logFields() at :695: both failure lines include model, harness and sessionId, plus optional correlationId/ticketId. The answer says prompt_failed has only err and neither line has model.
   Target: none named — the finding was bound to no one part
   To hold: Update Harness impact item 10 to describe the actual hosted boot/prompt failure fields while preserving the accurate statement that no existing Grafana alert matches those events.
   Where: detailed-design#narrative
2. `reviewer:detailed_design:check.side-effects#3` — `check.side-effects#3` (detailed_design), disputed by detailed_design_review_l3: Migration recovery incorrectly assumes a restart reruns failed Prisma DDL, contrary to _docs/deploy.md#A failed migration. Final pricing also lacks an aggregate range rule: two valid $6,000 request estimates sum to $12,000, overflowing the session Decimal(14,10) and propagating through BaseAgent.endSession.
   Target: none named — the finding was bound to no one part
   To hold: Document who detects the failed migration, checks whether DDL committed, resolves the migration as rolled back or applied as appropriate, and restarts it using the existing deploy runbook.
   Where: detailed-design#narrative
3. `reviewer:detailed_design:check.side-effects#4` — `check.side-effects#4` (detailed_design), disputed by detailed_design_review_l3: PUT/DELETE refer only to an unspecified HTTP request timeout. server.ts/index.ts and browserFetch provide no handler-completion deadline, and proposed set/clear have no deadline parameter or stated database bound, leaving a blocked override write unbounded.
   Target: none named — the finding was bound to no one part
   To hold: State the write deadline, where it is enforced and how a blocked database operation terminates or is reconciled, retaining explicit handling of a commit after the client stops waiting.
   Where: detailed-design#narrative
4. `reviewer:detailed_design:check.side-effects#6` — `check.side-effects#6` (detailed_design), disputed by detailed_design_review_l3: The migration cleanup answer says failed transactional DDL leaves nothing, but _docs/deploy.md#A failed migration documents a persistent unfinished _prisma_migrations record that blocks startup. Its disposition and cleanup/recovery trigger are omitted, although snapshot staging-file cleanup is specified.
   Target: none named — the finding was bound to no one part
   To hold: Name the failed record's disposition, responsible operator and recovery trigger, with its bound, alongside the migration recovery procedure rather than claiming that no state remains.
   Where: detailed-design#narrative
