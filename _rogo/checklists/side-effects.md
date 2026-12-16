---
id: check.side-effects
title: Every operation with side effects says how it fails, retries and is undone
description: A design that writes says whether each write is safe to retry; code review checks each write's retry identity, crash points, deadline, rollback and cleanup against the diff.
kind: checklist
status: active
concerns: [reliability, persistence, resilience]
activities:
  detailed_design: >
    Answer item 8 in a `### Side effects` section of the narrative: name each write the change
    adds and where it lands, say why a second attempt changes nothing, and say how a workflow
    change is versioned. Cite that section (design/detailed-design.md#Side effects in the CR
    docs folder). A change that writes nothing answers the whole document not_applicable. Items
    1-7 are the code's, judged against the diff.
  planner: >
    Carry the design's Side effects answer into the phase that implements it: the retry key, the
    recovery for each crash point, the deadline, the rollback order and the cleanup each become a
    step, and the phase's verification names the test that proves it. Answer item 8 by its
    number in documentConformance, citing the step that carries it (plan.yaml#P2.S3 in the CR
    docs folder).
  coder: >
    Implement what the design answered for each writing operation: the retry key, the crash
    recovery, the deadline and late-completion handling, the rollback order and the cleanup.
    In documentConformance, answer each item by its number: holds, citing the file that
    shows it landed and naming in the reason the test that shows it, or not_applicable with
    the reason. A change that writes nothing answers the whole document not_applicable.
  reviewer: >
    Attest every item by its id (check.side-effects#n); dispute one that does not hold, citing
    the place. Item 7 is a note, never a send-back.
  code_review_l1: &code-review >
    Attest every item by its id (check.side-effects#n) against the diff: each write lands where
    the design said, a retry is the same write, every crash point has its recovery, each
    operation has its deadline, the rollback holds while two versions run, and half-done work is
    cleaned up within a bound. A must_fix names the item and the file. Item 7 is a note, never a
    send-back.
  code_review_l2: *code-review
  code_review_l3: *code-review
# The high-level design names no writes: the detailed design answers item 8 and code review
# judges items 1-7 against the diff. The architect's concerns overlap this document's, so it is
# excluded by name.
excludeActivities: [solution_architect]
functionalAreas: []
paths:
  - apps/api/prisma
  - apps/api/src/agent-execution/infrastructure/data
  - apps/api/src/change-requests/infrastructure/data
  - apps/api/src/change-requests/infrastructure/docker
  - apps/api/src/change-requests/infrastructure/events
  - apps/api/src/change-requests/infrastructure/git
  - apps/api/src/change-requests/infrastructure/temporal
  - apps/api/src/dispatch/infrastructure/data
  - apps/api/src/dispatch/infrastructure/events
  - apps/api/src/governance/infrastructure/git
  - apps/api/src/models/infrastructure/data
  - apps/api/src/organization/infrastructure/data
  - apps/api/src/platform/infrastructure/data
  - apps/api/src/platform/infrastructure/events
  - apps/api/src/platform/infrastructure/temporal
  - apps/api/src/run-insights/infrastructure/data
  - apps/api/src/run-insights/infrastructure/events
  - apps/api/src/run-insights/infrastructure/git
  - apps/api/src/run-insights/infrastructure/temporal
  - apps/api/src/shared/infrastructure/data
  - apps/api/src/shared/infrastructure/events
  - apps/api/src/shared/infrastructure/git
  - apps/api/src/shared/infrastructure/temporal
  - apps/api/src/work-tracking/infrastructure/data
  - apps/api/src/work-tracking/infrastructure/events
requestKinds: []
severity: blocking
evidence: cite_file
answeredInWork: true
delivery: inline
remedy: Add a "Side effects" section to the detailed design that names each write and says why a second attempt changes nothing; in the code, give each write its key, recovery, deadline, rollback and cleanup.
denyHint: The design has no Side effects section, or the diff leaves a write without its key, recovery, deadline, rollback or cleanup; name which.
owner: platform
---

## Items

Every operation that writes — a database row, a file or branch in a worktree, an event, a
message, a call to another system. The detailed design answers item 8, one question in its
"Side effects" section; items 1–7 are what code review checks against the diff, per operation.

1. [code] [must] **Each write lands where it says.** Every writing operation's effect lands where
   the code says, and its reader reads it there.
   - Where it lands: a table, file, branch, queue or external system.
   - Who reads it afterwards, by file.
2. [code] [must] **A retry is the same write.** A second attempt of an operation carries the
   first attempt's key, so it changes nothing twice.
   - What retries it: the retry policy (`workflow.agentStep.maximumAttempts`) or the caller
     that retries.
   - The key is the idempotency key, the unique constraint or the upsert it relies on.
   - A write that is not retried says why that is safe.
   - The spec that retries it.
3. [code] [must] **Every crash point has a recovery.** Between two adjacent writes of one
   operation, and between each write and its event, a crash is noticed and recovered.
   - Recovery: what notices it and re-runs it.
   - A recovery of none cites the ACCEPTED decision that allows it.
   - Detection: the line that shows it.
   - The spec that crashes it.
4. [code] [must] **Each operation has a deadline.** Every operation has a deadline something
   enforces, and work that completes after the caller gave up is applied, ignored or reconciled.
   - The deadline: the setting or flag that sets it.
   - What happens to a late result, and the spec that shows it.
5. [code] [must] **It rolls back while two versions run.** What the change writes holds while
   old and new code run side by side, and a rollback undoes it in a stated order.
   - The cases: a new row read by old code, a history replayed on the other version, a column
     unknown to one version.
   - A workflow file's change is behind its `wf.patched` id or a `WORKFLOW_VERSION` bump.
   - No case applies: not applicable, with why.
6. [code] [must] **Half-done work is cleaned up, within a bound.** What a failed or abandoned
   attempt left behind is removed by something with a trigger and a bound.
   - Leftovers: rows, files, branches, worktrees, leases.
   - An atomic write leaves nothing.
   - The bound is an age, a count or a size — a setting, or the constant's file.
7. [code] [non-blocking] **The recoveries are safe.** Say why each write that is not retried is
   safe, and how each recovery leaves the work whole.
8. [design] [must] **Every new write is safe to retry.** The design names each write the change
   adds and where it lands, and says why a second attempt changes nothing.
   - The answer is the design's "Side effects" section.
   - A change to a workflow says how it is versioned: a `wf.patched` id or a `WORKFLOW_VERSION`
     bump.
   - A change that writes nothing answers not applicable.

## Why

CR-5's design review sent a design back four times for the same questions: what happens
when the step is retried, where it can crash between recording and sending, what a late
completion does, how the change is rolled back while two versions run, and who cleans up
what a failed attempt left. Each reviewer asked them in its own words and the design
answered them one cycle at a time.

CR-14, CR-15 and CR-20 then showed the next problem: asked of the design as tables, row by row
with a claim in every cell, the same items were confirmed in one gate and disputed in the next,
and every dispute of CR-20's detailed design review was on them. The design now answers one
question at its level — is every new write safe to retry — and the item-by-item checks are code
review's, against the diff, where the key, the recovery, the deadline, the rollback and the
cleanup are code that exists (`_plans/design-review-rework/design-levels.md`).
