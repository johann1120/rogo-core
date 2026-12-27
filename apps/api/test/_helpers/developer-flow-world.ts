import type { PlanFile } from '@rogo/api-schemas';
import type {
  AgentConfig,
  AgentContext,
  AgentResult,
} from '../../src/agent-execution/core/domain/agent.js';
import { getAgentFactory } from '../../src/agent-execution/core/ports/AgentFactory.port.js';
import type {
  IHeadlessAgentRunner,
  RunParams,
  RunResult,
} from '../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  registerHostedSessionStore,
  resetHostedSessionStore,
} from '../../src/agent-execution/core/ports/HostedSessionStore.port.js';
import { getSessionLeaseStore } from '../../src/agent-execution/core/ports/SessionLease.port.js';
import { ClaudeCodeHeadlessAgent } from '../../src/agent-execution/infrastructure/agents/model-agent.js';
import { InMemoryHostedSessionStore } from '../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import { activityTypeDefinition } from '../../src/change-requests/core/activities/activity-types.js';
import { registerActivityContracts } from '../../src/change-requests/core/activities/index.js';
import { crDocsDirRel } from '../../src/change-requests/core/deliverables/index.js';
import type { FlowTurn } from '../../src/change-requests/core/doer-flows/shared/flow.js';
import { doerFlowOf } from '../../src/change-requests/core/doer-flows/shared/registry.js';
import type { ExecuteActivityInput } from '../../src/change-requests/core/domain/inputs.js';
import type { ExecuteActivityOptions } from '../../src/change-requests/core/ports/ActivityExecutor.port.js';
import { getPlanFileStore } from '../../src/change-requests/core/ports/PlanFileStore.port.js';
import type { ContractScenario } from '../../src/change-requests/core/structured-contract/index.js';
import type { ActivityExecutor } from '../../src/change-requests/infrastructure/agents/execution/activity-executor.js';
import type { FakeAgentFactory } from '../../src/shared/core/ports/__fakes__/FakeAgentFactory.js';
import {
  FakeClaudeCodeRunner,
  type FakeHeadlessRun,
} from '../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';
import { FakeEventPublisher } from '../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import type { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakePromptResolver } from '../../src/shared/core/ports/__fakes__/FakePromptResolver.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from '../integration/_setup.js';
import { createCrWithBranch } from './change-requests.js';
import {
  Canned,
  enableAskingOn,
  OPUS,
  PERSON,
  SOL,
  seededAgent,
  storePrisma,
} from './doer-flow-executor.js';
import { executorOver } from './executor-over.js';

export const DEVELOPER = 'developer';
export const CODE_REVIEW = 'code_review_l1';
export const SUBMIT_CODE_REVIEW = 'submit_code_review';
export const FIXED_FILE = 'src/fixed-by-reviewer.ts';
export const PHASE = '00000000-0000-4000-8000-00000000f001';
export const SECOND_PHASE = '00000000-0000-4000-8000-00000000f002';
export const REVIEW_STEP = 'default-phase-2';

const AGENT_NAMES = new Map([
  [OPUS, 'the developer’s agent'],
  [SOL, 'the reviewer’s agent'],
  [PERSON, 'a person'],
]);

type Json = Record<string, unknown>;

export interface CodeReviewCall {
  readonly agentId: string;
  readonly params: RunParams;
  readonly context: AgentContext;
  readonly fixedAtStart: string | null;
}

export type CodeReviewScript = (
  run: FakeHeadlessRun,
  params: RunParams,
  context: AgentContext,
) => Promise<Partial<RunResult>>;

function planPhase(id: string): PlanFile['phases'][number] {
  return {
    id,
    title: 'The phase',
    status: 'in_progress',
    satisfies: ['R1'],
    files: ['src/change.ts'],
    beyondCode: [],
    steps: ['S1', 'S2'].map((step) => ({
      id: step,
      title: step,
      does: [`Do ${step}`],
      files: ['src/change.ts'],
      doneMeans: [`${step} holds`],
      after: [],
      status: 'pending' as const,
    })),
  };
}

function plan(phases: readonly string[]): PlanFile {
  return {
    version: 1,
    cr: 'CR-1',
    summary: 'One phase',
    status: 'in_progress',
    phases: phases.map((id) => planPhase(id)),
  };
}

function unseen(): void {
  /* The canned developer's context is not read here. */
}

export async function callTool(run: FakeHeadlessRun, tool: string, input: Json): Promise<Json> {
  const answered = await run.invokeTool(tool, input);
  if (answered.outcome !== 'result') throw new Error(`${tool} refused: ${answered.message}`);
  return answered.value as Json;
}

export function endsTurn(params: RunParams): Promise<string | null> {
  return (
    params.onTurnEnd?.({ trigger: 'end_turn', turns: [], finalText: '' }) ?? Promise.resolve(null)
  );
}

export class DeveloperFlowWorld {
  readonly harness: TestHarness;
  readonly sessions: InMemoryHostedSessionStore;
  readonly scripts: CodeReviewScript[] = [];
  readonly calls: CodeReviewCall[] = [];
  readonly runner = new FakeClaudeCodeRunner();
  readonly flow = doerFlowOf({ name: 'doer-review-and-do' });
  executor: ActivityExecutor;
  crId = '';
  worktree = '';
  private canned: ContractScenario | null = null;
  private docsDir = '';
  private opened = 0;
  private phaseId = PHASE;

  private constructor() {
    this.harness = buildTestApp();
    registerActivityContracts();
    this.sessions = new InMemoryHostedSessionStore(getSessionLeaseStore);
    registerHostedSessionStore(this.sessions);
    this.executor = this.freshExecutor();
  }

  static async open(): Promise<DeveloperFlowWorld> {
    const world = new DeveloperFlowWorld();
    world.seedCatalog();
    world.registerAgents();
    await world.seedChangeRequest();
    return world;
  }

  freshExecutor(): ActivityExecutor {
    const { store } = this.harness;
    return executorOver(new FakeEventPublisher(store), storePrisma(store));
  }

  private seedCatalog(): void {
    const { store } = this.harness;
    for (const type of [DEVELOPER, CODE_REVIEW]) {
      const definition = activityTypeDefinition(type);
      const row = store.activities.get(type);
      if (definition === null || row === undefined) throw new Error(`no activity ${type}`);
      store.activities.set(type, {
        ...row,
        role: definition.role,
        outputShape: definition.outputShape,
        structuredContract: definition.structuredContract ?? null,
        contextRequirements: definition.contextRequirements as unknown as Json,
      });
    }
    const nullAgent = store.agents.get(TEST_IDS.nullAgentId);
    if (nullAgent === undefined) throw new Error('the harness seeds the Null agent');
    for (const id of [OPUS, SOL]) store.agents.set(id, { ...nullAgent, ...seededAgent(id) });
    store.agents.set(PERSON, {
      ...nullAgent,
      ...seededAgent(OPUS),
      id: PERSON,
      name: 'own-editor-developer',
      mode: 'user_session',
      subscriptionFallbacks: [],
    });
    this.assign(DEVELOPER, OPUS);
    this.assign(CODE_REVIEW, SOL);
  }

  assign(type: string, agentId: string): void {
    const { activityAgents } = this.harness.store;
    const row = [...activityAgents.values()].find((r) => r.activityType === type);
    if (row === undefined) throw new Error(`no assignment row for ${type}`);
    activityAgents.set(row.id, { ...row, agentId, panelMemberIds: [] });
  }

  cannedReviewer(scenario: ContractScenario): void {
    this.canned = scenario;
  }

  private registerAgents(): void {
    const factory = getAgentFactory() as FakeAgentFactory;
    const model = (config: AgentConfig) => ({
      execute: (context: AgentContext): Promise<AgentResult> => {
        if (context.activityType !== CODE_REVIEW)
          return new Canned(config, unseen).execute(context);
        if (this.canned !== null) return new Canned(config, unseen, this.canned).execute(context);
        this.runner.setHandler(async (params, run) => {
          this.calls.push({
            agentId: config.id,
            params,
            context,
            fixedAtStart: await this.fixedFile(),
          });
          const script = this.scripts.shift();
          if (script === undefined) throw new Error('no script for this model call');
          return { finalText: 'done', ...(await script(run, params, context)) };
        });
        return new ClaudeCodeHeadlessAgent(
          config,
          new FakePromptResolver(),
          this.runnerOf(config.harness),
        ).execute(context);
      },
    });
    factory.registerCreator('headless:claude_code', model);
    factory.registerCreator('headless:codex', model);
    factory.registerCreator('user_session:claude_code', (config) => new Canned(config, unseen));
  }

  private runnerOf(harness: AgentConfig['harness']): IHeadlessAgentRunner {
    return {
      run: (params) => {
        const fresh = params.resume === undefined;
        if (fresh) this.opened += 1;
        return this.runner.run({
          ...params,
          ...(fresh && { sessionId: `session-${String(this.opened)}` }),
          onSessionStarted: (started) =>
            params.onSessionStarted?.({ ...started, link: { ...started.link, harness } }) ??
            Promise.resolve(),
        });
      },
    };
  }

  private async seedChangeRequest(): Promise<void> {
    const { store } = this.harness;
    const cr = await createCrWithBranch({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Reviewer fixes the code',
      requirements: '# r',
    });
    if (cr.worktreePath === null) throw new Error('no worktree');
    this.crId = cr.id;
    this.worktree = cr.worktreePath;
    this.docsDir = `${cr.worktreePath}/${crDocsDirRel(cr.crNumber, cr.slug)}`;
    store.changeRequests.set(cr.id, { ...cr, status: 'implementation' });
    this.seedPhase(PHASE, 1);
    await getPlanFileStore().write(cr.worktreePath, this.docsDir, plan(['P1']), cr.id);
  }

  private seedPhase(id: string, phaseNumber: number): void {
    this.harness.store.implementationPhases.set(id, {
      id,
      changeRequestId: this.crId,
      phaseNumber,
      phaseName: `P${String(phaseNumber)}`,
      status: 'in_progress',
      description: null,
      commitSha: null,
    });
  }

  async nextPhase(): Promise<string> {
    const { implementationPhases } = this.harness.store;
    const { sha } = await getGitService().commitAll(this.worktree, 'P1');
    const first = implementationPhases.get(PHASE);
    if (sha === null || first === undefined) throw new Error('the first phase has work to commit');
    implementationPhases.set(PHASE, { ...first, status: 'completed', commitSha: sha });
    this.seedPhase(SECOND_PHASE, 2);
    await getPlanFileStore().write(this.worktree, this.docsDir, plan(['P1', 'P2']), this.crId);
    this.phaseId = SECOND_PHASE;
    return sha;
  }

  nameOf(agentId: string): string {
    return AGENT_NAMES.get(agentId) ?? agentId;
  }

  get phase(): string {
    return this.phaseId;
  }

  head(): string | null {
    return [...this.harness.store.worktrees.values()][0]?.headSha ?? null;
  }

  private seat(turn: number, author?: string) {
    const made = this.flow.reviewer({
      turn,
      producer: DEVELOPER,
      reviewers: [CODE_REVIEW],
      author,
    });
    if (made === null) throw new Error('the flow seats a reviewer');
    return made;
  }

  input(activityType: string, cycle: number): ExecuteActivityInput {
    return {
      correlationId: 'corr_doer_flows_developer',
      changeRequestId: this.crId,
      phaseId: this.phaseId,
      activityType,
      stepId: activityType === DEVELOPER ? 'default-phase-1' : REVIEW_STEP,
      cycle,
      parameters: { assuranceLevel: 1 },
    };
  }

  review(turn: number, recordId: string, author?: string): ExecuteActivityInput {
    const flowTurn: FlowTurn = { ...this.seat(turn, author), role: 'review' };
    return {
      ...this.input(CODE_REVIEW, turn),
      reviewed: { level: DEVELOPER, recordId },
      flowTurn,
    };
  }

  publish(turn: number, revisionId: string, author?: string): ExecuteActivityInput {
    return {
      ...this.input(DEVELOPER, turn + 1),
      flowTurn: { ...this.seat(turn, author), role: 'publish', revisionId },
    };
  }

  execute(input: ExecuteActivityInput, options?: ExecuteActivityOptions) {
    return this.executor.execute(input, options);
  }

  async developed(): Promise<string> {
    const ran = await this.execute(this.input(DEVELOPER, 1));
    if (ran.result.status !== 'success')
      throw new Error(`the developer did not deliver: ${ran.result.errorMessage ?? ''}`);
    return ran.activityRecordId;
  }

  payloadOf(recordId: string): Json {
    const payload = this.harness.store.activityRecords.get(recordId)?.outputData?.['payload'];
    if (payload === null || typeof payload !== 'object')
      throw new Error(`no payload on ${recordId}`);
    return payload as Json;
  }

  async edit(content = 'export const fixed = true;\n'): Promise<void> {
    await this.write(FIXED_FILE, content);
  }

  async write(file: string, content: string): Promise<void> {
    await getGitService().writeFile(this.worktree, file, content);
  }

  moveBranch(): void {
    const tree = [...this.harness.store.worktrees.values()][0];
    if (tree === undefined) throw new Error('no worktree');
    tree.headSha = 'f'.repeat(40);
  }

  takeBack(): void {
    (getGitService() as FakeGitService).dropWorktreeFile(this.worktree, FIXED_FILE);
  }

  fixedFile(): Promise<string | null> {
    return this.fileNow(FIXED_FILE);
  }

  fileNow(file: string): Promise<string | null> {
    return getGitService().readFile(TEST_IDS.repositoryId, this.crId, file);
  }

  async planSteps(): Promise<Record<string, string>> {
    const stored = await getPlanFileStore().read(this.worktree, this.docsDir, this.crId);
    return Object.fromEntries(
      (stored?.phases ?? []).flatMap((phase) => phase.steps.map((step) => [step.id, step.status])),
    );
  }

  enableAsking() {
    return enableAskingOn(this.harness.store, this.crId, [CODE_REVIEW]);
  }

  close(): void {
    resetHostedSessionStore();
    resetAllPorts();
  }
}
