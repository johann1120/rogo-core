---
id: rule.decision-model-never-sole-gate
title: A decision model's answer never stands alone before an action
description: An answer from decide() never stands alone between untrusted text and an action; a rule's block stands whatever it says; acting needs a threshold validated on held-out labels for the answering model.
kind: rule
status: active
concerns: [security, architecture, reliability]
activities:
  solution_architect: >
    A design that acts on a decision model's answer names the rule, test or person that stands
    beside it, keeps every rule's block, and acts only once a threshold fitted and validated on
    held-out labels for the answering model is in place.
  detailed_design: >
    A design that acts on a decision model's answer names the rule, test or person that stands
    beside it, keeps every rule's block, and acts only through resolveMode with a threshold
    fitted and validated on held-out labels for the answering model.
  planner: >
    Acting on a purpose is its own step, after a report on its labels; it sets the threshold in
    purposes.ts and lists the purpose in ROGO_DECIDE_ACT, and is never folded into the step that
    first asks the question.
  coder: >
    Read the effective mode from decide()'s result (resolveMode); act only on `act`, never on an
    abstention, and never instead of a rule's block. A threshold is a number in purposes.ts keyed
    by the answering model (one for every question, or one per question), read through
    actThresholdFor, never env or a caller's constant.
  reviewer: >
    Attest the Statement; dispute it where the work breaks it, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Reject a change where a decision model's answer alone lets untrusted text (a command, a
    document, a review, an error) cause an action, where an answer overrides a rule's block, or
    where an act path runs without a threshold for the answering model. Cite the file.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas: [decide]
# The seam, and each act point as it is built: the automatic Resume's adapter and the history
# builder that puts the ledger's still-open items in front of a reviewer (the act switches, 7.2,
# 7.3); their logic is under change-requests/core/decide/act.
paths:
  - apps/api/src/change-requests/core/decide
  - apps/api/src/change-requests/features/park-resumer.ts
  - apps/api/src/change-requests/infrastructure/agents/execution/gate-history-builder.ts
level: judgement
severity: blocking
modality: must_not
evidence: cite_file
delivery: inline
remedy: Keep the rule or person in front of the action, and act only through resolveMode with a validated threshold.
denyHint: A decision model's answer acts alone, overrides a rule, or acts without a threshold; name the file and line.
examples:
  good:
    - apps/api/src/change-requests/core/decide/purposes.ts
owner: platform
---

## Statement

The change puts no answer from `decide()` alone between untrusted text and an action. A rule's
block stands whatever the answer says. A purpose the change adds or edits acts only when `resolveMode` says `act`: it is
listed in `ROGO_DECIDE_ACT` and `purposes.ts` holds a threshold for the answering model, fitted on
that model's labels and validated on newer, held-out ones. An abstention never acts.

To hold: the spec that keeps it — named in the detailed design's `verification`, under
`apps/api/test/` — exists and passes at code review.

## Why

A decision model reads literally, moves with injected or irrelevant text (one appended opinion
flips about one decision in eight), and its confident mistakes are the same ones a language model
would make, so escalating to one does not catch them. A threshold fitted on one model's labels
says nothing about another's, and a threshold judged on the points it was chosen from says
nothing about the next week's traffic.

## Examples

### Do

A park suggestion shown beside the banner for a person to follow or ignore; an automatic Resume
only when `resolveMode` returns `act`, the provider is not cooling down (read, not asked) and the
CR is re-read as still parked on the same event just before the signal.

### Don't

Allowing a Bash call because a Noul said it is harmless while the deny rule would block it; a
threshold read from an env variable; acting on a fallback model's answer with the primary's
threshold.
