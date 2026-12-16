---
id: rule.bot-files-only-on-approval
title: A bot only proposes; a person approves the filing
description: By itself a System only proposes, and a proposal is inert; a work item is filed, or a finding decided, for a System only on a person's recorded approval.
kind: rule
status: active
concerns: [security, boundaries]
activities:
  designer: >
    A design where a bot turns something into work has the bot propose (`work_item_propose`, or
    `finding_propose` for a finding) and a person decide: an accept on the Work items page, or the
    person's approval the bot records with approvedBy. Name where the person approves and how the
    decision is recorded; never a path where the bot's own call files the work.
  coder: >
    Proposals file nothing. Accept/fileIt take a person, the proposer as reporter. A System's
    finding decision needs approvedBy, its own proposal, and on accept its filed work item in
    the finding's customer; record decided_by as "<approvedBy> via <system>". Never call
    TechDebtFiler for a System. The editor asks before acts and calls as the authenticated
    person; direct create or finding accept uses the person path.
  reviewer: >
    Attest the Statement; dispute it where the work breaks it, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Reject a route, tool or service path that files a work item from a System's call without a
    person's recorded approval — a proposal accepted by anyone but a person, a System reaching
    the accept, decline, reconsider or file routes, a decision without approvedBy, on a finding
    the System did not propose on, or with a work item outside the finding's customer — and any
    call to TechDebtFiler on a System's behalf. Cite the file and name the test.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas: [work-tracking, run-retrospectives, bot-hooks]
paths:
  - apps/api/src/run-insights/features/bot-tools
  - apps/api/src/run-insights/core/run-retrospectives
  - apps/api/src/run-insights/features/run-retrospectives
  - apps/api/src/work-tracking/core/work-items
  - apps/api/src/work-tracking/features/work-items
level: judgement
severity: blocking
modality: must_not
evidence: cite_file
delivery: inline
remedy: Have the System propose and a person accept on the page, or require approvedBy and the System's proposal on the finding and link only a work item of the finding's customer.
denyHint: A work item is filed, or a finding decided, for a System without a person's recorded approval; name the file.
examples:
  good:
    - apps/api/src/work-tracking/core/work-items/proposals.ts
    - apps/api/src/run-insights/core/run-retrospectives/FindingDecisions.ts
owner: platform
---

## Statement

In what the change adds or edits, a System (a bot) by itself only proposes. A proposal is inert:
the change files nothing until a signed-in person accepts it. Then Rogo files the draft as that person, with the System as reporter.

- A System proposes with `work_item_propose`, on the bots' toolset and the ops toolset alike; it
  writes a proposal.
- The person accepts on the Work items page or its person HTTP route.
- The filing is in `work-tracking/core/work-items/proposals.ts`.
- The people's proposal routes take no System.

The change files a work item for a bot only on a person's approval, recorded. Three paths are that:

- **An accept on the Work items page**, of a proposal. The accept is written before the filing,
  as the person.
- **The analyst's filing door**, on the operator's explicit approval in their chat. Its calls are
  `work_item_create`, then `finding_decide` with `approvedBy`. The decision carries `approvedBy`,
  and the System proposed on that finding (`finding_propose`). An accept links the work item the
  System filed in the finding's customer, recorded as `<approvedBy> via <system>`.
- **A customer's System filing through `POST /api/work-items`** (stage 4, 11), as Postmortems
  does, for its own customer, after the person's approval it was built around.

The change never calls `TechDebtFiler` for a System.

The operator's own editor is a person, not a System. After Claude Code or Codex asks before the
act:

- `work_item_create` files as that authenticated person.
- `finding_decide` accepts through the existing person decision path, which calls
  `TechDebtFiler` when filing is needed.

A person supplying the System-only `approvedBy` or `workItemId` fields is refused. Shared editor
acts record a request approved immediately by the same person; conversation acts keep their
approval cards.

People also have a proposal path through the editor:

- Their proposals remain inert until a person accepts on the existing page or person HTTP route.
- Keys and lists are scoped by person and customer.
- A person's proposal writes no System hook signal.

The System requirements above are unchanged (`_plans/every-tool-in-my-editor.md`, decided
2026-10-21).

To hold: the spec that keeps it — named in the detailed design's `verification`, under
`apps/api/test/` — exists and passes at code review.

## Why

A work item commits the team's time, and a bot that could file on its own would fill the backlog
with work nobody chose. The person's approval is the commitment; recording who gave it, and through
which bot, keeps the decision theirs and the trail readable. A proposal gives every bot the same
way in without a filing credential, and keeps the approval in Rogo, where the person is signed in.
Requiring the System's own proposal on a finding keeps a bot from deciding on findings it never
showed anyone.
