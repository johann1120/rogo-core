---
id: rule.audit-overlay-never-e2e
title: The e2e stack never composes the audit overlay
description: The e2e compose command names its files explicitly and docker-compose.audit.yml is not among them, so a test run has no fan-out, no admin and no growing queue.
kind: rule
status: deprecated
concerns: [observability, testing]
activities:
  coder: >
    Never add docker-compose.audit.yml to the e2e compose file list or to
    docker-compose.e2e.yml; the overlay is for dev (COMPOSE_FILE) and prod (deploy.sh)
    only.
  reviewer: >
    Reject a change that mounts audit.alloy, sets AUDIT_INGEST_URL or joins the audit
    network on the e2e stacks; `docker compose -p rogo-e2e-<n> config` showing neither is
    the check.
functionalAreas: [telemetry, middleware]
paths: []
severity: advisory
modality: must_not
evidence: cite_file
delivery: inline
---

> **Deprecated 2026-10-05:** the audit overlay is gone (_plans/cr-retro/run-audit-service.md, 6.3): no stack composes it, so there is nothing to keep off e2e.

## Statement

The e2e stack composes without `docker-compose.audit.yml`, so a test run has no fan-out,
no admin and no growing queue.

## Why

An Alloy branch with a retry-forever queue and nowhere to deliver grows a persistent queue
on every test run, and an e2e stack that could reach an admin would ship throwaway facts
into a real record. The overlay's header says so; this rule keeps it that way.
