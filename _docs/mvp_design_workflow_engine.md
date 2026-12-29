# Rogo MVP v1 — Workflow Engine Design

**Version**: 0.1  
**Date**: April 2, 2026  
**Status**: Draft  
**Depends on**: [mvp_high_level_requirements.md](./mvp_high_level_requirements.md), [mvp_architecture.md](./mvp_architecture.md), [mvp_entities.md](./mvp_entities.md)

---

## Table of Contents

1. [Temporal Setup](#1-temporal-setup)
2. [CR Workflow (Parent)](#2-cr-workflow-parent)
3. [Phase Workflow (Child)](#3-phase-workflow-child)
4. [State Machine](#4-state-machine)
5. [Activity Execution Framework](#5-activity-execution-framework)
6. [Gate Cycle Pattern](#6-gate-cycle-pattern)
7. [Retry Logic](#7-retry-logic)
8. [Pause / Resume / Cancel](#8-pause--resume--cancel)
9. [Requirements Phase Detail](#9-requirements-phase-detail)
10. [SOLID Compliance](#10-solid-compliance)

---

## 1. Temporal Setup

### 1.1 Connection Configuration

```typescript
interface ITemporalConfig {
  /** Temporal server address */
  address: string;           // e.g. "localhost:7233"
  /** Temporal namespace — one per environment */
  namespace: string;         // e.g. "rogo-dev", "rogo-prod"
  /** TLS config (null for local dev) */
  tls?: {
    clientCertPath: string;
    clientKeyPath: string;
    serverRootCACertPath?: string;
  };
}
```

MVP v1 runs Temporal locally via Docker Compose. No TLS. The namespace is `rogo-dev`.

### 1.2 Task Queues

| Queue | Purpose | Workers |
|-------|---------|---------|
| `rogo-cr-workflow` | CR parent workflow execution | 1 (MVP v1) |
| `rogo-phase-workflow` | Phase child workflow execution | 1 (MVP v1) |
| `rogo-activities` | All activity execution (agent + system) | 1 (MVP v1) |

MVP v1 runs all workers in the same Node.js process as the API server. Split into separate processes later if needed.

### 1.3 Worker Registration

```typescript
import { Worker, NativeConnection } from '@temporalio/worker';

async function startWorkers(config: ITemporalConfig): Promise<void> {
  const connection = await NativeConnection.connect({ address: config.address });

  // Single worker handles all queues in MVP v1
  const worker = await Worker.create({
    connection,
    namespace: config.namespace,
    taskQueue: 'rogo-cr-workflow',
    workflowsPath: require.resolve('./workflows'),
    activities: allActivities,
  });

  // Phase workflow and activities share the same worker for MVP v1
  // In production, these would be separate workers on separate queues
  await worker.run();
}
```

### 1.4 Workflow and Activity Type Registration

**Workflows** — registered via `workflowsPath`, which points to a module exporting:
- `crWorkflow` — the parent CR workflow
- `phaseWorkflow` — the child phase workflow

**Activities** — registered via the `activities` object passed to the worker:
- `executeAgentActivity` — invokes an agent for a given activity type
- `executeSystemActivity` — runs a system task (verification, commit, close)
- `createWorktree` — creates the git worktree and feature branch
- `cleanupWorktree` — removes worktree after CR completion
- `writeRequirementsFile` — writes requirements.md to the worktree
- `mergeFeatureBranch` — merges feature branch to develop
- `createPullRequest` — creates PR on GitHub
- `updateCrState` — persists state transition to DB
- `publishEvent` — publishes event to Redis Streams
- `resolveAgent` — resolves the agent assignment for a given activity type and scope
- `createActivityRecord` — creates an activity record in the DB
- `updateActivityRecord` — updates an activity record status and output

### 1.5 Temporal Client (API Side)

The API server uses a Temporal Client to start workflows and send signals/queries:

```typescript
interface IWorkflowService {
  /** Start the CR workflow for a given change request */
  startCrWorkflow(changeRequestId: string): Promise<string>;

  /** Send a signal to a running CR workflow */
  signalWorkflow(workflowId: string, signal: WorkflowSignal): Promise<void>;

  /** Query a running CR workflow for its current state */
  queryWorkflow<T>(workflowId: string, query: string): Promise<T>;

  /** Cancel a running CR workflow */
  cancelWorkflow(workflowId: string): Promise<void>;
}
```

The `IWorkflowService` is what the API layer depends on. It does NOT expose activity-level methods (ISP).

---

## 2. CR Workflow (Parent)

The `crWorkflow` is an **interpreter** over a `WorkflowDefinition` row resolved at workflow start. It does NOT hard-code the design → planning → implementation sequence. The MVP ships one seeded default Workflow Definition that matches the pipeline below, but the interpreter itself knows nothing about specific activity types — it walks the steps it was given.

This means adding a `security_review` step, a `threat_modeling` phase, or an entirely new pipeline shape for one customer is a Workflow Definition row + Workflow Step rows. No workflow code changes.

### 2.1 Workflow Function Signature

```typescript
interface CrWorkflowInput {
  changeRequestId: string;
  repositoryId: string;
  clientId: string;
  customerId: string;
  targetBranch: string;       // default: "develop"
  crNumber: number;           // e.g. 42
  crSlug: string;             // e.g. "add-user-auth"
  workflowDefinitionId: string;  // resolved by scope before workflow start
}

interface CrWorkflowResult {
  changeRequestId: string;
  finalStatus: 'completed' | 'cancelled' | 'failed';
  phasesCompleted: number;
  totalPhases: number;
  featureBranch: string;
  pullRequestUrl?: string;
}

export async function crWorkflow(input: CrWorkflowInput): Promise<CrWorkflowResult> {
  // See pseudocode in section 2.5
}
```

### 2.2 Workflow State

Maintained in-memory within the Temporal workflow. Also persisted to DB on every transition via the `updateCrState` activity.

```typescript
interface CrWorkflowState {
  changeRequestId: string;
  status: CrStatus;
  previousStatus: CrStatus | null;   // for resume-from-pause
  currentActivityType: string | null;
  currentPhaseIndex: number;
  totalPhases: number;
  isPaused: boolean;
  isCancelled: boolean;
  requirementsSubmitted: boolean;
  requirementsContent: string | null;
  designCycles: number;
  planCycles: number;
  error: string | null;
}
```

### 2.3 Signal Handlers

Signals are asynchronous messages sent to the running workflow from the API.

```typescript
type WorkflowSignal =
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'cancel' }
  | { type: 'submitRequirements'; content: string }
  | { type: 'approve'; activityRecordId: string; comments?: string }
  | { type: 'reject'; activityRecordId: string; comments: string };
```

**Signal handler behavior:**

| Signal | Effect |
|--------|--------|
| `pause` | Sets `isPaused = true`. Current activity completes, but workflow does not advance to the next step. Status transitions to `paused`. |
| `resume` | Sets `isPaused = false`. Workflow continues from `previousStatus`. |
| `cancel` | Sets `isCancelled = true`. Workflow exits the main loop, runs cleanup (worktree removal), transitions to `cancelled`. |
| `submitRequirements` | Sets `requirementsSubmitted = true` and stores content. The workflow unblocks from the requirements wait. |
| `approve` | Unblocks a review wait with approval result. |
| `reject` | Unblocks a review wait with rejection result and reviewer comments. |

**A step never decides from a person's verdict read off an activity record.** The reconciler
signals the workflow first and projects the verdict onto the step's record last, on purpose
(`reconcile-ticket.ts`, "SIGNAL, then RESOLVE, then PROJECT"; the sweep treats a projected record
as done). So the record is a read model, for pages and tools, and the workflow may already be on
the next step when it is written. When a later step must act on what a person gave, the workflow
keeps that decision from the raw result, in `StateRuntime.retainResult`, the one place the whole
result is in hand: everything the workflow reads back later (`resultMap`, the cached
`record_bundle`) is projected (`projectStepOutput`) and no longer says `byPerson`. It stores the
decision on the step's entry in the progress, where a redo that resets the step resets it too.
Then it passes the decision in the later step's input.

The example is `cr_closer`. `retainResult` stores `integrationDecisionOf(result)`
(`core/domain/activity-output.ts`: `approved` for a person's approval or the Null agent's
`auto_approved`, `declined` with its reason, else `none`) on the `integration_review` entry
(`integration`). v9's `executePlain` tells the closer it as `parameters.integration`, and `none`
when the definition has no `integration_review`. The closer lands only on `approved`, and a missing
decision fails its step (the CR parks). Before this, the closer read the record. On prod
nexus-pipeline CR-5 it read the record 70 ms before the person's approval was projected onto it,
found no approval and landed nothing.

### 2.4 Query Handlers

Queries are synchronous reads of workflow state. No side effects.

```typescript
// Query: getStatus
// Returns the current workflow status and active activity
interface CrStatusQuery {
  status: CrStatus;
  currentActivityType: string | null;
  currentPhaseIndex: number;
  totalPhases: number;
  isPaused: boolean;
  error: string | null;
}

// Query: getProgress
// Returns a summary of completed vs remaining work
interface CrProgressQuery {
  phases: Array<{
    index: number;
    name: string;
    status: 'pending' | 'active' | 'completed' | 'failed' | 'blocked';
  }>;
  designStatus: 'pending' | 'completed';
  planStatus: 'pending' | 'completed';
  overallProgress: number; // 0-100
}
```

### 2.5 Interpreter Pseudocode

```typescript
export async function crWorkflow(input: CrWorkflowInput): Promise<CrWorkflowResult> {
  // ── Initialize state ──────────────────────────────────────────
  const state: CrWorkflowState = {
    changeRequestId: input.changeRequestId,
    status: 'draft',
    previousStatus: null,
    currentActivityType: null,
    currentStepIndex: 0,
    currentPhaseIndex: 0,
    totalPhases: 0,
    isPaused: false,
    isCancelled: false,
    requirementsSubmitted: false,
    requirementsContent: null,
    stepResults: new Map(),       // step_index -> ActivityExecutionResult
    error: null,
  };

  // ── Register signal + query handlers (unchanged from 2.3 / 2.4) ──
  registerSignalHandlers(state);
  registerQueryHandlers(state);

  // ── Resolve the WorkflowDefinition for this CR ────────────────
  const definition = await wf.executeActivity(loadWorkflowDefinition, {
    args: [{ workflowDefinitionId: input.workflowDefinitionId }],
    startToCloseTimeout: '5s',
  });

  const scopeContext = buildScopeContext(input);

  try {
    // ── Pre-flight: requirements + worktree ──────────────────────
    await runRequirementsPhase(state, input);

    // ── Walk the workflow steps ──────────────────────────────────
    for (let i = 0; i < definition.steps.length; i++) {
      state.currentStepIndex = i;
      const step = definition.steps[i];

      await gate(state, step.statusOnEntry);          // pause/cancel check
      await transitionState(state, step.statusOnEntry);
      state.currentActivityType = step.activityType ?? null;

      const result = await executeStep(state, step, scopeContext);
      state.stepResults.set(i, result);

      if (result.status === 'blocked') {
        await transitionState(state, 'blocked');
        await wf.condition(() => !state.isPaused || state.isCancelled);
        if (state.isCancelled) throw new CancellationError();
        i--; continue;                                 // retry same step
      }

      if (result.status === 'failed') {
        throw new StepFailureError(step.activityType ?? step.kind, result.error);
      }

      // Steps may emit `nextStepIndex` for branching; default is sequential
      if (result.nextStepIndex != null) i = result.nextStepIndex - 1;
    }

    await transitionState(state, 'completed');
    return buildResult(state, input, 'completed');

  } catch (error) {
    return await handleTerminalError(state, input, error);
  }
}

/**
 * Dispatches a single step by its kind. New step kinds are added here
 * (OCP — one switch arm, no other code touched).
 */
async function executeStep(
  state: CrWorkflowState,
  step: WorkflowStep,
  scopeContext: ScopeContext,
): Promise<StepExecutionResult> {
  switch (step.kind) {
    case 'activity':
      return executeActivityWithRetry(state, {
        activityType: step.activityType!,
        changeRequestId: state.changeRequestId,
        scopeContext,
      });

    case 'gate_cycle':
      return executeGateCycle(state, {
        producerActivityType: step.config.producerActivityType,
        validatorActivityTypes: step.config.validatorActivityTypes,
        changeRequestId: state.changeRequestId,
        scopeContext,
        maxCycles: step.config.maxCycles ?? 3,
      });

    case 'child_workflow':
      return executeChildWorkflowStep(state, step, scopeContext);

    case 'branch':
      return evaluateBranch(state, step);              // returns nextStepIndex
  }
}
```

The full code for `runRequirementsPhase`, `handleTerminalError`, `executeChildWorkflowStep`, `evaluateBranch`, and the signal/query handler registrations is unchanged in shape from prior drafts of this document — they were just inlined in the old `crWorkflow` body and are now small helpers.

### 2.5.1 What the MVP-default Workflow Definition contains

A single seeded row of `kind: 'cr'`, scope `global`, `is_default: true`, with these steps in order:

The table is code (`apps/api/src/change-requests/core/pipeline/step-tables.ts`, pinned by
`cr-step-routing.spec.ts`); a started CR runs its own frozen copy. Since the design split
(`_plans/mvp-rework/07-design-split.md`) the design is two steps, each with its own review gate;
since the planner merge (`_plans/mvp-rework/08-planner.md`) planning is one step — the planner
slices, and the planning triage runs only on a CR that froze an older table; since test
determination (`_plans/test-determination.md`) one step between the detailed design's review and
the planner decides the tests the change needs:

| step_index | kind | activityType / config | statusOnEntry |
|---|---|---|---|
| 1 | activity | `design_triage` | design |
| 2 | activity | `solution_architect` — the high-level design | design |
| 3 | gate_cycle | producer=`solution_architect`, validators by level `design_review_l1..l3` | design_review |
| 4 | activity | `detailed_design` — the high-level design, file by file; `skip_at_depth`: not run at `minimal` | design |
| 5 | gate_cycle | producer=`detailed_design`, validators by level `detailed_design_review_l1..l3`; `skip_at_depth`: not run at `minimal` | design_review |
| 6 | activity | `test_determination` — the tests the change needs, decided once; `skip_at_depth`: not run at `minimal`; `upstream_through_level: detailed_design`, `selects_tests: true` | planning |
| 7 | activity | `release_planner` ("Planner": puts the detailed design's files and the decision's spec files into phases, by the phase rules; `parameters: { detailedDesign: true }`, `depth_parameters`: `detailedDesign: 'skipped'` at `minimal`; `step_sources: [test_determination]`) | planning |
| 8 | gate_cycle | producer=`release_planner`, validators by level `plan_review_l1..l3`; `step_sources: [test_determination]` | plan_review |
| 9 | child_workflow | `kind: 'phase'`, iterate_over: `phases` | implementation |
| 10 | gate_cycle | producer=`developer`, validators `local_verification` — "Final check (merge gate)"; `step_sources: [test_determination]` | final_review |
| 11 | activity | `preview_deploy` | final_review |
| 12 | activity | `integration_review` | final_review |
| 13 | activity | `cr_closer` (system: merge + PR + cleanup) | final_review |

**Test determination decides the tests once.** Row 6 runs after the detailed design is accepted and
before the plan. It reads the requirements, both designs, the repository's rules and the specs
already in the tree, and delivers one compact list (`test_determination@1`,
`activities/test-determination/`): per case the requirement ids it shows, the expected result, and
one action — `reuse` an existing test, `strengthen` one with a named assertion, `add` a new one
(spec file and exact title), or `non_test` (an inspection, analysis or demonstration, with why it
suffices). It starts from no new tests: existing evidence counts first, and a test is added only
for an uncovered core outcome, a known regression or a credible material failure. Its check
(`test-determination.decision`) holds every requirement accounted for, each case one identity, and
reused or strengthened evidence a test that exists under that title. It is no doer–reviewer level:
no reviewer, no revise loop, one accepted record.

- **Who runs it.** One headless doer at assurance L1 and L2; at L3 two independent proposals and
  one consolidator (the design panel's seats, the assignment's L3 row), under its own panel marker
  `test-determination-panel` — the consolidator accounts for every proposal and never takes the
  union by default.
- **Handed by id.** The rows that read the decision name it in a frozen row field, `step_sources`
  (CR rows 7, 8 and 10; phase rows 1 and 2). The workflow supplies the step's one accepted record
  id (`stepSourcesOf`, `workflows/upstream.ts`), it is kept on the run's record beside `upstream`,
  and `review-protocol/upstream-reads.ts` reads it with the same ownership, success and
  panel-member checks as a level's delivery. A named decision with no accepted record stops the
  run; nothing reads it by recency. The decision itself is handed the accepted designs through
  `upstream_through_level`.
- **Which contract a run uses.** The row field `selects_tests` is the frozen capability
  (`testSelectionOwnerOf`, `core/domain/test-selection.ts`): a definition that has it runs the
  detailed design without `specs` and `cases` (the `detailed-design.test-list` check is not
  applicable) and shows the prompts' decision wording; a definition frozen before the step has
  none, and its detailed design names the tests as it did. One prompt file holds both wordings
  between `<!-- tests:design -->`, `<!-- tests:decision -->` and `<!-- /tests -->` lines.
- **Retries, redos and corrections.** A retry or a later revise reuses the accepted record. A
  person's redo at or before the detailed design clears the decision with the rest and a new one is
  made; a design correction that reopens the detailed design in the same run hands the previous
  decision to the new one, which changes only what the changed design forces. No gate can send
  work back to the decision: a reviewer who finds the decision itself wrong raises one blocking
  finding the developer cannot fix, and a person decides it (finding protocol 2), with the step as
  the redo target. A wish for more coverage is not such a finding.

**The merge gate is the repository's checks and nothing else.** Row 10 runs `local_verification` on
the whole change: `check` and the required verification scripts, after the target is found to merge
(`needsMergeableBase: 'outside_phase'`, `activities/verification/definitions.ts`). A check red on
the change goes back to the developer as a fix at change-request scope, inside the accepted plan's
work, and the checks run again; failed checks spend their own allowance
(`review-and-ship.verification.maxFailures`), and out of it the gate parks for a person. No model
reviews the whole change there. What used to be asked of a final reviewer is held earlier, by its
owner: the tests a change needs are the test decision's list (row 6; on a definition frozen before
it, the detailed design's `verification` and its `cases`, §6.6), held at the developer's submit
that completes the plan (`developer.named-proof`); the before-PR functional area rules are held at that same submit
(`doer-reviewer/scope-completion.ts`). A change request started before this row keeps the gate it
froze, the final reviewer (`cr_reviewer`) included; its rounds still read on the page.

The design, plan and phase rows are built from the **level declarations** (§6.6): each gate row
names its level's doer and its reviewers by assurance level, and the table's rows and hash are
what they were before the declarations existed. At a `minimal` triage rows 4 and 5 are never
entered (§6.6, "Skipping the detailed design at `minimal`") and the planner builds on the
high-level design.

L2–L5 reviews and request-intake steps exist as activity types but are not in this default definition — they're added by inserting Workflow Step rows, not by editing this file.

### 2.5.2 Phase Workflow Definition (MVP default)

| step_index | kind | activityType / config | notes |
|---|---|---|---|
| 0 | activity | `phase_planner` (system) | renders `phase-plan.md` from plan.yaml's slice for the phase — see §3.2 |
| 1 | activity | `developer` | |
| 2 | gate_cycle | producer=`developer`, validators=[`code_review_l1`] | |
| 3 | activity | `local_verification` (system) | on `failed`: re-run `developer` once, then re-verify |
| 4 | activity | `phase_committer` (system) | |
| 5 | activity | `phase_closer` (system) | |

The "re-run developer on verification failure" rule is a step-level retry policy on step 3 (`config.on_failed: { rerun_step: 1, max: 1 }`), not a special branch in code.

### 2.5.3 The base run — the repository's checks beside the design steps

`base_verification` (`_plans/early-lint-and-lint-limits.md` Phases 3–4) runs the repository's own
checks once on the change request's base, in its worktree, while the design steps run — before any
code is written. The workflow starts it beside the design steps, not as a step row: the workflow
walks its rows one at a time, so a row could only run before or after the design, never beside it.
It is a registered system activity (`verification/definitions.ts`; the system agent's,
`agents/system/base-verification.ts`) run through the executor like every activity — its own
activity record, audit events, timing and step report. Its record sits outside runs and rounds,
as the intake's does (`OUTSIDE_RUN_ACTIVITY_TYPES`, read by `place-record.ts` and the page's run
tree).

- **What it runs.** The same checks as the developer
  (`_plans/base-verification-runs-the-developer-gate-checks.md`): the quick checks
  `resolveVerificationPolicy(settings, 'completion')` resolves with the run's frozen caps, as the
  completion workspace's `quickChecks` does (`baseRunChecksOf`, `core/verification/base-verification.ts`)
  — the install when `node_modules` is missing or was installed from another lockfile (a stamp of
  the lockfile's digest in `node_modules`), then the repository's `verification.commands`, else its
  own `check` script (with lint's limit; the same script the end of a plan runs), else its `lint`,
  `typecheck` and `test` scripts, less its required scripts (those run on a managed lease
  in `local_verification` only). An invalid policy (a required script or a timeout the settings
  refuse) is refused before anything runs, recorded `unavailable` with its error. Otherwise the commands
  always run: no estimate of their time skips them (one did, on prod CR-3 — its limits added up past
  the run's time and it refused a run that takes minutes); a real timeout, a command's own limit or
  the activity's, is what makes the base unavailable. It runs in the CR's own worktree, because what it leaves
  is what the developer's checks reuse: `node_modules`, the eslint cache under
  `.check-all/lint-cache/`, TypeScript's build info — all ignored by git, so a redo's `clean -fd`
  keeps them. Whatever else its commands leave that git can see — a test's new file, a tracked file
  it changed — is put back after them (`undoWrites`), outside the CR docs folder
  (`keepWritesUnder`), where the design steps write while it runs. It writes no code to the branch —
  its step report is a store delivery, through the worktree's delivery chain like every delivery
  (every write, commit and push on a worktree is serialised there, so it never overlaps a design step's) —
  and keeps no kept run.
- **When.** Behind `wf.patched('base-verification-v1')` (`workflows/base-verification-run.ts`):
  at the top of the run's loop, while the Planner (`release_planner`) has not succeeded, the run
  starts `baseVerificationFn` once on its own proxy — start-to-close
  `review-and-ship.verification.baseRunStartToCloseMs`, the agent step's heartbeat timeout, one
  attempt, `WAIT_CANCELLATION_COMPLETED`. The activity returns at once when a fact for the CR's
  current base and today's checks is recorded, so a continue-as-new or a later execution asks again
  for nothing.
- **What the Planner waits for.** Before the Planner's step the run checkpoints its position and
  waits for the base run to settle. Behind `wf.patched('base-verification-gates-v1')` the base
  gates the Planner: a run waiting for one of the worker's slots
  (`review-and-ship.verification.baseRunConcurrency`, default 1) keeps waiting, and the Planner
  waits with it — the wait counts against the run's own start-to-close. In a history from before
  that marker the waiting run sees the Planner's position in the store and gives up, recorded
  `unavailable`.
- **What it records.** One CR fact through the store (`baseVerificationRecorded`,
  `CrView.baseVerification`): `running` while its commands run; then `passed`; `red` with each check
  that failed on its own and its bounded output; or `unavailable` with why — read through
  `interpretVerification`. Each carries the base SHA it ran on, each check's own state (passed,
  failed, unavailable — a timed-out check is never read as passed), when it started and ended, and
  the run that wrote it (`<record id>:<attempt>`) with the store generation it started in. The store
  refuses a fact from another generation, and a result unless its own run still holds the fact, so
  a run that lost it (a newer run, a recovery) never writes over it; a run whose base moved while it
  ran records nothing. Each also carries the key of the commands it was judged by (`checksKey`,
  `baseChecksKey`: what selects them, never their limits). Only `passed` and `red` on the current
  base with today's key judge it: `running`, `unavailable`, and a fact keyed by other commands — or
  by none, one recorded when the base run left the tests out — are run again at the next chance (a
  restart keeps the view, so this is what makes a same-SHA restart run today's checks). A stopped
  run closes its fact `unavailable`.
- **The fact and the record.** The fact is the result; the activity record is the execution. The CR
  page reads the fact for the Base Verification node, its Steps row and the detail's results (each
  check ✓ / ✗ / –, a red check's output, the base SHA, the duration), and the record for its tabs; a
  delivery error on the record (its report not delivered) is a second line, never the
  state.
- **What it does to the change request** (`_plans/base-verification-runs-the-developer-gate-checks.md`
  Phase 2, behind `base-verification-gates-v1`). A change request does not fix someone else's
  breakage. The activity answers the workflow with its outcome and the park the stored fact asks
  for, built in core (`core/verification/base-park.ts`; the workflow keeps no copy of the fact): a
  `red` fact for the current base and today's checks parks the change request `base_red` — Restart
  only (`allowedInputs: ['redo']`) — saying "The base `<sha>` fails `<command>`:", each failing test
  as the runner named it from the command's whole output (`VerificationCheck.failingTests`, kept on
  the fact's red check), then "Fix this on `<target branch>`, then restart this change request.";
  an `unavailable` one parks it `base_unavailable` — Resume or Restart — with the recorded reason
  and "Resume to run the base checks again." Resume stops, starts and settles the base run again.
  `passed`, nothing run and a stale result go on (logged, `base_verification.settled`). The park is
  entered at the first step boundary after the run settles (`runBody`, before the next step), and
  at the wait before the Planner at the latest; the design runs beside the base run until then. It
  points at the `base_verification` record (`sourceRef`). Both parks are registered in
  `FAILURE_PARKS` (`core/domain/step-park-outcome.ts`). The Planner reads nothing of the base: its
  `base_checks` section is retired (the context-requirement kind stays only so an activity row
  seeded before still parses). A restart (`restartCr` → `redoFrom` the first step → `startOver`)
  opens a new run and keeps the earlier one (a redo from a later step deletes the attempts it
  replaces, `_docs/features/agent-interface.md` → "The one redo"). It
  records the target's new head as the base, and the checks run on it; a restart on an unmoved
  target finds the base already judged red and parks again at once.
- **Its own failure** (a time out, a dead worker) is caught in the workflow, recorded `unavailable`
  through `recordBaseVerificationUnavailableFn` — closing the run's own `running` fact, or, with
  none, only where the current base has no fact from today's checks — and logged; behind the gates
  marker it parks the change request `base_unavailable` (above), before it never did.
- **Stopping it.** Before a redo's reset (the in-workflow redo), a design correction's preparation
  and the terminal cleanup, the workflow cancels the run and waits for it to settle; the activity
  kills its commands' process group first (`withAttemptLifecycle`). A redo the api runs by
  terminating the run leaves the old attempt to hear `NOT_FOUND` at its next heartbeat (about 2 s)
  and stop the same way. Continue-as-new waits while it is scheduled (the checkpoint wrapper counts
  it as pending).

### 2.6 State Transition Helper

Every state change goes through this function, which updates both Temporal state and the DB:

```typescript
async function transitionState(state: CrWorkflowState, newStatus: CrStatus): Promise<void> {
  const oldStatus = state.status;
  state.status = newStatus;

  // Persist to DB
  await wf.executeActivity(updateCrState, {
    args: [{
      changeRequestId: state.changeRequestId,
      fromStatus: oldStatus,
      toStatus: newStatus,
    }],
    startToCloseTimeout: '10s',
  });

  // Publish event
  await wf.executeActivity(publishEvent, {
    args: [{
      type: 'cr.state.changed',
      changeRequestId: state.changeRequestId,
      fromStatus: oldStatus,
      toStatus: newStatus,
    }],
    startToCloseTimeout: '10s',
  });
}
```

---

## 3. Phase Workflow (Child)

### 3.1 Phase Workflow Signature

```typescript
interface PhaseDefinition {
  name: string;
  description: string;
  files: string[];            // files this phase will touch
  acceptanceCriteria: string[];
}

interface PhaseWorkflowInput {
  changeRequestId: string;
  phaseIndex: number;
  phaseDefinition: PhaseDefinition;
  scopeContext: ScopeContext;
}

interface PhaseWorkflowResult {
  phaseIndex: number;
  status: 'completed' | 'blocked' | 'failed';
  error?: string;
  commitSha?: string;
}

export async function phaseWorkflow(input: PhaseWorkflowInput): Promise<PhaseWorkflowResult> {
  // See pseudocode below
}
```

### 3.2 Activity Sequence

Each phase executes this fixed sequence:

```
phase_planner → developer → code_review_l1 → local_verification → phase_committer → phase_closer
```

| Step | Activity Type | Mode | Purpose |
|------|--------------|------|---------|
| 1 | `phase_planner` | system | Render `phase-plan.md` from plan.yaml's slice for this phase |
| 2 | `developer` | agent | Write the code |
| 3 | `code_review_l1` | agent | Review the code changes (gate cycle pattern, see §6) |
| 4 | `local_verification` | system | Run lint, typecheck, tests in the worktree; a check that fails is run once more on the same tree and, failing again, on the current base, to say whose failure it is (§6.2.1a) |
| 5 | `phase_committer` | system | Commit changes to the feature branch, push |
| 6 | `phase_closer` | system | Update phase status, publish completion event |

**The phase planner runs no model** (pipeline-efficiency #3). The release
planner already writes every phase's steps into `plan.yaml` — each with its
files, `does`, `doneMeans` and `after` — and plan review approves exactly that.
The phase planner used to be a model re-writing that slice with no contract and
no gate, its final message saved verbatim; on CR-3 it cost 9 minutes and 1.7M
tokens on the critical path, and one run overwrote a 323-line plan with a
single line and was recorded as a success. It is now a system activity:

- **Input.** plan.yaml, read through `IPlanFileStore`; the phase is joined by
  position (phase row `n` is `plan.phases[n - 1]`, the same join
  `report_step` and the context gatherer make); the phase row's description
  supplies what the phase delivers, which the file does not carry.
- **Output.** `phase-plan.md` at the CR docs root (where the developer and the
  code review read it through `phase_plan_doc`), a copy in
  the step folder, and the step's `result.md` with `VERDICT: completed`, all in
  the step's own delivery (Rogo's store; never a commit). The document is the phase slice and nothing else:
  goal, requirement ids, files, each step by id with its order, files, `does`
  and `doneMeans`, and the beyond-code work. Run state is left in plan.yaml.
  The renderer is `change-requests/core/activities/phase-planner/render.ts`, the handler
  `change-requests/infrastructure/agents/system/phase-plan.ts`.
- **Failure.** No plan.yaml, or no entry for the phase, fails the step with
  that reason. Nothing is invented in its place.
- **Why the step was kept.** Removing row 0 would renumber every later phase
  step id (`default-phase-2` → `default-phase-1`), and the deliverables layout,
  the gate history and the cr:test seeds all key on those ids. The workflow's
  command sequence is unchanged — same activity, same step — so the replay
  corpus stands as it is.
- **Assignment.** The system agent, by default and by migration
  `20260925190000_phase_planner_on_the_system_agent` on a stack seeded
  earlier. A model or person assigned to it — or to any system activity — is
  refused before it starts (`agent-execution/core/assignments/runs-on.ts`).

### 3.3 Phase Workflow Pseudocode

The `phaseWorkflow` is an interpreter too — same shape as the CR interpreter, just over a `WorkflowDefinition{kind: 'phase'}`. The MVP-default phase definition is in §2.5.2.

```typescript
export async function phaseWorkflow(input: PhaseWorkflowInput): Promise<PhaseWorkflowResult> {
  const { changeRequestId, phaseIndex, phaseDefinition, scopeContext, workflowDefinitionId } = input;

  try {
    const definition = await wf.executeActivity(loadWorkflowDefinition, {
      args: [{ workflowDefinitionId }],
      startToCloseTimeout: '5s',
    });

    const stepResults = new Map<number, StepExecutionResult>();
    const inputDataForStep = (step: WorkflowStep): Record<string, unknown> => ({
      phaseDefinition,
      phaseIndex,
      priorOutputs: Object.fromEntries(
        [...stepResults.entries()].map(([i, r]) => [definition.steps[i].activityType ?? `step_${i}`, r.outputData]),
      ),
    });

    for (let i = 0; i < definition.steps.length; i++) {
      const step = definition.steps[i];
      const result = await executePhaseStep(step, inputDataForStep(step), changeRequestId, scopeContext);
      stepResults.set(i, result);

      if (result.status === 'blocked') {
        return { phaseIndex, status: 'blocked', error: `${step.activityType ?? step.kind} blocked: ${result.error}` };
      }
      if (result.status === 'failed') {
        // Step-level retry policy (e.g. on_failed: { rerun_step: <i>, max: 1 })
        const retry = await applyStepRetryPolicy(step, stepResults, changeRequestId, scopeContext);
        if (retry == null) {
          return { phaseIndex, status: 'failed', error: result.error };
        }
        i = retry - 1;  // loop will increment back to retry
        continue;
      }

      if (result.nextStepIndex != null) i = result.nextStepIndex - 1;
    }

    // The closer step is responsible for returning commitSha in its outputData
    const closerResult = [...stepResults.values()].at(-1);
    return {
      phaseIndex,
      status: 'completed',
      commitSha: closerResult?.outputData?.commitSha as string | undefined,
    };

  } catch (error) {
    return {
      phaseIndex,
      status: 'failed',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
```

`executePhaseStep` is the same dispatcher as `executeStep` in §2.5 (activity / gate_cycle / branch / child_workflow). The "verification fails → re-run developer once → re-verify" behaviour is encoded as the step-level retry policy `config.on_failed: { rerun_step: 1, max: 1 }` on the `local_verification` step in the seeded phase definition. It is not special code.

### 3.4 How Phase Results Feed Back to Parent

The parent workflow receives `PhaseWorkflowResult` from each child. Routing logic:

- `completed` — advance to next phase (or the merge gate if last phase)
- `blocked` — parent transitions to `blocked`, waits for resume signal, then retries the same phase
- `failed` — parent transitions to `failed`, workflow ends

The parent maintains `currentPhaseIndex` so progress is always visible via the `getProgress` query.

---

## 4. State Machine

### 4.1 CR Status Enum

```typescript
enum CrStatus {
  Draft          = 'draft',
  Requirements   = 'requirements',
  Design         = 'design',
  DesignReview   = 'design_review',
  Planning       = 'planning',
  PlanReview     = 'plan_review',
  Implementation = 'implementation',
  FinalReview    = 'final_review',
  Completed      = 'completed',
  Blocked        = 'blocked',
  SteppedIn      = 'stepped_in',   // a person stepped into a running step (04-join-any-session)
  Paused         = 'paused',
  Failed         = 'failed',
  Cancelled      = 'cancelled',
}
```

### 4.2 State Transition Diagram

```
                    ┌──────────────────────────────────────────┐
                    │                                          │
                    ▼                                          │
  ┌───────┐  submitRequirements  ┌──────────────┐             │
  │ draft │ ───────────────────► │ requirements │             │
  └───┬───┘                      └──────┬───────┘             │
      │                                 │                     │
      │ cancel                          │ requirements        │
      │                                 │ written to          │
      ▼                                 │ worktree            │
  ┌───────────┐                         ▼                     │
  │ cancelled │◄──────────┐      ┌────────────┐              │
  └───────────┘           │      │   design   │◄─── rejected │
                          │      └──────┬─────┘         │     │
                          │             │ design        │     │
                          │             │ created       │     │
                          │             ▼               │     │
                          │      ┌──────────────┐      │     │
                          ├──────│design_review │──────┘     │
                          │      └──────┬───────┘            │
                          │             │ approved            │
                          │             ▼                     │
                          │      ┌──────────────┐            │
                          │      │  planning    │◄─── rejected│
                          │      └──────┬───────┘         │   │
                          │             │ plan            │   │
                          │             │ created         │   │
                          │             ▼                 │   │
                          │      ┌──────────────┐        │   │
                          ├──────│ plan_review  │────────┘   │
                          │      └──────┬───────┘            │
                          │             │ approved            │
                          │             ▼                     │
                          │      ┌────────────────┐          │
                          ├──────│implementation  │          │
                          │      └──────┬─────────┘          │
                          │             │ all phases          │
                          │             │ complete            │
                          │             ▼                     │
                          │      ┌──────────────┐            │
                          ├──────│ final_review │            │
                          │      └──────┬───────┘            │
                          │             │ approved            │
                          │             ▼                     │
                          │      ┌───────────┐               │
                          │      │ completed │               │
                          │      └───────────┘               │
                          │                                   │
                          │  ┌─────────┐                     │
                          ├──│ blocked │─── resume ──────────┘
                          │  └─────────┘    (returns to
                          │    ▲             previous state)
                          │    │ max retries /
                          │    │ phase blocked
                          │    │
                          │  (any active state)
                          │
                          │  ┌────────┐
                          └──│ paused │─── resume ───────────┘
                             └────────┘    (returns to
                               ▲            previous state)
                               │ pause()
                               │
                             (any active state)


  ┌────────┐
  │ failed │  ◄── unrecoverable error from any active state
  └────────┘
```

### 4.3 Transition Map

```typescript
interface StateTransition {
  from: CrStatus;
  to: CrStatus;
  event: string;
  guard?: string;  // human-readable guard description
}

const CR_TRANSITIONS: StateTransition[] = [
  // Happy path
  { from: 'draft',           to: 'requirements',    event: 'start' },
  { from: 'requirements',    to: 'design',          event: 'requirements_submitted',
    guard: 'Worktree created AND requirements.md written' },
  { from: 'design',          to: 'design_review',   event: 'design_created',
    guard: 'Design artifact exists in worktree' },
  { from: 'design_review',   to: 'planning',        event: 'design_approved',
    guard: 'Reviewer returned status=success with approval' },
  { from: 'design_review',   to: 'design',          event: 'design_rejected',
    guard: 'Reviewer returned rejection with comments' },
  { from: 'planning',        to: 'plan_review',     event: 'plan_created',
    guard: 'Plan artifact exists with at least 1 phase defined' },
  { from: 'plan_review',     to: 'implementation',  event: 'plan_approved',
    guard: 'Reviewer returned status=success with approval' },
  { from: 'plan_review',     to: 'planning',        event: 'plan_rejected',
    guard: 'Reviewer returned rejection with comments' },
  { from: 'implementation',  to: 'final_review',    event: 'all_phases_complete',
    guard: 'All phase child workflows returned status=completed' },
  { from: 'final_review',    to: 'completed',       event: 'final_approved',
    guard: 'CR reviewer approved AND merge successful AND PR created' },

  // Blocked (system-initiated)
  { from: 'design',          to: 'blocked', event: 'max_retries_exceeded' },
  { from: 'design_review',   to: 'blocked', event: 'max_gate_cycles_exceeded' },
  { from: 'planning',        to: 'blocked', event: 'max_retries_exceeded' },
  { from: 'plan_review',     to: 'blocked', event: 'max_gate_cycles_exceeded' },
  { from: 'implementation',  to: 'blocked', event: 'phase_blocked' },
  { from: 'final_review',    to: 'blocked', event: 'final_review_failed' },

  // Resume from blocked (returns to the phase that caused the block)
  { from: 'blocked', to: 'design',          event: 'resolve', guard: 'previousStatus == design' },
  { from: 'blocked', to: 'design_review',   event: 'resolve', guard: 'previousStatus == design_review' },
  { from: 'blocked', to: 'planning',        event: 'resolve', guard: 'previousStatus == planning' },
  { from: 'blocked', to: 'plan_review',     event: 'resolve', guard: 'previousStatus == plan_review' },
  { from: 'blocked', to: 'implementation',  event: 'resolve', guard: 'previousStatus == implementation' },
  { from: 'blocked', to: 'final_review',    event: 'resolve', guard: 'previousStatus == final_review' },

  // Pause (user-initiated) — from any active state
  { from: 'requirements',    to: 'paused', event: 'pause' },
  { from: 'design',          to: 'paused', event: 'pause' },
  { from: 'design_review',   to: 'paused', event: 'pause' },
  { from: 'planning',        to: 'paused', event: 'pause' },
  { from: 'plan_review',     to: 'paused', event: 'pause' },
  { from: 'implementation',  to: 'paused', event: 'pause' },
  { from: 'final_review',    to: 'paused', event: 'pause' },
  { from: 'blocked',         to: 'paused', event: 'pause' },

  // Resume from paused — returns to previousStatus
  { from: 'paused', to: 'requirements',    event: 'resume', guard: 'previousStatus == requirements' },
  { from: 'paused', to: 'design',          event: 'resume', guard: 'previousStatus == design' },
  { from: 'paused', to: 'design_review',   event: 'resume', guard: 'previousStatus == design_review' },
  { from: 'paused', to: 'planning',        event: 'resume', guard: 'previousStatus == planning' },
  { from: 'paused', to: 'plan_review',     event: 'resume', guard: 'previousStatus == plan_review' },
  { from: 'paused', to: 'implementation',  event: 'resume', guard: 'previousStatus == implementation' },
  { from: 'paused', to: 'final_review',    event: 'resume', guard: 'previousStatus == final_review' },
  { from: 'paused', to: 'blocked',         event: 'resume', guard: 'previousStatus == blocked' },

  // Cancel — from any non-terminal state
  { from: 'draft',           to: 'cancelled', event: 'cancel' },
  { from: 'requirements',    to: 'cancelled', event: 'cancel' },
  { from: 'design',          to: 'cancelled', event: 'cancel' },
  { from: 'design_review',   to: 'cancelled', event: 'cancel' },
  { from: 'planning',        to: 'cancelled', event: 'cancel' },
  { from: 'plan_review',     to: 'cancelled', event: 'cancel' },
  { from: 'implementation',  to: 'cancelled', event: 'cancel' },
  { from: 'final_review',    to: 'cancelled', event: 'cancel' },
  { from: 'blocked',         to: 'cancelled', event: 'cancel' },
  { from: 'paused',          to: 'cancelled', event: 'cancel' },

  // Failed — from any active state (unrecoverable error)
  { from: 'requirements',    to: 'failed', event: 'unrecoverable_error' },
  { from: 'design',          to: 'failed', event: 'unrecoverable_error' },
  { from: 'planning',        to: 'failed', event: 'unrecoverable_error' },
  { from: 'implementation',  to: 'failed', event: 'unrecoverable_error' },
  { from: 'final_review',    to: 'failed', event: 'unrecoverable_error' },

  // Stepped in (_plans/mvp-rework/04-join-any-session.md) — a person stopped a running headless
  // step to talk with it. From every pipeline status and `requirements`, back to any of them on
  // carry on (the step re-runs resuming the stopped session) or to an earlier one on a redo.
  // `cr-transitions.ts` holds the full list; never into or out of `blocked`.
  { from: '<pipeline status>', to: 'stepped_in', event: 'step_in' },
  { from: 'stepped_in', to: '<pipeline status>', event: 'carry_on' },   // also a redo
  { from: 'stepped_in', to: 'paused',     event: 'pause' },
  { from: 'paused',     to: 'stepped_in', event: 'resume' },            // the pause lifts
  { from: 'stepped_in', to: 'cancelled',  event: 'cancel' },
  { from: 'stepped_in', to: 'failed',     event: 'unrecoverable_error' },
];
```

`stepped_in` is its own wait, not a park: the workflow (behind `wf.patched('stepped-in')`) waits on
the `carryOn` signal, which only a person's carry-on sends — never the Dispatcher's or the park
auto-resume's `resume`. A person's Resume of a stepped-in change request is their carry-on. It
publishes `cr.stepped_in`, never `cr.blocked`, so nothing keyed on `blocked` (park triage, the
auto-resume, the Dispatcher) acts on it.

### 4.4 Blocked vs Paused

| Aspect | `blocked` | `paused` |
|--------|-----------|----------|
| **Initiated by** | System (automatic) | User (explicit API/UI action) |
| **Cause** | Max retries exceeded, phase failure, dependency issue | User chose to pause |
| **Notification** | Blocker notification sent automatically | No notification (user already knows) |
| **Resume** | Operator resolves the issue, then calls resume API | User calls resume API |
| **Stored state** | `previousStatus` tracks where to return | `previousStatus` tracks where to return |
| **While in state** | Current activity has already stopped | Current activity may have completed (pause takes effect before next step) |

A third wait, `stepped_in`, is a person's: they stopped a running headless step at its next tool
boundary to talk with it (§4.3); nothing failed, and only their Carry on (or a redo, a cancel)
ends it.

### 4.5 Dual State Storage

State is stored in two places:

1. **Temporal workflow state** — the `CrWorkflowState` object in the running workflow. This is the authoritative source during execution. Temporal persists this durably.
2. **PostgreSQL** — the `status` field on the `change_requests` table. Updated by the `updateCrState` activity on every transition. This is what the API reads for queries that don't go through Temporal (list views, dashboards).

The `updateCrState` activity validates the transition against the `CR_TRANSITIONS` map before persisting. If the transition is invalid, the activity throws and the workflow fails.

---

## 5. Activity Execution Framework

### 5.1 Core Interfaces

```typescript
/**
 * Executes a single activity by resolving the agent and invoking it.
 * SRP: This is ONLY about executing a single activity — not about workflow
 * orchestration, not about state management.
 */
interface IActivityExecutor {
  /**
   * Execute an activity: resolve agent, create record, invoke, update record.
   * Returns the activity result with status and output.
   */
  execute(params: ActivityExecutionParams): Promise<ActivityExecutionResult>;
}

interface ActivityExecutionParams {
  activityType: string;
  changeRequestId: string;
  scopeContext: ScopeContext;
  inputData?: Record<string, unknown>;
  /** Accumulated review comments from prior cycles (for re-execution) */
  priorComments?: string[];
}

interface ActivityExecutionResult {
  activityRecordId: string;
  status: 'success' | 'failed' | 'blocked';
  outputData: Record<string, unknown>;
  error?: string;
}
```

```typescript
/**
 * Resolves which agent should handle a given activity type
 * based on the scope hierarchy.
 * SRP: Only does agent resolution — nothing else.
 */
interface IAgentResolver {
  /**
   * Walk the scope hierarchy (CR → Repo → Customer → Client → Global)
   * and return the first non-null agent assignment.
   * Returns null if no agent is assigned (configuration error).
   */
  resolve(activityType: string, scopeContext: ScopeContext): Promise<ResolvedAgent | null>;
}

interface ScopeContext {
  changeRequestId: string;
  repositoryId: string;
  customerId: string;
  clientId: string;
}

interface ResolvedAgent {
  agentId: string;
  agentType: 'claude_code' | 'human' | 'null';
  scopeLevel: 'global' | 'client' | 'customer' | 'repository' | 'change_request';
  config: Record<string, unknown>;  // model name, temperature, etc.
}
```

```typescript
/**
 * Publishes events to Redis Streams.
 * SRP: Only does event publishing.
 */
interface IEventPublisher {
  publish(event: WorkflowEvent): Promise<void>;
}

interface WorkflowEvent {
  type: string;
  changeRequestId: string;
  timestamp?: Date;
  data?: Record<string, unknown>;
  [key: string]: unknown;
}
```

### 5.2 Activity Execution Flow

The `IActivityExecutor.execute()` method follows this sequence for every activity:

```
1. Resolve Agent
   └── IAgentResolver.resolve(activityType, scopeContext)
       └── Query activity_agents table: CR → Repo → Customer → Client → Global
       └── Return first non-null match, or null (error)

2. Create Activity Record
   └── INSERT into activity_records:
       { activity_type, change_request_id, agent_id, status: 'pending', started_at: now() }

3. Publish "activity.started" event
   └── IEventPublisher.publish({ type: 'activity.started', ... })

4. Invoke the Agent
   └── Agent.execute(context) — see Agent abstraction design doc
   └── Agent handles its own retries (up to 3 for transient failures)
   └── Agent returns { status, outputData, error? }

5. Update Activity Record
   └── UPDATE change_requests.activity_records SET status = result.status,
       output_data = result.outputData, completed_at = now()

6. Publish "activity.completed" event
   └── IEventPublisher.publish({ type: 'activity.completed', status, ... })

7. Return result to caller (workflow)
```

### 5.3 Scope Resolution Detail

The `IAgentResolver` queries the `agent_execution.activity_agents` table with a cascading lookup:

```sql
-- Pseudocode for resolution order (most specific first)
SELECT agent_id FROM agent_execution.activity_agents
WHERE activity_type = $1
  AND scope_level = 'change_request' AND scope_id = $changeRequestId;

-- If null:
SELECT agent_id FROM agent_execution.activity_agents
WHERE activity_type = $1
  AND scope_level = 'repository' AND scope_id = $repositoryId;

-- If null:
SELECT agent_id FROM agent_execution.activity_agents
WHERE activity_type = $1
  AND scope_level = 'customer' AND scope_id = $customerId;

-- If null:
SELECT agent_id FROM agent_execution.activity_agents
WHERE activity_type = $1
  AND scope_level = 'client' AND scope_id = $clientId;

-- If null:
SELECT agent_id FROM agent_execution.activity_agents
WHERE activity_type = $1
  AND scope_level = 'global' AND scope_id IS NULL;
```

This is a single query with `ORDER BY` on scope priority, `LIMIT 1`:

```sql
SELECT aa.agent_id, aa.scope_level, a.agent_type, a.config
FROM activity_agents aa
JOIN agents a ON a.id = aa.agent_id
WHERE aa.activity_type = $1
  AND (
    (aa.scope_level = 'change_request' AND aa.scope_id = $2) OR
    (aa.scope_level = 'repository'     AND aa.scope_id = $3) OR
    (aa.scope_level = 'customer'       AND aa.scope_id = $4) OR
    (aa.scope_level = 'client'         AND aa.scope_id = $5) OR
    (aa.scope_level = 'global'         AND aa.scope_id IS NULL)
  )
ORDER BY
  CASE aa.scope_level
    WHEN 'change_request' THEN 1
    WHEN 'repository'     THEN 2
    WHEN 'customer'       THEN 3
    WHEN 'client'         THEN 4
    WHEN 'global'         THEN 5
  END
LIMIT 1;
```

### 5.4 The `executeActivityWithRetry` Helper

Used by workflows to run an activity and handle the retry/blocked pattern:

```typescript
async function executeActivityWithRetry(
  state: CrWorkflowState | null,
  params: ActivityExecutionParams,
): Promise<ActivityExecutionResult> {
  const result = await wf.executeActivity(executeAgentActivity, {
    args: [params],
    // From the CR's frozen settings: workflow.agentStep.startToCloseTimeoutMs
    // (default 2 h) and workflow.agentStep.heartbeatTimeoutMs (default 90 s).
    startToCloseTimeout: frozen.startToCloseTimeoutMs,
    heartbeatTimeout: frozen.heartbeatTimeoutMs,
  });

  // The agent handles its own 3 retries internally.
  // If we get here with 'blocked', it means all retries exhausted.
  if (result.status === 'blocked') {
    // Publish blocker notification
    await wf.executeActivity(publishEvent, {
      args: [{
        type: 'cr.activity.blocked',
        changeRequestId: params.changeRequestId,
        activityType: params.activityType,
        error: result.error,
      }],
      startToCloseTimeout: '10s',
    });
  }

  return result;
}
```

---

## 6. Gate Cycle Pattern

A gate cycle is the generic "producer → validators → revise" loop. Today's design review, plan review, and code review are all instances of the 1-validator case. The pattern accepts N validators so a future step can require, e.g., `architecture_review + security_review + cost_review` to all approve before proceeding.

### 6.1 Gate Cycle Interface

```typescript
interface GateCycleParams {
  producerActivityType: string;          // e.g. 'solution_architect'
  validatorActivityTypes: string[];      // 1+ entries; all must approve
  changeRequestId: string;
  scopeContext: ScopeContext;
  maxCycles: number;                     // default: 3
  onBlocked?: () => Promise<void>;       // callback when max cycles exceeded
  approvalPolicy?: 'all' | 'majority';   // default: 'all'
}

interface GateCycleResult {
  status: 'approved' | 'blocked';
  cyclesUsed: number;
  accumulatedComments: string[];   // tagged by validator
  validatorDecisions: Array<{ activityType: string; decision: 'approved' | 'rejected'; comments: string }>;
}
```

### 6.2 Gate Cycle Flow

The four declared levels pin finding protocol 2 on first gate entry. A cursor with no pin
keeps its original rules, regardless of the text or shape of a finding ID. A grant releases
the wait; the workflow enters the step before assigning another attempt. Resume reads the
exact accepted revision, not the newest record at the advanced cycle. A failed dispatch
without a new attempt has no record to attribute to the previous reviewer.

```
Cycle 1:
  ┌──────────────┐
  │  Producer    │  (produces / revises artifact)
  └──────┬───────┘
         ▼
  ┌─────────────────────────────────────────────┐
  │  Run validators 1..N in parallel            │
  │  Each returns { decision, comments }        │
  └──────┬──────────────────────────────────────┘
         │
         ▼
  approvalPolicy satisfied?
   ├── yes ─► Proceed
   └── no  ─► accumulate rejection comments, loop to producer
         │
         ▼
  ... up to maxCycles ...
         │
         ▼
  ┌──────────────┐
  │   BLOCKED    │  → notification → wait for human intervention
  └──────────────┘
```

The MVP-default Workflow Definition uses 1-validator gate cycles, which behaves identically to the previous Review Cycle.

#### 6.2.1 Verify, then review (`verify-before-review`)

A gate that holds both a **verifier** (a deterministic check — `classifyValidator` in `change-requests/core/domain/false-success-guard.ts`; today `local_verification`, on the phase gate at every level) and a **reviewer** runs them in order, not in one `Promise.all` (`_plans/pipeline-efficiency.md` #10; `runValidators` → `verifyThenReview` in `change-requests/infrastructure/temporal/workflows/shared-steps.ts`):

- **The verifiers run first.** If every one of them approved, the reviewers run, in parallel as before.
- **A verification that did not pass skips the review for that cycle.** The cycle is judged on the validators that ran: a failed verification is a rejection the producer revises against (its `[cycle N][local_verification]` comment is the failing commands and their output), and — carrying no structured verdict — it is a must-fix, so it never passes on exhaustion. A verifier with no verdict parks the gate, as a lone no-verdict always has; one whose environment broke (`blocked`) parks it with that reason. A round whose reviewers were left out is never an approval, whatever the `approvalPolicy`. The `cr.gate.cycle.iterated` event of such a round names `validators` (the ones that ran, matching `decisions`) and `skipped`.
- **Why.** The cycle goes back to the developer anyway, and a phase review is 15–16 minutes. A reviewer that does run starts from a passed verification, and the gate history tells it so (§6.5).
- **Replay.** Guarded by `wf.patched('verify-before-review')`, asked only by a gate that holds both kinds — every other gate, and every history of one, records no marker. A history recorded before the marker keeps the parallel order.
- **G3 (the false-success guard, `flagFalseSuccess`)** flags a reviewer approving while a verifier rejects in the same cycle. Under the marker it cannot fire — a reviewer never runs beside a failed verification, so what G3 watched for is prevented by the order itself. It stays for histories recorded before the marker.
- **The UI** reads a reviewer with no record in a round whose system check failed as `not run — checks failed` (`skippedBehindCheck`, `apps/web/src/change-requests/lib/gateValidators.ts`), not as a missing verdict.

#### 6.2.1a Whose failure a red check is (`check-failure-attribution-from-evidence`)

A check that fails on its own — not timed out, not an environment failure, not a lockfile mismatch — is attributed from evidence, not from its output. The verification policy decides (`findingOf` in `change-requests/core/domain/verification-policy.ts`); `change-requests/core/verification/failure-evidence.ts` gathers the evidence and decides nothing; the evidence is recorded on the check itself (`VerificationCheck.evidence`), so a stored result reads the same wherever it is interpreted again.

| Evidence | Finding | What happens |
|---|---|---|
| The same command passes on its second run on the same tree | none — the check is replaced by its second run, the first failure kept on it as `flaky` | The gate passes; the step's report and a `verification.flaky` warn line name the tests |
| It passes on its second run, and a failing test's file is one the change request changed | `candidate` / `repair_here` | Back to the developer |
| It fails twice and passes on the current base | `candidate` / `repair_here` (`verification.change_failed`) | Back to the developer, inside the accepted plan's work: the phase's at a phase gate, every phase's at the merge gate (the final fix's own scope once a final fix exists) |
| It fails twice and the base fails it too, on the same tests | `baseline` / `environment_recovery` (`verification.baseline_failed`) | Parks once, naming the base commit, the command and the failing tests: fix the target branch, update the base, resume |
| It fails twice and the base fails it on other tests only | `candidate` / `repair_here` | Back to the developer, naming the tests that are its own |
| The evidence could not be had — the second run timed out or did not start, the base could not be checked or moved meanwhile | `unknown` / `diagnose` (`verification.attribution_unknown`) | Parks, the reason saying which evidence is missing |

- **The second run** is that one command (or that one required script, with its manifest and owner) with no install, under the same limits. It is a diagnostic repeat only when the full inputs stay fixed through both runs.
- **Workspace identity.** Use the device, inode and creation time of the checkout's `.git` entry. For a linked worktree also hash the pointer file so an in-place redirect counts as a change. Permission changes alone do not replace a workspace. Source and declared inputs are checked separately.
- **Input changes.** Compare the full key for reuse. For diagnosis, compare opaque per-field digests: source and declared files take precedence over policy (commands, installation, package manager, settings) and execution environment (workspace, environment file, Node, platform). Preserve the original test output. A changed or unreadable fingerprint after execution invalidates even a passing result. A different workspace *between* runs is a cache miss, not evidence of an edit during either run.
- **Recovery.** A gate may refresh verification once for the same delivery when only the environment or policy changed. Record the first change before dispatch, bypass cached passes, resolve current commands and retain the required scripts. This does not spend a review round. Keep independent findings. Stop on further instability, unknown differences or changed delivery, and never carry a prior human acceptance to a different binding. A fresh run is not a diagnostic repeat and cannot by itself establish a flake.
- **The base** is asked only by `local_verification`, and only for a check that failed twice. The stored `baseVerification` fact answers when it is for the change request's current `baseSha`, was judged by today's checks (`checksKey`) and ran that command; otherwise the command runs in a detached checkout of the base commit (`IGitService.openBaseCheckout`, at `<crKey>.base`, removed after the run and swept by `removeWorktree`), with its own install. That result is evidence on this run only; the `baseVerification` fact stays `base_verification`'s. With no test names on a side, the command itself is compared.
- **The developer's completion check** gathers the second run only, so a check that passes on its second run costs no follow-up turn; a check that fails twice there stays the developer's to diagnose in its session, as before. Its time budget (`verificationBudgetMs`) allows one more run of the longest command.
- **Cost.** A second run happens only after a failure; a base run only after two failures with no stored result for that command.

The reviewer's own `run_check` (§6.5) runs the repository's `typecheck`, `lint` and `test` scripts through the package manager its lockfile names — the detection `local_verification` uses (`VerifyOptions.scripts`); a script the repository lacks returns a result saying so and nothing runs. Every `run_check` is guarded (`VerifyOptions.undoWrites`, `change-requests/infrastructure/git/worktree-write-guard.ts`): the worktree's `git status --porcelain --untracked-files=all` is read before and after, a file the check created is removed, a committed file it changed is checked out, an uncommitted change it touched gets its earlier bytes back, and each is named in the tool's result. Files git ignores are left alone.

#### 6.2.2 One reviewer per level; the concern lenses are gone

The design gate names **one reviewer per level** (`step-tables.ts`): `design_review_l1`, `_l2` or `_l3` — as the plan gate names `plan_review_l<n>` and the phase gate `code_review_l<n>` beside its verifier (`_plans/obligation-list-review-and-scoped-revision.md`, Phase 1). The reviewer judges the doer's obligation list at its own level: each obligation it owes is confirmed, with the locator it checked, or disputed, with what is missing and what would make it hold (`toHold`). Approval also requires the applicable declared completion conditions (§6.6.11); prepared system reasons remain separate from model findings and do not invent ledger obligations. A review submit is attestations, disputes and a verdict; an agent reviewer's question, in-scope suggestion or `questions[]` entry is refused at submit, and every disputed obligation on a send-back carries a blocking finding with `toHold` and an anchor ([document-driven-governance.md, Attestation and the verdict](./features/document-driven-governance.md#attestation-and-the-verdict)). Who the reviewer is — one agent, of the other vendor from the doer by default — is [mvp_design_agent_system.md §7, Reviewers](./mvp_design_agent_system.md#reviewers--one-per-level-on-the-obligation-list).

- **The old review flow is removed** (the plan's Phase 5): the three concern lenses (`pickLenses`, the `lenses-by-change` marker, their prompts), review panels for reviews (§6.2.3), the questions round (`answer_review_questions`), review threads and the L3 refuter (`refutation`). What a lens checked is kept only where a repository's `_rogo/` documents state it as an obligation. The five retired types are dead (`DEAD_ACTIVITY_TYPES`, `activities/dead-levels/definitions.ts`): migration `20261017120000_retire_old_review_flow_activities` deleted their assignments at every scope, and the seed (`ensureGlobalDefaults`) skips a `live: false` type, so a boot does not bring them back. Their `activities` rows stay — past records name them.
- **A breaking workflow change.** The removal bumped `WORKFLOW_VERSION` (to 8; CLAUDE.md "Workflow code edits" rule 4) and dropped its markers — `lenses-by-change`, `activity-panel` and the ops-documents, questions and escalation markers; the replay corpus was recaptured, and `gate-lenses-by-change` and `gate-activity-panel`, which cannot be, were retired. A CR in flight at the release stays on the old queue, stranded by the deploy's `--force`; nothing drains it. Every CR on the current queue froze a definition with no lens, and its reviewers are held to the review submit rule.
- **History.** Past CRs' design gates show lens rounds. The readers of the current tables recognise the retired lens validators (`RETIRED_GATE_VALIDATORS` in `step-tables.ts`, put back into a past CR's definition where its records name one — `pipeline/retired-validators-run.ts`; never read by the workflow), so those rounds keep their gate position and history (`gatePositionOf` in `change-requests/core/gate-history/gate.ts`, `review-protocol/roster.ts`, `decide/gate-ledger/outcomes.ts`), the gate ledger reads a lens record as a verdict through its deliverables-roster entry, and the UI still reads a lens a round left out as `not needed — <reason>`.

How a lens round ran, as past records show it. The design gate at L2 and L3 named four reviewers: the level's own read (`design_review_l2` / `_l3`) plus three single-concern lenses — `design_review_cost`, `design_review_security`, `design_review_ops`. Each round ran the level reviewer and only the lenses the change needed (`_plans/pipeline-efficiency.md` #8), read from the design triage's and the design's payloads and the code map's declarations; when unsure, every lens ran, and a lens asked once was asked again in every later round:

| lens | ran when the change had … |
|---|---|
| cost | a dependency named in a failure analysis (an external call), a capacity analysis (volume, storage growth), a `performance` risk, a decision tagged `cost`/`performance`/`dependencies`/`integration`/… |
| security | an interface change (an input surface), a `security` risk, a threat model, an area the code map declares `sensitivity` above `normal`, a decision tagged `security`/`authn-authz`/`secrets`/`privacy`/… |
| ops | a `migration` or `compatibility` risk, a data-model change (storage), a one-way decision (rollback), a failure analysis, an area the code map declares a `contractSurface`, a decision tagged `persistence`/`reliability`/`observability`/… |
| every lens | an area the code map declares `risk: high` or `rigor: full` |

A round that left a lens out published `cr.gate.lens_skipped` (Appendix C) and passed `skippedLenses` in every validator call's parameters, which the record keeps (`inputData.parameters`); its `cr.gate.cycle.iterated` named the `validators` that ran and the `lensesSkipped`. The UI reads the reason off the round's records: the lens's rail row says `not needed — <reason>`, the gate summary `not needed`, and the gate is neither blocked nor held short of green by it (`leftOutOfRound` / `lensSkipReason`, `apps/web/src/change-requests/lib/gateValidators.ts`). The run audit counts each left-out lens (`gate_lens_skipped`, `gates-bypassed.ts`).

#### 6.2.3 Panels — one step, several agents

A step whose assignment row carries members runs as a **panel**: every member does the step on its own, in parallel, then one consolidator — the row's agent — merges their outputs into the step's one output (`_plans/review-panels.md`; what a panel is, the consolidate mode, the disposition rule and the independence rule are [mvp_design_agent_system.md §7, Panels](./mvp_design_agent_system.md#panels--one-step-several-agents)). Everything after the call reads the consolidator's result as it reads a single agent's: `decisions[i]` stays one per validator, and the approval policy, the must-fix veto, the comments to the producer and the park are unchanged.

**The design panel is the one panel that runs** (`_plans/mvp-rework/09-design-panel.md`): `solution_architect` and `detailed_design`, under the `design-panel` marker (below). A review runs one reviewer (`_plans/obligation-list-review-and-scoped-revision.md`, Phase 1): a new review panel is refused when the assignment is saved (422 `PANEL_REFUSED`), and a review panel saved before, at any scope, runs as its consolidator alone, the row's `agentId` (`resolvePanels` answers `single` for a type whose contract reviews, `reviewsByContract` in `change-requests/core/activities/review-panel.ts`). The review panels' own code went with the old review flow (Phase 5): the review contracts' consolidate modes and `panel-member.ts`, the review-only panel modules, the members' check workspaces. So the panel-capable set (`PANEL_CAPABLE_ACTIVITIES`) holds the two designs and test determination, and so does the workflow's frozen copy (`PANEL_CAPABLE_BY_MARKER = {'design-panel': {solution_architect, detailed_design}, 'test-determination-panel': {test_determination}}`; a marker's set is never edited after it ships): the `activity-panel` marker guarded the review types only and went with the version bump (§6.2.2). The machinery below — `callStep`, `runPanel`, the consolidate mode, the disposition rule — serves the design panel. Past CRs' L2 and L3 reviews ran as panels; their member records (`~m<k>`) and dispositions read as described here.

- **One helper.** Every agent call of a step goes through `callStep` (`shared-steps.ts`): a gate's validators (`runValidators`), a plain step (`runActivity`) and a producer's revise turn (`runProducerRetry`). No resolution, or `single`, is the one `callOne`; `refused` runs nothing and returns a blocked result naming the reason, which parks the step; `panel` runs `runPanel`.
- **Resolved once per round, at the gate's level.** A gate round makes one `resolvePanels` activity call for its panel-capable steps (a verifier never panels) at the gate's **effective** level (`effective.assurance`, which can rise above the triage's), and binds the answer for the round: the assignment row, the consolidator, the ordered members. A plain step resolves at the level a gate on the same state would run at; a revise turn at its gate's. `resolvePanels` reads only and never throws (`agent-execution/core/assignments/resolve-panels.ts`): a configuration it cannot run, or one it could not read, comes back `refused` with the reason. A refused reviewer parks the gate before anyone in the round runs. With no panel-capable type, no round calls it.
- **`runPanel`** takes the step id and cycle explicitly — never the gate state the last gate left on `state`. The members run in parallel through `callOne` with `panel: {role: 'member', key, agentId}`, each under its own step id `<step>--<type>~m<k>`, inside a `CancellationScope` the panel owns, proxied so that a cancel waits for the run to stop (`WAIT_CANCELLATION_COMPLETED`). Then the consolidator runs with `panel: {role: 'consolidator', …}` from the bound panel — its agent, row and level, and the members' record ids — never resolved again. It runs on unanimous approval too.
- **A member stops the panel.** The first member with no verdict, or a blocked one, cancels the others, and every member is settled before the step reads why: no consolidator runs, the result names the member (`… panel member m2 produced no verdict: …`), a gate parks on it as on a lone no-verdict (or a blocked single run), a plain step fails as a failed single run does. A redo requested while the members run stops them too; one pending when they finish stops the panel before its consolidator. A delivery that lands after the stop is not used.
- **Member records stay out.** The members' record ids travel on a channel of their own and never join the step's `activityRecordIds`, so a parked gate's `ParkedGate.activityRecordIds` — and an override, which writes into those records' folders — name the consolidator's record only. The consolidator's record names its members (`inputData.panel.memberRecordIds`).
- **A panel producer** revises the way its contract says (`Panel.reviseBy`): `panel` — every member revises against the comments, and the consolidator merges again; `consolidator` — the bound consolidator alone, from the same binding (never a second resolution), handed the members of the producer's most recent panel run in this gate. The design's is `consolidator`, and its panel runs as a plain step before its gate, so the gate holds no panel run of it: the revise is the consolidator as a single doer, on the failed list, with no members and no disposition (its record keeps `inputData.panel.role = 'consolidator'` with empty `memberRecordIds`).
- **Members kept across a park** (the design panel, under its marker). When the design step parks — its consolidator failed, or a person stepped into it (04) — `runActivityAsPanel` keeps the members whose result was `success`, `{key, agentId, recordId}`, on `CoreState.panelCarry` (per step index; plain workflow state, no commands). The next attempt runs only the members without a kept record — a kept one counts only while both its key and its agent match the panel bound for that attempt, so a replaced, moved or added seat runs — and hands the consolidator kept and new records in panel order. A success clears the step's entry; a redo clears the map. A phase step keeps none.
- **The consolidator asks** (05, `step-asks-person`). A consolidator's run that asks the person comes back `waiting` with an ask; `settle` waits on the step key and calls the consolidator again with `answerTo` — the same call input, so the same seat and the same member records: no member runs again, and no carry is needed. The step's `activityRecordIds` names the asking attempts beside the one that delivered.
- **Replay.** A panel-capable activity asks a marker of its own, keyed to a **frozen** set — a literal in workflow code (`PANEL_CAPABLE_BY_MARKER` in `shared-steps.ts`; a spec pins every set inside the live `PANEL_CAPABLE_ACTIVITIES`), never the live constant — so a history recorded before the marker never calls `resolvePanels` and runs every step's one agent as recorded. A type joining an existing marker's set would send a history recorded under that marker down the panel path, so the next panel-capable activity (the design, the plan) adds its own marker, its own frozen set and its own replay fixture. Today the map holds `design-panel`, the two designs' frozen set: a history from before it runs the design's one agent; its own fixture, `design-panel.json`, was captured from the former `design-panel.e2e.spec.ts`, whose behaviour is now `test/sim/design-panel.sim.spec.ts` (fixtures README).

### 6.3 Gate Cycle Implementation

The sketch below describes ordinary dispatch. In the durable implementation, a refusal stays
with its author. Mandatory checks and upstream corrections take precedence. A reviewer who
maintains a dispute or reports a missing dependency after the doer's response gives the
operator both positions. The specific finding waits without a charge. A fresh, authorized
`decide_finding` answer can require repair or accept a dispute; a dependency must be resolved
before repair. The answer is tied to the generation, park, origin and delivery. Re-evaluate
siblings and checks; never mark the gate passed on the strength of an answer. Whole-gate
override remains separate. Only actual review and check attempts spend their respective
allowances. Completion eligibility belongs to `assessCompletion`.

```typescript
async function executeGateCycle(
  state: CrWorkflowState | null,
  params: GateCycleParams,
): Promise<GateCycleResult> {
  const accumulatedComments: string[] = [];
  const validatorDecisions: GateCycleResult['validatorDecisions'] = [];
  const policy = params.approvalPolicy ?? 'all';
  let cyclesUsed = 0;

  for (let cycle = 0; cycle < params.maxCycles; cycle++) {
    cyclesUsed++;

    // Run all validators (parallel for N > 1; sequential is fine for MVP default of N=1)
    const validatorResults = await Promise.all(
      params.validatorActivityTypes.map((vtype) =>
        executeActivityWithRetry(state, {
          activityType: vtype,
          changeRequestId: params.changeRequestId,
          scopeContext: params.scopeContext,
          inputData: { cycle: cyclesUsed },
        }),
      ),
    );

    // Propagate if any validator itself is blocked (retries exhausted)
    const blocked = validatorResults.find((r) => r.status === 'blocked');
    if (blocked) {
      await params.onBlocked?.();
      return { status: 'blocked', cyclesUsed, accumulatedComments, validatorDecisions };
    }

    const decisions = validatorResults.map((r, i) => ({
      activityType: params.validatorActivityTypes[i],
      decision: r.outputData.decision as 'approved' | 'rejected',
      comments: (r.outputData.comments as string) ?? '',
    }));
    validatorDecisions.push(...decisions);

    const approved =
      policy === 'all'
        ? decisions.every((d) => d.decision === 'approved')
        : decisions.filter((d) => d.decision === 'approved').length > decisions.length / 2;

    if (approved) {
      return { status: 'approved', cyclesUsed, accumulatedComments, validatorDecisions };
    }

    // Rejected by at least one (or majority) — accumulate comments
    for (const d of decisions.filter((d) => d.decision === 'rejected')) {
      accumulatedComments.push(`[Cycle ${cyclesUsed}][${d.activityType}] ${d.comments}`);
    }

    if (cycle === params.maxCycles - 1) break;

    // Re-execute producer with accumulated feedback
    const reviseResult = await executeActivityWithRetry(state, {
      activityType: params.producerActivityType,
      changeRequestId: params.changeRequestId,
      scopeContext: params.scopeContext,
      priorComments: accumulatedComments,
      inputData: { revisionCycle: cyclesUsed },
    });

    if (reviseResult.status === 'blocked') {
      await params.onBlocked?.();
      return { status: 'blocked', cyclesUsed, accumulatedComments, validatorDecisions };
    }
  }

  await params.onBlocked?.();
  await wf.executeActivity(publishEvent, {
    args: [{
      type: 'cr.gate.max_cycles',
      changeRequestId: params.changeRequestId,
      producerActivityType: params.producerActivityType,
      validatorActivityTypes: params.validatorActivityTypes,
      cyclesUsed,
      accumulatedComments,
    }],
    startToCloseTimeout: '10s',
  });

  return { status: 'blocked', cyclesUsed, accumulatedComments, validatorDecisions };
}
```

### 6.4 Comment Accumulation and the Failed List

The actionable list is separate from the accumulated comment history. Keep the latter
for events, historical prompts and diagnosis. A versioned revise brief gives the doer one
set of instructions, not every past rejection as another task.

**The failed list** sits beside it (`_plans/obligation-list-review-and-scoped-revision.md`, Phase 2): what the round that failed failed on, as data, one entry per repair — `FailedEntry` in `change-requests/core/review-protocol/failed-list.ts`, pure and zod-free because the workflow imports it.

| `source` | one entry per | carries |
|---|---|---|
| `reviewer` | blocking finding on a disputed obligation, per reviewer record | `reviewer`; `producer`, the attested key (`solution_architect`, `developer@phase-2`); `obligationId`; `ledgerDigest`, the list digest it attested; `deliveryRecordId`, the producer delivery it reviewed; `reason`, its dispute row's; and `toHold`, `anchor` and `findingId` of the blocking finding naming it |
| `verifier` | failed verification | `reviewer` (`local_verification`), `recordId`, `output` (the failing commands and their output), `files` (the repo-relative paths that output names, parsed conservatively, at most 50) |
| `person` | comment of a person's send-back | `reviewer` (the validator the person answered for), `recordId`, `comment`, `anchor`, `toHold` — a structured verdict's comments, findings or issues one by one; a plain one's whole text; a one-click send-back with neither is one entry, `sent back without comments` |

- **Same id, two producers, two entries.** A code review attests the design, plan and developer lists; an id disputed on two of them is two entries. A dispute is joined to its blocking finding the way the ledger rule joins them: by producer and obligation, or by the id alone where only one attested list carries it. A dispute aimed at an upstream producer (a code review disputing a design obligation) is handed to the current doer to fix in its own work; the upstream producer's answers are not rewritten.
- **Stamped by the reviewer.** An agent reviewer's own disputes are stamped on its output as `outputData.failedList` by `outputOf` (`change-requests/core/structured-contract/obligations.ts`): its entries on a send-back, `[]` on any other verdict, the delivery ids from the review protocol's deliveries. A hosted session's verdict is stamped the same way. A person's verdict (`submittedBy: 'person'`) carries none; the round reads its comments.
- **Built for the round.** After a rejected round `runSingleCycle` builds the round's list with `failedListOfRound` from the rejecting validators' outputs already in hand, in the gate's order: a stamped list (each entry named for the validator that ran), a failed verification's entry (`shape: 'system_result'`), a person's entries (`byPerson`, set when the verdict slot answered a `waiting` step). A rejection with none of them — an output no ledger capability stamped, or one recorded before the stamp — adds no entry; its comments still reach the doer through `accumulated`. Under verify-before-review a failed verification is the round's only rejection (§6.2.1), so its list is that one entry. Only current check failures are replaced. Every unanswered origin survives check-only rounds and restarts. A legacy cursor retains its earlier replacement semantics.
- **Handed to the next doer.** The producer's revise turn is called with `failedList` beside `priorComments`, by the same hops (`callStep` / `callOne` → the execute input → `GatherContextParams` → `AgentContext.failedList`); a panel producer's runs carry it as they carry the comments. Its prompt gets a `failed_list` section — `## Failed list (fix every entry)`, each entry with its reason, `To hold:` and `Where:`, a verification's output fenced with the files it names — after the cycle brief, before `## Review Comments`. Validators are handed none.
- **Recorded.** The executor writes the list to the revise record's `inputData.failedList`, and the round's `cr.gate.cycle.iterated` carries it as `failedList` — both only when it holds an entry.
- **Replay.** The `gate-finding-protocol-v2` marker precedes the first versioned budget write. The stored revision controls all later dispatches and the run part identifies the accepted layout. No historical record is rewritten.
- **The CR page.** The gate cycles tab draws a rejected cycle's list under its spine (`GateCycleView.tsx`; one entry is `FailedEntry.tsx`), read from the next cycle's doer record (`inputData.failedList`, the round's whole list) or, until that record exists, from the rejecting reviewers' stamps — their disputes only, and it says so (`roundFailedList`, `gateCycleModel.ts`). On a doer's card the obligation ledger (`ObligationLedger.tsx`) shows the list of the round that judged that run: a reviewer's dispute of a row on its list marks the row failed, with the reason and `toHold`; every other entry — a verification's output (folded), a person's comment, a dispute on another producer's list — is a row of its own below the list. A review's card marks the rows its own stamp disputes. A record from before the failed list shows none.
- **Proved hermetically.** The Null agent's `dispute` scenario, beside `minimal` and `full` (`ContractScenario`, `change-requests/core/structured-contract/contract.ts`): the design, plan and code reviews (`null-payload.ts` in each) dispute one owed `must` in their gate's first cycle, with a blocking finding carrying `toHold` and an anchor, and approve from the second; a contract that does not declare it runs `full` (`scenarioFor`), so one Null agent carrying it can take a whole run. The code review also declares `fix`: where its session may fix, it adds a line to a delivered file and submits a revision in the first turn, and approves from the second (`code-review/null-fix.ts`). `sample-repo` owes one `must` at each gate — `rule.entry-point-named` to the designer and planner, `rule.logger-only` to the developer (`scripts/make-fixture-repo.sh`). `test/sim/gate-dispute.sim.spec.ts` runs every gate of the real default definitions on the real `crWorkflow` with each review disputing one owed `must` in its first cycle, and asserts, per gate, cycle 1 rejected and cycle 2 approved, and that the CR completes; the reviewer's one stamped entry and the revise record's list are `test/unit/change-requests/null-dispute-scenario.spec.ts` and `revise-input-baseline.spec.ts`.

#### 6.4.1 The next doer fixes the previous work (revise)

A fresh session revises the accepted base by record and digest. Under protocol 2 the
envelope has one `responses` row per origin (up to 100). A fixed response supplies proof
and the changed parts linked by `fixes`. A dispute supplies counterevidence; a blocked
response identifies the missing decision, access or dependency. Neither requires an edit.
One part may address multiple origins. Scope and re-attestation still apply to every edit.

- **When a run is a revise.** Its own record carries a failed list (`inputData.failedList`, §6.4) AND the gate holds a previous accepted delivery of this doer at this gate run — the latest, in finish order, from the protocol state's deliveries (`gateDeliveriesOf`; a superseded record and the run itself are left out). `reviseBaseOf` (`change-requests/core/review-protocol/revise-run.ts`) decides it, read alike by the engine (`prepareActivity` → the gate context) and the context gatherer (the prompt), so the base the prompt names is the base the merge holds the envelope to. Cycle 1, a redo's first run and a run with no prior delivery are not revises and submit whole, as before.
- **The variant.** A doer whose adapter can `apply` edits is built as its revise variant (`reviseVariantOf`, `structured-contract/revise-merge.ts`) through `contractForRun(id, crId, readFrozen, { revise })` → `forSettings(frozen, run)`, so it honours the CR's frozen caps. The headless run and a person's brief set `revise` from the execute input's failed list, a hosted session and the finalizer from the run's own record. The variant's advertised tool schema and file schema are the envelope, its submit tool's description opens with the revise, and the schema section prints the whole payload's shape beside it, as the shape of each part's value; `schema`, `storedSchema`, the gate and `toOutput` stay the contract's own. A run built as the variant whose engine finds no base logs `revise.no_base` and takes a whole payload.
- **The base.** `ReviseBase` (`review-protocol/revise-base.ts`), carried on the gate context under `revise` — every doer contract's `buildGateContext` copies `GateContextInput.revise` there, and the rules read it structurally (`reviseOf`), never a contract's context type. Pure and sync once built:

  | field | what it is |
  |---|---|
  | `baseRecordId` | the previous accepted delivery's activity record id |
  | `baseDigest` | the base's saved payload fingerprint (`delivered.payloadDigest`, §6.6.4); on a record written before the writer saved one, `payloadDigest` of its stored payload — sha256 of canonical JSON (keys sorted, `undefined` dropped), 16 hex (`shared/core/domain/content-digest.ts`) |
  | `basePayload` | the stored payload, parsed with `storedSchema ?? schema` |
  | `failedList` | the run's failed list (§6.4) |
  | `baseValidationRecord` | the base output's stamped `validationRecord` — the judge's seed ([document-driven-governance](features/document-driven-governance.md#a-revise--answers-carried-judgements-kept)) |
  | `baseTree` | code: the tree the base delivered (`delivered.deliveredTree`, read through the reader); null or absent when none was stamped |
  | `treeExclude` | code: the delivery-only paths (§6.6.8) the tree now is taken without, so the base's tree and the tree now are compared alike |

- **The prompt.** A `revise_brief` section, right after the failed list and before `## Review Comments` (`output-parsers.ts`): `## Your previous work (fix on top of it)` (`renderReviseBrief`, `revise-run.ts`) — the base record, its documents on the branch (ADRs left out), the failed entry ids in the list's order (`failedEntryId`, `failed-list.ts`: `reviewer:<producer>:<obligationId>`, else `<source>:<reviewer>:<position>`), the exact `base` to send, how to write `edits`, `fixes` and the answers, the parts in bounds (`partsInBounds`, a `component *` pattern expanded against the base), every part of the previous work, and the in-bounds parts' current values (`partValue`, 24,000 characters at most; a longer one is pointed at its document). A doer that cannot `apply` is told to resubmit its whole payload, changing only what the failed entries need. Each role prompt teaches the same under **When you revise** (`_docs/prompts/solution_architect.md`, `release_planner.md`, `developer.md`).
- **The envelope.** `reviseEnvelopeShape` (`@rogo/api-schemas`, `change-requests/review-protocol.ts`), spread by each doer's revise schema (`reviseDesignSchema`, `reviseReleasePlanSchema`, `reviseFileChangesSchema`) beside the protocol fields its whole submit carries:
  - `base: { recordId, digest }` — exactly the gate context's;
  - `edits` — `replace` (the part's whole new value) · `insert` (a new part, `after` an existing one) · `delete` · `order` (a list's parts in their new order), each on one part;
  - `fixes` — one `{ part, entries, reason }` per edited part: the failed entry ids it fixes, and why. It stays on the stored payload (`reviseFixesField`), where the scope rule reads it;
  - the answers — only the `documentConformance` rows it changes; every other protocol field as the whole submit has it.
- **The parts.** One vocabulary per contract, shared by `partsOf`, `apply`, `partValue` and `whatChanged` (`DoerProtocolAdapter`, `review-protocol/adapter.ts`), so what a revise edits is what the scope rule sees change. The edit semantics of a keyed list — replace, insert after, delete, order, a fixed lead — are one implementation (`applyToList`, `review-protocol/part-list.ts`), so they cannot differ from one doer to the next. The protocol's own fields, the answers and what Rogo derives are never parts; an edit naming one is told to send it as the envelope's own field.

  | doer | parts (`activities/<doer>/parts.ts`) |
  |---|---|
  | design (`solution-design`) | each top-level field compared whole (`context`, `goals`, …; `approach` is its summary and diagrams) · `narrative <slug>` per `###` sub-part of `approach.narrative` (a repeated heading `-2`, `-3`; the text before the first heading `narrative _lead`) · `component <key>` · `decision <id>` · `alternative <id>` |
  | plan (`release-plan`) | a phase by its id (`P2` — everything but its steps; a replace without `steps` keeps them) · a step as `<phase>.<step>` (`P2.S3`) · `summary`, `deviations`. `order` reorders `phases`, or one phase's steps on the phase |
  | developer | the `fileChanges` entry of each file, by path — a list Rogo derives from the phase's tree (`scope/phase-work.ts`, `developer/work-report.ts`, `reportVersion: 2`), never one the model writes. The work itself is the work tree, which already holds the previous delivery; `summary` is the envelope's own field, and accepted `steps` carry on a revise |

- **The merge — one place, every path.** `mergeRevise` (`change-requests/core/structured-contract/revise-merge.ts`), keyed on the doer side of the `reviewProtocol` capability with `apply`, never an activity type. Four outcomes: `whole` — a submission without `edits` passes unchanged; `merged` — the edits applied onto the gate context's base, the base's per-delivery fields dropped (`readyCheck`, `replies`, `weakestPoints`, `answers`, `fixes`), the envelope's protocol fields on top (`documentConformance` merged by `documentId`, then item `n`; every other field replaced), its `fixes` kept; `refused`; `invalid` — an envelope failing its own shape, a schema denial. Every path goes through it:
  - the submit tool — `mergedSubmission` (`build-config.ts`), after the envelope's own shape repairs and before the schema parse; a refusal is recorded with its code and thrown back to the model;
  - the engine, before the stored-schema parse — the Null host (a canned doer's `nullRevise` edits only the part its failed list names; a contract without one hands in its whole canned payload), finalize, file mode, and a person's or `user_session` `result.json`, which never passes `normalise`; a refusal is a `gate.decided` deny and an invalid outcome. A tool-driven host's draft already holds the merged payload, which passes as whole.

  A whole payload still passes on every path, so a person or a file-mode author may hand in a whole one. The complete payload is stored, so every existing consumer reads the delivery as before. Repeat submits — after a refusal, or in the ready turn — merge onto the same base, never onto the session's draft: every submit carries every edit.
- **Stale base and the other refusals.** `revise_stale_base` — the envelope's `base` is not the gate context's (the refusal names the right one); `revise_not_applied` — an edit names no part, or a part it cannot take; `revise_without_base` — an envelope on a run that is not a revise.
- **The carry.** Answers carry by merge: the stored ledger stays whole, and the answers delivered exactly as the base gave them are stamped `carriedAnswers: { from, obligations }` (`revise-carry.ts`). The judge's record is seeded from the base's, so an unchanged answer keeps its judgement ([document-driven-governance, "A revise"](features/document-driven-governance.md#a-revise--answers-carried-judgements-kept)).
- **The ready turn on a revise** (`completion/ready-for-review.ts`). One question per failed obligation the revise answers — every one, never capped — and one per part it edited against its base (which failed entry the edit fixes, whether the rest of the part still stands, the sentence changed); nothing else. The answer is the envelope again — the same `base`, every edit, the `fixes` rows, only the answer rows it changes — plus `readyCheck`; a doer that cannot `apply` resubmits whole. No question when it failed on no obligation and edited nothing.
- **Questions a step asks about itself** (`completion/step-questions.ts`, `StructuredContract.readyQuestionsOf`). A contract may add its own questions to the ready turn, asked before every other and never capped. The architect's (`solution-design/ready-questions.ts`) are one per risk it listed (`risk:<id>` — what did you try, and what happened) and one per assumption that stands in for a question to the owner (`guess:<n>`). Each issued question is kept in the validation record with its `subject` — the risk or the question in words, cut at 200 characters — so the CR page shows what was asked beside the answer; a record from before this shows the code alone. On a revise only a question that is new, or whose subject changed, is asked again.
- **Which seat may ask the owner, and what the others are told.** A seat can ask when its activity is in `workflow.askPerson.activities`, `workflow.askPerson.maxPerStep` is above 0, the host can deliver an ask, and it is not a panel member (`askPersonFor`, `personAskBound` in `engine.ts`). The question's wording follows the seat (`StepSeat.canAsk`, read from the bound tool itself — `PersonAskLatch.available` — so a spent budget and the one ask of a headless run count): a seat that can ask is told to ask now with `ask_person`; a seat that cannot is told to keep the question in `insteadOfAsking` of an assumption in its delivery, and the seat that takes the delivery on asks it — on a design panel, the consolidator. No seat is told to call a tool it does not have.
- **Asking after a submit.** An accepted submit normally closes `ask_person` for the run. While the step's own questions hold the submission in the ready turn (`stepQuestionsOpen`), an ask is still taken: the attempt ends on the ask over the submission, the step waits on its `ask` ticket, and the answer resumes the same session.
- **Trials** (`write_experiment`, `reset_experiment`, `view_screen`; `features/agent-tools/experiments.ts`). The architect and change request intake get a workspace of their own — a checkout of the pinned commit, apart from the change request's branch — to write a small test or a trial change and run it with `run_check`; `view_screen` pictures a screen where the repository names a screen command (`settings.verification.screenCommand`). Reviewers get `run_experiment` only, never the workspace tools. Every file written and every result of a check on it is kept with the step's work as `experiments` (`verification/experiment-log.ts`) and shown on the CR page under "What was tried"; nothing in the workspace is delivered as code. An architect whose change request an intake created in this repository also reads the other repositories that intake read, at the commits it pinned, under `_repositories/<name>/` (`scope/review-repositories.ts` owns the pins, the folder names and the prefix; `scope/working-reads.ts` picks the reader a contract gets).
- **What the owner approves** (`cr-intake/needs.ts`). For a Request, Bug or Tech debt proceeding as one change request, Rogo copies the analyst’s requirements into `needs` on submit. The owner approves the wording the architect receives. Requirement and criterion IDs stay intact. Only “Done when” IDs survive in `derivedFrom`. Code findings, rationale and change request constraints stay in intake. An eligible version missing `needs` must be submitted again (`mustBeSubmittedAgain`). Epics and reworks keep their existing handover.
- **The developer reports once, and Rogo keeps the books** (`_plans/engineering-judgment-and-review-session-continuity.md` 1–2). The developer is not asked the ready turn: after an accepted report it is asked once to review its own changes (`completion/self-review.ts`, `activities/developer/self-review.ts`), the accepted report is bound to the tree it described, and a tree that changed after it is never handed over unreported — the report is sent again. Its revise sends `base` and one answer per finding (`responses`: fixed, disputed or blocked, with proof) — no `edits`, no `fixes` rows and no file list (`workFromTree` on the doer adapter). A finding called fixed with an unchanged tree is refused; a file changed outside the cited ones is recorded for the reviewer (`TREE_REASON`) with the obligations whose answers cite it owed again, never refused.
- **A defect no obligation describes** (the same plan, 3). A code review under finding protocol 2 may block on a material defect in the change itself: a blocking finding with no `obligationId` and a `requirement` or `regression` basis, shown by code inspection or a reproduced failure (`verification`). It is a reviewer failed entry of the developer with `obligationId: null` and its `basis`, answered and closed like any finding; an approval over an open one is refused (`verdict_with_open_defect`). Only the code review contract declares it (`VerdictPolicy.defects`). Nit counts are gone from the review submit (`suppressedNitCount` stays readable on stored records); a nit is still refused from cycle 2.
- **The scope rule** (`review-protocol/revise-scope-rule.ts`), in `judgeGate` beside the ledger and protocol rules, so the submit tool and the engine judge alike; active only when the gate context carries `revise`.
  - *Changed:* `whatChanged(base, merged)`, minus the exempt fields; for a doer that `writesWorktree`, every path the tree changed against the base's delivered tree — both sides of a rename, never the self-reported `fileChanges` alone, so an unreported edit, a deletion and a rename are caught — except Rogo's own `_rogo/change-requests/` files, which the engine, the reviewers and `report_step` write between deliveries; and each obligation answer that changed (`answer <documentId>#<n>`, a row's own fields `answer <documentId>`; a `judgeReply` alone is no change).
  - *Permitted (the bounds):* `failedBoundsOf` (`revise-run.ts`), the one reading the prompt shares — a reviewer's finding's `target` part (verified-review-cycle 5.2), a reviewer's or a person's anchor through the adapter's `partsAt` against the base it was written on (a design section → the fields it renders, a plan anchor → the part, `file:line` → the file), the locator of the doer's own base answer to a disputed obligation, a verifier's `files`; and the disputed obligations' answers.
  - *Exempt:* the protocol fields (`replies`, `weakestPoints`, `answers`, `readyCheck`, `judgeReply`, `fixes`), the server-filled ones (`derivedRequirements`, `mustCoverEcho`), the developer's `steps` (reset every run); a fix the judge drove — an answer the independent judge called in this run, and the work its answers cite; an answer whose locator names a changed part (its line moved with the edit); a row's own fields when one of its items failed or was called by the judge.
  - *Out of bounds:* a changed part outside the bounds with a `fixes` row naming it — a reason, and only failed entry ids of this list — is accepted and stamped on the doer's record as `obligations.outOfBounds: [{ part, entries, reason, reowes }]` (a top-level `outOfBounds` on a record from before the delivery layout, §6.6.4). Its reviewer is shown each one under that producer's list (`render.ts`), with the obligations whose answers cite the part — owed again, whatever an earlier round confirmed (`reowedObligationIds`, `attestation-rule.ts`; under `review-and-ship.recheckScope: all` the reviewer attests the whole list every round anyway — under `failed`, the default since verified-review-cycle 5.6, these stay owed whatever it carries, [document-driven-governance.md, "What a reviewer re-checks"](features/document-driven-governance.md#what-a-reviewer-re-checks--review-and-shiprecheckscope)).
  - *Every edit names its findings* (verified-review-cycle 5.4: checkpoint N+1 is N plus edits, each mapped to a finding): every other changed part — inside the bounds, or every changed part when no entry carries a bound — needs a `fixes` row naming failed entry ids of this list, with a reason, for a doer that submits edits (`apply`). A changed answer is no edit here (a disputed obligation's answer names its own entry), nor a fix the judge drove, nor a planned step's status (`step <id>`, reported in `steps`).
  - *Refused:* a part outside with no such row — `revise_out_of_bounds`, one denial naming every unjustified part, what is permitted, the entry ids and the `fixes` rows that did not count; and a changed part no row names an entry for — `revise_edit_without_fixes`, one denial naming each. A person's delivery (`submittedBy: 'person'`) is never refused: its parts outside are stamped `changed by a person, with no reason given` and shown all the same.
  - *Unbounded* when no failed entry carries a bound (no target, no anchor that names a part, no answer locator, no file): nothing is outside and nothing is stamped `outOfBounds`; each edit still names the entries it fixes.
  - The rule stays pure: what it reads of the work is put on the gate context per submit by `withReviseWork` in `judgedGateContext` — the tree diff and the obligations the judge called in this run (`reviseWork`; calls carried from the base are not this run's). A diff that fails is logged and left unchecked (`treeChanges: null`), never a denial.
- **The delivered tree** (code). At delivery, inside the activity (`withDeliveredTree`, `activity-executor.ts`; finalize for a hosted or committed-file run, `contract-finalize.ts`), a doer that `writesWorktree` has its working tree snapshotted — untracked files included, ignored ones not, the delivery-only paths left out (§6.6.8); branch, index and files untouched — and pinned under `refs/rogo/delivered/<crId>/<recordId>` (`pinDeliveredTree` → `GitService.snapshotDeliveredTree`), the tree id stamped as the record's `delivered.deliveredTree` with the exclusion set's marker `delivered.treeExclusion` (a record from before the delivery layout has a top-level `deliveredTree`, read by the reader, §6.6.4). The changes stay uncommitted through the gate; `phase_committer` commits after it. The pin keeps the tree from `git gc` through every retry and redo, moves when the record delivers again, and goes with the CR's worktree (`removeWorktree`). A revise diffs the tree now (`snapshotWorkingTree`, with the same exclusion, `ReviseBase.treeExclude`) against it with `diffTrees` (`git diff-tree -r -M`), through the core port. A snapshot that fails is logged (`executor.delivered_tree.failed`) and left off; the rule then reads the reported files only.
- **The delivery reader.** What a gate's doer and reviewers delivered, and the round each belongs to, is read by `review-protocol/deliveries.ts` (`gateDeliveriesOf`, `protocolEntryOf`, `roundsOf`, `nextRound`, `supersededRecordIds`, with `ProtocolFinding` / `ProtocolAttestation`), beneath the cycle brief and the run history built over it (depcruise `review-deliveries-thread-free`); it outlived the review threads it was split out of (Phase 5). A record a later one supersedes — on a past CR, a reviewer's provisional verdict re-run after the questions round — is left out. The revise base reads only it.

### 6.5 Gate History — what each round sees of the earlier ones

Every run in a gate is a fresh session unless its role is frozen `resume` (`review-and-ship.sessions.<level>.<doer|reviewer>`, [code harness → From round to round](code-harness-architecture.md)); a resumed session is handed the same whole brief, so either way from cycle 2 on every producer and every reviewer of the three gates that cycle (design, plan, phase) opens with a `## Gate history — cycle <n> of <max>` section (`_plans/gate-cycle-history.md`). The phase gate's reviewers open with it from cycle 1 (see **This round's verification** below). It is built inside the activity, not by the workflow — the workflow still passes `priorComments` exactly as above, so the section itself needs no `wf.patched` and has no replay impact.

- **Source.** The step folders in Rogo's store (never committed, `_plans/cr-lands-as-one-commit.md`) — `steps/<gateStepId>--<type>/cycle-<n>/` plus the producer step that opened the gate — read by `GateHistoryBuilder` (`change-requests/infrastructure/agents/execution/gate-history-builder.ts`), registered through the `CrHistoryBuilder` port for every producer and validator of those gates. The decisions and the rendering are pure, in `change-requests/core/gate-history/`.
- **Which folders count.** Only the gate's producer, its validators at any level (a past CR's retired lenses included), and, on a past CR, the L3 refuter (`refutation`) — classified from the step table and `REFUTER_ACTIVITY_TYPE`, never from what is on disk. Every folder is dated by its last commit, and a round is never older than the delivery it answers: a redo or a blocked gate's resume re-runs the gate without deleting folders, and anything left over from the earlier run is dropped.
- **What a round shows.** Digests of each submitted result, never a session's turns: each contract's `historyDigest` (verdict, `[severity] file:line — first sentence`, reported files, …); a `.md` verdict or report, an end marker or a refused submit each have a fixed one-line reading. On a past CR's L3 round, a finding the refuter killed is marked `(refuted)`; no gate runs the refuter now.
- **Size.** Capped at 6,000 characters. The newest round renders in full, the one before as digests, older ones one line each; the cap collapses and then drops rounds oldest first and never cuts the newest.
- **No repeats.** Under protocol 2 the current handoff supplies work and prior rounds supply context. The snapshot and `explain_cr` show origin-bound evidence and who acts next. Missing remedies in an old stamp are flagged for reconciliation against that review, never reconstructed from prose.
- **This round's verification.** A reviewer at the phase gate (never the verifier itself) is told what this round's verifiers found, from cycle 1: under `verify-before-review` (§6.2.1) they delivered before it started, so the section carries each one's `result.md` from the same cycle folder — `pass` and the `$ <command> (exit 0)` lines it ran, and that those need not be run again. A result committed before the producer delivery this round reviews is left over from an earlier run of the gate and is dropped. In cycle 1 the section holds only this block and "Now"; from cycle 2 it sits after the earlier rounds. (Read by `roundInFlight` in `change-requests/core/gate-history/trail.ts`, rendered by `change-requests/core/gate-history/verification.ts`.)
- **Now.** At the phase gate the section ends with every file uncommitted in the phase, from `GitService.changedFiles(<branch head>, null)` — not from any agent's report — plus the pipeline records an agent edited. At the design and plan gates it ends with the producer's documents, each `changed` or `unchanged` since its previous delivery. The list does not filter package-manager artefacts: `run_check` no longer writes them and undoes what a check writes (§6.2.1), and a tree from before that shows what it holds. `plan.yaml` is never listed among "pipeline records edited by an agent": Rogo's `report_step` and `submit_file_changes` handlers write it, and the phase commit carries it.
- **The review protocol's cycle brief.** A contract that declares the review protocol (`_plans/design-review-convergence.md` 8) also gets, from round 2, a cycle brief (`change-requests/core/review-protocol/cycle-brief.ts`) rendered from the gate's deliveries; it replaces `## Review Comments` for the reviewers it carries. It holds the list state (per obligation, its answer and who confirmed or disputed it in the last round of verdicts), the doer's decisions, and — for a reviewer — what changed since the delivery it last judged and the doer's weakest points, for the doer what the last round's reviewers did not check. Attestations are keyed by producer and obligation, so the design's `#9` is never the developer's. It carries no review threads, no round count and no answers to reviewers' questions: those went with the old review flow (`_plans/obligation-list-review-and-scoped-revision.md` 5.4), and what failed reaches the doer as the failed list (§6.4) and its previous work as the revise brief (§6.4.1). A past CR's threads (`T<n>`, the doer's replies, escalation) are kept in the `review_threads` table and read by the run record, never re-folded. Only a panel's records carry members, so the doer's brief lists an obligation confirmed over a member's dispute only where a panel ran (`_plans/in-session-doer-validation.md` 7.2).
- **Failure.** An unreadable trail logs `gate_history.unavailable` and falls back to the base reference; a failed diff logs `gate_history.now_unavailable` and drops only the "Now" block. Neither fails the run.

### 6.6 Levels — the doer/reviewer framework

Every blocking finding binds an obligation and a testable condition to the accepted review
record and its own local ID. The reviewer answers each response once in `closedRows`:
`closed` with evidence, `accepted_dispute` with a reason, or `not_closed` with the unmet
condition and one successor citing `predecessor`. Reopening settled work uses `reopens`
and new evidence. Neither a shorter list nor a repeated obligation is a closure. These
are fields of the existing payloads, not a second conversation or an extra model turn.
#### Review and fix — how the design and the code are reviewed

A level names the flow its gate runs (`LevelDefinition.flow`, `core/doer-flows/shared/registry.ts`).
The architect and the planner run the **handoff** (`doer-reviewer`): the reviewer sends the work
back and the doer revises it. The detailed design and the developer run **review and fix**
(`doer-review-and-do`), which replaced the handoff at those two gates: the reviewer corrects the
work itself. No setting selects the flow. The one exception is a person: where a person develops,
the developer's gate keeps the handoff (`personDoerKeepsHandoff`), so a finding goes back to them.

A change request keeps the definition it started with, so one already running finishes on the flow
it started with. A redo from a change request step puts the detailed design on today's flow. The
developer's gate is in the phase table, which only a restart from the first step takes anew
(`redo/current-definition.ts`); a redo of a phase, or of one of its steps, keeps the recorded one.

What differs between the two levels is declared, not coded: `LevelDefinition.reviewAndFix` names the
word for the work, the earlier outputs the reviewer is shown and whether the independent check below
applies.

One turn of review and fix:

1. **Review.** One headless reviewer reviews the current delivery in a single session
   (`doer-review-and-do/session.ts`). It can read the pinned repositories, leave notes
   (`review_note`), run its own experiments (`run_experiment`), try a submission
   (`check_submission`), ask the person where the step is listed in `workflow.askPerson.activities`
   (`ask_person`; the answer resumes the same turn), and submit exactly one of an **approval** of
   the unchanged work with its own obligation assessments, or a **revision**, validated in the
   session by the producer's own contract. Preview and submission use the producer's document
   selection and evidence requirements for corrections. Approval keeps the reviewer's checklist.
   A design's revision is the complete corrected design; a
   code revision is what the fix changes in the developer's report, and the work tree is the fix.
2. **Publication.** A revision is published as a new delivery of the producer by the reviewer that
   wrote it — one plain call through the producer's normal completion, with no model session and
   no panel. Only that reviewer, for its current revision of the current delivery, may publish; a
   repeated call after a lost result returns the delivery already accepted.
3. **A fresh review.** The published delivery is reviewed in a new session. Every
   turn runs the agent configured on the level's review activity, whoever wrote the delivery: the
   reviewer's own fix included. Only an approval of the exact delivery under review advances the
   gate.

Every review turn is an agent's. A person reviews afterwards on the CR page and answers questions.
Assignments the flow cannot run with — no reviewer, or a person as the reviewer — are refused when the change request starts, at a redo and at dispatch
(`422 ASSIGNMENT_REFUSED`), before any work. Each turn runs at the model and effort its agent is
configured with, at assurance level 3 too.

A reviewer note may be marked `deferred`: an issue left open on purpose for a later stage. It is
stored on the comment as a disposition naming the delivery under review, shown beside the verdict
and handed to the next reviewer with the other notes. A note without the mark is a note; nothing
reads a disposition out of prose.

**The developer's gate.** The reviewer of code edits files, which adds four things.

- *The tree.* A reviewer that may fix gets the developer's file and shell tools, and never commits.
  Before it starts, a snapshot of the tree is saved as CR evidence for the delivery under review
  (`fix-base-store.ts`, `fixed-tree.ts`). A session that is resumed after a step-in, a question, a
  shutdown or a hard death finds its edits as it left them; one that starts fresh gets the snapshot
  back first. An approval over a changed tree is refused and the tree is put back. A branch that
  moved under the review is refused and nothing is put back.
- *The checks.* The fixing session runs the developer's own completion checks
  (`completion/revision-checks.ts`). A red one is the session's next prompt, a check that could not
  run is recorded as that, and a file changed after the accepted fix must be reported again. An
  approval runs none of them. After the publication the gate's `local_verification` runs on the
  published tree as on any delivery; a red one goes to the developer, and the level's reviewer
  reviews what the developer then delivers.
- *The report.* The published delivery is the developer's report with the fix merged into it: what
  the reviewer left out carries forward, and the file list is read from the tree. It may settle a
  step or an open point the developer left.
- *The round limit.* A gate that runs out of rounds parks with the last reviewer's tree in place.

The CR page shows both gates the same way: the path of turns, who fixed and who approved, what the
fix changed and the session's checks. The files and the diff of a code fix are stored when it is
published (`fix-changes.ts`; `GET /api/change-requests/:id/changes?phaseId=&reviewRecordId=`),
because the delivered trees go when the worktree is removed.

**Independent evidence (optional, the detailed design only).** `review-and-ship.detailedDesignReview.independentEvidence`
(default off; global, customer or repository; frozen when a change request starts) adds one extra
session before the first review of a draft: the agent assigned to `claim_verifier` tests the
existing code the draft relies on, and the reviewer is given what it observed. Turning the setting
off stops the extra session for new change requests; the reviewer's own experiments stay.

- *Once per delivery.* The check is claimed in the CR store's evidence collection before it runs
  (`review-evidence-claim:<delivery>`), and its result saved under that claim
  (`review-evidence:<delivery>`). A retry, a resumed turn or a concurrent attempt reuses what is
  held and never pays again. The attempt keeps a bounded summary (`inputData.reviewEvidence`); the
  experiments' inputs and output stay in the evidence entry and are read on demand
  (`GET /api/change-requests/:id/attempts/:recordId/review-evidence`, `cr.view`).
- *Five states.* `observed`; `unavailable` (no verifier assigned, an assignment that cannot run
  restricted tools, the sandbox refused every experiment, the run died before any ran);
  `interrupted` (claimed, nothing saved); `stale` (the source or a pinned repository moved since);
  `timeout`. Anything but `observed` tells the reviewer that existing behavior remains untested.
  A passing experiment is data, not a verdict: it can show a defect.
- *Usage.* The verifier's run is its own session on the review attempt
  (`agent_sessions.metadata.purpose = review_evidence`, with the effort it ran at), priced like any
  session and counted once in the attempt's cost. The step's footer shows the reviewer's own
  session.
- *Isolation.* An experiment (`run_experiment`, `features/agent-tools/experiments.ts`) runs one
  package script or one spec in a fresh offline copy of the change request, with optional file
  edits, and the copy is discarded after the call. The verifier has `list_files`, `search_files`,
  `read_file` and `run_experiment` only. Repository and test text are treated as data.

**Limits.** These paths are proved on fakes: the gate, the executor and the assignments with fake
runners (`doer-flows-executor.int.spec.ts`, `doer-flows-evidence.int.spec.ts`, and
`doer-flows-developer*.int.spec.ts` for code), and the verifier's run and its accounting
(`review-experiment.spec.ts`). Live provider behavior — whether a real
reviewer chooses to revise, how long a real verifier takes, what the sandbox refuses on a given
repository — is seen only on a rig run. Where the experiment sandbox is not available the check
reports `unavailable` and the review goes on without it.

Every gate above is one **level**: a doer that delivers, the reviewers that judge it, and nothing
else (`_plans/design-review-rework/design-levels-adoption.md`; why each level holds only its own
work: `_plans/design-review-rework/design-levels.md`). Four are declared — the solution architect,
the detailed design, the planner and the developer — and each delivers only its own level:

| Level | Doer | Reviewers (L1–L3) | Parent (its ids trace to) | Stage | `note_down` goes to |
|---|---|---|---|---|---|
| `architect` | `solution_architect` | `design_review_l1..l3` | — (the requirements) | `architect` | `detailed_design` |
| `detailed_design` | `detailed_design` | `detailed_design_review_l1..l3` | `architect` | `design` | `developer` |
| `planner` | `release_planner` | `plan_review_l1..l3` | `detailed_design`; `architect` when the detail did not run | `design` | `developer` |
| `developer` | `developer` | `code_review_l1..l3` (`local_verification` beside each) | `planner` (its phase) | `code` | — (the bottom level) |

- **A level is a declaration, not code.** `LevelDefinition`
  (`change-requests/core/doer-reviewer/level.ts`): its doer, its reviewers per assurance level, its
  parent (and `parentWhenSkipped`), the registered checks its delivery is held to, where a
  reviewer's `note_down` goes, its stage, and two flags — whether its gate routes design
  corrections (`routesDesignCorrections`) and whether its doer runs on over a budget ceiling
  (`continuesAcrossBudget`). The declarations sit beside their activities
  (`activities/<activity>/level.ts`) and are listed once, in `core/levels/levels.ts`. The step
  tables are **built from** them (`gate-rows.ts`); a started change request runs the rows its frozen
  definition snapshot holds, so a declaration edited later changes the next change request only, and
  the workflow never reads one — it reads the declaration's fields off the frozen rows (§6.6.7). Every
  level's record follows one doer/reviewer contract (§6.6.1–§6.6.10). A new level is a
  declaration, its contracts' adapters and its checks — one entry in `levels.ts` and one per check in `checks.ts`; no framework file branches on an
  activity type (a test-only fixture pair proves it, `test/_helpers/fixture-level/`).
- **Small ports.** A contract's review-protocol adapter is split into a `DoerAdapter` and a
  `ReviewerAdapter` (`review-protocol/adapter.ts`), each a sum of small ports; the framework's specs
  run against every registered one.
- **One function per check.** A `Check` (`doer-reviewer/check.ts`) is one deterministic function
  over a delivery and what it is judged against, answering per obligation or per part (`clear`,
  `flagged`, `not_checked`). Every check is registered once (`core/levels/checks.ts`) and a level
  names the ones it is held to; the doer's submit gate runs it, and the reviewer is shown its result
  rather than deriving it again. A check is `blocking` — its findings refuse the submit — only where
  it is deterministic, central and always right when it fires (an id that does not exist, a locator
  that does not resolve, a claim the code refutes); the claim, ledger, locator, coverage and
  placement checks re-homed here keep their effect. Every check a level declares — blocking and
  advisory alike, and the two the engine runs for every contract — is recorded on the delivery in
  full under `checks` (§6.6.5). **A new check starts `advisory`**: it never refuses; what it flagged
  or could not check is logged and rendered into the reviewer's brief (`withProducerChecks`,
  `doer-reviewer/recorded-checks.ts`); it is promoted only once the run record shows it reliable.
  Advisory today: `architect.interfaces` (every interface `I<n>` joins components the design has), `design.trace`
  (every id a child names exists in its parent — the detail's files → P-ids and its interface
  changes `realises` → I-ids, a plan phase's files → the detail's files, the developer's reported
  files → its phase's; an id kind the parent has none of is skipped) and `code.requirement-specs`
  (every requirement's named spec is in the work and on a verification manifest, computed at the
  developer's final submit against a fresh snapshot of the worktree; code review's own rule refuses
  an approve at the last phase while one is missing, `design_test_missing`, on the developer's saved
  `missing` paths — it never runs the check again, §6.6.5).
- **Everything else is the reviewer's bounded judgement.** A reviewer judges its own level only —
  the design reviews "right approach? risks named? verifiable?", the detailed-design reviews "builds
  on the high-level design? interfaces fit? requirements traced? buildable?" — and format is never
  a finding. What must hold is followed through one channel: a requirement (R-id, or a D-id the
  design derives) with a spec that runs. Everything else a design says — interfaces, mechanics,
  error handling — is guidance in the next level's brief, never a tracked, blocking list. A level
  that departs from it records the deviation (the developer's `deviations`, shown to code review
  and on the CR page); it never loops back up.
- **Passed down.** A defect below the reviewer's level is a comment of kind `note_down`: never
  blocking, never on a failed list, and a send-back whose only comments are note_downs is refused at
  the schema. It is carried into the brief of the level the reviewer's level names as `noteDownTo`
  — "## Passed down from <reviewer>" (`doer-reviewer/passed-down.ts`, read in
  `levels/passed-down.ts` from each source reviewer's latest accepted verdict). Where that level did
  not run (the detail at `minimal`), the note reaches the level that built on its parent instead —
  the architect's reviewers' notes reach the planner.
- **Stages.** Each level's obligations are the items of its stage: a document item tagged
  `[architect]`, `[design]` or `[code]` is on that stage's lists only, an untagged one on every
  list ([document-driven-governance.md, Stages](./features/document-driven-governance.md#stages--one-document-one-list-per-level)).
- **One tick state.** A reviewer's confirm is a tick on its validation record, carried across
  rounds and gates while what it is bound to is unchanged — per obligation under
  `review-and-ship.tickLapse: obligation`
  ([document-driven-governance.md, What a reviewer re-checks](./features/document-driven-governance.md#what-a-reviewer-re-checks--review-and-shiprecheckscope)).
- **Size guides.** The architect's prompt asks for about 2 pages and ~10 claims, the detailed
  design's about 3 pages and ~25 claims — a guide, never a gate. Each accepted design measures
  itself on its output (`size: { pages, characters, claims }`, a page being 3000 characters of its
  rendered markdown; `change-requests/core/domain/delivery-size.ts`) and the run audit lands it in
  `run_insights.numbers`, scope `delivery` (`designs.size@1`,
  [observability-framework.md, `audit@13`](./observability-framework.md#the-run-record-and-the-run-audit)).
  A reviewer may call a design far past its guide out as a judgement — a `note_down` — never on its
  size alone.

**Skipping the detailed design at `minimal`.** Rows 4, 5 and 6 carry `skip_at_depth` (source step
1, depths `minimal`): when the triage's recorded verdict says `minimal`, the workflow marks them
`skipped` without entering them — no record, no status of their own, the stop point and the next
step see them as passed (`skippedAtTriageDepth`, `v9-workflow.ts`). Guarded by
`wf.patched('minimal-skips-detailed-design')`, asked only where a row names a skip and the depth
matches, so every older history and every `full` run records no marker. Row 7's
`depth_parameters` tells the planner `detailedDesign: 'skipped'` (its literal `true` stays — `false`
is what a frozen pre-08 table means), and the planner's third mode places the high-level design's
components (`design_component_unplaced`, re-homing `design_file_unplaced`), takes its work beyond
code from the design's `config` components and `operator`-owned risks, and carries on each plan step
`verifies: [R-id]` — the only requirement → spec link when no detail ran, read by
`code.requirement-specs`. Every reader of the detailed design's output treats "skipped at minimal"
like a design from before the split (`preDesignSplit`): the design is the high-level one.

#### 6.6.1 The contract — one record layout for every doer and every reviewer

Every level's doer and every reviewer of it write their record (`activity_records.output_data`)
in one layout: `DoerDelivery<P>` is what a doer promises its reviewer, `ReviewerVerdict<P>` what a
reviewer gives back. The base is the same for the designer, the planner and the developer pairs,
generic over each level's payload (`_plans/design-review-rework/plan-review-on-the-shared-doer-reviewer-base.md`;
the key-by-key inventory it was built from is `doer-reviewer-inventory.md` beside it). The types are
in `change-requests/core/doer-reviewer/contract.ts`; the parts' schemas, the extension declarations
and the reader are pure, in `@rogo/api-schemas` (`packages/api-schemas/src/governance/delivery.ts`,
`delivery-parts.ts`, `delivery-declarations.ts`, `delivery-legacy.ts`), so the web and the run audit
read a record by the same declarations the api writes it with.

**The layout.** The record keeps the activity-output envelope at its top — `shape`, `summary` and
`contractId` (`BaseActivityOutput`; `contractId` keys the stored schema and the extension) — and
then **one top-level key per part**, named as in the contract. A record is in the delivery layout
when it carries `identity.side`. A part shown optional reads as its empty value when absent.

| Part | Side | Holds | Written by |
|---|---|---|---|
| `identity` | both | `side` (from the declaration), `recordId`, `levelId`, `activityType`, `stepKey`, `phaseId`, `cycle` | framework (the engine, `identityOfRun`); `levelId` from the contract's declaration |
| `upstream` | doer | `[{ level, recordId }]` — every ancestor delivery it was built on, root first (§6.6.7) | engine, from the run's input |
| `reviewed` | reviewer | the delivery it judged: `recordId`, `delivered` (that delivery's digest), `upstream` (the ancestor ids it was given); an aggregating reviewer's also `tree`, the whole change request's tree it was dispatched on — §6.6.8 | engine |
| `payload` | both | the level's own submit, validated by its contract's payload schema (`storedSchema ?? schema`) | the level's contract |
| `decision`, `comments` | reviewer | its verdict (`approved` / `rejected`) and comments — the keys the gate interpreter always read | the level's contract |
| `documentConformance` (+ `carriedAnswers`) | both | its answers to the documents, stamped with what the conformance rule checked; a revise's carried answers | obligation step (`outputOf`, `structured-contract/obligations.ts`) |
| `obligations` | doer | `ledger` (the stamped obligation ledger, its saved digests) and `outOfBounds` (the parts a revise changed outside its bounds, §6.4.1) | obligation step |
| `claims` | both | the claims it stated, with the verifier's verdicts (was `claimVerdicts`) | obligation step |
| `checks` | doer | every check its level declares, in full: every item's outcome and the typed findings (§6.6.5) | the doer's gate (its contract's writer call); the obligation step adds the engine's `obligation-ledger` and `claims` |
| `completion` | both, and system validators | saved assessments for named transitions, explicit current/source pointers, retained incomplete handoff and exact external execution references (§6.6.11) | common delivery writer; source adapters collect facts, the pure assessor decides eligibility, managed publication amends only the reference |
| `attestations` | reviewer | `upstreamConformance`, `attestedLedgers` (the digest it attested per producer list), `claimsNotDelivered`, `carriedConfirms` | obligation step; only the re-check (`recheck-run.ts`) may re-stamp `upstreamConformance` |
| `failedList`, `gateFailedList` | reviewer | the failed list (§6.4). **Present means stamped**: absent and `[]` are told apart, never filled | obligation step |
| `delivered` | both | `documents` (the repo paths written); a worktree-writing doer's `deliveredTree` and the exclusion set it was taken with, `treeExclusion`; a doer's payload fingerprint, `payloadDigest`; a pair's declared delivered fields | engine (`documents`); executor and finalize (the tree); the writer (`payloadDigest`); the contract (its pair's fields) |
| `forWorkflow` | both | the facts later steps route on: `assuranceLevel`, `assuranceLevelPinned`, `oneWayDoor`, `depth`, `plannerPhaseCount`, `needsDesignChange`, `toldParameters` | the level's contract |
| `run` | both | system state: `degraded`, `panel`, `validation`, `validationRecord`, `budgetContinuation` (+ its checkpoint and baseline) | framework (the engine, `withRunState`) |
| `revise` | doer | its revise input: `{ failedList }`, the plan-sourced failed entries it was handed (was `reviseFailedList`) | engine |

- **A reviewer's findings stay in its payload.** There is no `findings` part: the submit carries
  them, with each blocking finding's `target` part of the reviewed delivery (§6.4.1); so do
  `closedRows` and the submitted `claimChallenges`.
- **`structuredVerdict` is gone from the record.** It was a copy of the reviewer's payload. A hosted
  verdict's signal still carries it — transport only (`hoistedRouting`,
  `reconcile/contract-finalize.ts`, which drops `delivered` and adds `structuredVerdict: payload` to
  a reviewer's signal), so the workflow's `hasMustFix` / `personFailedEntries` read it unchanged.
- **The record's own keys are not the delivery's.** The draft's (`toolCalls`, `submitted`, …), a
  ticket's, a person's verdict (`outcome`, `resolvedAt`, a person's `comments`), the reconciler's and
  a hosted session's (`DELIVERY_RECORD_KEYS`, `delivery-parts.ts`) are passed through untouched; the
  reader gives them as `record` and a person's verdict as `person`.
- **What does not use it.** A contract that is no level's doer or reviewer — `design_triage`,
  `planning_triage`, `request_intake`, `cr_intake`, `merge_resolution` (the base-conflict one) — keeps
  the flat step-output shape (`writeStepOutput(stepOutputContract(…))`, its hoisted fields typed by
  its `StepOutputDeclaration`, `delivery-declarations.ts`). Its records are read as before, by
  activity type: they are not part of a level's upstream. The assurance pin comes from
  `design_triage`, not from a level.
- **`result.json` stays the bare submission** (`steps/<stepId>/cycle-<k>/result.json`): a person, a
  `user_session` or the editor writes it and finalize re-runs the engine from it; nothing writes a
  delivery into git. Every committed-file reader also accepts a delivery-shaped file by unwrapping
  its `payload` (`core/deliverables/submission-file.ts`).

#### 6.6.2 The five rules

1. **A reviewer is given exactly one `DoerDelivery` and its `upstream` deliveries, by id** (§6.6.7).
   Its other completion proof is reached through that delivery's exact saved source references.
2. **A reviewer never re-derives a doer part.** It reads `checks`, `obligations` and `claims` as
   saved and compares saved with saved — the saved ledger digests (`validateLedger`,
   `review-protocol/exact-design-delivery.ts`), the saved payload fingerprint, the saved check
   results (§6.6.5).
3. **A verdict names what it judged** (`reviewed`). A verdict on any delivery other than the one
   under review is stale and refused (§6.6.8).
4. **`payload` holds the level's submit only.** A derived or system-written value has its own part:
   in `payload` it would change the payload's fingerprint and re-judge everything in
   `settled-upstream` / `recheck`.
5. **Every part has one writer.** A level writes its `payload`, its `forWorkflow` facts, its
   verdict and the extension parts it computes; everything else is the framework's. The writer
   enforces it (§6.6.4).

#### 6.6.3 How a pair extends the base

A pair extends the base and never redefines it.

- **A typed payload.** `ArchitectDelivery = DoerDelivery<SubmitDesignInput, typeof SOLUTION_DESIGN_DELIVERY>`,
  `PlanReviewerVerdict = ReviewerVerdict<SubmitPlanReviewInput, …>`, … — one type per contract in
  `doer-reviewer/contract.ts`. Reviewer code written against the base works on every pair (it reads
  `DoerDelivery<P>`: the recorded checks a brief shows, `withProducerChecks`); code that needs an
  extension part depends on that pair's type, which the compiler makes explicit — each read is typed
  by the pair's view (`Pick<PlannerDelivery, 'phases'>` in `PhaseSynthesizer`, `Pick<ArchitectDelivery,
  'proposedAreas'>` and `Pick<DetailedDesignDelivery, 'files' | 'areas'>` in `prior-outputs.ts`,
  `Pick<DeveloperDelivery, 'deferredSpecs'>` in the verification manifest, `Pick<DesignReviewerVerdict,
  'escapes' | 'claimChallenges'>` in the escape rule and the checkpoint).
- **The record types.** What a structured contract writes (`StructuredOutput`,
  `core/domain/activity-output.ts`) is one of the three record types `@rogo/api-schemas` declares: a
  `DoerDeliveryRecord`, a `ReviewerVerdictRecord`, or a non-level contract's `StepOutput`;
  `isLevelRecord` tells a level's record from a step output. A record written before the delivery
  layout is its own member of `ActivityOutput` (`LegacyStructuredOutput`, flat). The workflow never
  imports the union: it reads every record as opaque JSON.
- **Extension parts**, declared **once per contract**, in `@rogo/api-schemas`
  (`delivery-declarations.ts`, keyed by `contractId`, never by activity type), through
  `defineDeliveryExtension`: each part a top-level key of its own, with its schema, its empty value
  and, where a legacy record spelled it otherwise, its `legacyKey` (`escapes` was `escapedFindings`);
  and the fields the pair adds under `delivered` (the designer's `renderedDocuments`, `size`).
  `defineDeliveryExtension` refuses, where it is declared, a part named like a base part, the
  envelope, a record key or a legacy base key, two parts reading one legacy key, and a delivered
  field named like a base one. A part two pairs need moves into the base.
- **Its declaration in the api.** Each level contract declares
  `deliveryContract({ contractId, side, payloadSchema, levelId })` (`doer-reviewer/contract.ts`): its
  side is its `reviewProtocol.side`, and its extension is the one its id registered — a contract may
  not declare a second. `levelId` is what the writer stamps on `identity` (the final review, no
  level's reviewer, has none: it aggregates one, §6.6.6).
- **Abilities** stay the optional ports a contract's adapter implements (`review-protocol/adapter.ts`):
  `RevisableDoer` (`partsOf` / `apply` / `partValue` / `partsAt`), a doer's `claimsOf`,
  `VerifyingDoer` (`verificationOf`, §6.6.6), `CyclingReviewer` (`findingTargets`, `closedRowsOf`,
  `recordsEscapes`), `ClaimingReviewer` (`findingClaimsOf`), `AggregatingReviewer` (`aggregates`,
  §6.6.6).

#### 6.6.4 The writer and the reader

**The writer** (`change-requests/core/doer-reviewer/delivery.ts`) is the one place a record's parts
are assembled. It is pure.

- `writeDoerDelivery(contract, own, framework)` / `writeReviewerVerdict(contract, own, framework)` —
  the contract hands its own parts (`summary`, `payload`, `forWorkflow`, its pair's `delivered`
  fields and extension parts; a reviewer also `decision` and `comments`); the framework hands the
  rest. The writer assembles them in the layout and validates the record against the contract's
  declaration. A key that is no part, an undeclared extension part or a value its schema refuses
  throws `DeliveryWriteError`: a record is written whole or not at all. Every value is stored as
  handed, never as the schema parsed it.
- **The payload fingerprint.** `writeDoerDelivery` saves `delivered.payloadDigest`:
  `payloadDigest` (`shared/core/domain/content-digest.ts`) of the payload as its schema parsed it —
  what any reader that reads the payload through its stored schema digests. Every digest reader
  compares saved with saved (`exact-design-delivery.ts` `payloadIdentityHolds` /
  `savedOrComputedPayloadDigest`, the revise base, `review-protocol/checkpoint.ts`). A record written
  before it has none: its digest is computed from the payload as stored or as its stored schema
  reads it — the two digests a capture ever took — never anything looser.
- `amendDelivery(record, amendment, { replace? })` — how each later stage adds the part it owns:
  the obligation step (`outputOf`: obligations, `documentConformance`, `carriedAnswers`, `claims`,
  attestations, the failed lists, the engine's two checks, a design review's `escapes` and
  `claimChallenges`), the re-check (`recheck-run.ts`), the engine (`identity`, `upstream` /
  `reviewed`, `delivered.documents`, `run` — a panel's disposition among it — and `revise`), the executor (`delivered.deliveredTree`
  and `treeExclusion`, a final fix's commit stamp) and finalize. Each part it writes is validated
  with that part's schema. A part, or a field of a field part, already written is refused unless
  the amendment names it in `replace` — only `attestations.upstreamConformance`, the re-check's;
  the empty `delivered.documents` the contract's writer leaves is the engine's to fill; `checks`
  takes only checks not yet recorded (one writer per check); a part of the other side is refused.
- `writeStepOutput(contract, output)` — the non-level contracts' flat step output, validated
  against its declaration.

**The reader** (`@rogo/api-schemas` `governance/delivery.ts`, re-exported by `doer-reviewer/delivery.ts`)
reads any level record, in the delivery layout or any legacy one. It **never throws**: a part whose
value its schema refuses is given as stored and named in `read.problems`; an absent part reads as
its empty value.

| Function | Gives |
|---|---|
| `readDoerDelivery(output, options?)` / `readReviewerVerdict(output, options?)` | the side's typed parts, the pair's extension parts (the `options.extension`, else the one its `contractId` registered), `record`, `person`, `read` (`layout`, `problems`, `payloads`, where `documentConformance` / `upstreamConformance` were read from) |
| `readDelivery(output, options?)` | either, by side: the stored `identity.side`, else the declared side, else inferred from a legacy record (`inferLegacySide`) |
| `readDoerDeliveryOf` / `readReviewerVerdictOf` (api, `doer-reviewer/delivery.ts`) | the same through a contract's declaration, its payload typed; null when the payload does not parse |
| `readDeliveryPayloads` / `readDeliveryExtensionParts` | the payload reads, or the extension parts, alone — the cheap reads `priorPayload` and `prior-outputs.ts` use |
| `parseDoerDelivery` / `parseReviewerVerdict` | the record through its side's schema, strictly: what it must be |
| `savedCheckOf(delivery, checkId)` | one check's saved result, or `not_checked` with why (§6.6.5) |
| `flatLegacyView(output)` | the flat legacy layout of any record, for the prompt renderer: the pinned prompts render byte for byte (`unwrapPriorOutput(flatLegacyView(record))`) |

- **Legacy layouts are read in one module only**, `delivery-legacy.ts`: `deliveryLayoutOf` moves a
  flat record into the layout part by part (`submitted` / `structuredVerdict` → `payload`; the
  routing keys → `forWorkflow`, a `phases` array's length → `plannerPhaseCount`; `documents`,
  `deliveredTree` → `delivered`; `obligationLedger`, `outOfBounds` → `obligations`; `claimVerdicts`
  → `claims`; `reviseFailedList` → `revise`; the attestation keys → `attestations`; a pair's legacy
  keys → its parts; a payload field the layout copied up is dropped), and `flattenDeliveryLayout`
  moves one back. The shapes from before the structured contract (`code_change`, `human_verdict`,
  `human_task`, `review_decision`, `auto_approved`, `raw`) go through the same moves. Where today's
  readers' fallback chains disagreed (`payload ?? submitted`, `structuredVerdict ?? payload`, …),
  the reader settles one order for `payload` and keeps each other chain's answer by name in
  `read.payloads` (`stored`, `submittedFirst`, `verdictFirst`, `verdictOnly`), so no reader's answer
  changed; on every captured record they agree. There is no migration: every stored shape is read.
- **Who reads through it.** The api's every reader of a record part; the web, through one door
  (`apps/web/src/change-requests/lib/delivery.ts`: `levelRecordOf`, `doerPartsOf`, `verdictPartsOf`);
  the run audit, the bench and `cr:timing` (`run-insights/core/run-audit/checks/reads.ts`); the
  committed-file readers (`submission-file.ts`).
- **The workflow reads routing facts only through `projectStepOutput`**
  (`core/domain/step-output-projection.ts`, pure, zod-free): `STEP_OUTPUT_FIELDS` — `assuranceLevel`,
  `assuranceLevelPinned`, `oneWayDoor`, `depth`, `plannerPhaseCount` — each `forWorkflow.<field>`
  first, then the top-level key, so an old record and every recorded history project as before.
  The planner's `phases` and `prUrl` stay out (the projection is CR-12's size guard).

#### 6.6.5 The common services — neither side implements its own

Anything both sides, or two levels, need is one framework service, used by the doer's gate and the
reviewer alike. A level supplies its data, through its adapter or its declaration, never its own
copy of the logic; a level-specific check is allowed only where its **rule** is level-specific, and
its shared steps (reading areas, resolving locators, normalising paths) come from the service.

| Service | Does | Where |
|---|---|---|
| Delivery writer / reader | assemble, validate and read a record's parts | writer `doer-reviewer/delivery.ts`; reader `@rogo/api-schemas` `governance/delivery.ts` (§6.6.4) |
| Upstream reader | a level's ancestor deliveries by accepted id, ownership checked | `review-protocol/upstream-reads.ts` (`runUpstreamOf`), `exact-design-delivery.ts` (`upstreamDeliveryOf`, `legacyUpstreamOf`), an aggregate's `review-protocol/aggregate-review.ts` (`aggregateUpstreamOf`); the workflow half `workflows/upstream.ts` (§6.6.7) |
| Check registry and runner | one function per check; the doer's gate runs it, the record keeps the full result, the reviewer is shown it | `doer-reviewer/check.ts`, `levels/checks.ts`, `doer-reviewer/recorded-checks.ts`; the verification source a check holds a delivery to, `activities/requirement-specs-facts.ts` (`verificationSourcesOf`) |
| Obligation ledger | build a list, digest it, compare saved digests | `governance/core/obligation-ledger/` — the only home of `obligationDigest` (lint, §6.6.10) |
| Claims verifier | check the claims a doer states and a reviewer cites | `structured-contract/checks/claims.ts` |
| Citation reader | resolve a locator (`plan.yaml#P1.S5`, `path:line`) | `shared/core/domain/citation/` ([mvp_architecture.md, "Shared helpers and the citation reader"](./mvp_architecture.md#shared-helpers-and-the-citation-reader)) |
| Area placement | every line names its areas; each is the map's, `unmapped` or one the delivery creates | `doer-reviewer/area-placement.ts` (`areaPlacementFinding`); the created set `@rogo/api-schemas` `change-requests/design/area-changes.ts` (`designAreaChanges`) |
| Upstream change | did an upstream item move since an approving gate judged it | `structured-contract/settled-upstream-run.ts` + `review-protocol/settled-upstream.ts`, inside a gate `recheck.ts` — the only answer to it. Who reads it: `readsSettledUpstream` (`settled-upstream.ts`) — a run told its upstream by id, when its gate is a level's own gate whose frozen row names a parent (the detailed-design, plan and code reviews); a legacy run only where its contract declares `readsUpstreamVerdicts` (the plan review); a person's run never; the final review (no `levelId`) not |
| Revise | the doer's revise from the reviewer's failed list (§6.4.1) | `review-protocol/revise-run.ts`, `structured-contract/revise-merge.ts` |
| Staleness | is a verdict on the delivery under review, with the one exclusion set | `doer-reviewer/delivery.ts` (`reviewStalenessOf`), an aggregate's `aggregate-review.ts` (`aggregateStalenessOf`), `core/domain/delivery-only-paths.ts`, `review-protocol/delivered-tree.ts` (§6.6.8) |
| Correction routing | an escape or an upstream finding back to the level that owns it | `review-protocol/design-correction.ts`, `design-correction-evidence.ts`, `design-correction-evidence-read.ts`, `pipeline/design-correction/{load,prepare}.ts` (§6.6.9) |

**The recorded checks.** The record keeps every check its level declares (`LevelDefinition.checks`),
blocking and advisory, plus the two the engine runs for every contract with the capability
(`CHECKS_THE_ENGINE_RUNS`: `obligation-ledger`, `claims`) — each `RecordedCheck` with every item it
looked at, clear ones included, and its typed `findings`. So "nothing recorded" never stands in for
"clear": the reader's `savedCheckOf` gives `saved`, or `not_checked` with its reason — the one legacy
rule, `unsavedCheckReasonOf`: `no_saved_result` (the record saved none for the check) or
`saved_without_findings` (a record from before full results kept codes and items only). The
reviewer's brief lists, per check its producer's level declares, what it did not find clear, or
"not checked" for a check with no saved result; a check whose every item is clear adds nothing
(`renderRecordedChecks` / `withProducerChecks`). A failed upstream read at a doer's submit is
recorded as an item `{ kind: 'part', outcome: 'not_checked', codes: ['upstream_unread'] }`, shown,
never refused on. The developer's `code.requirement-specs` runs in its gate's `prepareGate` at the
final submit, against a fresh snapshot of the worktree — a path reported in `fileChanges` but absent
counts as absent; an unread tree records `tree_unread`. Code review reads that saved result by the
developer's id and `designTestsRule` refuses on its saved `missing` paths and `source` (a level id; a
finding saved before 5.1 that says `plan` reads as the planner's); findings
that do not parse read `design_tests_not_checked`. A developer record delivered before full results
were saved is re-run in one legacy module only, `activities/code-review/legacy-requirement-specs.ts`.

#### 6.6.6 What each pair puts in it

Check ids are each `activities/<activity>/level.ts`'s `checks`; the declarations are in
`delivery-declarations.ts`.

| Part | Designer: architect (`solution_design@1`) | Designer: detailed design (`detailed_design@1`) | Planner (`release_plan@1`) | Developer (`developer@1`) |
|---|---|---|---|---|
| doer `payload` | the design as judged (`judgedDesign`: the submit, its recorded decisions merged, a revise's carried legacy fields) | the detailed design (`files`, `otherArtifacts`, `verification`, …) | the plan (phases, steps) | `fileChanges`, `deferredSpecs`, `steps`, `documentConformance`, `needsDesignChange` (a final fix) |
| doer `checks` | `obligation-ledger`, `claims`, `architect.requirement-coverage`, `design.locator-resolve`, `design.requirement-verification`, `architect.area-placement`, `architect.interfaces` | `obligation-ledger`, `claims`, `detailed-design.area-placement`, `design.locator-resolve`, `design.requirement-verification`, `detailed-design.functional-area-list`, `design.trace` | `obligation-ledger`, `claims`, `planner.locator-resolve`, `planner.area-placement`, `design.trace` | `obligation-ledger`, `code.requirement-specs`, `design.trace` |
| doer `delivered` | `documents`; pair fields `renderedDocuments`, `size` | `documents`; `renderedDocuments`, `size` | `documents` | `documents` (`[]`), `deliveredTree`, `treeExclusion` |
| doer `forWorkflow` | `depth`, `oneWayDoor` | `depth` | `plannerPhaseCount`, `toldParameters` | `assuranceLevel` (only when the code map demands one), `needsDesignChange`, `toldParameters` (a final fix) |
| doer extension parts | `proposedAreas`, `unmappedComponents` | `files` (path, status, areas), `areas` | `phases` (the specs `PhaseSynthesizer` reads; absent: one default phase), `uncoveredRequirementIds` | `touchedAreas`, `deferredSpecs` (normalised); a final fix's `committed`, `sha`, `branch`, `functionalAreaCheck` |
| doer abilities | `RevisableDoer`, claims | `RevisableDoer`, claims | `RevisableDoer`, claims | `RevisableDoer` |
| reviewer contract | `design_review@1` | `detailed_design_review@1` | `plan_review@1` | `code_review@1` |
| reviewer extension parts | `escapes` (legacy `escapedFindings`), `claimChallenges` (stamped with the verifier's answers) | the same | — | `evidence` (the false-success guard counts it), `droppedFindingCount` |
| reviewer abilities | `CyclingReviewer` with escapes, claim challenges | the same | `CyclingReviewer` | `CyclingReviewer`, `ClaimingReviewer` |
| verification source (`VerifyingDoer`) | — (an architect's `verification` is a legacy field) | **declares it**: `payload.verification` | **declares it as the fallback**: the steps' `verifies`, standing only where no detailed design ran | consumer: its gate records `code.requirement-specs` |

**The final review is retired; a change request that froze it still runs it.** The default merge
gate has no reviewer (§2.5.1). What follows describes `cr_reviewer` as such a change request runs
it. It aggregates the developer's level (plan step 5.5). `cr_reviewer` is no reviewer
of the developer's level (`developerLevel.reviewers` names none of it), and its verdict
(`cr_review@1`, `CR_REVIEW_VERDICT`) has no parts of its own and no `levelId`. Its adapter declares
`aggregates: developerLevel.id` (`AggregatingReviewer`, `review-protocol/adapter.ts`;
`activities/cr-reviewer/review-protocol.ts`), and `review-protocol/aggregate-review.ts` turns what its
run was handed into the deliveries it judges (`aggregateUpstreamOf`, each by its exact id with the
upstream reader's ownership checks): every phase's accepted developer delivery, one per phase, and —
from its second round — the change-request-scope fix, which is then the delivery under review. Its
first round judges no CR-scope delivery (first-round ownership: the phase deliveries alone). The
whole change request's tree identity is the tree it is dispatched on, taken with the one exclusion
set and named on its verdict (`reviewed.tree`). Its per-phase attestations (each phase's list under
`developer@phase-<n>`) are unchanged; the aggregated refs never stand in the run's upstream
deliveries. Contract rule 1 holds per delivery it attests. Its definition names no level's activity
type: its `prior_output` directives are the sides of the final gate (`of: 'upstream'`, and
`of: 'reviewed'` per phase and at change-request scope, the fix's functional area check), resolved off
its frozen row as code review's are; its prompt views and the fixer of a functional area finding are
the developer's level declaration's (`activities/cr-reviewer/`).

**The delivery that completes the change holds what its requirements name.** Where the definition
has the test determination step, the names are the decision's cases; on a definition frozen before
it, a detailed design's
`verification` entry shown by a test names its spec files and its `cases`, the titles of the tests
(`detailed-design.test-list`, `activities/detailed-design/checks/test-list.ts`: an entry without a
spec or a case, or naming a spec outside the detail's files, is refused; a revise of a detail
delivered before the list named cases is not held to it). The code review's gate checks each title
is in its named spec (`code.requirement-specs`). `namedProofCheck` (`developer.named-proof`,
`activities/developer/completion-checks.ts`), a completion check of the developer's contract beside
`scopeCompletionCheck`, reads the delivery as it will be saved (`outputOf`) at `approve_delivery`,
on the plan's last phase and on a fix at the merge gate: a named spec or a named test missing inside
the delivery's own work refuses the submit, so the developer writes it in its session; one outside
it, or proof that cannot be read, ends the attempt on its owning correction. A fix at the merge gate
holds its recorded checks too. An earlier phase is not held: a later phase may still land the test.
A waived spec, an unread manifest and a fix that asks for a design change are not held by it. The
retired final review reads no saved proof (its gate is its own rules alone,
`activities/cr-reviewer/gate.ts`).

**The verification source is a doer ability** (plan step 5.1), not a name: `VerifyingDoer`
(`review-protocol/adapter.ts`) — `verificationOf(payload, told)` gives the requirement → spec links
a delivery names, `verificationNames` how a refusal names their source, and `verificationFallback`
marks links that stand only where no other declaring ancestor ran. The detailed design's adapter
declares it over `payload.verification`, the planner's over its steps' `verifies` as the fallback
(`activities/{detailed-design,release-plan}/review-protocol.ts`; the readers are
`activities/requirement-spec-links.ts`). `verificationSourcesOf(levelId)`
(`activities/requirement-specs-facts.ts`) walks the level's ancestors nearest first; the delivery is
held to the nearest declaring ancestor that ran — a non-fallback one first, else the nearest
fallback — each read by its upstream id (the plan's links from the accepted planner delivery's
payload), and the saved result names its source by that ancestor's level id. No activity name and
no default source remain.

**The test decision is consulted first.** A contract that is no level declares the same ability on
itself (`StructuredContract.verification`; `test_determination@1` over its cases, `decisionLinksOf`).
`verificationSourceFor` reads three sources by what the run's frozen row names: a row that names
the decision in `step_sources` is held to the accepted decision by id; where that step was skipped,
only a fallback source may stand in (the plan steps, at a `minimal` depth) — a detailed design that
ran is never read in its place, and the read is recorded not checked (`unread`); a row that names
no step source walks the levels as above. The planner places every spec file the decision adds or
strengthens (`decision_spec_unplaced`, whether or not the detailed design lists it; no
`notInDesignReason`), and lists each in a step's `verifiedBy.specs` only where the repository runs
specs after delivery (`decision_spec_off_manifest`). A reused test is no file to place.
A link carries the spec files its decision adds or strengthens (`edits`). On the developer's last
phase the check compares them with the files the change request changed: one left untouched flags
the requirement (`requirement_spec_unchanged`) for the reviewer, since an existing title alone does
not show the new assertion; a diff that could not be read is `changes_unread`, not checked.

#### 6.6.7 How a level reads its upstream

A level's upstream is **every ancestor level that ran on this change request**: the declared
`parent` chain, `parentWhenSkipped` where a parent was skipped at the triage's depth. It is read by
the ids CR state accepted, never by recency (`latestOutput`).

- **Attempts come from the CR store, by where it placed them** (`_plans/one-cr-store.md` 8.4;
  `_docs/mvp_architecture.md` → "The CR store"). The store is the attempts' only writer: each
  `activity_records` row carries its placement — run, round path (`step_key`), round, seat — and the
  phase it ran for, written in `ICrStore.attempts.start`. The progress (`doc.progress`,
  `crProgressStateSchema`) keeps one attempt reference per step, the accepted one
  (`deliveryRecordRef`), and no list of record ids: what a step, a gate or a park ran is read from
  placement (`core/state/progress-records.ts`; a new run's `readCrProgressFn` rebuilds each gate's
  records from it, and the run keeps them in memory). The workflow's own read of a step's output,
  `loadStepOutputsFn` (`activities/cr-evidence.ts`), takes the accepted attempt only where the
  store placed it — the run its progress is for, the step's phase instance, its parent round (the
  step's latest, or its gate's for an in-gate revise), a seat that is no panel member's, not failed
  (`acceptedRefusal`); anything else is logged (`cr_evidence.step_output.misplaced` /
  `record_missing`) and skipped, never retried. The activity side's read below takes each handed id
  against the current run's attempts, the run read from the store document (`currentRunRecordsOf`).

- **The frozen rows carry the declaration.** The workflow may not read a declaration (depcruise
  `workflows-never-read-a-level-declaration`), so the rows built from one carry what it needs
  (`doer-reviewer/gate-rows.ts`). A level's gate row: `level_id`, `level_parent`,
  `level_parent_when_skipped`. Every row that dispatches a level — its gate row, its doer's
  activity row (`activityRowConfigOf`), the hand-built final-review row — also carries
  `levelRowFieldsOf`: `upstream_producers` (the doers of every level it builds on, root first, over
  both parent fields — `upstreamProducersOf`), `routes_design_corrections` and
  `continues_across_budget` (from `LevelDefinition.routesDesignCorrections`, the planner's, and
  `continuesAcrossBudget`, the developer's; `continuationOwnerFor`, `v9-workflow.ts`, and the CR
  state's own reads — `core/state/budget-continuation.ts` `ownerContinuesAcrossBudget`, which the
  continuation refusal and the state invariant over active executions read off the CR's frozen
  definition, the workflow's own or the recorded one on the activity side). Schemas:
  `core/domain/workflow-config-schemas.ts`. Each is a new definition hash, so only a change request
  started after them runs rows with them; a row frozen before is read through the one legacy module,
  `pipeline/legacy-row-declarations.ts` (`upstreamProducersOfGate`, `routesDesignCorrections`,
  `continuesAcrossBudget`, and `reviewedSidesOfGate` — the sides a reviewer's `of` directive reads,
  the developer's on a final-review row frozen with its reviewer as its own inert producer), whose
  answers equal what today's tables write — so histories replay and `WORKFLOW_VERSION` stays.
- **The workflow hands the ids** (`infrastructure/temporal/workflows/upstream.ts` `upstreamOf`,
  pure, over `core/domain/frozen-levels.ts` `frozenLevelsOf`): each level's accepted delivery is its
  opening step's `deliveryRecordRef` in CR state (set by the opening, moved to the last revise by the
  gate, `state-gate.ts` `hoistGate`; dropped by a redo and by a design correction's reopen), an
  ancestor's only once its opening succeeded.

  | Run | Is handed |
  |---|---|
  | a doer (opening, revise, any panel seat) | `upstream`: its level's ancestors |
  | a level's reviewer | `upstream`: its producer level's ancestors; `reviewed`: the producer's current delivery |
  | the developer (a phase's, the final fix) | `upstream`: the CR's architect, detailed design and planner |
  | code review | the same, plus `reviewed`: the phase developer's delivery |
  | the retired final review (an aggregate) | `upstream`: the developer's ancestors, then every phase's accepted developer delivery in phase order and, from its second round, the CR-scope fix (the gate's last revise) — all at the developer's level; no `reviewed` |

  The final review is told apart by its row, never its name: a reviewer at a change-request-scope
  gate that is no level's own gate (no `levelId`) whose producer is the doer of a level that runs per
  phase.

  `prepareExecutionInput` (`v9-workflow.ts`) runs `incomingDesignCorrection` first, then
  `if (handed !== undefined && wf.patched('doer-reviewer-upstream'))` returns `{ upstream, reviewed }`
  on the execute input. `upstreamOf` is undefined on a definition frozen without the level fields:
  such a history never asks the patch and keeps the legacy sequence byte for byte (the plan review's
  `captureAcceptedDesignDeliveries` → `reviewedDeliveries`). Neither the helper nor the patch adds a
  command or a state change before the first command that differs.
- **The activity reads by id.** `ExecuteActivityInput.upstream` / `.reviewed` (`core/domain/inputs/execution.ts`)
  are persisted as the record's `inputData.upstream` / `.reviewed`, so the hosted session and the
  committed-file finalizer read the same (`engine-ports.ts` `storedRunOf` / `runFactsOf`).
  `runUpstreamOf` (`review-protocol/upstream-reads.ts`) turns them into `UpstreamReads` — each id
  through `upstreamDeliveryOf`: exactly one record of this change request's current run, delivered
  successfully, no panel member's, a registered doer contract's, of the level named — and refuses
  otherwise with `UpstreamRefusedError`, naming the level and the record. The gatherer and the engine
  read through it: a `prior_output` directive of a level's doer reads the accepted delivery by id
  (`collectPriorOutput`, `core/domain/prior-output.ts`), a level the upstream does not name is
  absent, and per-phase, CR-level and non-level directives (triage, intake) read as before. Which
  activities are a level's doer is read off the registered doer-side contracts, never named. A
  directive may name a side of its gate instead of an activity type — `{ kind: 'prior_output', of:
  'reviewed' | 'upstream' }`, resolved off the run's frozen gate row (`review-protocol/roster.ts`
  `gateDoersOf`); code review's directives are those two (`activities/code-review/definition.ts`).
  The engine records what it was given as the doer's `upstream`, or the reviewer's
  `reviewed.upstream`.
- **Legacy inputs.** Activities always run the new code, and an unpatched workflow still sends
  `reviewedDeliveries`. `legacyUpstreamOf` (`exact-design-delivery.ts`) converts it into ids, each
  held to the old checks (the record, its ownership, its saved digests); only the producers it names
  are read by id, every other directive by recency, as before. A run told neither reads by recency.
  `captureAcceptedDesignDeliveries` and `materializeDesignDelivery` keep working, from saved digests,
  for definitions frozen without the level fields; they go with `deprecatePatch` once no such change
  request can still run.

#### 6.6.8 A verdict names what it judged — staleness and the delivered tree

- **`reviewed`.** A reviewer's verdict records the delivery it judged: its record id, its
  `delivered` digest — a worktree-writing doer's `deliveredTree`, else the payload fingerprint
  (`deliveredIdentityOf`) — and the upstream ids it was given (`reviewedPartOf`). Nulls where it
  judged none (outside a gate, the final review's first round). An aggregating reviewer also names
  the tree it was dispatched on (`reviewed.tree`): for it the engine always takes the dispatch tree.
- **One exclusion set.** The paths that are no part of a delivery — the change request's docs folder
  whole (the step trail, `changes.md`, the reviewers' own documents, the plan file) and the
  repository's checks env file at `settings.verification.envPath` — are named once
  (`core/domain/delivery-only-paths.ts` `deliveryOnlyPaths`, marker
  `DELIVERY_TREE_EXCLUSION = 'cr-docs-folder+checks-env@1'`) and left out of every tree that stands
  for a delivery: the delivered tree the executor and finalize pin (`pinDeliveredTree`, marked
  `delivered.treeExclusion`), the tree a reviewer is dispatched on (`treeUnderReviewOf`, taken in the
  engine's `prepareActivity` before the reviewer writes anything) and a revise's tree now. A change
  to the set is a new marker. A check fingerprint keeps its own narrower exclusions
  (`check-fingerprint.ts`).
- **The staleness rule** (`reviewStalenessOf`): stale when the delivery under review now (the gate's
  latest delivery of the producer, read again at the verdict) is another record, or the same record
  delivered again, or — for a tree taken with the current set — when the dispatch tree is not its
  delivered tree. A tree taken without the marker (every record before it), or a dispatch tree that
  could not be taken, is `not_checked` — logged, never stale. A stale verdict ends the reviewer
  undelivered with `NoSubmitReason 'stale_review'` ("stale review: the tree under review X is not
  developer record Y's delivered tree Z"), which the gate parks on as a missing verdict — no workflow
  edit; finalize refuses one the same way and the ticket stays pending. Changed code under the same
  HEAD is refused; a newer document commit is not (`review-staleness.spec.ts`). The final review's
  first round, which judged no CR-scope delivery, is stale when one has arrived since its dispatch
  (`aggregateStalenessOf`).
  `local_verification` writes nothing into the worktree (`doer-reviewer-stale-review.sim.spec.ts`);
  a governed repository whose own checks write an un-ignored file would make every later code
  review stale.

#### 6.6.9 Design corrections — the declared evidence path

A gate that routes design corrections (`routes_design_corrections`, the plan gate) sends a finding on
an upstream level's delivery, or an escape a design gate recorded and nobody corrected, back to
that level's doer (verified-review-cycle 7.2). Which gate routes, and to which upstream doers,
is read off its frozen row (`upstreamProducersOfGate`, `routesDesignCorrections`), never off a name
(`review-protocol/design-correction.ts`, `state-design-correction.ts`).

- **The evidence is read at decision time** (`state-design-correction.ts` `correctionEvidence`),
  chosen by data first: a bundle captured for this very cycle (`reviewedDeliveriesRef`) is read as it
  always was — every history from before upstream by id, and a run that crossed the deploy
  mid-round; without one, a gate whose frozen row carries `levelId`, on a history that takes
  `doer-reviewer-upstream`, schedules the read-only `designCorrectionEvidenceFn`
  (`review-protocol/design-correction-evidence-read.ts`); anything else keeps the old refusal. The
  read takes the round's reviewer records, requires every one to have been handed the same
  `upstream` / `reviewed`, and keeps what the bundle kept: the exact review ids, cycle ownership,
  each delivery's saved digests (`materializeDesignDelivery`) and the upstream producers' outstanding
  escapes (`outstandingEscapesOf`). Its refusal blocks the gate (`designCorrectionUnavailable`), as a
  capture refusal did. Every approved plan round on a new change request makes one such read.
- **The batch names its producer.** A correction batch's doer side is `producer`, with its activity
  type (version 2), saved behind `wf.patched('correction-batch-producer')` — the saved bytes bound
  the batch's size, so which version is saved is a command-sequence decision. A version-1 batch,
  saved before, spelled it `planner` and named none; `design-correction-evidence.ts` decodes both to
  the one shape every consumer reads, and a version-1 producer is `LEGACY_CORRECTION_PRODUCER`
  (`pipeline/legacy-row-declarations.ts`).

#### 6.6.10 Locked in, and proved

**Lint.** `obligationDigest` may be imported only inside `governance/core/obligation-ledger/`
(`eslint.config.js`, `no-restricted-imports` over `apps/api/src/**`, tests and helpers exempt): a
reviewer compares saved digests and never rebuilds one. Three repo eslint rules (`eslint-rules/`,
each with its test in `test:eslint-rules`) hold the rest:

- **`rogo/level-record-parts-through-reader`** (`level-record-parts-through-reader.js`, typed
  linting) over `apps/api/src/**` (run audit included) and `apps/web/**`, the writer, specs, test
  helpers and frozen surfaces aside. It reports a read — a member access, a computed key of a
  literal type, a destructuring, `in`, `Object.hasOwn`, `Object.getOwnPropertyDescriptor`,
  `Reflect.get` / `has` / `getOwnPropertyDescriptor`, a call of a key getter the file declares
  (`fieldOf(x, 'revise')`: a function whose body reads its first parameter by its second) — of a
  part key (the delivery-layout parts, `delivered`'s fields, the legacy spellings, the level-only
  extension parts) off a value whose type does not declare it (`any`, a string index signature; for
  `Reflect`, `object` and `unknown` too). The reader's and the writer's typed views, a payload or
  submit by name, an imported helper, and keys other records share (`NOT_PART_KEYS`, each with its
  reason: `checks`, `run`, `upstream`, `reviewed`, …) are not reported — the type of a loose value
  cannot tell a level record from a verification record; those keys are read through the reader
  (`readDoerDelivery(…).checks`, `readDeliveryRunPart`, the writer's `runReferencesAmendment`) and
  held there by review. A read that must stay is in its
  `allow` option (`LEVEL_RECORD_PART_READS`, `eslint.config.js`), by file, keys and reason: today
  `submission-file.ts`'s `identity` (telling a pasted record in `result.json` from a bare
  submission) and `failed-list.ts`'s `structuredVerdict` (the hosted verdict signal, which carries
  the payload only there). The workflow bundle's reads (`failed-list.ts`, `convergence.ts`,
  `false-success-guard.ts`, `assurance-level.ts`, `shared-steps.ts`) go through the reader too.
  Two pricing adapters have an exact file/key exception for the external provider's unrelated
  `completion` token-rate field. That exception does not cover another part or another file;
  level-record completion reads still use the shared reader.
- **`rogo/no-level-activity-literal`** (`no-level-activity-literal.js`): no declared level's doer
  or reviewer name as a string literal (quoted, an expression-free template, a literal type) in
  `core/review-protocol/**`, `core/activities/developer/**`, `core/activities/code-review/**`,
  `core/activities/cr-reviewer/**` (the final review) or `state-design-correction.ts`. The names are `eslint-rules/level-activity-names.json`, held equal to
  `LEVELS` by `test/unit/change-requests/level-activity-names.spec.ts`, so a level added without its
  names fails `pnpm check`. Exempt: the declarations (`activities/*/level.ts`,
  `code-review/definition.ts`), the one legacy module (`pipeline/legacy-row-declarations.ts`), specs
  and helpers; the `wf.patched` name sets (`shared-steps.ts` `PANEL_CAPABLE_BY_MARKER`) lie outside
  its files.
- **`rogo/completion-through-policy`** bounds completion consumers to exact accepted references
  and shared assessment decisions. It refuses recency selectors and repeated check-boolean or
  step-status eligibility decisions at those semantic boundaries. Older dispatches have named,
  function-specific exceptions with reasons; history views and independent domain checks stay
  outside this boundary. `completion` also belongs to the parts-through-reader fence.

**Proved** in `pnpm check`: the generic contract suite, every level and every reviewer of it through
the real engine (`test/unit/change-requests/doer-reviewer-contract.spec.ts`, `describe.each(LEVELS)` —
writer → reader round trip, a reviewer built from the delivery alone, `upstream` as given, `checks`
read not recomputed, a stale `reviewed` refused); the circumstances matrix through `runGateCycle`
on the real contracts (`doer-reviewer-circumstances.spec.ts`); the reader and the writer on every captured
real record (`doer-reviewer-delivery-{reader,writer}.spec.ts`,
`packages/api-schemas/src/governance/delivery.spec.ts`), and the behaviour baseline over them
(`test/fixtures/behaviour-baseline/doer-reviewer/`); replay with the tracked corpus untouched.
The real-workflow companion (`test/sim/doer-reviewer-circumstances.sim.spec.ts`) runs in the
post-deploy test suite, outside the fake-only build gate. By
hand, on a copy of prod: `pnpm delivery:bench` reads every level record through the reader and runs
the reviewer-read path over the saved upstream ids (`apps/api/scripts/delivery-bench.ts`).

#### 6.6.11 Completion — facts, assessment, handoff and presentation

A successful submit records the delivery. Review approval and completion are separate facts.
`assessCompletion` is the pure owner of eligibility for `record_submission`, `finish_attempt`,
`approve_delivery`, `close_phase` and `approve_aggregate`. Frozen level/contract declarations
name applicable sources and the condition-set revision. Each source supplies stable condition
identity, owning record/capability, transitions, proof method, admission and prepared evidence;
the assessor performs no I/O or routing.

| Source | Owner of facts and applicability |
|---|---|
| Requirements | Requirement proof and declared architect/design checks; execution, inspection or analysis as declared. A due missing named spec retains mandatory C11; unread manifest coverage remains advisory. |
| Obligations | Registered checks and obligation/claim owners; `recordedChecksCompletion` adapts saved outcomes using the same admission as the submit gate. |
| Plan | Exact accepted planner delivery and common phase-step/final-fix adapters. Blocked owed steps remain unresolved at the phase's review and closure; the merge gate reads none. |
| Verification | Shared verification policy, existing runner, fingerprint, lease and baseline owners. Quick reuse and managed execution remain different profiles. |
| Scope | Accepted phase work, exact final-fix failed-list bounds and purpose-specific path provenance. Diagnostics grant no files. |
| Authorization | Existing waiver, gate override and closer-acceptance owners. An authorization binds actor, reason, transition, candidate and inputs; failed facts remain failed. |

Evidence is `proved`, `failed`, `unavailable`, `not_yet_required`, `not_applicable` or explicitly
waived. Existing mandatory checks keep their force; advisory checks and unknown advisory guidance
remain reviewable. Analysis/inspection does not invent a test-file requirement. Check waivers
retain their original items and exact consumed candidate binding and do not become closer acceptance.

The common delivery writer (`recordCompletion` / `advanceCompletionPart`) owns the `completion`
part. It retains assessments and explicit `current` / `sourceAssessments` pointers. Readers use
the shared delivery reader; source selection follows a saved pointer, never array position.
Unpointed history is historical. A retained incomplete handoff records its unresolved condition
and bounded action, finalizes the report once and lets the existing route owner repair, recover,
ask for correction or wait for a person. It does not grant scope or erase failed evidence.

Managed execution saves the full receipt on its execution record. After that record closes,
`publishManagedCompletionReceipt` amends its exact producer with only
`{source, recordId, inputDigest}` in `externalSourceAssessments`. The existing CR-store attempt
update fences generation, CR ownership and expected output, preserving concurrent amendments.
A self-owned final-fix receipt stays local. Consumers load the external receipt by id and validate
execution ownership, selected digest, producer content, generation, policy, actual settings,
required command coverage and fingerprint without rerunning a command. Missing, foreign,
unfinished, changed or derived proof is unavailable; an older quick pass cannot replace it.

System validators, requirement manifests, phase reviewers and closers consume the accepted
references handed to their dispatch; the managed validator at change-request scope is handed every
accepted phase and the exact aggregate fix. The submit that completes the change holds its named
specs, named tests and, for a fix at the merge gate, its recorded checks. Existing named
legacy functions handle definitions predating those companions. A modern missing reference is
refused, rather than supplied by the newest successful attempt. Existing workflow patch markers
and old histories stay supported; no rich assessment is copied into workflow state.

The shared `savedCompletionOf` projection and `renderSavedCompletion` formatter expose the saved
named decisions to prompts, review documents, CR panels, MCP/read models and run-audit evidence.
Presentation does not reassess eligibility. Submission accepted, review approved and completion
blocked may all remain visible on a historical record. A draft is not a recorded submission.

---

## 7. Retry Logic

### 7.1 Where Retries Live

Retries are handled by the **base Agent abstraction**, NOT by Temporal's retry policy. This is a deliberate design decision:

- Temporal retries are for infrastructure failures (worker crashes, network partitions). We let Temporal handle those with its default policy.
- Agent retries are for transient application failures (API rate limits, temporary model unavailability, malformed output). These are handled inside the agent's `execute()` method.

### 7.2 Retry Flow

```
Agent.execute(context)
  │
  ├── Attempt 1 → success → return { status: 'success', ... }
  │            └── transient error (rate limit, network, parse error)
  │
  ├── Attempt 2 → success → return { status: 'success', ... }
  │            └── transient error
  │
  ├── Attempt 3 → success → return { status: 'success', ... }
  │            └── transient error
  │
  └── All retries exhausted → return { status: 'blocked', error: '...' }
```

### 7.3 What Counts as Transient

| Transient (retry) | Non-transient (immediate block) |
|---|---|
| HTTP 429 (rate limit) | HTTP 401 (auth failure) |
| HTTP 500/502/503 (server error) | HTTP 400 (bad request — prompt issue) |
| Network timeout | Agent configuration error |
| JSON parse error on output | Missing required files in worktree |

### 7.4 Retry Timing

```typescript
const RETRY_CONFIG = {
  maxAttempts: 3,
  initialDelayMs: 2000,    // 2 seconds
  backoffMultiplier: 2,     // exponential backoff
  maxDelayMs: 30000,        // cap at 30 seconds
};

// Attempt 1: immediate
// Attempt 2: wait 2s
// Attempt 3: wait 4s
```

### 7.5 After All Retries Exhausted

1. Agent returns `{ status: 'blocked', error: '<description>' }`
2. Activity executor updates the activity record: `status = 'blocked'`
3. Activity executor publishes `activity.blocked` event
4. Workflow receives the blocked result
5. Workflow transitions CR to `blocked` state
6. Blocker notification created (stored in DB, pushed via Socket.io)
7. Workflow waits for human intervention (resume signal)

---

## 8. Pause / Resume / Cancel

### 8.1 Pause

**Trigger**: User calls `POST /api/v1/change-requests/:id/pause`  
**API handler**: Sends `pause` signal to the Temporal workflow  
**Workflow behavior**:

1. Signal handler sets `state.isPaused = true`
2. If an activity is currently running, it completes normally (we do not interrupt running agents)
3. Before the next step begins, the `gate()` function checks `isPaused`
4. If paused, the workflow:
   - Stores `previousStatus = currentStatus`
   - Transitions to `paused`
   - Calls `wf.condition(() => !state.isPaused || state.isCancelled)` to block
5. Workflow is now parked. Temporal keeps it alive durably.

### 8.2 Resume

**Trigger**: User calls `POST /api/v1/change-requests/:id/resume`  
**API handler**: Sends `resume` signal to the Temporal workflow  
**Workflow behavior**:

1. Signal handler sets `state.isPaused = false`
2. The `wf.condition()` resolves (isPaused is now false)
3. Workflow transitions from `paused` back to `previousStatus`
4. Execution continues from where it left off

For `blocked` state, resume works the same way. The operator resolves the external issue, then calls resume. The workflow retries the activity that caused the block.

### 8.3 Cancel

**Trigger**: User calls `POST /api/v1/change-requests/:id/cancel`  
**API handler**: Sends `cancel` signal to the Temporal workflow  
**Workflow behavior**:

1. Signal handler sets `state.isCancelled = true`
2. If the workflow is paused, the `wf.condition()` resolves (isCancelled check)
3. The workflow throws `CancellationError`
4. Catch block runs cleanup:
   - Removes the worktree (`cleanupWorktree` activity)
   - Transitions to `cancelled`
5. Workflow returns with `finalStatus: 'cancelled'`

If the workflow is in the middle of an activity when cancel is signaled, the activity completes but the `gate()` check before the next step catches the cancellation.

### 8.4 Signal Handling Summary

```
┌─────────────────────────────────────────────────────────┐
│                   Running Workflow                       │
│                                                         │
│  ┌─────────┐   pause   ┌────────┐   resume   ┌──────┐ │
│  │ Active  │ ────────► │ Paused │ ──────────► │Active│ │
│  └─────────┘           └────┬───┘             └──────┘ │
│       │                     │                           │
│       │ cancel              │ cancel                    │
│       ▼                     ▼                           │
│  ┌───────────────────────────────┐                     │
│  │  Cleanup + Cancelled          │                     │
│  └───────────────────────────────┘                     │
└─────────────────────────────────────────────────────────┘
```

---

## 9. Requirements Phase Detail

The requirements phase is unique in the workflow because it is a **human activity** — no agent is involved.

### 9.1 Lifecycle

```
1. User creates CR via API
   └── CR record created in DB with status: 'draft'
   └── No Temporal workflow yet

2. User writes requirements (can edit while in 'draft')
   └── Requirements stored on the CR record (title, description, requirements text)
   └── This is pure CRUD — no workflow involvement

3. User submits requirements via API: POST /api/v1/change-requests/:id/start
   └── API validates: title present, description present, requirements non-empty
   └── API starts the Temporal workflow: crWorkflow(input)
   └── Workflow ID: "cr-{changeRequestId}"

4. Workflow begins
   └── Transitions to 'requirements' state
   └── Publishes 'cr.requirements.waiting' event
   └── Calls wf.condition(() => state.requirementsSubmitted)
   └── Blocks — waiting for signal

5. Actually, there are two approaches here. Simplified for MVP v1:
   └── OPTION A (chosen): Requirements are already in the CR record from step 2.
       The API passes them as part of the workflow input. The workflow does NOT
       wait for a signal — it immediately creates the worktree and writes
       requirements.md.
   └── OPTION B (future): Requirements submitted via signal after workflow starts,
       allowing real-time collaboration.

   For MVP v1, we use OPTION A:
   └── Workflow receives requirements in CrWorkflowInput
   └── Creates worktree + feature branch
   └── Writes requirements.md to _docs/change-requests/CR-<n>-<slug>/requirements.md
   └── Transitions to 'design'
```

### 9.2 MVP v1 Simplification

Since MVP v1 does not support real-time collaborative requirements editing, the flow is:

1. User creates CR (draft)
2. User edits CR requirements via CRUD API (still draft)
3. User calls "start" — requirements are frozen, workflow begins
4. Workflow creates worktree, writes requirements.md, and proceeds to design

The `submitRequirements` signal is defined but not used in MVP v1. It exists for future use when we want the workflow to wait for requirements after starting.

### 9.3 Requirements File Format

Written to: `_docs/change-requests/CR-<number>-<slug>/requirements.md`

```markdown
# CR-<number>: <title>

## Description
<user-provided description>

## Requirements
<user-provided requirements text>

## Acceptance Criteria
<user-provided criteria, if any>

---
*Generated by Rogo at <timestamp>*
*Change Request ID: <uuid>*
```

This file is the primary input for all downstream agents. The solution architect reads it. The release planner reads it. Every agent in the pipeline has access to this file in the worktree.

#### A work item's brief and its proposed approach

A change request that comes from a work item gets its `requirements.md` from intake's brief
(`renderBrief`, `change-requests/core/cr-intake/brief.ts`, the one writer): the work item in its
own words — its description and its kind's own text, each under the label its form uses — its
"Done when" lines (`DW1`…), what its form settled, and the change request's part in the intake.

When the work item carries a **proposed approach** (`WorkItem.guidance`, a Request's, a Bug's or
Tech debt's — the steps of the plan phases it was filed from, `_plans/plans-in-rogo-work-units.md`),
the brief writes it after "Done when", kept apart from what is needed:

```markdown
### Proposed approach — strong default, not binding

<the phases' steps, each phase under its title and the DW lines it delivers>

Follow it unless the code, the code map or the governing documents say otherwise; record each
departure as *Deviation from guidance: what, why*.
```

The solution architect and the detailed designer follow it and list each departure, with its
reason, under a `### Deviations from guidance` heading in their narrative; a design reviewer finds a
departure with no stated reason (`_docs/prompts/solution_architect.md`, `detailed_design.md`, the
design review prompts). Intake's own prompt shows it under the same label, and the work item's
digest reads it only when it is there, so editing it after intake read the item sends the open
intake back to its analyst (see "Intake follows its work item" below) while a work item without one
keeps its digest. No section when there is none.

### Writing to the analyst after a submit

A message to a hosted analyst leaves the submitted proposal `submitted`, so it can still be approved.
It goes back to `drafting` when the analyst revises it (`update_proposal`, `record_decision`,
`record_owner_shape`) or asks a new batch, and when the person comments on a part, changes an answer
or decides the shape. On a headless intake every write runs the analyst again, so a message sends it
back too.

### Intake follows its work item

An open intake keeps the reading it worked from: the work item's digest (its sections, "Done when"
lines, repositories, files and proposed approach), its "Done when" lines and its pinned commits.
Anything that changes the work item sends a work signal; the intake's consumer group on
`rogo:work-signals` (`rogo-cr-intake-work-items`, `IntakeWorkItemConsumer`) calls
`IntakeService.workItemChanged`. When the digest differs, the intake records the new reading, moves
a submitted proposal back to `drafting` and tells the analyst what changed; the analyst submits
again, unchanged when the proposal still holds. A signal that changes nothing in the digest (a
status move, a linked change request) is ignored, and so is one for an intake that is approving or
closed, or a headless one that is asking the person.

Approve keeps the digest check as the backstop for a change it reaches before the signal: it
refuses `WORK_ITEM_CHANGED`, records the new reading and sends the intake back the same way, so the
next submitted version is approved. The reading is recorded every time the intake is sent back:
an intake never compares against a reading the analyst was not told about.

---

## 10. SOLID Compliance

### Single Responsibility Principle

| Component | Single Responsibility |
|-----------|----------------------|
| `crWorkflow` | Orchestrates the CR lifecycle — decides what runs next |
| `phaseWorkflow` | Orchestrates a single phase — sequences activities within a phase |
| `IActivityExecutor` | Executes a single activity — resolve agent, invoke, record result |
| `IAgentResolver` | Resolves which agent handles a given activity type at a given scope |
| `IEventPublisher` | Publishes events to Redis Streams |
| `IWorkflowService` | API-layer interface for starting/signaling/querying workflows |
| `transitionState()` | Validates and persists a state transition |
| `executeGateCycle()` | Manages the produce-validate-revise loop (N validators) |
| `executeStep()` | Dispatches one workflow step by its `kind` |
| `loadWorkflowDefinition` | Resolves the active WorkflowDefinition for the scope |

No component does two of these things. The workflow does not invoke agents directly. The activity executor does not manage workflow state. The agent resolver does not execute activities.

### Open/Closed Principle

- **New activity types**: Add a row to the `activities` table and assign an agent. No code changes to the workflow engine.
- **New agent types**: Implement the base `Agent` interface. The `IActivityExecutor` and `IAgentResolver` work with any agent type.
- **New workflow phases**: The CR workflow is structured as a sequence of steps. Adding a step (e.g., "security review" after implementation) means adding a block to the workflow function. Existing steps are untouched.
- **New review levels (or new validator types entirely)**: L2-L5 are already defined as activity types. Activating them means assigning a non-null agent AND adding them to a step's `validatorActivityTypes` in a Workflow Definition. `executeGateCycle` handles any number of validators with `approvalPolicy: 'all' | 'majority'`.
- **New workflow shapes**: Insert a new Workflow Definition row scoped to a client/customer/repo. The interpreter walks it without code changes.

### Liskov Substitution Principle

Any implementation of these interfaces is fully substitutable:

- `IActivityExecutor` — a mock executor for testing, a real executor for production
- `IAgentResolver` — a mock resolver that always returns a test agent, or the real DB-backed resolver
- `IEventPublisher` — a no-op publisher for testing, a Redis publisher for production
- `IWorkflowService` — a mock service for API testing, the real Temporal client for production

### Interface Segregation Principle

| Interface | Does NOT include |
|-----------|-----------------|
| `IWorkflowService` | Activity-level methods (execute, retry, resolve agent) |
| `IActivityExecutor` | Workflow-level methods (start workflow, signal, query) |
| `IAgentResolver` | Activity execution or workflow orchestration |
| `IEventPublisher` | Event consumption or archival |

Each interface is small and focused. A consumer only depends on the interface it actually uses.

### Dependency Inversion Principle

```
┌──────────────┐         ┌──────────────────┐
│  crWorkflow  │ ──────► │ IActivityExecutor │ ◄─── ActivityExecutorImpl
└──────────────┘         └──────────────────┘
       │
       │                 ┌──────────────────┐
       └───────────────► │ IEventPublisher   │ ◄─── DurableEventPublisher
                         └──────────────────┘

┌──────────────────────┐  ┌──────────────────┐
│ ActivityExecutorImpl │► │ IAgentResolver    │ ◄─── DbAgentResolver
└──────────────────────┘  └──────────────────┘

┌──────────────┐         ┌──────────────────┐
│  API Layer   │ ──────► │ IWorkflowService  │ ◄─── TemporalWorkflowService
└──────────────┘         └──────────────────┘
```

High-level modules (workflows, API) depend on abstractions (interfaces). Low-level modules (database queries, Redis clients, Temporal SDK calls) implement those abstractions. Nothing in the workflow code imports a concrete class.

---

## Appendix A: Temporal Activity Timeouts

| Activity | `startToCloseTimeout` | `heartbeatTimeout` | Notes |
|----------|----------------------|--------------------|----|
| `executeAgentActivity` | setting `workflow.agentStep.startToCloseTimeoutMs`, default 2h | setting `workflow.agentStep.heartbeatTimeoutMs`, default 90s | Frozen per change request; agent work can be long; heartbeat ensures liveness |
| `executeSystemActivity` | 10m | 2m | Verification, commit, close |
| `createWorktree` | 2m | — | Clone + branch creation |
| `cleanupWorktree` | 1m | — | Worktree removal |
| `writeRequirementsFile` | 30s | — | File write |
| `mergeFeatureBranch` | 2m | — | Git merge + push |
| `createPullRequest` | 1m | — | GitHub API call |
| `updateCrState` | 10s | — | DB update |
| `publishEvent` | 10s | — | Redis Streams write |
| `resolveAgent` | 5s | — | DB query |
| `createActivityRecord` | 5s | — | DB insert |
| `updateActivityRecord` | 5s | — | DB update |

## Appendix B: Workflow IDs

| Workflow | ID Pattern | Example |
|----------|-----------|---------|
| CR Workflow | `cr-{changeRequestId}` | `cr-a1b2c3d4-...` |
| Phase Workflow | `phase-{changeRequestId}-{phaseIndex}` | `phase-a1b2c3d4-...-0` |

These IDs are deterministic, which means:
- Restarting a workflow with the same ID will fail (no accidental duplicates)
- You can query any workflow by constructing its ID from the CR ID

## Appendix C: Event Types

Events published to Redis Streams by the workflow engine:

| Event Type | When | Data |
|------------|------|------|
| `cr.state.changed` | Every state transition | `{ fromStatus, toStatus }` |
| `cr.requirements.waiting` | Workflow waiting for requirements | — |
| `cr.activity.started` | Activity begins | `{ activityType, agentId }` |
| `cr.activity.completed` | Activity finishes | `{ activityType, status, duration }` |
| `cr.activity.blocked` | Activity blocked after retries | `{ activityType, error }` |
| `cr.gate.cycle.iterated` | A gate round rejected (§6.2.1, §6.4) | `{ cycle, accumulated, decisions, failedList? }`, plus `validators` and `skipped?` when a round left a validator out; a past CR's design-gate round may also name `lensesSkipped` |
| `cr.gate.max_cycles` | Gate cycle max cycles exceeded | `{ producerActivityType, validatorActivityTypes, cyclesUsed, comments }` |
| `cr.gate.lens_skipped` | **Past CRs only** — a design-gate round left out a concern lens the change did not need; no gate runs a lens now (§6.2.2) | `{ cycle, producer, assuranceLevel, validators, skipped: [{ activityType, reason }], lenses: [{ activityType, because }] }` |
| `cr.gate.questions_answered` | **Past CRs only** — the questions round: the doer's answer run (`answer_review_questions`) delivered or did not, and the asking reviewers ran again (§6.2.2) | `{ cycle, producer, askedBy, questionIds, answered, answerRecordId? }` |
| `cr.gate.findings_refuted` | **Past CRs only** — every finding of an L3 rejection died in the refuter (`refutation`), so the round passed (§6.2.2) | `{ cycle, producer, killed }` |
| `cr.gate.threads_escalated` | **Past CRs only** — a reviewer kept a review thread disputed after two `disagree` replies, so the gate parked for a person (§6.2.2) | `{ cycle, producer, escalated: [{ reviewer, threadIds }] }` |
| `cr.phase.started` | Phase child workflow begins | `{ phaseIndex, phaseName }` |
| `cr.phase.completed` | Phase child workflow finishes | `{ phaseIndex, status, commitSha }` |
| `cr.workflow.completed` | CR workflow finishes | `{ finalStatus, phasesCompleted }` |

---

*End of document.*
