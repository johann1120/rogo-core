---
id: rule.redo-through-a-request
title: A redo is a redo request and the one redo
description: Every redo goes through CrRecovery.redoFrom, which records the redo in the CR store (`doc.redos`), calls prepareRedo once and starts the next generation; nothing is signalled.
kind: rule
status: active
concerns: [architecture, process]
activities:
  designer: >
    Put what a redo needs to carry (instructions, the preview, whether to update from main) on
    the redo request, never in the workflow's input, signal or state.
  planner: >
    A phase that changes redo changes the request, redoFrom, prepareRedo or the context
    gatherer; a change to the workflow itself goes behind wf.patched with the replay gate green.
  coder: >
    Every entry point (the CR page's Redo and Restart, the tools, the Dispatcher) calls
    CrRecovery.redoFrom with the step's state key and the run it saw; redoFrom records the
    redo in the CR store (doc.redos) and calls prepareRedo once, after the old run is terminated and its
    attempt ended. Never send the redoFromStep signal; it stays defined only so old histories
    replay.
  reviewer: >
    Attest the Statement; dispute it where the work breaks it, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Reject a redo that bypasses redoFrom, that sends the redoFromStep signal, that prepares the
    branch anywhere but prepareRedo, or that edits the workflow without its patch marker. Cite
    the file.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas: [workflow]
paths:
  - apps/api/src/change-requests/features/control.ts
  - apps/api/src/change-requests/infrastructure/temporal/workflows
  - apps/api/src/change-requests/core/pipeline/redo
  - apps/api/src/change-requests/core/agent-interface/recovery.ts
  - apps/api/src/platform/infrastructure/temporal/workflows
level: judgement
severity: blocking
modality: must
evidence: cite_file
delivery: inline
remedy: Carry it on the redo request and read it in prepareRedo or the context gatherer.
denyHint: A redo carries state around its request; name the call.
examples:
  good:
    - apps/api/src/change-requests/core/pipeline/redo/prepare-redo.ts
owner: platform
---

## Statement

A redo the change adds or edits is a redo entry in the CR store (`doc.redos`) made by the one redo,
`CrRecovery.redoFrom` (`core/agent-interface/recovery.ts`). It refuses what cannot run (`redoRefusalOf`), terminates the
open run, waits for its running attempt, files the request, calls `prepareRedo` once, clears the
state from the step on and starts the next generation's run there, every step before it kept. The
context gatherer hands the request's instructions to the redone step's first cycle. The change
signals nothing to a running workflow; the `redoFromStep` signal and `wf.patched('redo-prepares')` stay
only so histories recorded before replay.

To hold: the spec that keeps it — named in the detailed design's `verification`, under
`apps/api/test/` — exists and passes at code review.

## Why

Preparing the branch while a step still runs would race it and the parallel validators of an L2
gate, so the run is terminated and its attempt waited for first; a redo signalled into a running
workflow could not reach one that cannot replay or has ended. One request, one operation, on one
path for every caller.

## Examples

### Do

`POST /redo` (or `restart_cr`, a gate `reject`) → `redoFrom({ stepKey, expectedRunId, … })`.

### Don't

Sending `redoFromStep` to the workflow, or resetting the branch outside `prepareRedo`.
