---
id: rule.recording-off-the-step-path
title: Recording a run never runs on a step's path
description: The executor, the agents and workflow code never call the Run Recorder, a recorder failure never fails a step, and a step never takes a snapshot.
kind: rule
status: active
concerns: [reliability, performance, architecture]
activities:
  designer: >
    Trigger recording from events and the sweeper only. A design that needs a record of a
    running CR from a step reads the latest final record or existing snapshot.
  coder: >
    Never import run-insights/core/run-record from any domain's infrastructure/agents or infrastructure/temporal/workflows.
    The executor only marks an attempt capture-ready; the consumer and the sweeper capture it.
  reviewer: >
    Attest the Statement; dispute it where the work breaks it, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Reject a recorder call from the executor, an agent, a workflow or an activity, any await on
    recording in a step, and a snapshot taken for a step's tool; cite the file.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas: [run-record]
paths:
  - apps/api/src/agent-execution/infrastructure/agents
  - apps/api/src/shared/infrastructure/temporal
  - apps/api/src/run-insights/core/run-record
  - apps/api/src/run-insights/infrastructure/temporal
  - apps/api/src/models/infrastructure/agents
  - apps/api/src/platform/infrastructure/temporal
  - apps/api/src/change-requests
level: non-blocking
severity: blocking
modality: must_not
evidence: cite_file
delivery: inline
remedy: Move the call into the RunRecorderConsumer or the sweeper; read an existing record from the step.
denyHint: Recording runs on a step's path; name the call site.
examples:
  good:
    - apps/api/src/run-insights/infrastructure/events/run-record/RunRecorderConsumer.ts
owner: platform
---

## Statement

The change adds no call to the Run Recorder on a step's path. A recorder failure in code the
change touches never fails a step, and the change makes no step take a snapshot.

- A step's path is the code under a domain's `infrastructure/agents` or
  `infrastructure/temporal/workflows`, and any Temporal activity.

## Why

Recording observes the pipeline; it must never slow it or fail it. Copying transcripts and
bundling commits takes seconds and can fail on a full disk or a missing file. On the step's
path, that would turn an observability fault into a failed change request. The executor marks an
attempt capture-ready (one row update) and moves on; the event consumer and the sweeper do the
work.
