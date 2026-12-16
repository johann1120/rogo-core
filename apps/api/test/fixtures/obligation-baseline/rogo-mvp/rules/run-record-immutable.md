---
id: rule.run-record-immutable
title: A run record is never changed, only purged
description: Nothing updates or deletes a run record's parts, records, record parts, purges or final captures in run_insights except run_insights.purge(); the writer port has no update or delete.
kind: rule
status: active
concerns: [persistence, data-model, audit]
activities:
  designer: >
    A design that needs a record changed writes a new record (a snapshot, or a part under a
    new digest) instead. Removing content is a purge, named with who and why.
  coder: >
    Write run records only through RunRecordWriter, whose methods insert with ON CONFLICT DO
    NOTHING. Never issue an UPDATE or DELETE against run_insights.parts, records, record_parts,
    purges, a final attempt_captures row or any capture's deletion; remove content only through
    run_insights.purge(digest, by, reason). The other tables of run_insights (audits, analyses,
    retrospectives, settings) are not covered by this rule.
  reviewer: >
    Reject any UPDATE, DELETE, upsert-with-update or Prisma update/delete on RunRecordPart,
    RunRecord, RunRecordPartRef, RunRecordPurge, or a final or deleted RunRecordAttemptCapture, outside
    purge(), and any update or delete method on the writer port; cite the file.
functionalAreas: [run-record]
paths:
  - apps/api/src/run-insights/core/run-record
  - apps/api/src/run-insights/infrastructure/data/prisma/run-record
  - apps/api/prisma/migrations
severity: blocking
modality: must_not
evidence: cite_file
delivery: inline
remedy: Insert a new part or record instead; remove content only with run_insights.purge().
denyHint: A run record's part, record, record part, purge or final capture is updated or deleted outside purge(); name the file.
examples:
  good:
    - apps/api/src/agent-execution/infrastructure/data/prisma/traceRetention.ts
owner: platform
---

## Statement

No code updates or deletes a row of the run record's immutable tables, except the purge
function. The writer has no update or delete method.

- The immutable tables are `run_insights.parts`, `records`, `record_parts` and `purges`, and
  `attempt_captures`.
- No `attempt_captures` row is deleted; only an `incomplete` one is replaced by a later try.
- The purge function is `run_insights.purge(digest, by, reason)`.
- The writer is `RunRecordWriter`.
- The rest of `run_insights` changes as its services need, and this rule does not cover it: the
  run analysis, audit and retrospective tables, the settings and leases.

The run record is not on mutable BlobStore: `run_insights.parts` and `record_parts` retain
their own immutable storage and purge path. Reusing canonical JSON and SHA-256 helpers does
not permit moving these rows into `shared.blobs` or applying mutable blob retention to them.

## Why

A run record is the single source of truth for a run's history, read by audits and
retrospectives long after the run. If a record can be changed, no finding that cites it can be
trusted. A trigger refuses every UPDATE and DELETE so the database holds the line even against a
mistaken adapter; `purge()` is the one audited way to remove content (a leaked secret), and it
keeps the digest and logs who purged what and why.
