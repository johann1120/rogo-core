---
id: rule.run-record-read-only-by-analysis
title: Only the Run Analysis Service reads run records
description: RunRecordReader and RunRecordCatalog are imported only by run-insights/core/run-analysis, their adapters and the composition root; everything else reads only CaptureLedger.
kind: rule
status: active
concerns: [architecture, boundaries, security]
activities:
  designer: >
    A design that needs something from a run record asks the Run Analysis Service — a rule
    check or a model analysis — and never reads the record itself.
  coder: >
    Import RunRecordReader and RunRecordCatalog only in run-insights/core/run-analysis. The recorder, the
    sweeper and the turn sweep read what is already captured through CaptureLedger alone.
  reviewer: >
    Reject an import of the record reader or catalog ports outside run-insights/core/run-analysis, their
    adapters and wiring.ts; cite the file. pnpm depcruise (run-record-read-only-by-analysis)
    must pass.
functionalAreas: [run-record, run-analysis]
paths:
  - apps/api/src
severity: blocking
modality: must_not
evidence: cite_file
delivery: inline
remedy: Ask the Run Analysis Service, or read CaptureLedger if only capture state is needed.
denyHint: A run record is read outside run-insights/core/run-analysis; name the file.
examples:
  good:
    - .dependency-cruiser.cjs
owner: platform
---

## Statement

`RunRecordReader` and `RunRecordCatalog` are imported only by `run-insights/core/run-analysis`, their own
adapters and the composition root; the recorder, the sweeper and the turn sweep read capture
state only through `CaptureLedger`.

## Why

A run record holds every transcript and every commit of a run, across customers. One reader
makes "who saw what" one question, puts the cross-customer rule in one place, and stores every
question with its answer. A second reader would be a second door no audit sees.
