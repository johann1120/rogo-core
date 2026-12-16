---
id: rule.rule-checks-are-pure
title: A rule check reads only what it is given
description: A RuleCheck's run() takes a RecordView and returns a CheckResult with no I/O, no clock, no randomness and no environment, so the same record always gives the same answer.
kind: rule
status: active
concerns: [testing, reliability, architecture]
activities:
  coder: >
    Write a rule check as a pure function of its RecordView: no import of a port, a store, the
    clock, Math.random, process.env or the file system. Anything it needs is added to the
    RecordView by the builder.
  reviewer: >
    Reject a rule check that imports a port, reads the clock or the environment, or does any
    I/O; name the spec that runs it twice over the same record.
# Answered by how the code is written, which the high-level design does not say. It reaches
# the architect only through its concerns, so the architect is excluded by name; the
# detailed design still answers it.
excludeActivities: [solution_architect]
functionalAreas: [run-audit, run-analysis]
paths:
  - apps/api/src/run-insights/core/run-analysis/checks
  - apps/api/src/run-insights/core/run-audit/checks
severity: blocking
modality: must
evidence: name_test
delivery: inline
remedy: Move the read into RecordViewBuilder and pass the value on the view.
denyHint: A rule check does I/O or reads the clock; name the file.
examples:
  good:
    - apps/api/src/dispatch/core/rules/overlaps.ts
owner: platform
---

## Statement

Every `RuleCheck` the change adds or edits has a `run()` that reads only the `RecordView` it is given: no I/O, no port, no clock, no
randomness, no environment.

## Why

A rule check's answer is a finding in an audit that people act on and compare across runs. If
the same record could give a different answer tomorrow, a finding could not be reproduced,
recognised again in another run, or trusted. Purity also makes every check a unit test away
from proof.
