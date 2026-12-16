---
id: rule.alloy-keeps-query-labels
title: Alloy keeps the labels the tools query
description: The Alloy configuration keeps the Loki labels stack, service, container, project, level, correlationId and kind, which scripts/logs.sh and the e2e legibility spec query.
kind: rule
status: active
concerns: [observability, logging]
activities:
  coder: >
    When you touch docker/alloy, keep every label scripts/logs.sh selects on and the
    per-project filter; run `alloy validate` and the chaos legibility e2e spec before
    restarting the collector.
  reviewer: >
    Reject an Alloy change that drops or renames one of the queried labels, or that widens
    discovery beyond COMPOSE_PROJECT; name the e2e legibility test as the proof it still
    holds.
functionalAreas: [telemetry]
paths: [docker/alloy]
severity: blocking
modality: must
evidence: name_test
delivery: inline
remedy: Restore the label in stage.json / stage.labels and re-run the legibility spec.
denyHint: A queried label or the project filter is missing from the Alloy config.
examples:
  good:
    - docker/alloy/base.alloy
    - scripts/logs.sh
    - apps/web/test/e2e/platform/chaos/legibility.spec.ts
---

## Statement

The Alloy configuration keeps the labels `stack`, `service`, `container`, `project`,
`level`, `correlationId` and `kind`, and scrapes only the containers of its own
`COMPOSE_PROJECT`.

## Why

`pnpm logs` and every Grafana query select on those labels; drop one and the tools go quiet
without an error. The project filter is what keeps a dev Alloy from ingesting prod's
containers on the same box, the bug the old Promtail config once had. The e2e chaos
legibility spec asserts `logs corr <id>` finds an injected fault through the e2e Loki, so
it is the test that fails when this rule is broken.
