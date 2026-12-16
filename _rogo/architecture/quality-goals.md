---
id: arch.quality-goals
title: Quality goals — the measurable side
description: The measures behind Rogo's quality goals; the ones a gate already holds are named, and the one no gate checks is an item.
kind: architecture
status: active
concerns: [architecture, reliability, observability, testing]
activities:
  detailed_design: >
    Say in the design's Observability section what a failure of the new code logs and with what
    evidence (item 1).
  coder: >
    Keep every goal's gate green; log a failure as item 1 says.
  reviewer: >
    Attest item 1 by its id; dispute it when a failure the change adds is logged without its
    cause or evidence, citing the file.
excludeActivities: [solution_architect]
paths:
  - apps/api/src
severity: advisory
evidence: cite_file
delivery: summary
base: quality-goals
explainedIn: _docs/architecture/quality-goals.md
owner: platform
---

## Summary

Rogo's quality goals, as scenarios with their trade-offs, are explained in
`_docs/architecture/quality-goals.md`. Their measures are below. Three are held by a gate and
owe no answer: a broken one fails before review. One is measured only by reading a run's log,
and is the single item.

## Constraints

1. [code] **A failure is explained by its own log line.** A failure the change adds logs one
   line carrying its cause chain (`err`) and the evidence it was decided on, bounded and
   scrubbed, through `getLogger()`.
   - The contract: `_docs/observability-framework.md`, "Logging a run and its failures".
   - Measured by `pnpm logs cr <id> --level=warn` naming the cause without a second source.

## Enforced by the gate

- **An in-flight change request survives a worker restart** — `pnpm test:replay` (a `pnpm check`
  stage) replays the corpus in `apps/api/test/fixtures/histories/` against the current workflow
  code; a breaking change bumps `WORKFLOW_VERSION`, and the deploy refuses it while CRs are in
  flight.
- **The gate runs on fakes** — `apps/api/test/_helpers/no-child-process.ts` fails any gate spec
  that starts a child process; where it may run is `arch.constraints` item 3.
- **A CR's facts have one writer** — the eslint rule `rogo/cr-facts-through-the-store` refuses a
  CR fact written outside the CR store; a silent catch is refused by `rogo/no-silent-catch`.
