import { bundleV9WorkflowCode, createV9Worker, queryStatus, signalV9 } from './_v9.js';

// The design panel through the REAL CR workflow (_plans/mvp-rework/09-design-panel.md, "Workflow"),
// under @temporalio/testing's time-skipping server with scripted activities — the workflow-level
// sim the deleted `activity-panel.sim.spec.ts` was, back on a producer panel's marker:
//
//   - the design step runs two members, then the consolidator with their records, on a history
//     that records `design-panel`;
//   - its consolidator fails: the step parks keeping the members, and Resume runs the consolidator
//     alone on the same member records;
//   - a redo while the step is parked drops what it kept: every member runs again;
//   - a redo while the members run stops them and SETTLES them before the rewind, and a cancel
//     stops and settles them before the workflow ends — no member runs on after either.
//
//   - its consolidator asks the person (05): the CR blocks on the step key's wait, and the answer
//     runs the consolidator alone again — the same call, with `answerTo` and the same member
//     records; no member runs again, and the history records both markers.
//
// Run alone with
// `pnpm --filter @rogo/api exec vitest run --project sim test/sim/design-panel.sim.spec.ts`;
// `pnpm check` does not run the sim project.

import { fileURLToPath } from 'node:url';
import type { CrProgressState } from '@rogo/api-schemas';

import { Context } from '@temporalio/activity';
import { ApplicationFailure } from '@temporalio/common';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import type { Panel } from '../../src/change-requests/core/domain/activity-panel.js';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type {
  ScopeContext,
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../../src/change-requests/core/domain/workflow.js';
import type { ExecuteActivityFnInput } from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import {
  type CrWorkflowResult,
  crWorkflow,
} from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import {
  answerAskSignal,
  redoFromStepSignal,
  resumeSignal,
} from '../../src/change-requests/infrastructure/temporal/workflows/signals-queries.js';
import { untilWaiting } from './_parked.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
const TASK_QUEUE = 'design-panel-sim';
const DESIGN = 'solution_architect';
// The consolidator's ask (05): its id, and the step key it waits on.
const ASK_ID = 'ask-consolidator';
const ASK_STEP_KEY = `act-0--${DESIGN}/cycle-1`;

const SCOPE: ScopeContext = {
  changeRequestId: 'dp-cr',
  repositoryId: 'dp-repo',
  repositoryName: 'dp-repo-name',
  projectId: 'dp-project',
  projectName: 'dp-project-name',
  productId: 'dp-product',
  productName: 'dp-product-name',
  customerId: 'dp-customer',
  customerName: 'dp-customer-name',
  clientId: 'dp-client',
  clientName: 'dp-client-name',
};

const PANEL: Panel = {
  assignmentId: 'row-design',
  consolidatorAgentId: 'agent-opus',
  members: [
    { key: 'm1', agentId: 'agent-opus', family: 'anthropic' },
    { key: 'm2', agentId: 'agent-sol-low', family: 'openai' },
  ],
  reviseBy: 'consolidator',
};

// ── the scripted world ─────────────────────────────────────────────────────

// What one call of a seat does: deliver, fail, hang until it is cancelled, or ask the person.
type Answer = 'ok' | 'fail' | 'hang' | 'ask';

interface World {
  script: Map<string, Answer[]>;
  // Every call by seat: `solution_architect~m1`, `solution_architect#consolidator`, `after`.
  calls: string[];
  // Every call's run and innermost round as the workflow told it (activity-data-model 2.2):
  // `<seat> run<n> round<r> <openedBy>`.
  placed: string[];
  // The consolidator calls' member records, in order.
  consolidatorMembers: string[][];
  // The consolidator calls' `answerTo`, in order (null: not an answer's re-run).
  consolidatorAnswers: (string | null)[];
  // The seats a cancellation reached, once their run had stopped (settled).
  settled: string[];
  events: { type: string; data: Record<string, unknown> }[];
  states: CrProgressState[];
  memberRecords: Map<string, string[]>;
}

function world(script: Record<string, Answer[]>): World {
  return {
    script: new Map(Object.entries(script)),
    calls: [],
    placed: [],
    consolidatorMembers: [],
    consolidatorAnswers: [],
    settled: [],
    events: [],
    states: [],
    memberRecords: new Map(),
  };
}

function seatOf(input: ExecuteActivityFnInput): string {
  if (input.panel?.role === 'member') return `${input.activityType}~${input.panel.key}`;
  if (input.panel?.role === 'consolidator') return `${input.activityType}#consolidator`;
  return input.activityType;
}

// Runs until it is cancelled, heartbeating — a cancellation reaches an activity only through its
// heartbeat — and records that it settled.
function hang(w: World, seat: string): Promise<never> {
  const context = Context.current();
  return new Promise<never>((_resolve, reject) => {
    const beat = setInterval(() => {
      context.heartbeat();
    }, 50);
    context.cancellationSignal.addEventListener(
      'abort',
      () => {
        clearInterval(beat);
        w.settled.push(seat);
        reject(ApplicationFailure.nonRetryable(`${seat} cancelled`));
      },
      { once: true },
    );
  });
}

function scriptedExecute(w: World) {
  return async (input: ExecuteActivityFnInput): Promise<unknown> => {
    const seat = seatOf(input);
    w.calls.push(seat);
    w.placed.push(
      `${seat} run${String(input.run)} round${String(input.placement?.at(-1)?.round)} ${String(input.openedBy)}`,
    );
    if (input.panel?.role === 'consolidator') {
      w.consolidatorMembers.push([...input.panel.memberRecordIds]);
      w.consolidatorAnswers.push(input.answerTo ?? null);
    }
    const activityRecordId = input.recordId;
    if (activityRecordId === undefined)
      throw new Error('workflow did not preallocate the activity record');
    if (input.panel?.role === 'member')
      w.memberRecords.set(seat, [...(w.memberRecords.get(seat) ?? []), activityRecordId]);
    const answer = w.script.get(seat)?.shift() ?? 'ok';
    if (answer === 'hang') return hang(w, seat);
    if (answer === 'ask') {
      return {
        activityRecordId,
        result: {
          status: 'waiting',
          outputData: null,
          artifacts: [],
          waiting: {
            ticketId: `ticket-${ASK_ID}`,
            slot: {
              changeRequestId: input.changeRequestId,
              phaseId: null,
              activityType: input.activityType,
              stepKey: ASK_STEP_KEY,
            },
            ask: { askId: ASK_ID },
          },
        },
      };
    }
    if (answer === 'fail') {
      return {
        activityRecordId,
        result: {
          status: 'failed',
          outputData: null,
          errorMessage: `${seat} failed`,
          artifacts: [],
        },
      };
    }
    return {
      activityRecordId,
      result: { status: 'success', outputData: { shape: 'raw', summary: seat }, artifacts: [] },
    };
  };
}

function otherActivities(w: World): Record<string, (...args: never[]) => unknown> {
  return {
    publishEventFn: (event: { type: string; data: Record<string, unknown> }) => {
      w.events.push({ type: event.type, data: event.data });
      return Promise.resolve();
    },
    projectCrStateFn: ({ state }: { state: CrProgressState }) => {
      w.states.push(structuredClone(state));
      return Promise.resolve();
    },
    transitionPhaseStateFn: () => Promise.resolve({ changed: true }),
    synthesizePhasesFn: () => Promise.resolve([]),
    cleanupCrWorktreeFn: () => Promise.resolve(),
    cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
    resolvePanelsFn: (input: { activityTypes: string[] }) =>
      Promise.resolve(
        Object.fromEntries(
          input.activityTypes.map((type) => [
            type,
            type === DESIGN ? { kind: 'panel', panel: PANEL } : { kind: 'single' },
          ]),
        ),
      ),
    prepareRedoFn: () => Promise.resolve({ outcome: 'none', number: null }),
  };
}

// ── the definition: the design step, then one more ─────────────────────────

function activityStep(stepIndex: number, activityType: string): WorkflowStepRow {
  return {
    id: `act-${String(stepIndex)}`,
    stepIndex,
    nextStepIndex: null,
    kind: 'activity',
    activityType,
    config: {},
  };
}

function definition(kind: 'cr' | 'phase', steps: WorkflowStepRow[]): WorkflowDefinitionRow {
  return {
    id: `dp-${kind}`,
    name: `dp-${kind}`,
    kind,
    version: 1,
    scopeLevel: 'global',
    scopeId: null,
    steps,
  };
}

function crInput(crId: string): CrWorkflowInput {
  return {
    changeRequestId: crId,
    correlationId: `corr-${crId}`,
    definition: definition('cr', [activityStep(0, DESIGN), activityStep(1, 'after')]),
    phaseDefinition: definition('phase', []),
    scopeContext: { ...SCOPE, changeRequestId: crId },
  };
}

// ── driving ────────────────────────────────────────────────────────────────

type Handle = Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>;

async function until(
  what: string,
  check: () => boolean | Promise<boolean>,
  withinMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + withinMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting until ${what}`);
}

// Waits in real time for the run to close (as `worker-interrupted.sim.spec.ts` does), and reads
// its final status off the completion event, or `cancelled`.
async function finish(handle: Handle): Promise<string> {
  await until(
    `${handle.workflowId} closes`,
    async () => (await handle.describe()).status.name !== 'RUNNING',
  );
  const last = (await handle.fetchHistory()).events?.at(-1);
  if (last?.workflowExecutionCanceledEventAttributes != null) return 'cancelled';
  const data = last?.workflowExecutionCompletedEventAttributes?.result?.payloads?.[0]?.data;
  if (data === undefined || data === null) return String(last?.eventType);
  return (JSON.parse(Buffer.from(data).toString('utf8')) as CrWorkflowResult).finalStatus;
}

// The patch markers a history recorded.
async function markersOf(handle: Handle): Promise<string[]> {
  const out: string[] = [];
  for (const event of (await handle.fetchHistory()).events ?? []) {
    const marker = event.markerRecordedEventAttributes;
    if (marker?.markerName !== 'core_patch') continue;
    const data = marker.details?.['patch-data']?.payloads?.[0]?.data;
    if (data === undefined || data === null) continue;
    const id: unknown = (JSON.parse(Buffer.from(data).toString('utf8')) as { id?: unknown }).id;
    if (typeof id === 'string') out.push(id);
  }
  return out;
}

const parksOf = (w: World) => [
  ...new Map(
    w.states.flatMap((state) => (state.park === null ? [] : [[state.park.id, state] as const])),
  ).values(),
];
const errorParksOf = (w: World) => parksOf(w).filter((state) => state.park?.kind === 'error');
const MEMBERS = [`${DESIGN}~m1`, `${DESIGN}~m2`];
const CONSOLIDATOR = `${DESIGN}#consolidator`;
const sortedFirst = (calls: readonly string[], n: number) =>
  calls.slice(0, n).toSorted((a, b) => a.localeCompare(b));

describe('the design panel through the CR workflow (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;

  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  async function scenario(w: World, fn: (start: () => Promise<Handle>) => Promise<void>) {
    const env = await TestWorkflowEnvironment.createTimeSkipping();
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: TASK_QUEUE,
        workflowBundle: bundle,
        activities: { ...otherActivities(w), executeActivityFn: scriptedExecute(w) },
      });
      let n = 0;
      await worker.runUntil(
        fn(() => {
          n += 1;
          const input = crInput(`dp-${String(Date.now())}-${String(n)}`);
          return env.client.workflow.start(crWorkflow, {
            args: [input],
            workflowId: `cr-${input.changeRequestId}`,
            taskQueue: TASK_QUEUE,
          });
        }),
      );
    } finally {
      await env.teardown();
    }
  }

  it('runs two members then the consolidator with their records, under `design-panel`', async () => {
    const w = world({});
    await scenario(w, async (start) => {
      const handle = await start();
      expect(await finish(handle)).toBe('completed');
      expect(await markersOf(handle)).toContain('design-panel');
    });
    expect(sortedFirst(w.calls, 2)).toEqual(MEMBERS);
    expect(w.calls.slice(2)).toEqual([CONSOLIDATOR, 'after']);
    // Members and consolidator are seats of one round of the step.
    expect(w.placed.toSorted((a, b) => a.localeCompare(b))).toEqual(
      [...MEMBERS, CONSOLIDATOR, 'after']
        .map((seat) => `${seat} run1 round1 first`)
        .toSorted((a, b) => a.localeCompare(b)),
    );
    // The members' records, in panel order.
    expect(w.consolidatorMembers).toHaveLength(1);
    expect(w.consolidatorMembers[0]).toEqual(MEMBERS.map((seat) => w.memberRecords.get(seat)?.[0]));
  });

  it('a failed consolidator parks keeping its members; Resume runs the consolidator alone', async () => {
    const w = world({ [CONSOLIDATOR]: ['fail', 'ok'] });
    await scenario(w, async (start) => {
      const handle = await start();
      await until('the step parks', () => errorParksOf(w).length === 1);
      // Let the projected park checkpoint settle before its acknowledged typed resume.
      await untilWaiting(handle);
      await signalV9(handle, resumeSignal);
      expect(await finish(handle)).toBe('completed');
    });
    expect(w.calls.slice(2)).toEqual([CONSOLIDATOR, CONSOLIDATOR, 'after']);
    expect(w.consolidatorMembers[1]).toEqual(w.consolidatorMembers[0]);
    expect(w.consolidatorMembers[0]).toHaveLength(2);
    // A resume opens a new record in the same round: no round is begun.
    expect(w.placed.slice(2, 4)).toEqual([
      `${CONSOLIDATOR} run1 round1 first`,
      `${CONSOLIDATOR} run1 round1 first`,
    ]);
  });

  it('a consolidator that asks blocks the CR; the answer runs it alone on the same records', async () => {
    const w = world({ [CONSOLIDATOR]: ['ask', 'ok'] });
    await scenario(w, async (start) => {
      const handle = await start();
      await until(
        'the CR waits on the ask',
        async () =>
          w.consolidatorAnswers.length === 1 && (await queryStatus(handle)).status === 'blocked',
      );
      expect(w.calls.filter((seat) => seat.includes('~m'))).toHaveLength(2);
      await signalV9(handle, answerAskSignal, { stepKey: ASK_STEP_KEY, askId: ASK_ID });
      expect(await finish(handle)).toBe('completed');
      const markers = await markersOf(handle);
      expect(markers).toContain('design-panel');
      expect(markers).toContain('step-asks-person');
    });
    // No member ran again for the answer: the consolidator's own call ran twice.
    expect(sortedFirst(w.calls, 2)).toEqual(MEMBERS);
    expect(w.calls.slice(2)).toEqual([CONSOLIDATOR, CONSOLIDATOR, 'after']);
    expect(w.consolidatorAnswers).toEqual([null, ASK_ID]);
    expect(w.consolidatorMembers[1]).toEqual(w.consolidatorMembers[0]);
    expect(w.consolidatorMembers[0]).toHaveLength(2);
    expect(parksOf(w).map((state) => state.park?.kind)).toEqual(['ask_wait']);
    expect(parksOf(w)[0]?.park?.allowedInputs).not.toContain('resume');
  });

  it('a redo while parked drops what the step kept: every member runs again', async () => {
    const w = world({ [CONSOLIDATOR]: ['fail', 'ok'] });
    await scenario(w, async (start) => {
      const handle = await start();
      await until('the step parks', () => errorParksOf(w).length === 1);
      await signalV9(handle, redoFromStepSignal, { stepIndex: 0, phaseId: null });
      expect(await finish(handle)).toBe('completed');
    });
    expect(w.calls.filter((seat) => seat.includes('~m'))).toHaveLength(4);
    expect(w.consolidatorMembers[1]).not.toEqual(w.consolidatorMembers[0]);
    const placements = w.placed.filter((line) => line.startsWith(DESIGN));
    const expected = [...MEMBERS, CONSOLIDATOR]
      .map((seat) => `${seat} run1 round1 first`)
      .toSorted((a, b) => a.localeCompare(b));
    expect(placements.slice(0, 3).toSorted((a, b) => a.localeCompare(b))).toEqual(expected);
    expect(placements.slice(3).toSorted((a, b) => a.localeCompare(b))).toEqual(expected);
  });

  it('a redo while the members run settles them before the rewind', async () => {
    const w = world({ [`${DESIGN}~m2`]: ['hang', 'ok'] });
    await scenario(w, async (start) => {
      const handle = await start();
      await until('m2 runs', () => w.calls.includes(`${DESIGN}~m2`));
      await signalV9(handle, redoFromStepSignal, { stepIndex: 0, phaseId: null });
      expect(await finish(handle)).toBe('completed');
    });
    // m2 was stopped and settled before the step ran again; no consolidator ran on the first try.
    expect(w.settled).toEqual([`${DESIGN}~m2`]);
    const rerunAt = w.calls.lastIndexOf(`${DESIGN}~m1`);
    expect(rerunAt).toBeGreaterThan(1);
    expect(w.calls.slice(0, rerunAt)).not.toContain(CONSOLIDATOR);
    expect(w.calls.filter((seat) => seat === CONSOLIDATOR)).toHaveLength(1);
  });

  it('a cancel while the members run settles them, and nothing runs after', async () => {
    const w = world({ [`${DESIGN}~m1`]: ['hang'], [`${DESIGN}~m2`]: ['hang'] });
    await scenario(w, async (start) => {
      const handle = await start();
      await until('both members run', () => MEMBERS.every((seat) => w.calls.includes(seat)));
      await handle.cancel();
      await finish(handle);
    });
    expect(w.settled.toSorted((a, b) => a.localeCompare(b))).toEqual(MEMBERS);
    expect(w.calls).not.toContain(CONSOLIDATOR);
    expect(w.calls).not.toContain('after');
  });
});
