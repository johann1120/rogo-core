---
id: rule.grafana-reads-run-audit-only
title: Grafana reads Rogo's database only through the run audit's views
description: No Grafana datasource, dashboard or alert reads a Rogo table outside the run audit's views in run_insights; its role holds SELECT on those views by name and nothing else.
kind: rule
status: active
concerns: [audit, boundaries, security, observability]
activities:
  designer: >
    A panel or alert that needs a fact from Rogo's database gets it from a run-audit view
    (run_insights.v_*); when no view holds it, the design adds the view (and its grant) in a
    migration, never a query on a table.
  coder: >
    Point every Grafana query on Rogo's Postgres at a run-audit view in run_insights, through the
    datasource that logs in as grafana_rogo_ro. A new view is granted SELECT to grafana_rogo_ro by name in
    the migration that creates it; never grant on a table, the schema's defaults or public.
  reviewer: >
    Reject a datasource, dashboard or alert that reads a Rogo table outside the run audit's views,
    a role other than grafana_rogo_ro, or a grant to it on a table or by default privileges;
    cite the file.
functionalAreas: [telemetry]
paths:
  - docker/grafana/provisioning
  - apps/api/prisma/migrations
severity: blocking
modality: must_not
evidence: cite_file
delivery: inline
remedy: Add a run-audit view in run_insights for the fact, grant SELECT on it to grafana_rogo_ro in its migration, and query the view.
denyHint: A Grafana query or grant reaches a Rogo table outside the run audit's views; name the file.
owner: platform
---

## Statement

No Grafana datasource, dashboard or alert reads a Rogo table outside the run audit's views.
Prometheus metrics are outside this rule.

- The views live in `run_insights`, the run-insights domain's schema, beside the tables they read
  (`rule.tables-live-in-their-domain-schema`).
- The datasource logs in as `grafana_rogo_ro`.
- That role holds `USAGE` on `run_insights` and `SELECT` on each of the run audit's views by
  name, and nothing else: no table of the schema, no other schema, no default privileges.
- USAGE on the schema lets the role name its tables, never read them. Reading takes a SELECT
  grant, and only the views have one.
- The views Grafana reads are the scanner's list: `DECLARED_VIEWS` with `grafana: true` in
  `apps/api/scripts/schema-refs.ts`.
- `run-insights/run-audit-store.contract.e2e.spec.ts` checks that the role's grants are exactly
  those.

## Why

The views are what the audit publishes; everything behind them is free to change. A panel that
reads a table couples the dashboards to storage, and a role that can read tables can read run
records, transcripts and other customers' work. The role's grants make the boundary a property
of the database, not of good intentions: a query outside the views fails.
