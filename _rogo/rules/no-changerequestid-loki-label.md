---
id: rule.no-changerequestid-loki-label
title: A change request id is not a Loki label
description: correlationId is the one high-cardinality Loki label and kind is the rest of the label budget; changeRequestId stays a field in the line.
kind: rule
status: superseded
concerns: [observability, logging, performance]
activities:
  coder: >
    Do not lift changeRequestId, or any other per-request id, into a Loki label; query it
    as a line field (`pnpm logs audit <crId>` already does).
  reviewer: >
    Reject an Alloy stage.labels change that adds changeRequestId or another
    high-cardinality label; cite the file.
# Answered by how the code is written, which the high-level design does not say. It reaches
# the architect only through its concerns, so the architect is excluded by name; the
# detailed design still answers it.
excludeActivities: [solution_architect]
functionalAreas: [telemetry]
paths: [docker/alloy]
severity: advisory
modality: must_not
evidence: cite_file
delivery: inline
examples:
  good: [docker/alloy/base.alloy]
supersededBy: arch.observability-framework
---

> **Superseded 2026-11-14:** `arch.observability-framework` item 4 states it, at `[must]`.

## Statement

The change lifts `changeRequestId` into no Loki label; `correlationId` stays the one
high-cardinality label and `kind` the rest of the label budget.

## Why

Every distinct label value is a stream in Loki. `correlationId` already costs one stream
per request; a second per-request id doubles the stream count for nothing a line filter
cannot do. `base.alloy` documents the budget; this rule keeps it from drifting.
