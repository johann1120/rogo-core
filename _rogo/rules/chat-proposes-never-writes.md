---
id: rule.chat-proposes-never-writes
title: A target chat proposes; only the caller writes
description: In the target-chat purpose no tool writes; a proposal is applied by the caller through its own write path after a person accepts it.
kind: rule
status: active
concerns: [security, architecture]
activities:
  designer: >
    A model in a target chat suggests; a person decides. A design that lets a target tool
    change data, or applies a proposal on the server, breaks this rule.
  planner: >
    A target's tools are reads over its feature's services. A step that lets the model change
    something is a proposal field, applied by the page through the feature's own save.
  coder: >
    Write a target tool as a read. Never call a store's write, a create or an update from one,
    and never apply a proposal in the engine: the caller applies an accepted value.
  reviewer: >
    Attest the Statement; dispute it where the work breaks it, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Reject a target tool that writes, a session that loads a writing tool, or a server-side
    apply of a proposal. Cite the file.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas: [target-chat]
paths:
  - apps/api/src/work-tracking/core/target-chat
  - apps/api/src/work-tracking/core/work-items/chat-target.ts
level: judgement
severity: blocking
delivery: summary
evidence: cite_file
examples:
  good:
    - apps/api/src/work-tracking/core/target-chat/proposals.ts
owner: platform
---

## Statement

No tool the change adds to or edits in a chat target's model writes anything. The model's one way to change the target
is to propose.

- `propose` stores a proposal and shows it.
- A person accepts or dismisses each field.
- The caller — the page — applies an accepted value through its own write path, with that path's
  checks, version and refusals.
- For the work item pane, that path is its draft, then its own save.

This rule is the **target-chat purpose's**, not the base conversation's. Other purposes on the
same base have tools that write their own records by design; this rule does not reach them.

- Those purposes: change request intake, a CR step's interactive session.
- Those tools: `update_proposal`, `submit_*`.

To hold: the spec that keeps it — named in the detailed design's `verification`, under
`apps/api/test/` — exists and passes at code review.

## Why

A model's suggestion and a person's decision are different acts. Keeping every write in the
caller's path keeps its validation, its stale-version check and its record of who changed what.
