import { createV9Worker, queryProgress, signalV9 } from './_v9.js';
// J1 — deterministic simulation harness over the REAL CR workflow interpreter.
// A seeded PRNG generates random-but-legal operation sequences; the real
// `crWorkflow` runs under @temporalio/testing's local dev server with seed-driven
// MOCK activities that record the event trajectory. After each run the J4
// invariants are asserted on that trajectory — on failure the SEED is printed,
// which replays the exact interleaving. No docker, no real infra.
//
// Isolation: the workflow bundle is built ONCE; each run gets a FRESH worker
// (from the prebuilt bundle, so no re-webpack) whose activities close over that
// run's own context — no cross-run shared state. `runUntil` stops the per-run
// worker when the workflow settles.

import { fileURLToPath } from 'node:url';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { bundleWorkflowCode, type WorkflowBundleWithSourceMap } from '@temporalio/worker';

import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type {
  CrStatus,
  ScopeContext,
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../../src/change-requests/core/domain/workflow.js';
import {
  type CrWorkflowResult,
  crWorkflow,
} from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import {
  answerAskSignal,
  pauseSignal,
  resumeSignal,
} from '../../src/change-requests/infrastructure/temporal/workflows/signals-queries.js';
import { type CrEventFacts, checkCrInvariants } from '../../src/platform/core/domain/invariants.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);

// A legal, graph-adjacent statusOnEntry chain of plain activity steps. Exercises
// the interpreter's status machine, retry-on-block/resume, pause/resume, and
// cancel WITHOUT the gate-cycle / child-phase machinery (the ideas doc's "start
// narrow on the pause/cancel/resume state machine"). Each consecutive distinct
// status is a legal CR_TRANSITIONS edge, and every one has legal blocked/paused
// entry+exit — so a random control interleaving stays legal by construction.
const STEP_STATUSES: CrStatus[] = [
  'design',
  'design_review',
  'planning',
  'plan_review',
  'implementation',
  'final_review',
];

function buildDefinition(): WorkflowDefinitionRow {
  const steps: WorkflowStepRow[] = STEP_STATUSES.map((statusOnEntry, i) => ({
    id: `step-${String(i)}`,
    stepIndex: i,
    nextStepIndex: null,
    kind: 'activity',
    activityType: `sim_activity_${String(i)}`,
    config: { statusOnEntry },
  }));
  return {
    id: 'sim-cr-def',
    name: 'sim-cr',
    kind: 'cr',
    version: 1,
    scopeLevel: 'global',
    scopeId: null,
    steps,
  };
}

const SCOPE: ScopeContext = {
  changeRequestId: 'sim-cr',
  repositoryId: 'sim-repo',
  repositoryName: 'sim-repo-name',
  projectId: 'sim-project',
  projectName: 'sim-project-name',
  productId: 'sim-product',
  productName: 'sim-product-name',
  customerId: 'sim-customer',
  customerName: 'sim-customer-name',
  clientId: 'sim-client',
  clientName: 'sim-client-name',
};

// ── Per-run recorder + mock activities ───────────────────────────────────────

// `ask` (_plans/mvp-rework/05-asking-the-person.md, "Test seams"): the target step's first attempt
// asks the person (`waiting` with an ask); the driver answers it once the CR blocks. Never drawn
// from a seed (`SCENARIOS` leaves it out), so every seed's plan is what it was.
export type Scenario = 'complete' | 'fail' | 'block' | 'cancel' | 'pause' | 'ask';

// The step key and ask id a simulated ask names.
export function simAskOf(stepId: string): { stepKey: string; askId: string } {
  return { stepKey: `${stepId}/cycle-1`, askId: `ask-${stepId}` };
}

interface RunContext {
  scenario: Scenario;
  targetStep: number; // seed-chosen fault/control target
  status: CrStatus; // current committed status (mock transition tracks it)
  events: CrEventFacts[];
  attempts: Map<string, number>; // per-stepId execute attempts
}

const ACTIVITY_DELAY_MS = 10; // window for the signal driver to observe live state
function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// Build the mock activity set bound to ONE run's context. Faithful to prod where
// it matters: setCrStatusFn is a plain idempotent set (Phase 8) that records
// the `cr.state.changed` edge the J4 legality invariant is checked against.
function makeActivities(c: RunContext) {
  return {
    setCrStatusFn: (input: { status: CrStatus }): Promise<void> => {
      c.status = input.status;
      return Promise.resolve();
    },
    executeActivityFn: async (input: {
      stepId: string;
    }): Promise<{
      activityRecordId: string;
      result: { status: string; outputData: null; artifacts: []; waiting?: unknown };
    }> => {
      await delay(ACTIVITY_DELAY_MS);
      const attempt = (c.attempts.get(input.stepId) ?? 0) + 1;
      c.attempts.set(input.stepId, attempt);
      const stepIndex = Number(input.stepId.split('-')[1] ?? -1);

      let status = 'success';
      // Fail / block only on the FIRST attempt of the target step; succeed on
      // resume. A failure PARKS the CR (Phase 5) exactly like a block — the
      // operator's resume is what re-runs the step.
      if (c.scenario === 'fail' && stepIndex === c.targetStep && attempt === 1) status = 'failed';
      if (c.scenario === 'block' && stepIndex === c.targetStep && attempt === 1) status = 'blocked';
      if (c.scenario === 'ask' && stepIndex === c.targetStep && attempt === 1) {
        const { stepKey, askId } = simAskOf(input.stepId);
        return {
          activityRecordId: `rec-${input.stepId}-${String(attempt)}`,
          result: {
            status: 'waiting',
            outputData: null,
            artifacts: [],
            waiting: {
              ticketId: `ticket-${askId}`,
              slot: { changeRequestId: 'sim-cr', phaseId: null, activityType: 'sim', stepKey },
              ask: { askId },
            },
          },
        };
      }
      return {
        activityRecordId: `rec-${input.stepId}-${String(attempt)}`,
        result: { status, outputData: null, artifacts: [] },
      };
    },

    publishEventFn: (event: { type: string; data: Record<string, unknown> }): Promise<void> => {
      c.events.push({ type: event.type as CrEventFacts['type'], data: event.data });
      return Promise.resolve();
    },

    // Never reached by the plain-activity definition, but must be registered.
    synthesizePhasesFn: (): Promise<[]> => Promise.resolve([]),
    transitionPhaseStateFn: (): Promise<{ changed: boolean }> =>
      Promise.resolve({ changed: false }),
    cleanupCrWorktreeFn: (): Promise<void> => Promise.resolve(),
    cancelOpenTicketsFn: (): Promise<{ cancelled: number }> => Promise.resolve({ cancelled: 0 }),
  };
}

// ── Seeded scenario generation ───────────────────────────────────────────────

const SCENARIOS: Scenario[] = ['complete', 'fail', 'block', 'cancel', 'pause'];

export interface SimPlan {
  seed: number;
  scenario: Scenario;
  targetStep: number;
}

// mulberry32 — a tiny, well-distributed seeded PRNG. Deterministic: the same seed
// always yields the same stream, so a printed seed replays a run exactly.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a += 1_831_565_813; // 0x6D2B79F5 — mulberry32's increment (decimal dodges the hex-case lint conflict)
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

export function planForSeed(seed: number): SimPlan {
  const rng = mulberry32(seed);
  const scenario = SCENARIOS[Math.floor(rng() * SCENARIOS.length)] ?? 'complete';
  const targetStep = Math.floor(rng() * STEP_STATUSES.length);
  return { seed, scenario, targetStep };
}

// ── The runner ───────────────────────────────────────────────────────────────

export interface SimHarness {
  run(plan: SimPlan): Promise<{ result: CrWorkflowResult; events: CrEventFacts[] }>;
  shutdown(): Promise<void>;
}

export async function createSimHarness(): Promise<SimHarness> {
  // Bundle the workflows ONCE (env-independent) — every per-run worker reuses it,
  // so no re-webpack per seed.
  const workflowBundle: WorkflowBundleWithSourceMap = await bundleWorkflowCode({
    workflowsPath: WORKFLOWS_PATH,
  });

  async function run(plan: SimPlan): Promise<{ result: CrWorkflowResult; events: CrEventFacts[] }> {
    const c: RunContext = {
      scenario: plan.scenario,
      targetStep: plan.targetStep,
      status: 'draft',
      events: [],
      attempts: new Map(),
    };

    // A PRISTINE dev server per run. The local dev server's signal/`wf.condition`
    // resume path proved unreliable for a *second* workflow on a shared server
    // (block/pause would never un-park); a fresh server per seed is the robust
    // isolation. No long timers, so real time costs nothing.
    const env = await TestWorkflowEnvironment.createLocal();
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: 'sim',
        workflowBundle,
        activities: makeActivities(c),
      });

      const input: CrWorkflowInput = {
        changeRequestId: 'sim-cr',
        correlationId: `sim-${String(plan.seed)}`,
        definition: buildDefinition(),
        phaseDefinition: buildDefinition(),
        scopeContext: SCOPE,
      };

      const result = await worker.runUntil(async () => {
        const handle = await env.client.workflow.start(crWorkflow, {
          args: [input],
          workflowId: `sim-cr-${String(plan.seed)}`,
          taskQueue: 'sim',
        });
        await driveSignals(handle, plan);
        return handle.result();
      });

      return { result, events: c.events };
    } finally {
      await env.teardown();
    }
  }

  // Each run owns (and tears down) its own env, so there's nothing persistent to
  // clean up here.
  const shutdown = (): Promise<void> => Promise.resolve();

  return { run, shutdown };
}

// Signal driver: react to the workflow's live status to inject control ops at the
// right moment. Deterministic despite real time because it polls the query and
// only fires once the target state is observed.
async function driveSignals(
  handle: Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>,
  plan: SimPlan,
): Promise<void> {
  if (plan.scenario === 'complete') return;

  // Keep polling until the workflow reaches a terminal state, RE-SENDING the
  // control signal each tick. Re-sending is idempotent (resumeRequested/isPaused
  // are booleans) and defends against a single resume racing the `wf.condition`
  // wake-up: if one send is missed, the next lands. The loop only exits on a
  // terminal status or a closed workflow.
  for (let i = 0; i < 800; i++) {
    let status: CrStatus;
    try {
      status = (await queryProgress(handle)).status;
    } catch {
      return; // workflow closed
    }
    if (status === 'completed' || status === 'failed' || status === 'cancelled') return;

    await control(handle, plan, status);
    await delay(15);
  }
}

type SimHandle = Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>;

// One tick's control op for the plan, given the workflow's status.
async function control(handle: SimHandle, plan: SimPlan, status: CrStatus): Promise<void> {
  switch (plan.scenario) {
    case 'cancel': {
      // Real cancellation (Phase 5): a cancel request, not a signal.
      await handle.cancel();
      return;
    }
    case 'ask': {
      // The answer to the target step's ask, re-sent each tick: a duplicate is dropped.
      if (status === 'blocked') {
        await signalV9(handle, answerAskSignal, simAskOf(`step-${String(plan.targetStep)}`));
      }
      return;
    }
    case 'block':
    case 'fail': {
      if (status === 'blocked') await signalV9(handle, resumeSignal);
      return;
    }
    default: {
      await signalV9(handle, status === 'paused' ? resumeSignal : pauseSignal);
    }
  }
}

// The pure assertion each run applies. Exported so J5 reuses the identical check.
export function assertRunInvariants(
  plan: SimPlan,
  result: CrWorkflowResult,
  events: CrEventFacts[],
): void {
  const violations = checkCrInvariants({
    changeRequestId: 'sim-cr',
    events,
    snapshotStatus: result.finalStatus,
  });
  if (violations.length > 0) {
    throw new Error(
      `J1 invariant violation — reproduce with seed=${String(plan.seed)} ` +
        `(scenario=${plan.scenario}, targetStep=${String(plan.targetStep)}):\n` +
        violations.map((v) => `  • [${v.invariant}] ${v.message}`).join('\n'),
    );
  }
}
