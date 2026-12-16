---
id: rule.redo-through-a-request
title: A redo is a redo request and today's signal
description: A redo writes a redo_requests row, then sends today's redoFromStep signal; the workflow only calls prepareRedo, once; the rest lives in the request and the activity.
kind: rule
status: active
concerns: [architecture, process]
activities:
  designer: >
    Put what a redo needs to carry (instructions, the preview, whether to update from main) on
    the redo request, never in the workflow's signal or state.
  planner: >
    A phase that changes redo changes the request, prepareRedo or the context gatherer; a change
    to the workflow itself goes behind wf.patched with the replay gate green.
  coder: >
    Write the redo_requests row, then signal redoFromStep with the step index only. In the
    workflow, call prepareRedoFn after cancelOpenTicketsFn and before the index moves, under
    wf.patched('redo-prepares'), and nothing else.
  reviewer: >
    Reject a redo that adds arguments to the redoFromStep signal, that prepares the branch in
    the api or the executor instead of prepareRedo, or that edits the workflow without its
    patch marker. Cite the file.
functionalAreas: [workflow]
paths:
  - apps/api/src/change-requests/features/control.ts
  - apps/api/src/change-requests/infrastructure/temporal/workflows
  - apps/api/src/change-requests/core/pipeline/redo
  - apps/api/src/platform/infrastructure/temporal/workflows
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

A redo is a `redo_requests` row and today's `redoFromStep` signal. The workflow learns nothing
else: `applyRedo` and `applyPhaseRedo` call `prepareRedoFn` once, under
`wf.patched('redo-prepares')`, and the context gatherer hands the request's instructions to the
redone step's first cycle.

## Why

Preparing the branch in the executor would race the step still running when the signal lands
and the parallel validators of an L2 gate; putting new arguments on the signal would change
histories the replay gate protects. One request, one activity, on the workflow's own path.

## Examples

### Do

`POST /redo` writing the request, then `redoFromStep { stepIndex }`.

### Don't

A `redoFromStep { stepIndex, instructions }` signal.
