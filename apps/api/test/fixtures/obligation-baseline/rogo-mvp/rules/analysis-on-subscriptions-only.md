---
id: rule.analysis-on-subscriptions-only
title: Run analysis runs on subscriptions only
description: The agent assigned to run_analysis or run_conversation, and every fallback link, is a subscription harness or the Null agent, never an API-key route.
kind: rule
status: active
concerns: [security, secrets, dependencies]
activities:
  designer: >
    Name the subscription chain a new analysis activity runs on; an API-key route is not an
    option for reading run records.
  coder: >
    Seed and assign run_analysis and run_conversation only to agents whose profile and every
    subscription fallback is a subscription harness, or to the Null agent in e2e.
  reviewer: >
    Reject a seed or assignment that puts an analysis activity on an API-key route, or a
    fallback link that is not a subscription harness; cite the file.
functionalAreas: [run-analysis]
paths:
  - apps/api/prisma
  - apps/api/src/agent-execution/core/assignments
  - apps/api/src/run-insights/core/run-analysis
severity: blocking
modality: must
evidence: cite_file
delivery: inline
remedy: Assign the activity to a subscription agent (Claude Code, Codex or Grok on the operator's plan).
denyHint: An analysis activity runs on an API-key route; name the seed or assignment.
examples:
  good:
    - apps/api/prisma/seed-agents.ts
owner: platform
---

## Statement

The agent assigned to `run_analysis` or `run_conversation`, and every subscription fallback it
names, is a subscription harness (Claude Code, Codex, Grok on the operator's plans) or the Null
agent; never an API-key route.

## Why

Run records hold full transcripts and code. The operator's subscriptions already saw that
content during the run; an API-key route would send it to a provider account that did not, under
terms the operator did not choose for it. The strongest models are on the subscriptions anyway.
