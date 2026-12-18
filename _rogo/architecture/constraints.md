---
id: arch.constraints
title: Technology, platform and organisation constraints
description: The fixed choices a change works within — the runtime and stores, the workflow engine, the model providers, where the gate runs, and the copyright owner.
kind: architecture
status: active
concerns: [architecture, dependencies, conventions, compliance]
activities:
  solution_architect: >
    Choose within these constraints. A design that needs to leave one — a new store, a second
    workflow engine, another model provider — says so as a decision of its own, with the reason.
  detailed_design: >
    Keep the files and interfaces within these constraints; name a new dependency and why the
    existing stack does not cover it.
  coder: >
    Keep the code within these constraints: TypeScript on Node 24, Postgres through Prisma,
    workflows on Temporal, models on the operator's Claude and GPT subscriptions, a gate that
    runs on a Mac and on the Linux worker, and Shyfox AI LLC in every copyright notice.
  reviewer: >
    Attest each Constraint by its id; dispute one the work breaks, citing the place.
paths:
  - apps
  - packages
  - harness-runtimes
  - scripts
  - docker
  - eslint-rules
severity: blocking
evidence: cite_file
delivery: summary
base: constraints
owner: platform
---

## Summary

Rogo is TypeScript on Node 24 (`engines` in the root `package.json`, `node:24-slim` images),
with Postgres through Prisma as its record store, Redis for transport and Temporal for every
durable workflow. Its models are Claude and GPT on the operator's own subscriptions (Claude Code
and the ChatGPT plan). The gate (`pnpm check`) runs on fakes, on a Mac and on the Linux worker a
change request's developer runs in. All rights belong to Shyfox AI LLC. These are fixed choices:
a change works within them, and leaving one is a decision of its own.

## Constraints

1. [architect] [must] **The stack stays TypeScript, Postgres and Temporal.** New code is
   TypeScript on Node 24; durable facts go to Postgres through Prisma; durable multi-step work
   runs as a Temporal workflow.
   - A second database, queue or workflow engine is a design decision of its own.
2. [must] **Models run on the operator's subscriptions.** A model use is Claude (Claude Code) or
   GPT (the ChatGPT plan) on the operator's subscription; Splash and OpenRouter are never a
   default, a fallback or a model use.
   - The seeded chains are in `apps/api/src/agent-execution/core/assignments/subscription-chain-policy.ts`.
3. [code] [must] **The gate passes on the Linux worker.** A stage of `pnpm check` needs nothing
   a node-slim Linux worker lacks — no python3, no macOS tool, GNU coreutils.
   - A suite that needs more goes to the post-deploy box set (`scripts/test-deploy.sh
     --post-deploy`), never left in `pnpm check`.
   - The site's rendered files (Word, PDF, web page, Excel) come from pure JavaScript libraries —
     marked, sanitize-html, docx, pdfmake (its own Roboto fonts) and exceljs — behind the
     `DocumentRenderer` port: no child process, no browser, no system font, so they run on the
     Linux worker as on a Mac.
4. [code] [must] **Copyright notices name Shyfox AI LLC.** Every copyright notice — site
   footers, license headers, docs — reads "Shyfox AI LLC", never another entity.
