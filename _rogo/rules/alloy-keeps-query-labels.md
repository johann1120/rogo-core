---
id: rule.alloy-keeps-query-labels
title: Alloy keeps the labels the tools query
description: The Alloy configuration keeps the Loki labels stack, service, container, project, level, correlationId and kind, which scripts/logs.sh and Grafana query.
kind: rule
status: superseded
concerns: [observability, logging]
activities:
  coder: >
    When you touch docker/alloy, keep every label scripts/logs.sh selects on and the
    per-project filter; run `alloy validate` before restarting the collector, and after it
    check on local that `pnpm logs corr <id>` still finds the request's lines.
  reviewer: >
    Reject an Alloy change that drops or renames one of the queried labels, or that widens
    discovery beyond COMPOSE_PROJECT; name `alloy validate` and the `pnpm logs corr` check on
    local as the proof it still holds.
# Answered by how the code is written, which the high-level design does not say. It reaches
# the architect only through its concerns, so the architect is excluded by name; the
# detailed design still answers it.
excludeActivities: [solution_architect]
functionalAreas: [telemetry]
paths: [docker/alloy]
severity: blocking
modality: must
evidence: name_test
delivery: inline
remedy: Restore the label in stage.json / stage.labels, run `alloy validate` and re-check `pnpm logs corr <id>` on local.
denyHint: A queried label or the project filter is missing from the Alloy config.
examples:
  good:
    - docker/alloy/base.alloy
    - scripts/logs.sh
    - apps/api/test/integration/chaos-legibility.int.spec.ts
supersededBy: arch.observability-framework
---

> **Superseded 2026-11-14:** `arch.observability-framework` items 4 (the labels) and 9 (the project filter) state it, at `[must]`.

## Statement

The Alloy configuration keeps the labels `stack`, `service`, `container`, `project`,
`level`, `correlationId` and `kind`, and scrapes only the containers of its own
`COMPOSE_PROJECT`.

## Why

`pnpm logs` and every Grafana query select on those labels; drop one and the tools go quiet
without an error. The project filter is what keeps a dev Alloy from ingesting prod's
containers on the same box, the bug the old Promtail config once had. The e2e stack runs no
Alloy or Loki (`docker-compose.e2e.yml`), so no automated test reads the labels: the
injected fault's envelope and correlation id are held by
`apps/api/test/integration/chaos-legibility.int.spec.ts`, and that `pnpm logs corr <id>` finds
it through Loki is checked by hand on local after an Alloy change.
