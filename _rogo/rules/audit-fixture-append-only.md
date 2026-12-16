---
id: rule.audit-fixture-append-only
title: Audit fixtures are added, never edited or deleted
description: A fixture line under packages/audit-events/test/fixtures is the contract for every audit line already in the logs; a schema change adds a line beside the old ones.
kind: rule
status: active
concerns: [audit, api-contract, testing]
activities:
  coder: >
    When you change an event schema, add a new fixture line (or a new version directory)
    and leave every existing line byte-for-byte as it was; then bump the package version.
  reviewer: >
    Reject a diff that modifies or removes an existing line under
    packages/audit-events/test/fixtures; cite the file. A schema change with no added
    fixture is a rejection too. The one exception: a fact type retired whole — removed
    from the union, emitted and read by nothing — takes its fixture file with it.
# Answered by how the code is written, which the high-level design does not say. It reaches
# the architect only through its concerns, so the architect is excluded by name; the
# detailed design still answers it.
excludeActivities: [solution_architect]
functionalAreas: [audit]
paths: [packages/audit-events]
severity: blocking
modality: must_not
evidence: cite_file
delivery: inline
remedy: Restore the original lines and add the new case as its own line.
denyHint: An existing fixture line was edited or deleted; name the file.
examples:
  good:
    - packages/audit-events/test/compat.spec.ts
    - packages/audit-events/test/fixtures/v1/gate.decided.jsonl
---

## Statement

The change only adds fixture lines under `packages/audit-events/test/fixtures`, editing or
deleting none, and a schema change in it adds its case as a new line beside the existing ones. A fact type
retired whole — removed from the union, emitted and read by nothing — takes its fixture file
with it, in the change that retires it (0.7.0 retired the retrospective's facts with rogo-admin,
`_plans/cr-retro/run-audit-service.md`, 6.3).

## Why

Every line there is a fact the pipeline has emitted or can emit, and such lines sit in Loki
for its retention (30 days on prod, 72 h elsewhere), read by `pnpm logs audit` and the run record's log excerpts. Editing a line
rewrites history: a fact that used to parse may stop parsing without anyone seeing it. `compat.spec.ts` checks every fixture of every version still
parses; it cannot check that a line was not quietly changed, so this rule does.
