---
id: ref.observability-framework
title: Observability framework, at a glance
description: The components, ports and commands of the observability stack and the run audit, and where the full description lives.
kind: reference
status: deprecated
concerns: [observability, audit, documentation]
activities:
  analyst: >
    Read this before classifying a request that mentions logs, traces, metrics, Grafana,
    Alloy, Loki, Tempo, Prometheus, the run record or the run audit.
  designer: >
    Read this for the components and their roads before proposing a new signal, panel or
    alert; the full description is _docs/observability-framework.md.
  coder: >
    Read this for the ports and commands when you need to look at logs, traces or the
    record while working.
  reviewer: >
    Read this to know which component a change touches and which document binds it.
functionalAreas: []
paths: []
severity: info
delivery: reference
explainedIn: _docs/observability-framework.md
---

> **Deprecated 2026-11-14:** the explanation is `_docs/observability-framework.md` and the rules
> are `arch.observability-framework`; this page is kept, not updated further.

## What runs

| Component | Job | Dev port | Prod port |
|---|---|---|---|
| Alloy | collector: its own stack's containers' stdout to Loki | none | none |
| Loki | log store; 72 h on local (develop uses local's), 30 days on prod | 13501 | 3501 |
| Tempo | trace store, kept as long as Loki's logs; metrics generator | 13502, 14317, 14318 | 3502, 4317, 4318 |
| Prometheus | metrics written by Tempo, and the worker's and api's own; 15 days or 500 MB | 19595 | 9595 |
| Grafana | Explore, dashboards, alerts; the Audit folder (*Run audit*, *Runs*, *Coverage*) | 13505 | 3505 |
| Run record and run audit | in the api: schema `run_insights` in the stack's Postgres; Grafana reads the run audit's views in `run_insights` as `grafana_rogo_ro` | (Postgres) 15436 | 5436 |

The e2e stack runs no Alloy, Loki, Tempo, Prometheus or Grafana (their `e2e-off` profile is
never enabled, `docker-compose.e2e.yml`).

## The run record and its audit

| Layer | What |
|---|---|
| Record | the Run Recorder seals one immutable record per ended CR run |
| Questions | the Run Analysis Service, the only reader of records |
| Audit | the Run Audit Service runs the current check set (`CURRENT_AUDIT_SET`, `audit@14`) on every sealed record and keeps the results |
| Serving | Grafana's Audit folder, four alerts, the CR page's audit panel |

## Commands

```bash
pnpm logs errors --since=1h
pnpm logs corr <correlationId>
pnpm logs audit <changeRequestId>    # the CR's audit facts in Loki
pnpm run-audit:rebuild               # audit every final record again (develop; ROGO_CR_ENV=local for local)
```

## Where to read more

- `_docs/observability-framework.md` — the full description and the diagram.
- `_docs/environments.md` — every stack, port and clone.
- `_docs/mvp_troubleshooting_observability.md` — diagnosis, repro and prevention tooling.
