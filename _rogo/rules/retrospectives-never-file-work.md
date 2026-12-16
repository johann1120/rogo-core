---
id: rule.retrospectives-never-file-work
title: A retrospective files a work item only on a person's accept
description: Nothing in run-insights/core/run-retrospectives creates a work item except TechDebtFiler, called from a person's accept of a finding; a bot proposes, a person decides.
kind: rule
status: active
concerns: [security, boundaries]
activities:
  designer: >
    A design that turns a retrospective's finding into work hands it to a person: a bot
    proposes, a person accepts, and only then is Tech debt filed or the accepted item linked.
  coder: >
    Create a work item from run-insights/core/run-retrospectives only in TechDebtFiler, and call it only
    from the decision path of a person's accept on the page or through their editor after its
    confirmation. A System proposes, and records only
    a person's decision it was told, with approvedBy (rule.bot-files-only-on-approval); it never
    reaches TechDebtFiler.
  reviewer: >
    Attest the Statement; dispute it where the work breaks it, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Reject a WorkItemCreator call in run-insights/core/run-retrospectives outside TechDebtFiler,
    a call to TechDebtFiler from anything but a person's accept, or a decision path that admits
    a System without approvedBy or reaches TechDebtFiler for one. Cite the file and name the
    test.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas: [run-retrospectives]
paths:
  - apps/api/src/run-insights/core/run-retrospectives
  - apps/api/src/run-insights/features/run-retrospectives
level: judgement
severity: blocking
modality: must_not
evidence: cite_file
delivery: inline
remedy: Route the work item through a proposal and a person's accept, filed by TechDebtFiler.
denyHint: A retrospective files a work item without a person's accept; name the file.
examples:
  good:
    - apps/api/src/work-tracking/core/work-items/work-item-creator.ts
owner: platform
---

## Statement

Code the change adds to or edits in `run-insights/core/run-retrospectives` creates a work item only
through `TechDebtFiler`, and the change calls `TechDebtFiler` only from a person's accept of a
finding. A bot that wants a work item
from a retrospective proposes one; a person decides. A person can also decide in a chat with the bot:
the bot files the item through `POST /api/work-items` and records the person's decision with
`approvedBy` (`rule.bot-files-only-on-approval`), never its own, and never through
`TechDebtFiler`. The rule covers this service only: Systems keep `POST /api/work-items` as before.

A person's own Claude Code or Codex editor calls `finding_decide` directly after the editor
asks them. This is the same authenticated person's accept as on the page, so filing uses
`TechDebtFiler`; the decision and any filed item name that person. A person supplies neither
`approvedBy` nor `workItemId`. Their `finding_propose` records a person proposer, never a
fabricated System. Conversations retain their approval cards, and no System gains access to
the person filing path (`_plans/every-tool-in-my-editor.md`, decided 2026-10-21).

To hold: the spec that keeps it — named in the detailed design's `verification`, under
`apps/api/test/` — exists and passes at code review.

## Why

Retrospectives run on every completed change request and find things in most of them. Filing
each finding would bury the team's backlog in work nobody chose. A person's accept is the one
point where the team commits its time, and it is made once per finding: the same finding in a
later run links the item already accepted.
