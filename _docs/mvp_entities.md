# Rogo MVP — Entity Model

**Document ID**: Rogo-REQ-ENTITIES-001
**Version**: 0.2 (Summary)
**Date**: March 13, 2026
**Source**: `mvp_requirements.md` v1.4

---

## Categories

- **Org Structure** — Tenant hierarchy, always exists before any work begins
- **Configuration** — Defines HOW the system behaves (agents, activities, assignments)
- **Runtime** — Created during workflow execution, captures what happened
- **Audit** — Logs, events, notifications — observability data

---

## 1. Org Structure

```
Client                  — Top-level tenant (organisation)
 └── Customer           — End-customer the Client builds software for
      └── Product       — A software product or deliverable
           └── Project  — A scoped initiative within a Product
                └── Repository  — A Git repo, the unit for change requests
```

---

## 2. Configuration

| Entity | Purpose |
|--------|---------|
| **Agent** | An AI model, human, or null (auto-approve) entity that performs activities. `type` is WHO the agent is (`model` \| `human` \| `system` \| `null`); how a `model` runs — mode (`headless` \| `auto_session` \| `user_session`), harness, model, effort, caps — is its execution profile (`configuration.profile`, a code-owned catalog id) |
| **Activity** | A defined type of work the workflow can execute. PK: `activity_type` (string — open set, not a closed enum). Columns: `mode` (`agent` \| `system`), `role` (designer / reviewer / planner / coder / verifier / committer / closer / …), `context_requirements` (JSONB), `output_shape` (`document` \| `plan` \| `code_change` \| `review_decision` \| `system_result`), `prompt_template_path` (path under `_docs/prompts/`, nullable for system activities) |
| **Activity Agent** | Maps an Agent to an Activity at a scope level. Scope: `global`, `client`, `customer`, `repository`, `change_request` |
| **Workflow Definition** | An ordered, named sequence of workflow steps. Drives the Temporal interpreter. PK: `workflow_definition_id`. Columns: `name`, `kind` (`cr` \| `phase`), `version`, `is_default`, `scope_level` + `scope_id` (same hierarchy as Activity Agent) |
| **Workflow Step** | One step in a Workflow Definition. Columns: `step_index`, `activity_type` (FK), `kind` (`activity` \| `gate_cycle` \| `child_workflow` \| `branch`), `config` (JSONB — e.g. for `gate_cycle`: `{producer_activity_type, validator_activity_types[], max_cycles, on_block}`; for `child_workflow`: `{workflow_kind: 'phase', iterate_over: 'phases'}`), `next_step_index` (nullable, for branching) |

```
Activity ←── Activity Agent ──→ Agent
               (scoped to: global / client / customer / repo / CR)

Workflow Definition ──→ Workflow Step ──→ Activity
               (scoped to: global / client / customer / repo / CR)
```

**Resolution** (lowest level wins, for both Activity Agent and Workflow Definition): `CR → Repository → Customer → Client → Global`

**Activity types** (seeded; new ones are rows, not code changes):

| activity_type | mode | role | output_shape |
|--------------|------|------|--------------|
| request_intake | agent | analyst | document |
| design_triage | agent | analyst | document |
| solution_architect | agent | designer | document |
| design_review_l1–l5 | agent | reviewer | review_decision |
| planning_triage | agent | analyst | document (frozen pre-08 tables only; retiring, `_plans/mvp-rework/08-planner.md`) |
| release_planner ("Planner") | agent | planner | plan |
| plan_review_l1–l5 | agent | reviewer | review_decision |
| phase_planner | agent | planner | document |
| developer | agent | coder | code_change |
| development_resolver_l1–l5 | agent | coder | code_change |
| code_review_l1–l5 | agent | reviewer | review_decision |
| cr_reviewer (retired: in no gate of a new change request) | agent | reviewer | review_decision |
| local_verification | system | verifier | system_result |
| remote_ci | system | verifier | system_result |
| phase_committer | system | committer | system_result |
| phase_closer | system | closer | system_result |
| cr_closer | system | closer | system_result |

The workflow interpreter routes off `role` + `output_shape`, not off `activity_type` string parsing. Adding a `security_reviewer` or `qa_tester` is a seed row with `role: reviewer` / `role: tester`, a `context_requirements` JSONB, and a prompt file — no code changes.

---

## 3. Runtime

| Entity | Purpose |
|--------|---------|
| **Change Request** | A unit of work (feature, bug fix) progressing through the workflow. Belongs to a Repository |
| **Implementation Phase** | A discrete phase from the plan. Belongs to a CR. Contains activity records |
| **Activity Record** | A single execution of an activity — references Activity and Agent |
| **Step Comment** | A comment on an activity record (reviewer feedback, etc.) |
| **Agent Session** | Tracks a single agent invocation (tokens, cost, duration, errors) |
| **File Artifact** | A generated document (design doc, plan, assessment) |
| **Code Change** | A tracked code diff produced during implementation |

---

## 4. Audit

| Entity | Purpose |
|--------|---------|
| **Notification** | Alert sent to a user about a workflow event (info, warning, error, blocker) |
| **Event Log** | Immutable audit trail of all significant system events |

---

## 5. Workflow Hierarchy (Temporal)

The Temporal `crWorkflow` and `phaseWorkflow` are **interpreters** over a Workflow Definition row — they do not hard-code the step list. The MVP ships a single seeded default Workflow Definition per kind (`cr`, `phase`) that matches the pipeline below; teams override at any scope level.

```
CR Workflow (parent — interpreter over WorkflowDefinition{kind:'cr'})
 ├── Request Intake
 ├── Design Activities (solution_architect, design_review_l1–l5)
 ├── Planning Activities (release_planner, plan_review_l1–l5)
 └── Phase Workflow (child — interpreter over WorkflowDefinition{kind:'phase'}, one per phase, sequential)
      ├── Developer (handles all items in the phase)
      ├── Code Review L1–L5
      ├── Local Verification (system)
      ├── Remote CI (system)
      ├── Phase Committer
      └── Phase Closer
```

---

## 6. Runtime Data: "What happened"

```
Change Request
 ├── Implementation Phase (from the plan)
 │    └── Activity Record ──→ Activity, Agent
 │         ├── Step Comment
 │         ├── Agent Session ──→ Agent
 │         ├── File Artifact ──→ Agent
 │         └── Code Change
 ├── Activity Record (pre-implementation: design, planning, reviews)
 ├── Notification
 └── Event Log
```

---

## 7. Discussion Points

- **Code Review tables**: 5 separate code_review_* tables to be dropped. Reviews are activity records. Consensus stored in output_data JSONB.
- **Users**: No users table — Auth0 external? Notifications reference `recipient_user_id`, CRs have `created_by`.
- **`repo_type`**: Field on Repository — define valid values or remove?
- **`blocked` vs `paused`**: Both CR states — `blocked` = system-initiated, `paused` = user-initiated?
