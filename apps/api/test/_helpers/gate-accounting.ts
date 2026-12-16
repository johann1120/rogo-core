import { fixtureValidatorRoles } from './gate-validator-roles.js';
// Direct shared-step tests explicitly install the same canonical owner as v9. Their callback
// invocation is their dispatch boundary; natural tests prove the real SDK scheduling seam.

import { expect } from 'vitest';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import { gateDispatchSummary } from '../../src/change-requests/core/state/gate-accounting.js';
import { acceptInput, clearFor } from '../../src/change-requests/core/state/index.js';
import type { GateCursorSlot } from '../../src/change-requests/infrastructure/temporal/workflows/gate-cursor.js';
import { runGateCycle as run } from '../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import { activityState } from '../../src/change-requests/infrastructure/temporal/workflows/state-gate.js';
import {
  type EvidenceActivities,
  StateRuntime,
} from '../../src/change-requests/infrastructure/temporal/workflows/state-runtime.js';
import { memoryProgress } from './memory-progress.js';

const interrupted = new WeakMap<GateCursorSlot, StateRuntime>();
const owners = new WeakMap<object, { test: string | undefined; runtime: StateRuntime }>();

export function gateFixtureState(context: object) {
  const runtime = owners.get(context)?.runtime;
  if (runtime === undefined) throw new Error('test context has no canonical gate runtime');
  return runtime.state;
}

export function grantFixtureBudget(context: object, budget: 'review' | 'checks', rounds: number) {
  const runtime = owners.get(context)?.runtime;
  if (runtime === undefined) throw new Error('test context has no canonical gate runtime');
  runtime.change((state) => {
    const key = runtime.key;
    const gate = Reflect.get(state.gates, key);
    if (gate.outcome !== 'exhausted') throw new Error('test grant has no exhausted gate');
    state.park = {
      id: 'fixture-park',
      kind: 'exhausted',
      cause: { kind: 'work', code: 'exhausted' },
      reasonRef: null,
      stepKey: key,
      cycle: state.position.cycle,
      since: '2026-10-23T00:00:00.000Z',
      allowedInputs: ['grant_rounds', 'override'],
      sourceRef: null,
      exhaustedBudget: gate.exhaustedBudget ?? budget,
    };
  });
  const input = {
    id: `grant-${String(runtime.state.seq)}`,
    kind: 'grant_rounds' as const,
    budget,
    rounds,
    source: { kind: 'control' as const, id: `grant-${String(runtime.state.seq)}` },
    generation: runtime.state.generation,
    parkId: runtime.state.park?.id ?? null,
    position: { stepKey: runtime.key, cycle: runtime.state.position.cycle, seq: runtime.state.seq },
  };
  runtime.state = clearFor(acceptInput(runtime.state, input).state, {
    kind: 'grant_rounds',
    inputId: input.id,
  }).state;
}

function fixture(state: Parameters<typeof run>[0], step: Parameters<typeof run>[1]): StateRuntime {
  const definition = {
    id: 'test',
    name: 'test',
    kind: 'cr' as const,
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    steps: [step],
  };
  const input: CrWorkflowInput = {
    changeRequestId: state.changeRequestId,
    correlationId: state.correlationId,
    definition,
    phaseDefinition: { ...definition, kind: 'phase', steps: [] },
    scopeContext: {
      changeRequestId: state.changeRequestId,
      repositoryId: 'repo',
      repositoryName: 'repo',
      projectId: 'project',
      projectName: 'project',
      productId: 'product',
      productName: 'product',
      customerId: 'customer',
      customerName: 'customer',
      clientId: 'client',
      clientName: 'client',
    },
  };
  const evidence = new Map<string, Record<string, unknown>>();
  const activities: EvidenceActivities = {
    ...memoryProgress(),
    saveCrEvidenceFn: ({ key, payload }) => {
      evidence.set(key, structuredClone(payload));
      return Promise.resolve({ id: key });
    },
    loadCrEvidenceFn: ({ id }) => Promise.resolve(structuredClone(evidence.get(id) ?? {})),
    loadStepOutputsFn: () => Promise.resolve([]),
    loadCrInputFn: () => Promise.resolve({ data: {}, disposition: 'pending', receipt: null }),
    markCrInputAppliedFn: () => Promise.resolve(),
  };
  const runtime = new StateRuntime(input, activities);
  runtime.change((next) => {
    next.position.crStepKey = `cr/${step.id}`;
    next.position.crStepIndex = step.stepIndex;
    next.position.cycle = 1;
    const entry = Reflect.get(next.steps, `cr/${step.id}`);
    entry.status = 'running';
    entry.cycle = 1;
  });
  return runtime;
}

function canonicalFixtureContext(
  state: Parameters<typeof run>[0],
  step: Parameters<typeof run>[1],
): Parameters<typeof run>[0] {
  let runtime: StateRuntime | undefined;
  if (state.durableGate !== undefined) return state;
  const slot = state.gateCursor;
  const previous = owners.get(state);
  const test = expect.getState().currentTestName;
  runtime = previous !== undefined && previous.test === test ? previous.runtime : undefined;
  if (slot !== undefined) runtime = slot.held === null ? undefined : interrupted.get(slot);
  if (
    runtime !== undefined &&
    !runtime.input.definition.steps.some((candidate) => candidate.id === step.id)
  )
    runtime = undefined;
  runtime ??= fixture(state, step);
  owners.set(state, { test, runtime });
  if (slot !== undefined) {
    interrupted.set(slot, runtime);
    slot.held = null;
  }
  const durableGate = activityState(runtime, step).durableGate;
  if (durableGate === undefined) throw new Error('test gate row has no durable owner');
  return { ...state, durableGate };
}

export const runGateWithAccounting: typeof run = async (
  state,
  step,
  execute,
  publish,
  human,
  patched,
  panels,
) => {
  // These fixtures declare all synthetic validators to be reviewers unless the individual
  // case explicitly says otherwise. Known system activities retain their real purpose.
  step = {
    ...step,
    config: {
      ...step.config,
      validatorRoles: {
        ...fixtureValidatorRoles(step.config.validatorActivityTypes),
        ...step.config.validatorRoles,
      },
    },
  };
  const context = canonicalFixtureContext(state, step);
  const owner = context.durableGate;
  if (owner === undefined) throw new Error('test gate has no explicit canonical owner');
  const dispatched: typeof execute = async (input, intent) => {
    if (intent?.kind === 'reviewer') {
      await owner.reserveReview(intent.physicalCycle);
      owner.reviewScheduled(intent.physicalCycle);
    }
    const budget = owner.budget();
    return execute({
      ...input,
      ...(budget === null
        ? {}
        : { parameters: { ...input.parameters, gateBudget: gateDispatchSummary(budget) } }),
    });
  };
  const panelOptions = panels ?? {};
  const member = panelOptions.executeMember;
  return run(
    context,
    step,
    dispatched,
    publish,
    human,
    patched,
    member === undefined
      ? panelOptions
      : {
          ...panelOptions,
          executeMember: async (input, intent) => {
            if (intent?.kind === 'reviewer') {
              await owner.reserveReview(intent.physicalCycle);
              owner.reviewScheduled(intent.physicalCycle);
            }
            return member(input);
          },
        },
  );
};
