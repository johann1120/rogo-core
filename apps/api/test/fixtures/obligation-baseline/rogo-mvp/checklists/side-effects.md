---
id: check.side-effects
title: Every operation with side effects says how it fails, retries and is undone
description: A design that writes — a row, a file, a branch, an event, a call out — answers, per operation, its retry identity, its crash points, its deadline, its rollback and its cleanup.
kind: checklist
status: active
concerns: [reliability, persistence, resilience]
activities:
  detailed_design: >
    For every operation this change adds or alters that writes something, walk every numbered
    item in a `### Side effects` section of the narrative; one that does not apply gets "not
    applicable" and one line why. Answer each item by its number: holds, citing that section
    (design/detailed-design.md#Side effects in the CR docs folder), never existing code; or
    not_applicable with the reason. A change that writes nothing answers the whole document
    not_applicable.
  planner: >
    Carry each answer into the phase that implements it: the idempotency key, the recovery
    for each crash point, the deadline and the late-completion handling, the rollback order
    and the cleanup each become a step, and the phase's verification names the test that
    proves it. Answer each item by its number in documentConformance, citing the step that
    carries it (plan.yaml#P2.S3 in the CR docs folder).
  coder: >
    Implement what the design answered for each writing operation: the retry key, the crash
    recovery, the deadline and late-completion handling, the rollback order and the cleanup.
    In documentConformance, answer each item by its number: holds, citing the file that
    shows it landed and naming in the reason the test that shows it, or not_applicable with
    the reason. A change that writes nothing answers the whole document not_applicable.
  reviewer: >
    Attest every item of the producer's answers by its id (check.side-effects#n). On a
    design review, dispute an item whose answer in the Side effects section is missing for a
    writing operation, or general rather than about this change, naming the operation; each
    must_fix names the item it fails. On a code review, check each answer landed as designed
    — the key is the one named, the crash recovery and cleanup exist and are tested.
# The high-level design names no files: these items are answered file by file, in the detailed
# design (_plans/mvp-rework/07-design-split.md). Both halves are role `designer`, and the
# architect's concerns overlap this document's, so it is excluded by name.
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
remedy: Add a "Side effects" section to the detailed design that lists every writing operation and answers each item for it, or marks the item not applicable with a reason.
denyHint: The design has no Side effects section, or it leaves an operation or an item unanswered; name which.
owner: platform
---

## Items

Answer every item for each operation that writes — a database row, a file or branch in a
worktree, an event, a message, a call to another system.

1. [must] **What does it write, and who reads it?** Name the operation, where its effect lands and
   who reads it afterwards.
   - Where it lands: a table, file, branch, queue or external system.
2. [must] **What makes a retry the same write?** Name the key that makes a second attempt the same
   write, not a second one. Or say the operation is not retryable, and why that is safe.
   - The key is the idempotency key, the unique constraint or the upsert it relies on.
   - A Temporal activity is retried by default; say what a retry does here.
3. [must] **Every crash point has a recovery.** Name each point where a crash leaves the work half
   done, and what recovers each one.
   - Such a point: between recording an intent and sending it, between two writes, between a write
     and its event.
   - The recovery says who notices, what re-runs and what it finds.
4. [must] **What is its deadline, and what happens late?** Name the operation's timeout.
   Say what happens when the work completes after the caller gave up on it.
   - Is the late result applied, ignored or reconciled, and by what?
5. [must] **It rolls back safely while two versions run.** Name the order a rollback undoes this
   change in. Say what holds while old and new code run side by side.
   - A case: a row written by the new code, read by the old.
   - A case: a workflow history replayed on the other version.
   - A case: a column one of them does not know.
6. [must] **Half-done work is cleaned up, within a bound.** Name what removes what a failed or
   abandoned attempt left behind, and what triggers it. Name the bound that stops it growing.
   - What is left behind: rows, files, branches, worktrees, leases.
   - The bound is an age, a count or a size.

## Why

CR-5's design review sent a design back four times for the same questions: what happens
when the step is retried, where it can crash between recording and sending, what a late
completion does, how the change is rolled back while two versions run, and who cleans up
what a failed attempt left. Each reviewer asked them in its own words and the design
answered them one cycle at a time. Asked here, they cost a paragraph per operation at
design time and the reviewer checks the same six items the designer answered.
