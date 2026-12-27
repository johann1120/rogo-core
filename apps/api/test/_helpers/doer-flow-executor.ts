import { Prisma, type PrismaClient } from '@prisma/client';
import { ActivityFailure, RetryState, TimeoutFailure } from '@temporalio/common';
import { vi } from 'vitest';
import { SEED_AGENTS, SEED_MODEL_ENTRIES, seedAgentFields } from '../../prisma/seed-agents.js';
import { resolvePanels } from '../../src/agent-execution/core/assignments/resolve-panels.js';
import {
  SUBSCRIPTION_CHAIN_AGENT_IDS,
  subscriptionChainAssignments,
} from '../../src/agent-execution/core/assignments/subscription-chain-policy.js';
import type {
  AgentConfig,
  AgentContext,
  AgentResult,
} from '../../src/agent-execution/core/domain/agent.js';
import { getAgentFactory } from '../../src/agent-execution/core/ports/AgentFactory.port.js';
import { getAgentService } from '../../src/agent-execution/core/ports/AgentService.port.js';
import { getEffectiveAgentResolver } from '../../src/agent-execution/core/ports/EffectiveAgentResolver.port.js';
import type {
  IHeadlessAgentRunner,
  RunParams,
} from '../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  registerHostedSessionStore,
  resetHostedSessionStore,
} from '../../src/agent-execution/core/ports/HostedSessionStore.port.js';
import { getInteractiveTicketService } from '../../src/agent-execution/core/ports/InteractiveTicketService.port.js';
import { getSessionLeaseStore } from '../../src/agent-execution/core/ports/SessionLease.port.js';
import { BaseAgent } from '../../src/agent-execution/infrastructure/agents/base-agent.js';
import { ClaudeCodeHeadlessAgent } from '../../src/agent-execution/infrastructure/agents/model-agent.js';
import { InMemoryHostedSessionStore } from '../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import { activityTypeDefinition } from '../../src/change-requests/core/activities/activity-types.js';
import { registerActivityContracts } from '../../src/change-requests/core/activities/index.js';
import type { FlowTurn } from '../../src/change-requests/core/doer-flows/shared/flow.js';
import type { ExecuteActivityInput } from '../../src/change-requests/core/domain/inputs.js';
import type { WorkflowStepRow } from '../../src/change-requests/core/domain/workflow.js';
import {
  PersonAskService,
  registerPersonAskService,
} from '../../src/change-requests/core/human-loop/asks/PersonAskService.js';
import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getCrChangeNotifier } from '../../src/change-requests/core/ports/CrChangeNotifier.port.js';
import { getCrStateReader } from '../../src/change-requests/core/ports/CrStateReader.port.js';
import {
  getPersonAskStore,
  registerPersonAskStore,
} from '../../src/change-requests/core/ports/PersonAsks.port.js';
import { requireCrInput } from '../../src/change-requests/core/state/control-inputs.js';
import {
  type ContractScenario,
  createNullHost,
} from '../../src/change-requests/core/structured-contract/index.js';
import type { ActivityExecutor } from '../../src/change-requests/infrastructure/agents/execution/activity-executor.js';
import { runContractActivity } from '../../src/change-requests/infrastructure/agents/execution/contract-run.js';
import type { EvidenceAssignment } from '../../src/change-requests/infrastructure/agents/execution/review-experiment.js';
import type { ExecuteActivityFnResult } from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import {
  emptyGateCursorSlot,
  type GateCursorSlot,
} from '../../src/change-requests/infrastructure/temporal/workflows/gate-cursor.js';
import type {
  GateConvergenceDeps,
  HumanStepResolver,
  PatchCheck,
} from '../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import { getLogger } from '../../src/logger.js';
import { getFrozenSettings } from '../../src/platform/core/ports/FrozenSettings.port.js';
import type { Agent, AssignmentLevel } from '../../src/shared/core/domain/types.js';
import type { FakeAgentFactory } from '../../src/shared/core/ports/__fakes__/FakeAgentFactory.js';
import {
  FakeClaudeCodeRunner,
  type FakeHeadlessRun,
} from '../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';
import { FakeEventPublisher } from '../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import type { FakeFrozenSettings } from '../../src/shared/core/ports/__fakes__/FakeFrozenSettings.js';
import { FakePromptResolver } from '../../src/shared/core/ports/__fakes__/FakePromptResolver.js';
import type {
  ActivityRecordRow,
  InMemoryStore,
} from '../../src/shared/core/ports/__fakes__/store.js';
import { getEventPublisher } from '../../src/shared/core/ports/EventPublisher.port.js';
import { mapAgent } from '../../src/shared/infrastructure/data/prisma/mappers.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from '../integration/_setup.js';
import { executorOver } from './executor-over.js';
import { runGateWithAccounting } from './gate-accounting.js';
import { TestPersonAsks } from './store-asks.js';

export const OPUS = '00000000-0000-4000-8000-000000000048';
export const SOL = '00000000-0000-4000-8000-000000000049';
export const PERSON = '00000000-0000-4000-8000-0000000000e3';
export const PRODUCER = 'detailed_design';
export const FLOW = 'doer-review-and-do';
export const SUBMIT_REVIEW = 'submit_detailed_design_review';

const CREATED = new Date('2026-01-01T00:00:00.000Z');
const REVIEWS = [
  'detailed_design_review_l1',
  'detailed_design_review_l2',
  'detailed_design_review_l3',
] as const;
function noChat(): undefined {
  return;
}
const REVIEW_TYPES: ReadonlySet<string> = new Set(REVIEWS);
const UPSTREAM = ['design_triage', 'solution_architect'] as const;

type Json = Record<string, unknown>;
type Where = Record<string, unknown>;

export type Script = (run: FakeHeadlessRun, params: RunParams) => Promise<void>;

export interface ModelCall {
  agentId: string;
  activityType: string;
  recordId: string;
  config: AgentConfig;
  context: AgentContext;
  params: RunParams;
}

export interface DesignerCall {
  agentId: string;
  recordId: string;
  panel: AgentContext['panel'];
}

export function seededAgent(id: string): Agent {
  const seed = SEED_AGENTS.find((candidate) => candidate.id === id);
  if (seed === undefined) throw new Error(`no seeded agent ${id}`);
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

function written(data: Json): Json {
  return Object.fromEntries(
    Object.entries(data).map(([key, value]) => [key, value === Prisma.DbNull ? null : value]),
  );
}

function atPath(value: unknown, path: readonly string[]): unknown {
  let at: unknown = value;
  for (const key of path) {
    if (at === null || typeof at !== 'object') return undefined;
    at = new Map(Object.entries(at)).get(key);
  }
  return at;
}

function fieldMatches(value: unknown, wanted: unknown): boolean {
  if (wanted === null || typeof wanted !== 'object') return value === wanted;
  const filter = new Map(Object.entries(wanted));
  if (filter.has('in')) return (filter.get('in') as unknown[]).includes(value);
  if (filter.has('path')) {
    const found = atPath(value, filter.get('path') as string[]);
    if (filter.has('not'))
      return found !== undefined && found !== null && found !== filter.get('not');
    return found === undefined || found === null;
  }
  throw new Error(`unsupported filter ${JSON.stringify(wanted)}`);
}

function matches(row: ActivityRecordRow, where: Where): boolean {
  const fields = new Map(Object.entries(row));
  return Object.entries(where).every(([key, wanted]) => {
    if (key === 'AND') return (wanted as Where[]).every((part) => matches(row, part));
    if (key === 'OR') return (wanted as Where[]).some((part) => matches(row, part));
    return fieldMatches(fields.get(key), wanted);
  });
}

function ordered(
  rows: ActivityRecordRow[],
  orderBy: readonly Record<string, 'asc' | 'desc'>[],
): ActivityRecordRow[] {
  const time = (row: ActivityRecordRow, key: string): number => {
    const value: unknown = new Map(Object.entries(row)).get(key);
    return value instanceof Date ? value.getTime() : 0;
  };
  return rows.toSorted((a, b) => {
    for (const order of orderBy)
      for (const [key, direction] of Object.entries(order)) {
        const difference = time(a, key) - time(b, key);
        if (difference !== 0) return direction === 'desc' ? -difference : difference;
      }
    return 0;
  });
}

export function storePrisma(store: InMemoryStore): PrismaClient {
  let clock = CREATED.getTime();
  const tick = (): Date => {
    clock += 1000;
    return new Date(clock);
  };
  const create = (data: Json): ActivityRecordRow => {
    const now = tick();
    const row = {
      maxAttempts: 3,
      outputData: null,
      errorMessage: null,
      deliveredSha: null,
      completedAt: null,
      ...written(data),
      startedAt: now,
      createdAt: now,
      updatedAt: now,
    } as unknown as ActivityRecordRow;
    store.activityRecords.set(row.id, row);
    return row;
  };
  const update = (id: string, data: Json): ActivityRecordRow => {
    const row = store.activityRecords.get(id);
    if (row === undefined) throw new Error(`activity record ${id} not found`);
    const { completedAt, ...rest } = written(data);
    delete rest['startedAt'];
    const next = {
      ...row,
      ...rest,
      ...(completedAt !== undefined && { completedAt: completedAt === null ? null : tick() }),
      updatedAt: tick(),
    };
    store.activityRecords.set(id, next);
    return next;
  };
  return {
    activityRecord: {
      create: ({ data }: { data: Json }) => Promise.resolve(create(data)),
      upsert: (args: { where: { id: string }; create: Json; update: Json }) =>
        Promise.resolve(
          store.activityRecords.has(args.where.id)
            ? update(args.where.id, args.update)
            : create(args.create),
        ),
      update: ({ where, data }: { where: { id: string }; data: Json }) =>
        Promise.resolve(update(where.id, data)),
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(store.activityRecords.get(where.id) ?? null),
      findMany: (args: {
        where?: Where;
        orderBy?: Record<string, 'asc' | 'desc'>[];
        take?: number;
      }) =>
        Promise.resolve(
          ordered(
            [...store.activityRecords.values()].filter((row) => matches(row, args.where ?? {})),
            args.orderBy ?? [{ startedAt: 'asc' }],
          ).slice(0, args.take ?? Number.POSITIVE_INFINITY),
        ),
    },
  } as unknown as PrismaClient;
}

export class Canned extends BaseAgent {
  constructor(
    config: AgentConfig,
    private readonly seen: (context: AgentContext) => void,
    private readonly scenario: ContractScenario = 'full',
  ) {
    super(config);
  }

  protected async doExecute(context: AgentContext): Promise<AgentResult> {
    this.seen(context);
    const outcome = await runContractActivity(
      context,
      createNullHost(this.scenario),
      this.config.id,
    );
    return outcome.delivered
      ? { status: 'success', outputData: outcome.output, artifacts: outcome.artifacts }
      : { status: 'failed', outputData: null, artifacts: [], errorMessage: outcome.message };
  }
}

export function enableAskingOn(
  store: InMemoryStore,
  crId: string,
  activityTypes: readonly string[],
): TestPersonAsks {
  const asks = new TestPersonAsks(store);
  registerPersonAskStore(asks);
  registerPersonAskService(
    new PersonAskService({
      store: getPersonAskStore,
      tickets: getInteractiveTicketService,
      states: getCrStateReader,
      input: requireCrInput,
      events: getEventPublisher,
      notifier: getCrChangeNotifier,
      chat: noChat,
      logger: getLogger(),
    }),
  );
  (getFrozenSettings() as FakeFrozenSettings).snapshots.set(crId, {
    'workflow.askPerson.activities': [...activityTypes],
    'workflow.askPerson.maxPerStep': 3,
  });
  return asks;
}

export interface FlowWorldOptions {
  level?: AssignmentLevel;
  before?: (world: FlowWorld) => void;
  evidence?: EvidenceAssignment;
}

export interface GateOptions {
  slot?: GateCursorSlot;
  human?: Partial<HumanStepResolver>;
  around?: (
    input: ExecuteActivityInput,
    execute: (input: ExecuteActivityInput) => Promise<ExecuteActivityFnResult>,
    position: number,
  ) => Promise<ExecuteActivityFnResult>;
}

const PATCHED: PatchCheck = () => true;

export class FlowWorld {
  readonly harness: TestHarness;
  readonly executor: ActivityExecutor;
  readonly modelCalls: ModelCall[] = [];
  readonly designerCalls: DesignerCall[] = [];
  readonly dispatched: ExecuteActivityInput[] = [];
  readonly scripts: Script[] = [];
  readonly panelResolutions: string[][] = [];
  readonly memberRuns: ExecuteActivityInput[] = [];
  crId = '';
  designId = '';
  triage: Json = {};
  accepted = '';
  private readonly state: {
    correlationId: string;
    changeRequestId: string;
    currentPhaseId: null;
    cyclesUsedByStep: Map<number, number>;
    convergence: GateConvergenceDeps;
    stepResults: Map<number, { status: 'success'; outputData: Json; activityRecordIds: string[] }>;
    gateCursor: GateCursorSlot;
  };

  private constructor(private readonly evidence?: EvidenceAssignment) {
    this.harness = buildTestApp();
    registerActivityContracts();
    registerHostedSessionStore(new InMemoryHostedSessionStore(getSessionLeaseStore));
    this.executor = executorOver(
      new FakeEventPublisher(this.harness.store),
      storePrisma(this.harness.store),
      undefined,
      evidence,
    );
    this.state = {
      correlationId: 'corr_doer_flows_executor',
      changeRequestId: '',
      currentPhaseId: null,
      cyclesUsedByStep: new Map(),
      convergence: {
        patched: () => true,
        checkpoints: () => Promise.resolve({ text: '' }),
      },
      stepResults: new Map(),
      gateCursor: emptyGateCursorSlot(),
    };
  }

  static async open(options: FlowWorldOptions = {}): Promise<FlowWorld> {
    const world = new FlowWorld(options.evidence);
    world.seedCatalog();
    world.seedAssignments();
    world.registerAgents();
    await world.seedChangeRequest(options.level);
    options.before?.(world);
    await world.seedUpstream();
    return world;
  }

  get store(): InMemoryStore {
    return this.harness.store;
  }

  private seedCatalog(): void {
    for (const type of [...UPSTREAM, PRODUCER, ...REVIEWS]) {
      const definition = activityTypeDefinition(type);
      const row = this.store.activities.get(type);
      if (definition === null || row === undefined) throw new Error(`no activity ${type}`);
      this.store.activities.set(type, {
        ...row,
        role: definition.role,
        outputShape: definition.outputShape,
        structuredContract: definition.structuredContract ?? null,
        contextRequirements: definition.contextRequirements as unknown as Json,
      });
    }
    const nullAgent = this.store.agents.get(TEST_IDS.nullAgentId);
    if (nullAgent === undefined) throw new Error('the harness seeds the Null agent');
    for (const id of SUBSCRIPTION_CHAIN_AGENT_IDS)
      this.store.agents.set(id, { ...nullAgent, ...seededAgent(id) });
    this.store.agents.set(PERSON, {
      ...nullAgent,
      ...seededAgent(OPUS),
      id: PERSON,
      name: 'own-editor-designer',
      mode: 'user_session',
      subscriptionFallbacks: [],
    });
  }

  private seedAssignments(): void {
    const wanted = new Set<string>([...UPSTREAM, PRODUCER, ...REVIEWS]);
    for (const row of subscriptionChainAssignments()) {
      if (!wanted.has(row.activityType) || row.assuranceLevel !== undefined) continue;
      this.assign(row.activityType, row.agentId, row.members);
    }
  }

  assign(
    activityType: string,
    agentId: string,
    members: readonly string[] = [],
    assuranceLevel: AssignmentLevel | null = null,
  ): void {
    const rows = [...this.store.activityAgents.values()];
    const existing = rows.find(
      (row) =>
        row.activityType === activityType &&
        row.scopeLevel === 'global' &&
        row.assuranceLevel === assuranceLevel,
    );
    const template = existing ?? rows.find((row) => row.activityType === activityType);
    if (template === undefined) throw new Error(`no assignment row for ${activityType}`);
    const id = existing?.id ?? `${template.id.slice(0, -4)}a${String(assuranceLevel ?? 0)}0f`;
    this.store.activityAgents.set(id, {
      ...template,
      id,
      agentId,
      assuranceLevel,
      panelMemberIds: [...members],
    });
  }

  private registerAgents(): void {
    const factory = getAgentFactory() as FakeAgentFactory;
    const fake = new FakeClaudeCodeRunner();
    let sessions = 0;
    const runnerOf = (harness: AgentConfig['harness']): IHeadlessAgentRunner => ({
      run: (params) => {
        const fresh = params.resume === undefined && params.sessionId === undefined;
        if (fresh) sessions += 1;
        return fake.run({
          ...params,
          ...(fresh && { sessionId: `session-${String(sessions)}` }),
          onSessionStarted: (started) =>
            params.onSessionStarted?.({ ...started, link: { ...started.link, harness } }) ??
            Promise.resolve(),
        });
      },
    });
    const canned = (config: AgentConfig) =>
      new Canned(config, (context) => {
        if (context.activityType === PRODUCER)
          this.designerCalls.push({
            agentId: config.id,
            recordId: context.activityRecordId,
            panel: context.panel,
          });
      });
    const model = (config: AgentConfig) => ({
      execute: (context: AgentContext): Promise<AgentResult> => {
        if (!REVIEW_TYPES.has(context.activityType)) return canned(config).execute(context);
        fake.setHandler(async (params, run) => {
          this.modelCalls.push({
            agentId: config.id,
            activityType: context.activityType,
            recordId: context.activityRecordId,
            config,
            context,
            params,
          });
          const script = this.scripts.shift();
          if (script === undefined) throw new Error('no script for this model call');
          await script(run, params);
          return { finalText: 'done' };
        });
        return new ClaudeCodeHeadlessAgent(
          config,
          new FakePromptResolver(),
          runnerOf(config.harness),
        ).execute(context);
      },
    });
    factory.registerCreator('headless:claude_code', model);
    factory.registerCreator('headless:codex', model);
    factory.registerCreator('user_session:claude_code', canned);
  }

  private async seedChangeRequest(level: AssignmentLevel | undefined): Promise<void> {
    const seeded = await seedChangeRequest(this.harness, { title: 'Add a second operation' });
    const cr = await getChangeRequestService().cutBranch(seeded.id);
    if (level !== undefined) {
      const row = this.store.changeRequests.get(cr.id);
      if (row === undefined) throw new Error('the change request is seeded');
      this.store.changeRequests.set(cr.id, { ...row, assuranceLevelPin: level });
    }
    this.crId = cr.id;
    this.state.changeRequestId = cr.id;
  }

  private async seedUpstream(): Promise<void> {
    const definition = buildDefaultDefinition('cr');
    for (const type of [...UPSTREAM, PRODUCER]) {
      const step = definition.steps.find(
        (row) => row.kind === 'activity' && row.activityType === type,
      );
      if (step === undefined) throw new Error(`no step for ${type}`);
      const ran = await this.executor.execute({
        correlationId: this.state.correlationId,
        changeRequestId: this.crId,
        activityType: type,
        stepId: step.id,
        cycle: 1,
      });
      if (ran.result.status !== 'success' || ran.result.outputData === null)
        throw new Error(`${type} did not deliver: ${ran.result.errorMessage ?? ''}`);
      const outputData = ran.result.outputData as unknown as Json;
      if (type === 'design_triage') {
        this.triage = outputData;
        this.state.stepResults.set(step.stepIndex, {
          status: 'success',
          outputData,
          activityRecordIds: [ran.activityRecordId],
        });
      }
      if (type === PRODUCER) this.designId = ran.activityRecordId;
    }
    this.accepted = this.designId;
  }

  gateStep(flow = true): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> {
    const step = buildDefaultDefinition('cr').steps.find(
      (row) => row.kind === 'gate_cycle' && row.config.producerActivityType === PRODUCER,
    );
    if (step?.kind !== 'gate_cycle') throw new Error('no detailed design gate');
    const copy = structuredClone(step);
    if (flow)
      copy.config.doerFlow = { name: FLOW, ...(this.evidence !== undefined && { evidence: true }) };
    return copy;
  }

  prepared(input: ExecuteActivityInput): ExecuteActivityInput {
    return {
      ...input,
      ...(input.flowTurn?.role === 'review' && {
        reviewed: { level: PRODUCER, recordId: this.accepted },
      }),
    };
  }

  async execute(input: ExecuteActivityInput): Promise<ExecuteActivityFnResult> {
    const ran = await this.executor.execute(input);
    if (input.activityType === PRODUCER && ran.result.status === 'success')
      this.accepted = ran.activityRecordId;
    return { activityRecordId: ran.activityRecordId, result: ran.result };
  }

  gate(options: GateOptions = {}) {
    const human: HumanStepResolver = {
      awaitVerdict: () => Promise.reject(new Error('unexpected human wait')),
      clearVerdicts: vi.fn(),
      ...options.human,
    };
    return runGateWithAccounting(
      this.state,
      this.gateStep(),
      (input) => {
        const prepared = this.prepared(input);
        const position = this.dispatched.length;
        this.dispatched.push(structuredClone(prepared));
        return options.around === undefined
          ? this.execute(prepared)
          : options.around(prepared, (next) => this.execute(next), position);
      },
      () => Promise.resolve(),
      human,
      PATCHED,
      {
        resolve: (input) => {
          this.panelResolutions.push([...input.activityTypes]);
          return resolvePanels(
            {
              changeRequests: getChangeRequestService(),
              effectiveAgents: getEffectiveAgentResolver(),
              agents: getAgentService(),
            },
            {
              changeRequestId: input.changeRequestId,
              activityTypes: input.activityTypes,
              level: input.level,
            },
          );
        },
        executeMember: (input) => {
          this.memberRuns.push(structuredClone(input));
          return Promise.reject(new Error('a panel member ran'));
        },
      },
    );
  }

  close(): void {
    resetHostedSessionStore();
    resetAllPorts();
  }

  enableAsking(activityTypes: readonly string[] = REVIEWS): TestPersonAsks {
    return enableAskingOn(this.store, this.crId, activityTypes);
  }

  record(id: string): ActivityRecordRow {
    const row = this.store.activityRecords.get(id);
    if (row === undefined) throw new Error(`no record ${id}`);
    return row;
  }

  attempts(): ActivityRecordRow[] {
    return [...this.store.activityRecords.values()]
      .filter(
        (row) =>
          row.changeRequestId === this.crId &&
          (row.activityType === PRODUCER || REVIEW_TYPES.has(row.activityType)),
      )
      .toSorted((a, b) => (a.startedAt?.getTime() ?? 0) - (b.startedAt?.getTime() ?? 0));
  }

  gateAttempts(): ActivityRecordRow[] {
    return this.attempts().filter((row) => row.id !== this.designId);
  }

  designPayload(): Json {
    const output = this.record(this.designId).outputData;
    const payload = output?.['payload'];
    if (payload === null || typeof payload !== 'object') throw new Error('no design payload');
    return structuredClone(payload) as Json;
  }

  reviewTurn(turn: number, level: AssignmentLevel, over: Partial<ExecuteActivityInput> = {}) {
    const reviewer = REVIEWS[level - 1];
    if (reviewer === undefined) throw new Error('no reviewer');
    const flowTurn: FlowTurn = {
      flow: FLOW,
      turn,
      producer: PRODUCER,
      reviewer,
      assignment: turn % 2 === 1 ? reviewer : PRODUCER,
      role: 'review',
    };
    return this.prepared({
      correlationId: this.state.correlationId,
      changeRequestId: this.crId,
      activityType: reviewer,
      stepId: this.gateStep().id,
      cycle: turn,
      flowTurn,
      ...over,
    });
  }
}

export function heartbeatTimeout(): ActivityFailure {
  return new ActivityFailure(
    'timeout',
    'executeActivityFn',
    '1',
    RetryState.MAXIMUM_ATTEMPTS_REACHED,
    'worker',
    new TimeoutFailure('timeout', undefined, 'HEARTBEAT'),
  );
}

export function flowTurnOf(row: ActivityRecordRow): Json | undefined {
  const turn = row.inputData?.['flowTurn'];
  return turn !== null && typeof turn === 'object' ? (turn as Json) : undefined;
}
