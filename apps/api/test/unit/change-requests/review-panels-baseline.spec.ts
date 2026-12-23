import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';

// The review-panels baseline (_plans/review-panels.md, step 1.0.1). Taken before any of the
// plan's changes, so each later phase can tell the diffs it meant from the ones it did not: a
// phase lists its intended diffs (1.0.2), and any other change here is a bug. Update a snapshot
// only on purpose, with the reason written in the phase that does it.
//
// Everything here is ONE agent running a review step: no record, input or call carries a
// `panel` key.
//
//   (a) a single headless review run's whole `inputData`, and the record row the executor
//       creates with it, as the real `ActivityExecutor` writes them (stub prisma): an L2 design
//       reviewer in a gate's second cycle, and an L2 code reviewer in a phase
//   (d) the execute inputs `runGateCycle` hands its execute function on the panel-capable
//       review gates of the default tables — design at L2 over two cycles (the level reviewer,
//       then the producer's revise turn), design at L3, plan at
//       L2 over two cycles, code at L2 in a phase, and the merge gate's `cr_reviewer` — every
//       patch marker on, as a CR started today runs them
//   (e) `producerFromRecord` — private to the executor and reachable through no port, so it is
//       pinned here through the real executor with a stub prisma: the query it issues and the
//       producer it makes of the record that query returns (the identity `checkIndependence` is
//       handed, and its verdict). Which record Postgres returns for that kind of query is pinned
//       by the PriorOutputReader port contract's Prisma twin
//       (test/e2e/change-requests/prior-output-reader.contract.e2e.spec.ts), for `latestOutput`.
//
// Held elsewhere and part of this baseline: review-panels-contract-baseline.spec.ts (each review
// contract's submit tool and output-schema section), review-panels-prompt-baseline.spec.ts (the
// resolved prompt per review type), review-panels-run-audit-baseline.spec.ts (`run-audit:rebuild`
// over sealed records) and test/port-contracts/PriorOutputReader.contract.ts.

import type { PrismaClient } from '@prisma/client';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEED_AGENTS, SEED_MODEL_ENTRIES, seedAgentFields } from '../../../prisma/seed-agents.js';
import type { AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import { getAgentFactory } from '../../../src/agent-execution/core/ports/AgentFactory.port.js';
import { BaseAgent } from '../../../src/agent-execution/infrastructure/agents/base-agent.js';
import {
  type AgentIdentity,
  checkIndependence,
} from '../../../src/change-requests/core/domain/independence.js';
import type { ExecuteActivityInput } from '../../../src/change-requests/core/domain/inputs.js';
import type {
  StepExecutionResult,
  WorkflowStepRow,
} from '../../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { getPhaseService } from '../../../src/change-requests/core/ports/PhaseService.port.js';
import type {
  ExecuteActivityFnInput,
  ExecuteActivityFnResult,
} from '../../../src/change-requests/infrastructure/temporal/activities/index.js';
import type { HumanStepResolver } from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import { env } from '../../../src/env.js';
import type { Agent } from '../../../src/shared/core/domain/types.js';
import type { FakeAgentFactory } from '../../../src/shared/core/ports/__fakes__/FakeAgentFactory.js';
import { FakeEventPublisher } from '../../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import { mapAgent } from '../../../src/shared/infrastructure/data/prisma/mappers.js';
//
// mvp-rework 07 (design split): the plan and merge gates' step ids move two on (`default-cr-9`,
// `default-cr-11`) — the detailed design and its gate are steps 4 and 5.
import { createCrWithBranch } from '../../_helpers/change-requests.js';
import { executorOver } from '../../_helpers/executor-over.js';
import { finalReviewGate } from '../../_helpers/final-review-gate.js';
import { freezeIndependence } from '../../_helpers/independence-policy.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

// What `checkIndependence` is handed and answers, for (e). It still runs the real rule.
vi.mock('../../../src/change-requests/core/domain/independence.js', async (original) => {
  const actual =
    await original<typeof import('../../../src/change-requests/core/domain/independence.js')>();
  return { ...actual, checkIndependence: vi.fn(actual.checkIndependence) };
});

type Json = Record<string, unknown>;

const CREATED = new Date('2026-01-01T00:00:00.000Z');
const CORRELATION = 'corr_review-panels-baseline';
const RECORD_ID = 'a0000000-0000-4000-8000-0000000000a1';

// The seeded agents the runs below use, by id (prisma/seed-agents.ts).
// The seed holds one Anthropic headless agent (Opus ⇄ Sol, operator directive 2026-10-19): the
// reviewer is a test-only twin of it under its own id, so producer and reviewer stay two agents.
const REVIEWER = '00000000-0000-4000-8000-0000000000f2'; // twin of headless-claude-opus-5-5
const CLAUDE_PRODUCER = '00000000-0000-4000-8000-000000000048'; // headless-claude-opus-5-5
const GPT_PRODUCER = '00000000-0000-4000-8000-000000000049'; // headless-codex-gpt-6-1-sol
const TWIN_OF: ReadonlyMap<string, string> = new Map([[REVIEWER, CLAUDE_PRODUCER]]);

function seededAgent(id: string): Agent {
  const found = SEED_AGENTS.find((s) => s.id === (TWIN_OF.get(id) ?? id));
  if (found === undefined) throw new Error(`no seeded agent ${id}`);
  const seed = { ...found, id };
  const entry = SEED_MODEL_ENTRIES.find((e) => e.id === seed.modelEntryId) ?? null;
  return mapAgent({
    id: seed.id,
    description: seed.description,
    type: seed.type,
    family: seed.family,
    ...seedAgentFields(seed),
    modelEntryId: seed.modelEntryId,
    modelEntry: entry,
    configuration: seed.configuration,
    isActive: true,
    createdAt: CREATED,
    updatedAt: CREATED,
  });
}

// Every Date becomes a marker and every named id its label, so the snapshot holds what the
// executor decided and none of what the clock or the fake store's counters did.
function normalised(value: unknown, labels: ReadonlyMap<string, string>): unknown {
  if (value instanceof Date) return '<date>';
  if (typeof value === 'string') {
    let out = value;
    for (const [id, label] of labels) out = out.replaceAll(id, label);
    return out;
  }
  if (Array.isArray(value)) return value.map((item) => normalised(item, labels));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, normalised(item, labels)]),
    );
  }
  return value;
}

// The record row as opened, its build and queue (the environment's, not the executor's choice)
// checked here and replaced by markers, so a workflow version bump elsewhere moves nothing.
function openedRow(opened: Json | undefined): Json | undefined {
  if (opened === undefined) return undefined;
  expect(opened['deploySha']).toBe(env.DEPLOY_SHA);
  expect(opened['taskQueue']).toBe(env.TEMPORAL_TASK_QUEUE);
  return { ...opened, deploySha: '<deploySha>', taskQueue: '<taskQueue>' };
}

function stepIdOf(kind: 'cr' | 'phase', producer: string): string {
  const gate = buildDefaultDefinition(kind).steps.find(
    (s) => s.kind === 'gate_cycle' && s.config.producerActivityType === producer,
  );
  if (gate === undefined) throw new Error(`the ${kind} table has no gate on ${producer}`);
  return gate.id;
}

// ── (a) and (e): the real executor over a stub prisma ─────────────────────────

class Done extends BaseAgent {
  protected doExecute(): Promise<AgentResult> {
    return Promise.resolve({
      status: 'success',
      outputData: { shape: 'auto_approved', summary: 's', reason: 'r' },
      artifacts: [],
    });
  }
}

interface StubWrites {
  // The row the executor opened the record with: `create` on an insert, the upsert's `create`.
  opened: Json[];
  // The keys a retry of the same record rewrites (the upsert's `update`).
  retryKeys: string[][];
  // What the producer's latest record was asked (`producerFromRecord`, the store's `find` with
  // `limit: 1`).
  queries: Json[];
}

// What the executor reads back from its own writes.
function row(id: string) {
  return Promise.resolve({ id, attemptNumber: 1 });
}

// The executor's own writes, and the producer lookup answering with the given producer record.
function stubPrisma(writes: StubWrites, producerRecord: Json | null): PrismaClient {
  return {
    activityRecord: {
      create: (args: { data: Json & { id: string } }) => {
        writes.opened.push(args.data);
        return row(args.data.id);
      },
      upsert: (args: { where: { id: string }; create: Json; update: Json }) => {
        writes.opened.push(args.create);
        writes.retryKeys.push(Object.keys(args.update));
        return row(args.where.id);
      },
      update: ({ where }: { where: { id: string } }) => row(where.id),
      findUnique: () => Promise.resolve({ outputData: null }),
      findMany: (args: Json & { take?: number }) => {
        if (args.take !== 1) return Promise.resolve([]);
        writes.queries.push(args);
        return Promise.resolve(producerRecord === null ? [] : [producerRecord]);
      },
    },
  } as unknown as PrismaClient;
}

let harness: TestHarness;

beforeEach(() => {
  harness = buildTestApp();
  const nullAgent = harness.store.agents.get(TEST_IDS.nullAgentId);
  if (nullAgent === undefined) throw new Error('the harness seeds the Null agent');
  for (const id of [REVIEWER, CLAUDE_PRODUCER, GPT_PRODUCER]) {
    harness.store.agents.set(id, { ...nullAgent, ...seededAgent(id), id });
  }
  // Every review type runs on the seeded headless reviewer; its producers stay on the
  // harness's Null agent unless a record names who ran.
  for (const [key, assignment] of harness.store.activityAgents) {
    if (/^(design|plan|code)_review_|^cr_reviewer$/.test(assignment.activityType)) {
      harness.store.activityAgents.set(key, { ...assignment, agentId: REVIEWER });
    }
  }
  (getAgentFactory() as FakeAgentFactory).registerCreator(
    'headless:claude_code',
    (config) => new Done(config),
  );
  vi.mocked(checkIndependence).mockClear();
});

afterEach(() => {
  resetAllPorts();
});

async function aCr() {
  return createCrWithBranch(
    { repositoryId: TEST_IDS.repositoryId, title: 'Add health probe', requirements: '# r\n' },
    'tester',
  );
}

// One run of the real executor. A failed run is part of what is pinned: its message is kept.
async function run(
  input: ExecuteActivityInput,
  producerRecord: Json | null,
): Promise<{ writes: StubWrites; outcome: string }> {
  const writes: StubWrites = { opened: [], retryKeys: [], queries: [] };
  try {
    await executorOver(
      new FakeEventPublisher(harness.store),
      stubPrisma(writes, producerRecord),
    ).execute(input);
    return { writes, outcome: 'ran' };
  } catch (error) {
    return { writes, outcome: errorMessage(error) };
  }
}

describe('(a) a single headless review run: its inputData and the record it opens', () => {
  it('an L2 design reviewer in the design gate, cycle 2', async () => {
    const cr = await aCr();
    await freezeIndependence(cr.id);
    const { writes, outcome } = await run(
      {
        correlationId: CORRELATION,
        activityType: 'design_review_l2',
        changeRequestId: cr.id,
        stepId: stepIdOf('cr', 'solution_architect'),
        cycle: 2,
        recordId: RECORD_ID,
        attempt: 1,
        workflowId: `cr-${cr.id}`,
        parameters: { assuranceLevel: 2 },
        independence: { producerActivityType: 'solution_architect' },
      },
      null,
    );
    expect(outcome).toBe('ran');
    const opened = openedRow(writes.opened.at(0));
    const inputData = opened?.['inputData'] as Json | undefined;
    expect(inputData).toBeDefined();
    expect(Object.keys(inputData ?? {})).not.toContain('panel');
    const labels = new Map([[cr.id, '<crId>']]);
    expect(
      normalised({ opened, retryKeys: writes.retryKeys, queries: writes.queries }, labels),
    ).toMatchSnapshot();
  });

  it('an L2 code reviewer in phase 1, cycle 1', async () => {
    const cr = await aCr();
    await freezeIndependence(cr.id);
    const phase = await getPhaseService().create({
      changeRequestId: cr.id,
      phaseNumber: 1,
      phaseName: 'the phase',
      description: 'the phase',
    });
    const { writes, outcome } = await run(
      {
        correlationId: CORRELATION,
        activityType: 'code_review_l2',
        changeRequestId: cr.id,
        phaseId: phase.id,
        stepId: stepIdOf('phase', 'developer'),
        cycle: 1,
        recordId: RECORD_ID,
        attempt: 1,
        workflowId: `phase-${phase.id}`,
        parameters: { assuranceLevel: 2 },
        independence: { producerActivityType: 'developer' },
      },
      null,
    );
    expect(outcome).toBe('ran');
    const opened = openedRow(writes.opened.at(0));
    expect(Object.keys((opened?.['inputData'] as Json | undefined) ?? {})).not.toContain('panel');
    const labels = new Map([
      [cr.id, '<crId>'],
      [phase.id, '<phaseId>'],
    ]);
    expect(
      normalised({ opened, retryKeys: writes.retryKeys, queries: writes.queries }, labels),
    ).toMatchSnapshot();
  });
});

describe('(e) producerFromRecord, through the executor', () => {
  // The identity `checkIndependence` reads, and what it answered.
  function seenByIndependence(): Json[] {
    const mock = vi.mocked(checkIndependence).mock;
    return mock.calls.map(([requirement, validator, producer], i) => ({
      requirement,
      validator: validator.id,
      producer: identityOf(producer),
      verdict: mock.results.at(i)?.value as unknown,
    }));
  }

  function identityOf(agent: AgentIdentity | null): Json | null {
    if (agent === null) return null;
    return {
      id: agent.id,
      name: agent.name,
      type: agent.type,
      family: agent.family,
      mode: agent.mode,
    };
  }

  function execution(over: Json): Json {
    return {
      inputData: {
        execution: {
          agentId: CLAUDE_PRODUCER,
          mode: 'headless',
          harness: 'claude_code',
          model: 'claude-sonnet-5-5',
          effort: 'high',
          family: 'anthropic',
          link: 0,
          ...over,
        },
      },
    };
  }

  const CASES: {
    name: string;
    requirement: 'agent' | 'family';
    record: Json | null;
    inPhase?: true;
  }[] = [
    { name: 'no record: the assignment is read', requirement: 'agent', record: null },
    {
      name: 'a record naming its agent and family: that agent, at L2',
      requirement: 'agent',
      record: execution({}),
    },
    {
      name: 'a record naming its agent and family: that agent, at L3',
      requirement: 'family',
      record: execution({}),
    },
    {
      name: "the record's mode wins over the row's",
      requirement: 'family',
      record: execution({ mode: 'user_session' }),
    },
    {
      name: 'a producer that ran on a fallback link is judged by its own row',
      requirement: 'family',
      record: execution({
        agentId: GPT_PRODUCER,
        harness: 'claude_code',
        model: 'claude-opus-5-5',
        family: 'anthropic',
        link: 1,
      }),
    },
    {
      name: 'a record from before executions named their family: the assignment is read',
      requirement: 'family',
      record: execution({ family: undefined }),
    },
    {
      name: 'a record naming an agent that is gone: the assignment is read',
      requirement: 'agent',
      record: execution({ agentId: 'a0000000-0000-4000-8000-0000000000ff' }),
    },
    {
      name: 'a record with no inputData: the assignment is read',
      requirement: 'agent',
      record: { inputData: null },
    },
    {
      name: 'in a phase: the query names the phase',
      requirement: 'agent',
      record: execution({}),
      inPhase: true,
    },
  ];

  for (const c of CASES) {
    it(c.name, async () => {
      const cr = await aCr();
      await freezeIndependence(cr.id, { 2: c.requirement, 3: c.requirement });
      const labels = new Map([[cr.id, '<crId>']]);
      let phaseId: string | undefined;
      if (c.inPhase === true) {
        const phase = await getPhaseService().create({
          changeRequestId: cr.id,
          phaseNumber: 1,
          phaseName: 'the phase',
          description: 'the phase',
        });
        phaseId = phase.id;
        labels.set(phase.id, '<phaseId>');
      }
      const { writes, outcome } = await run(
        {
          correlationId: CORRELATION,
          activityType: c.inPhase === true ? 'code_review_l3' : 'design_review_l3',
          changeRequestId: cr.id,
          ...(phaseId !== undefined && { phaseId }),
          independence: {
            producerActivityType: c.inPhase === true ? 'developer' : 'solution_architect',
          },
        },
        c.record,
      );
      expect(
        normalised({ query: writes.queries, independence: seenByIndependence(), outcome }, labels),
      ).toMatchSnapshot();
    });
  }
});

// ── (d) what runGateCycle hands its execute function ──────────────────────────

const NO_HUMAN: HumanStepResolver = {
  awaitVerdict: () => Promise.reject(new Error('unexpected human wait')),
  clearVerdicts: () => {
    // nothing to clear: no person waits in these runs
  },
};

const APPROVED: Json = { decision: 'approved', payload: { verdict: 'approve' } };
const REVISE: Json = {
  decision: 'rejected',
  comments: 'the rollback order is not stated',
  payload: { verdict: 'revise' },
};

// Each activity type answers from its own list, one entry per call; the last entry repeats. An
// unscripted type succeeds with an approval.
function scriptedExec(script: Record<string, Json[]>) {
  const calls: ExecuteActivityFnInput[] = [];
  const exec = (input: ExecuteActivityFnInput): Promise<ExecuteActivityFnResult> => {
    const n = calls.filter((c) => c.activityType === input.activityType).length;
    calls.push(input);
    const list = new Map(Object.entries(script)).get(input.activityType);
    const outputData = list?.at(Math.min(n, list.length - 1)) ?? APPROVED;
    return Promise.resolve({
      activityRecordId: `${input.activityType}-${String(n + 1)}`,
      result: {
        status: 'success',
        outputData: outputData as unknown as AgentResult['outputData'],
        artifacts: [],
      },
    });
  };
  return { exec, calls };
}

function gateOf(
  kind: 'cr' | 'phase',
  producer: string,
): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> {
  const gate = buildDefaultDefinition(kind).steps.find(
    (s) => s.kind === 'gate_cycle' && s.config.producerActivityType === producer,
  );
  if (gate?.kind !== 'gate_cycle') throw new Error(`the ${kind} table has no gate on ${producer}`);
  return gate;
}

function succeeded(outputData: Json): StepExecutionResult {
  return { status: 'success', activityRecordIds: [], outputData };
}

// The design triage at step 1 — every CR gate's level source — at the given level.
function triage(level: 2 | 3): StepExecutionResult {
  return succeeded({
    shape: 'structured',
    contractId: 'design_triage@1',
    payload: {
      rigor: { readings: [{ area: 'reporting', rigor: null }], judgedWithoutDeclaredClass: true },
      requiredAnalyses: [],
      risks: [],
      decisions: [],
    },
    documents: [],
    depth: 'minimal',
    assuranceLevel: level,
  });
}

// The design at step 2, with an interface and a data-model change or without them: either way the
// level reviewer runs alone (the concern lenses are retired, obligation-list-review 5.1).
function design(changes: boolean): StepExecutionResult {
  const payload = {
    depth: 'minimal',
    components: [{ name: 'Summary', change: 'modified', areas: ['reporting'] }],
    mapProposal: [],
    interfaceChanges: changes ? [{ name: 'POST /payments', change: 'new', citations: [] }] : [],
    dataModelChanges: changes ? [{ name: 'Invoice.payments', change: 'new', citations: [] }] : [],
    decisions: [{ id: 'dd-1', reversibility: 'two_way', areas: [], tags: [] }],
  };
  return succeeded({
    shape: 'structured',
    contractId: 'solution_design@1',
    payload,
    documents: [],
    depth: 'minimal',
    oneWayDoor: false,
  });
}

function crState(stepResults: [number, StepExecutionResult][]) {
  return {
    correlationId: CORRELATION,
    changeRequestId: 'cr-review-panels',
    currentPhaseId: null,
    cyclesUsedByStep: new Map<number, number>(),
    stepResults: new Map(stepResults),
  };
}

async function gateRun(
  state: ReturnType<typeof crState> | Json,
  gate: Extract<WorkflowStepRow, { kind: 'gate_cycle' }>,
  script: Record<string, Json[]>,
): Promise<Json> {
  const { exec, calls } = scriptedExec(script);
  const result = await runGateCycle(
    state as Parameters<typeof runGateCycle>[0],
    gate,
    exec,
    () => Promise.resolve(),
    NO_HUMAN,
    () => true,
  );
  for (const call of calls) expect(Object.keys(call)).not.toContain('panel');
  return { calls, result };
}

describe('(d) the execute inputs runGateCycle passes, every patch marker on', () => {
  it('design gate at L2: a revise from the level reviewer, the producer revises, cycle 2 approves', async () => {
    const out = await gateRun(
      crState([
        [1, triage(2)],
        [2, design(true)],
      ]),
      gateOf('cr', 'solution_architect'),
      {
        design_review_l2: [REVISE, APPROVED],
        solution_architect: [design(true).outputData ?? {}],
      },
    );
    expect(out).toMatchSnapshot();
  });

  it('design gate at L3: the level reviewer alone, one cycle', async () => {
    const out = await gateRun(
      crState([
        [1, triage(3)],
        [2, design(false)],
      ]),
      gateOf('cr', 'solution_architect'),
      {},
    );
    expect(out).toMatchSnapshot();
  });

  it('plan gate at L2: a revise, the producer revises, cycle 2 approves', async () => {
    const out = await gateRun(
      crState([
        [1, triage(2)],
        [2, design(false)],
        [5, succeeded({ shape: 'structured', contractId: 'release_plan@1', payload: {} })],
      ]),
      gateOf('cr', 'release_planner'),
      {
        plan_review_l2: [REVISE, APPROVED],
        release_planner: [{ shape: 'structured', contractId: 'release_plan@1', payload: {} }],
      },
    );
    expect(out).toMatchSnapshot();
  });

  it('code gate at L2 in a phase: verification first, then the level reviewer', async () => {
    const out = await gateRun(
      {
        correlationId: CORRELATION,
        changeRequestId: 'cr-review-panels',
        currentPhaseId: 'phase-review-panels',
        cyclesUsedByStep: new Map<number, number>(),
        inheritedAssurance: { assuranceLevel: 2, assuranceLevelPinned: false },
        stepResults: new Map([[1, succeeded({ shape: 'code_change', summary: 'done' })]]),
      },
      gateOf('phase', 'developer'),
      {
        local_verification: [
          { shape: 'system_result', summary: 'verification passed', decision: 'approved' },
        ],
      },
    );
    expect(out).toMatchSnapshot();
  });

  // The row a CR started before final-review-sends-fixes-to-developer froze: `cr_reviewer` its
  // own inert producer. An in-flight CR still runs it, so its inputs stay pinned.
  it('merge gate: cr_reviewer, its own inert producer, one cycle', async () => {
    const step9 = finalReviewGate();
    const out = await gateRun(
      crState([
        [1, triage(2)],
        [2, design(false)],
      ]),
      {
        ...step9,
        config: {
          ...step9.config,
          producerActivityType: 'cr_reviewer',
          retryProducer: false,
          validatorActivityTypes: ['cr_reviewer'],
          maxCycles: 5,
        },
      },
      {},
    );
    expect(out).toMatchSnapshot();
  });

  // final-review-sends-fixes-to-developer 3.1/3.3: the final gate's reject goes to the developer
  // at CR scope (no phase), the checks run on the fix before cr_reviewer reads it again, and
  // cr_reviewer sits apart from the developer.
  it('final gate: a reject, the developer fixes at CR scope, verification first, then approve', async () => {
    const out = await gateRun(
      crState([
        [1, triage(2)],
        [2, design(false)],
      ]),
      finalReviewGate(),
      {
        local_verification: [
          { shape: 'system_result', summary: 'verification passed', decision: 'approved' },
        ],
        cr_reviewer: [REVISE, APPROVED],
        developer: [{ shape: 'code_change', summary: 'fixed' }],
      },
    );
    expect(out).toMatchSnapshot();
  });

  // final-review-sends-fixes-to-developer 4.1: the reject's failed list — what the final review's
  // output stamped, entries anchored to their files — is the developer's revise input.
  it('final gate: the reject’s failed list is what the developer’s CR-scope revise carries', async () => {
    const entry = {
      source: 'reviewer',
      reviewer: 'cr_reviewer',
      producer: 'solution_architect',
      obligationId: 'arch.observability-framework#3',
      ledgerDigest: null,
      deliveryRecordId: null,
      reason: 'The enrich span ends OK on a failure.',
      toHold: 'Set ERROR before returning.',
      anchor: 'apps/api/src/infrastructure/wiring.ts:1998',
      findingId: 'i1',
      file: 'apps/api/src/infrastructure/wiring.ts:1998',
    };
    const { calls } = (await gateRun(
      crState([
        [1, triage(2)],
        [2, design(false)],
      ]),
      finalReviewGate(),
      {
        local_verification: [
          { shape: 'system_result', summary: 'verification passed', decision: 'approved' },
        ],
        cr_reviewer: [{ ...REVISE, failedList: [entry] }, APPROVED],
        developer: [{ shape: 'code_change', summary: 'fixed' }],
      },
    )) as { calls: ExecuteActivityFnInput[] };
    const at = calls.findIndex((call) => call.activityType === 'developer');
    const revise = calls.at(at);
    expect(at).toBeGreaterThan(-1);
    expect(revise?.failedList).toEqual([entry]);
    expect(revise?.phaseId).toBeUndefined();
    // The round after the fix verifies first, then reviews.
    const after = calls.slice(at + 1);
    expect(after.map((call) => call.activityType)).toEqual(['local_verification', 'cr_reviewer']);
  });
  // final-review-sends-fixes-to-developer 2.3: a fix that asks for a design change closes
  // `blocked`, and the final gate returns the block — its `on_block: 'notify_human'` parks it.
  it('final gate: a fix that needs a design change returns the gate blocked, nothing after it', async () => {
    const { exec: scripted, calls } = scriptedExec({
      local_verification: [
        { shape: 'system_result', summary: 'verification passed', decision: 'approved' },
      ],
      cr_reviewer: [REVISE],
    });
    const exec = async (input: ExecuteActivityFnInput): Promise<ExecuteActivityFnResult> => {
      const ran = await scripted(input);
      return input.activityType === 'developer'
        ? {
            ...ran,
            result: {
              ...ran.result,
              status: 'blocked',
              errorMessage: "The merge gate's fix needs a design change, so a person decides: x",
            },
          }
        : ran;
    };
    const gate = finalReviewGate();
    expect(gate.config.onBlock).toBe('notify_human');
    const result = await runGateCycle(
      crState([
        [1, triage(2)],
        [2, design(false)],
      ]),
      gate,
      exec,
      () => Promise.resolve(),
      NO_HUMAN,
      () => true,
    );
    expect(result.status).toBe('blocked');
    expect(calls.map((call) => call.activityType)).toEqual([
      'local_verification',
      'cr_reviewer',
      'developer',
    ]);
  });
});
