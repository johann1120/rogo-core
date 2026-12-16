---
id: rule.pipeline-isolated-from-admin
title: The pipeline never touches the admin database
description: The api and worker hold no connection to the admin database and import nothing from rogo-admin; audit facts leave the pipeline only as log lines.
kind: rule
status: deprecated
concerns: [audit, boundaries, security]
activities:
  designer: >
    Any feature that wants the ledger or the findings reads them through Grafana or a
    future read-only API on the admin, never through a connection from the api or worker.
    Say so in the design.
  coder: >
    Add no admin database URL, client or import to apps/api; emit a fact and let Alloy
    carry it.
  reviewer: >
    Attest the Statement; dispute it where the work breaks it, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Reject a change that gives the api or worker a path to the admin database or to rogo-admin's
    code; cite the file. `grep -r` for the admin URL in apps/api returning nothing is the check.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas: []
paths: [apps/api]
severity: advisory
modality: must_not
evidence: cite_file
delivery: inline
---

> **Deprecated 2026-10-05:** rogo-admin is retired (_plans/cr-retro/run-audit-service.md, 6.3): the run record, kept by the pipeline and read through the Run Analysis Service, is the single source of truth; nothing replaces this rule.

## Statement

The change gives the api and worker no connection to the admin database and imports nothing
from `rogo-admin` into them; audit facts it adds leave the pipeline only as log lines on stdout.

## Why

The record is evidence only if the system it describes cannot alter it. Separation of
duties here is a property of the wiring, not of good intentions: the pipeline emits, Alloy
carries, the admin lands, and no role the pipeline runs as can reach the landing tables.
A single connection string in the api would undo it.
