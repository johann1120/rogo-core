---
id: rule.redo-returns-the-branch
title: A redo returns the branch to before its step
description: A redo resets the branch to the head its target step's latest run started from, and never runs a step on top of what it replaces.
kind: rule
status: active
concerns: [architecture, process]
activities:
  solution_architect: >
    A design that changes how a step is redone keeps the reset: the branch goes back to where
    the target step's latest run started, the old head kept, before any redone step runs.
  detailed_design: >
    A design that changes how a step is redone keeps the reset: the branch goes back to the head
    the target step's latest run started from (`head_at_start`), the old head kept under its
    ref, before any redone step runs.
  planner: >
    A phase that touches redo keeps prepareRedo's order: reset and clean, keep the old head,
    update from main when asked, supersede phases, mark applied — each part idempotent.
  coder: >
    Record `head_at_start` for every activity in the executor before anything is provisioned;
    reset with `resetWorktree({ clean: true })` and push with force-with-lease. Never pick a
    commit's parent as the reset point.
  reviewer: >
    Attest the Statement; dispute it where the work breaks it, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Reject a redo path that runs a redone step without resetting the branch (when the step's run
    recorded where it started), that resets to a commit's parent, or that pushes without a
    lease. Cite the file.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas: [redo]
paths:
  - apps/api/src/change-requests/core/pipeline/redo
  - apps/api/src/change-requests/infrastructure/temporal/activities/prepare-redo.ts
  - apps/api/src/change-requests/infrastructure/agents/execution/activity-executor.ts
level: judgement
severity: blocking
modality: must
evidence: cite_file
delivery: inline
remedy: Reset to the latest run's head_at_start that is an ancestor of HEAD, in prepareRedo.
denyHint: A redone step runs on top of what it replaces; name the path.
examples:
  good:
    - apps/api/src/change-requests/core/pipeline/redo/reset-point.ts
owner: platform
---

## Statement

Before a redone step runs, `prepareRedo` returns the branch to the head the target step's
latest run started from, keeps the old head under `refs/rogo/redo/cr-<n>/<number>`, and cleans
untracked files. A change request whose records predate `head_at_start` runs on top, and the
preview says so.

To hold: the spec that keeps it — named in the detailed design's `verification`, under
`apps/api/test/` — exists and passes at code review.

## Why

A step makes several commits (an interactive step commits `instructions.md` first, the phase
committer the whole tree): a commit's parent is not where the step began. Before this rule
nothing reset the branch, so a redone plan's new phases ran on top of the old phases' code.

## Examples

### Do

The reset point read from the latest run's `head_at_start`, checked with an ancestry test.

### Don't

`git reset --hard <deliveredSha>^`.
