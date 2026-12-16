# Rogo MVP v1 — High-Level Requirements

**Version**: 0.5
**Date**: March 13, 2026

Goal: Get a change request flowing through the workflow end-to-end. See it work. Then iterate.

---

## What is Rogo?

A server-based orchestration system that drives software change requests through a deterministic, multi-phase workflow using AI agents. Every phase has quality gates. Every action is logged, traceable, and observable.

---

## 0. Design Principles

**SOLID is non-negotiable.** All code in this system must follow SOLID principles:

1. **Single Responsibility** — every class/module does one thing
2. **Open/Closed** — extend behavior without modifying existing code
3. **Liskov Substitution** — subtypes must be substitutable for their base types
4. **Interface Segregation** — small, focused interfaces over large ones
5. **Dependency Inversion** — depend on abstractions, not concretions

This applies to every layer: API handlers, services, agents, workflows, storage. No exceptions.

---

## 1. Org Structure

Multi-tenant hierarchy: **Client → Customer → Product → Project → Repository**.

- CRUD API for all entities
- UI for all entities
- Seed script with:
  - At least one test client/customer/product/project/repo
  - All activity types in the `activities` table
  - Default global agent assignments (Claude Code for agent activities, null for inactive levels)
- TypeScript/JavaScript/Node.js/React projects only for MVP v1

---

## 2. Agents

An agent performs workflow activities. Types:
- **Claude Code** — AI agent using Claude API
- **Human** — waits for user input via notification
- **Null** — auto-approves instantly (skip a level)

Agents are not just LLM wrappers — they have logic, tool access, file resolution, and context gathering. An agent knows how to find what it needs, assess the situation, and produce structured output.

All agents extend a base `Agent` abstraction (SOLID — Liskov Substitution, Dependency Inversion). The base agent handles:
- Logging (structured, with correlation ID)
- Session tracking (tokens, cost, duration)
- Error capture and retry logic
- Output status determination

**The agent determines success or failure** — not the orchestrator. Each activity record has a clear status enum: `success`, `failed`, `blocked`. No interpretation needed. The orchestrator reads the status and routes accordingly:
- `success` → proceed to next activity
- `failed` → retry (up to 3 automatic retries on transient failures), then `blocked`
- `blocked` → stop workflow, notify user, wait for intervention

Agent assignment: **Global → Client → Customer → Repository → CR** (most specific wins). Stored in `activity_agents` table.

**Agent configuration**: API keys and secrets in `.env` (never in DB). Model parameters (model name, temperature, max tokens) stored on the agent record in the DB — configurable per agent instance.

---

## 3. Activities & Workflow

An activity is a unit of work, defined as a row in the `activities` table — open set, not a closed code enum. Modes: `agent` (performed by an assigned agent) or `system` (verification). Each activity row carries a `role` (designer / reviewer / planner / coder / verifier / …), an `output_shape`, a `context_requirements` JSONB, and a `prompt_template_path`. Adding a new agent role (e.g. `security_reviewer`, `qa_tester`) is a seed row and a markdown prompt file — no workflow or agent-system code changes.

The workflow is itself data: a `WorkflowDefinition` row with ordered `WorkflowStep` rows. The Temporal `crWorkflow` and `phaseWorkflow` are interpreters that walk the steps; they don't hard-code the pipeline. The MVP ships one seeded default Workflow Definition per kind, scoped `global`, that matches the pipeline below.

### Workflow (Temporal)

```
CR Workflow (Temporal parent)
 ├── 1. Requirements (human)
 │    └── User authors requirements (what, why, acceptance criteria)
 │        Written to _docs/change-requests/CR-<n>-<slug>/requirements.md
 │        Workflow waits for user to submit before proceeding
 ├── 2. Design
 │    ├── solution_architect (reads requirements.md)
 │    └── design_review_l1 (L2–L5 null)
 ├── 3. Planning
 │    ├── release_planner
 │    └── plan_review_l1 (L2–L5 null)
 ├── 4. Implementation — Phase Workflow (Temporal child, per phase, sequential)
 │    ├── phase_planner
 │    ├── developer
 │    ├── code_review_l1 (L2–L5 null)
 │    ├── local_verification (system)
 │    ├── phase_committer (system)
 │    └── phase_closer (system)
 └── 5. Final Review
      ├── cr_reviewer
      └── cr_closer (system)
```

**Requirements phase**: Human-authored. The user defines what needs to change, why, and what success looks like. This is the input to the entire pipeline — every downstream agent reads from `requirements.md`. The workflow does not proceed until the user explicitly submits their requirements.

MVP v1 uses **1 active review level** (L1). L2–L5 exist in the model but are null. Progressive consensus and multi-level reviews are a later enhancement.

**Not in MVP v1**: Request intake (all 3 types — codebase analysis, conflict detection, interactive AI dialogue), development resolvers, remote CI, static analysis, RAG.

---

## 4. Change Request

A CR is a unit of work tied to a repository. For MVP v1:

- User creates CR with: **title**, **description**, **repository** selection, **target branch** (default: `develop`)
- User writes **requirements**: what needs to change, why, and acceptance criteria. Editable while in `draft`.
- User submits requirements → system creates worktree + feature branch from `develop`
- Requirements written to `_docs/change-requests/CR-<n>-<slug>/requirements.md` in the worktree
- Workflow runs: requirements → design → review → plan → review → phases → final review
- Feature branch merged to `develop`, PR created on completion
- Worktree cleaned up

**Concurrency**: One active CR per repository at a time for MVP v1. Simple, avoids merge conflicts entirely.

States: `draft`, `requirements`, `design`, `design_review`, `planning`, `plan_review`, `implementation`, `final_review`, `completed`, `blocked`, `paused`, `failed`, `cancelled`.

- **`blocked`** — system-initiated. Something failed that the system can't recover from (max retries exceeded, dependency issue)
- **`paused`** — user-initiated. User explicitly paused the workflow via API/UI
- Both can be resumed. The difference is who caused it and why.

---

## 5. Git Operations

**Git Flow branching strategy:**
- `main` — production-ready
- `develop` — integration branch
- CR creates feature branch from `develop` (`feature/cr-{n}-{slug}`, e.g. `feature/cr-42-add-login-throttling`)
- Phase commits go to the feature branch
- Final review passes → merge feature branch into `develop`
- Release management (`develop` → `main`) is manual / out of scope for MVP v1

**Operations:**
- Bare clone + worktree architecture
- Each CR gets isolated worktree with feature branch
- CR docs at `_docs/change-requests/CR-<number>-<slug>/`
- Commit per phase, push to remote, create PR at end
- GitHub App authentication

---

## 6. Storage

Three storage categories for MVP v1 (see [mvp_storage.md](mvp_storage.md) for details):

- **Git**: Design docs, plans, requirements — everything agents read to do work. Lives in repo worktree.
- **Database**: Activity records, sessions, events, notifications, audit. PostgreSQL via Prisma.
- **Redis Streams**: Real-time events — activity status changes, agent log streaming, workflow transitions. Archived to PostgreSQL `event_log`.

No storage abstraction layer for MVP v1 — direct access to each. The three categories are cleanly separated so abstraction can be added later.

---

## 7. Logging & Observability

**This must be solid from day one.**

- **Structured logging** — JSON format, every log entry has: timestamp, level, service, correlation_id, request_id, change_request_id (when applicable)
- **Async logging** — logging must not impact performance. Async transport with buffering.
- **Central log sink** — all services write to a central log API/aggregator. Logs queryable by correlation_id across the full request chain.
- **Correlation IDs** — generated at request entry, propagated through every service call, Temporal activity, agent invocation, and database operation. A single CR operation is traceable end-to-end.
- **Event system** — all state changes published to Redis Streams (not pub/sub — persistence, replay, consumer groups, ordering), archived to PostgreSQL event_log
- **Real-time UI** — Socket.io backed by Redis Streams. User joins a CR room, gets live activity updates and agent log streaming. Automatic reconnection and fallback.
- **Agent sessions** — track tokens, cost, duration per invocation

---

## 8. Notifications

MVP v1: basic notifications only.

- Blocker notifications (max retries reached, workflow paused)
- Human agent approval requests
- Workflow completion

Delivered via event system. Stored in DB. Full notification channels (email, push) can come later — for MVP v1, in-app notifications are sufficient.

---

## 9. System Resilience

MVP v1 relies on **Temporal's built-in durability** for workflow resilience:
- Workflow state survives server restarts — Temporal persists all workflow and activity state
- If the Rogo server crashes mid-activity, Temporal will retry the activity on restart
- Agent retries (3 automatic) are handled by the base Agent abstraction, not Temporal retries

**Infrastructure failures** (DB down, Redis down):
- Health endpoint (`/health`) reports dependency status
- Temporal workflows pause naturally when activities can't reach dependencies — they resume when services recover
- No custom circuit breakers or failover for MVP v1 — keep it simple, rely on Temporal's durability

---

## 10. Verification

- **Local verification** — lint, typecheck, tests run directly in the CR worktree
- TypeScript/Node.js projects only for MVP v1
- Must pass before Phase Committer commits
- Verification is a system activity — no agent, just runs the configured commands and reports pass/fail

No Docker container isolation and no remote CI for MVP v1. Containerized verification is a future enhancement.

---

## 11. API

REST API (`/api/v1/`) for:
- CRUD: clients, customers, products, projects, repositories, agents
- Change requests: create, start, pause, resume, cancel, approve, reject
- Activity agents: assign agents to activities at scope levels
- Activity records: view workflow history
- Phases: view implementation phases
- Notifications: list, mark read
- Health: `GET /health` — readiness check for all dependencies (DB, Redis, Temporal)
- Real-time: Socket.io on same server (CR room subscriptions, agent log streaming)

---

## 12. UI

React/Next.js. Desktop only. **Tailwind CSS + shadcn/ui + Framer Motion.**

- Entity management (client → customer → product → project → repo hierarchy)
- Agent management
- CR list — all change requests, status, basic filtering
- CR creation form — title, description, repo selection, target branch
- **CR detail — workflow visualization (demo centerpiece)**:
  - Visual workflow diagram showing full CR flow (design → review → plan → review → phases → final review → close)
  - Each activity node shows status (pending, active, success, failed, blocked) with clear visual indicators
  - Active activity highlighted/animated — see exactly where the CR is right now
  - Click any activity node → activity detail panel (agent assigned, start/end time, logs, output artifacts)
  - Phase workflow expands inline to show child activities
  - Real-time updates via Socket.io — no refresh needed
- **Agent assignment view — same workflow layout**:
  - Same workflow diagram, but each node shows the assigned agent instead of status
  - Click a node → configure which agent handles that activity
  - Override level visible (e.g., "global default" badge, or "repo override")
  - Visually see and configure who does what at each step
- Both views share the same workflow layout component (SOLID — reusable)
- Basic notification display

Auth0 for authentication.

---

## 13. Tech Stack

| Layer | Technology |
|-------|-----------|
| Backend | Node.js 18+ / TypeScript (strict) |
| Frontend | React / Next.js |
| UI Framework | Tailwind CSS + shadcn/ui (Radix primitives) |
| Animation | Framer Motion |
| Real-time | Socket.io |
| Orchestration | Temporal |
| Database | PostgreSQL 15+ |
| ORM | Prisma |
| Cache/Events | Redis 7+ (Streams) |
| AI | Claude API (Anthropic) |
| Git | GitHub App + Octokit |
| Logging | Structured JSON, async transport, central sink |
| Auth | Auth0 (JWT) |
| Deployment | Docker Compose (local dev), single machine |

### Code Quality — from day one

| Tool | Purpose |
|------|---------|
| ESLint | Strict config, no warnings allowed |
| TypeScript | Strict mode, no `any` |
| Prettier | Consistent formatting |
| Husky + lint-staged | Pre-commit hooks enforce all checks |
| SonarQube / ESLint security plugins | Static code analysis (OWASP rules, code smells) |

Every commit must pass: **lint → typecheck → static analysis → tests**. No shortcuts.

### Testing Strategy

- **Integration tests** — primary strategy. Hit real DB, real services. No mocking where avoidable.
- **Unit tests** — only where logic is genuinely isolated (pure functions, algorithms)
- **Smoke tests** — end-to-end CR workflow creation and basic flow
- **Jest** as the test runner

### Development Environment

- **Docker Compose** — PostgreSQL, Redis, Temporal, the app. Single `docker-compose up` to run the full stack.
- `.env` files for configuration (`.env.example` committed)

**Supported project types for MVP v1**: TypeScript / JavaScript / Node.js / React only.

---

## 14. Out of Scope for MVP v1

- Request intake (all 3 types)
- Development resolvers (L1–L5)
- Multi-level reviews (L2–L5 active) / progressive consensus
- Review issue tracking / consensus scoring
- Static analysis / RAG
- Remote CI (GitHub Actions)
- Storage abstraction layer
- Agent assignment templates
- Local LLM agent handler
- GitLab support
- Email/push notifications (in-app only)
- Mobile UI
- Containerized verification (Docker isolation for running tests)
- Concurrent CRs per repository
- Release management (develop → main automation)

---

## 15. Future-Proofing — Why This Won't Need Redesign

The MVP v1 architecture is deliberately built to accommodate the full vision without structural changes. Everything deferred is an *addition*, not a *rearchitecture*.

### Already in the model, just inactive for MVP v1

| Feature | How it's already supported |
|---------|---------------------------|
| L2–L5 reviews | Activity types exist in `activities` table; add to `validatorActivityTypes` of a gate_cycle step in a Workflow Definition |
| Progressive consensus | `output_data` JSONB on activity records can store consensus scores; gate cycle has `approvalPolicy: 'all' \| 'majority'` already |
| Request intake (all 3) | Activity types defined; add as steps in a Workflow Definition row |
| Development resolvers | Same pattern — activity types exist, add to phase Workflow Definition |
| 5-level agent scoping | `activity_agents` table already supports all 5 scope levels (global → client → customer → repo → CR) |
| 5-level workflow-definition scoping | `workflow_definitions` table uses the same scope hierarchy — per-repo or per-customer pipelines drop in without code |
| File Artifact registry | Already designed with `storage_type`, `scope_level`, `artifact_type` — ready for abstraction layer |
| Per-repo prompt overrides | `IPromptFileReader` walks the scope hierarchy for `_docs/prompts/<activity>.md` |

### Additions that extend, don't restructure

| Future feature | What it requires |
|----------------|-----------------|
| Remote CI | Wire `remote_ci` system activity to GitHub Actions — same activity/record pattern |
| Storage abstraction | Wrap existing git + DB access behind an interface — callers don't change |
| Agent assignment templates | Sugar on top of `activity_agents` — bulk insert, no schema change |
| Workflow templates | Sugar on top of `workflow_definitions` — clone + tweak, no schema change |
| Local LLM agent handler | New agent type (`local_llm`), same agent interface and session tracking |
| GitLab support | Second git provider handler behind same git operations interface |
| Email/push notifications | New transport layer — `notifications` entity already exists |
| RAG | New agent capability, not a workflow change |
| Static analysis | New system activity type, plugs into Workflow Definition as a step |
| New agent roles (security_reviewer, qa_tester, doc_writer, threat_modeler, …) | Seed Activity row + prompt markdown file + add step to a Workflow Definition. Zero code. |
| Per-customer pipeline shape | New Workflow Definition row scoped to that customer |
| Mobile UI | Frontend only — API stays the same |

### Key architectural decisions that enable this

1. **SOLID everywhere** — every extension point follows Open/Closed and Dependency Inversion. New agent types, activity types, storage backends, and notification transports are additions, not modifications.
2. **Base Agent abstraction** — all agents inherit from a single base. New agent types (local LLM, different AI providers) implement the same interface — Liskov Substitution.
3. **Activities as first-class entities** — `activity_type` is a string FK to a row, not a closed enum. New work types are rows + a prompt file, not code changes.
4. **Workflows as data** — `WorkflowDefinition` + `WorkflowStep` rows; the Temporal workflows are small interpreters. New pipelines and per-tenant variants are seeded rows.
5. **Generic gate cycle** — producer + N validators with `approvalPolicy`. Today's reviews are the 1-validator case; multi-validator gates (architecture + security + cost) drop in as config.
6. **Scoped agent assignment AND scoped workflow definitions** — same scope hierarchy (global → client → customer → repo → CR) overrides at any granularity, no schema changes.
7. **Prompts as files** — `_docs/prompts/<activity>.md`, walked with the same scope hierarchy. Per-repo prompt overrides are a file, not a deploy.
8. **Temporal parent/child workflows** — adding steps is editing a Workflow Definition row, not restructuring.
9. **Hybrid git/DB storage** — separation of concerns is clean, abstraction layer drops in later.
10. **Correlation ID logging from day one** — observability scales with the system, doesn't need retrofitting.
11. **Event system (Redis Streams)** — new event types are just new messages, consumers subscribe as needed.
12. **Git Flow** — standard branching strategy, release management can be automated later.
