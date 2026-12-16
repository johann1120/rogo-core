---
id: rule.run-analysis-read-only
title: Run analysis reads and never writes
description: Analysis tools never write; run_record has no write tool; held analysis runs disallow every write tool; a checked link runs only in a throwaway copy; cross-run tools stay inside the asker's customer.
kind: rule
status: active
concerns: [security, privacy, boundaries]
activities:
  designer: >
    A design that has analysis act on what it finds hands the finding to a person or a bot;
    analysis itself only reads. Cross-customer reads are for service and operator askers only.
  coder: >
    Put READ_ONLY_DISALLOWED_TOOLS on every held analysis run and conversation, leave
    writesWorktree unset on every analysis contract, give a checked link only a throwaway
    look-only copy, and filter runs_find, runs_step_history and run_search by the asker's
    customer unless the asker is a service or the operator.
  reviewer: >
    Attest the Statement; dispute it where the work breaks it, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Reject a write tool in run_record, an analysis run without the read-only disallowed tools on
    a held harness, a checked link given the real checkout, or a cross-run tool that does not
    filter by the asker's customer; cite the file and name the test.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas: [run-analysis]
paths:
  - apps/api/src/run-insights/core/run-analysis
  - apps/api/src/run-insights/infrastructure/temporal/run-analysis
  - apps/api/src/run-insights/features/run-analysis
level: judgement
severity: blocking
modality: must_not
evidence: cite_file
delivery: inline
remedy: Remove the write path, add READ_ONLY_DISALLOWED_TOOLS, run the checked link in a look-only copy, or scope the tool to the asker's customer.
denyHint: Analysis can write, or a cross-run tool leaves the asker's customer; name the file.
examples:
  good:
    - apps/api/src/change-requests/core/structured-contract/read-only-tools.ts
owner: platform
---

## Statement

Run analysis the change adds or edits never writes:

- `run_record` has no write tool.
- Every `held` analysis run and conversation runs with `READ_ONLY_DISALLOWED_TOOLS`.
- Every analysis contract leaves `writesWorktree` unset.
- A `checked` link runs only in a throwaway look-only copy.
- `runs_find`, `runs_step_history` and `run_search` return only the asker's customer's runs,
  unless the asker is a service or the operator.

To hold: the spec that keeps it — named in the detailed design's `verification`, under
`apps/api/test/` — exists and passes at code review.

## Why

Analysis reads everything — every transcript and every commit of every customer's runs. It is
trusted with that because it can change nothing and because what it quotes stays with the
customer who asked. A Codex link cannot be held read-only under Docker, so it runs at full access
in a copy that is thrown away (operator decision, 2026-10-04); a write there is logged and lost.
