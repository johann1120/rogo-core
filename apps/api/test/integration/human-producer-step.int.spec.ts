// vscode-producer-steps Phase 1 — a STRUCTURED PRODUCER whose producer is a
// person, not an agent.
//
// The seam is an agent assignment, not a code branch: point
// `solution_architect` at the `claude-code-interactive` agent and the step
// stops running Claude and starts parking on a ticket, with its brief —
// `instructions.md`, the delivery contract and the JSON schema — in Rogo's
// store and the step folder, for whoever picks it up in their own editor. The
// brief is never committed (_plans/cr-lands-as-one-commit.md 1.1): a person's
// own worktree gets it written from the store when it is opened (D4).
//
// This test walks that chain with fakes only: assignment → resolver →
// factory → HumanLoopAgent → parked ticket + the brief in the store.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureDevWorktree } from '../../src/agent-execution/core/dev-workspace/ensureDevWorktree.js';
import type { AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import {
  agentConfigFromProfile,
  mapAgentToConfig,
} from '../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { getAgentFactory } from '../../src/agent-execution/core/ports/AgentFactory.port.js';
import { getAgentService } from '../../src/agent-execution/core/ports/AgentService.port.js';
import { getEffectiveAgentResolver } from '../../src/agent-execution/core/ports/EffectiveAgentResolver.port.js';
import { registerUserSessionLauncher } from '../../src/agent-execution/core/ports/UserSessionLauncher.port.js';
import { ClaudeUserSessionLauncher } from '../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeUserSessionLauncher.js';
import { DshUserSessionLauncher } from '../../src/agent-execution/infrastructure/agents/harnesses/dsh/DshUserSessionLauncher.js';
import { HumanLoopAgent } from '../../src/agent-execution/infrastructure/agents/human-agent.js';
import { SOLUTION_DESIGN_CONTRACT_ID } from '../../src/change-requests/core/activities/solution-design/tools.js';
import {
  INSTRUCTIONS_MD,
  REJECTION_MD,
  RESULT_JSON,
  stepFileRel,
} from '../../src/change-requests/core/deliverables/index.js';
import { getProducedDocumentRepository } from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import { reconcileTicket } from '../../src/change-requests/core/reconcile/reconcile-ticket.js';
import { getStructuredContract } from '../../src/change-requests/core/structured-contract/index.js';
import { runHumanLoop } from '../../src/change-requests/infrastructure/agents/execution/human-loop.js';
import type { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };
const INTERACTIVE_AGENT_ID = '00000000-0000-4000-8000-000000000030';
const CR_ID = 'cr-1';
const BRANCH = 'feature/cr-7-demo';
const STEP_KEY = 'step-1/cycle-1';
const worktreePath = `/fake/repos/${TEST_IDS.repositoryId}/worktrees/cr-${CR_ID}`;
const devWorktreePath = `${worktreePath}-johann`;

// The brief a parked step left: Rogo's store holds it, the CR worktree carries the same bytes, and
// nothing of it was committed.
async function briefOf(crId: string, wt: string, step: string = STEP_KEY): Promise<string> {
  const rel = stepFileRel(7, 'demo', step, INSTRUCTIONS_MD);
  const stored = await getProducedDocumentRepository().latest(crId, rel);
  if (stored === null) throw new Error(`no brief in the store for ${crId}`);
  const git = getGitService() as FakeGitService;
  expect(git.worktreeFile(wt, rel)).toBe(stored.content);
  expect(await git.readCommittedFile(wt, rel)).toBeNull();
  return stored.content;
}

function context(step: string = STEP_KEY): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'solution_architect',
    activityRecordId: 'record-1',
    changeRequestId: CR_ID,
    changeRequestNumber: 7,
    changeRequestTitle: 'demo',
    changeRequestSlug: 'demo',
    changeRequestBranch: BRANCH,
    repositoryId: TEST_IDS.repositoryId,
    repositoryName: 'r',
    worktreePath,
    crDocsDir: `${worktreePath}/_docs`,
    activityRole: 'designer',
    activityOutputShape: 'document',
    structuredContract: SOLUTION_DESIGN_CONTRACT_ID,
    stepKey: step,
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: {
      id: INTERACTIVE_AGENT_ID,
      name: 'claude-code-interactive',
      type: 'model',
      mode: 'auto_session',
      harness: 'claude_code',
      effort: null,
      model: 'claude-sonnet-5',
      modelEntryId: null,
      fallbackEntryIds: [],
      maxTurns: 100,
      maxBudgetUsd: 10,
      taskBudgetTokens: null,
      permissionMode: null,
      authMode: 'subscription',
      contextWindow: null,
      parameters: {},
    },
  };
}

describe('a human producer for solution_architect', () => {
  let harness: TestHarness;

  beforeEach(async () => {
    harness = buildTestApp();
    await getGitService().createWorktree(TEST_IDS.repositoryId, CR_ID, BRANCH, 'main');
    // Same registration wiring.ts does — the harness's fake factory only
    // knows `null` out of the box.
    getAgentFactory().registerCreator(
      'auto_session:claude_code',
      (config) => new HumanLoopAgent(config),
    );
    // The assignment IS the switch: repository scope, via the real route.
    const res = await request(harness.app).put('/api/activity-assignments').set(auth).send({
      activityType: 'solution_architect',
      agentId: INTERACTIVE_AGENT_ID,
      scopeLevel: 'repository',
      scopeId: TEST_IDS.repositoryId,
    });
    expect(res.status).toBe(200);
  });

  afterEach(() => {
    resetAllPorts();
  });

  it('resolves to the interactive agent, parks the step, and writes the brief', async () => {
    const resolved = await getEffectiveAgentResolver().resolve({
      activityType: 'solution_architect',
      repositoryId: TEST_IDS.repositoryId,
      changeRequestId: CR_ID,
    });
    expect(resolved?.resolvedFrom).toBe('repository');
    expect(resolved?.assignment.agentId).toBe(INTERACTIVE_AGENT_ID);

    const agent = await getAgentService().findById(INTERACTIVE_AGENT_ID);
    if (!agent) throw new Error('interactive agent missing from the fixture');
    const result = await getAgentFactory().createAgent(mapAgentToConfig(agent)).execute(context());

    // Parked, not run: the workflow awaits the verdict signal.
    expect(result.status).toBe('waiting');
    const tickets = [...harness.store.interactiveTickets.values()];
    expect(tickets.length).toBe(1);
    expect(tickets[0]?.status).toBe('pending');
    expect(tickets[0]?.kind).toBe('auto_session');

    // …and the brief is in Rogo's store and the step folder, where the session reads it.
    const brief = await briefOf(CR_ID, worktreePath);
    expect(brief).toContain(stepFileRel(7, 'demo', STEP_KEY, RESULT_JSON));
    expect(brief).toContain('## Output schema');
    // This fixture's agent runs `auto_session` — the PLATFORM drives the
    // session, so there is no command for the developer to run and the brief
    // must not print one (execution-profiles Phase 8).
    expect(brief).not.toContain('## Start Claude Code here');
  });

  // execution-profiles Phase 8, D3 — a `vscode://vscode-remote/…` link opens a
  // FOLDER and has no command slot, so which harness to start can only reach
  // the developer through the brief that is already written in it.
  it('names the harness and its command when the activity runs in the developer’s own editor', async () => {
    const agent = await getAgentService().findById(INTERACTIVE_AGENT_ID);
    if (!agent) throw new Error('interactive agent missing from the fixture');
    const own = agentConfigFromProfile('user-session-claude', agent);
    getAgentFactory().registerCreator(
      'user_session:claude_code',
      (config) => new HumanLoopAgent(config),
    );
    await getAgentFactory()
      .createAgent(own)
      .execute({ ...context(STEP_KEY), agentConfig: own });

    const brief = await briefOf(CR_ID, worktreePath);
    expect(brief).toContain('## Start Claude Code here');
    // The model comes from the profile, not from the developer's own config —
    // otherwise the activity runs on a different model than the one chosen.
    expect(brief).toContain('claude --model claude-sonnet-5 --effort high');
  });

  // dsh-plugin-harness Phase 3 — the same brief for a `dsh` profile names
  // DeepSeek Harness and `dsh web`, never the Claude command: the developer
  // starts the harness the profile chose, on their own machine.
  it('names DeepSeek Harness and `dsh web` when the own-editor profile runs on dsh', async () => {
    const agent = await getAgentService().findById(INTERACTIVE_AGENT_ID);
    if (!agent) throw new Error('interactive agent missing from the fixture');
    const own = agentConfigFromProfile('user-session-dsh', agent);
    registerUserSessionLauncher('dsh', new DshUserSessionLauncher());
    getAgentFactory().registerCreator('user_session:dsh', (config) => new HumanLoopAgent(config));
    await getAgentFactory()
      .createAgent(own)
      .execute({ ...context(STEP_KEY), agentConfig: own });

    const brief = await briefOf(CR_ID, worktreePath);
    expect(brief).toContain('## Start DeepSeek Harness here');
    expect(brief).toContain('dsh web');
    expect(brief).not.toContain('claude --model');
  });

  // vscode-producer-steps Phase 3 — the whole round trip, from the developer's
  // side. Everything they need has to reach the worktree they have open:
  // this cycle's brief, and — when Rogo refuses their file — the reasons. None
  // of it travels by git any more (_plans/cr-lands-as-one-commit.md D4, D6):
  // opening the worktree writes the CR folder from Rogo's store, and the
  // person's result is read from their worktree on this box, never a commit.
  it('round trip: brief → refused → reasons in the worktree → round 2 brief', async () => {
    const git = getGitService() as FakeGitService;
    const agent = await getAgentService().findById(INTERACTIVE_AGENT_ID);
    if (!agent) throw new Error('interactive agent missing from the fixture');
    // The developer's own editor: a `user_session` ticket.
    const own = agentConfigFromProfile('user-session-claude', agent);
    getAgentFactory().registerCreator(
      'user_session:claude_code',
      (config) => new HumanLoopAgent(config),
    );
    const park = async (step: string): Promise<string> => {
      await getAgentFactory()
        .createAgent(own)
        .execute({ ...context(step), agentConfig: own });
      const open = [...harness.store.interactiveTickets.values()].find(
        (t) => t.status === 'pending' && t.stepKey === step,
      );
      if (!open) throw new Error(`no pending ticket for ${step}`);
      expect(open.kind).toBe('user_session');
      return open.id;
    };
    const devReads = (rel: string): string | null => git.worktreeFile(devWorktreePath, rel);
    // The change request the dev worktree is opened on: its number and slug name its CR folder.
    harness.store.changeRequests.set(CR_ID, {
      id: CR_ID,
      crNumber: 7,
      slug: 'demo',
      title: 'demo',
      repositoryId: TEST_IDS.repositoryId,
    } as never);

    // 1. Cycle 1 parks, and the dev opens their own worktree on it: the brief is
    //    written into it from the store.
    const cycle1 = await park(STEP_KEY);
    const opened = await ensureDevWorktree(
      TEST_IDS.repositoryId,
      CR_ID,
      BRANCH,
      'johann',
      new ClaudeUserSessionLauncher(),
    );
    expect(opened.path).toBe(devWorktreePath);
    expect(devReads(stepFileRel(7, 'demo', STEP_KEY, INSTRUCTIONS_MD))).toContain(
      '## Output schema',
    );

    // 2. They design and write a payload the contract will not accept into
    //    their worktree's step folder; Rogo reads it from there.
    await git.writeFile(devWorktreePath, stepFileRel(7, 'demo', STEP_KEY, RESULT_JSON), '{}');
    expect(await reconcileTicket(cycle1)).toMatchObject({ state: 'invalid' });
    expect(harness.store.interactiveTickets.get(cycle1)?.status).toBe('pending');

    // 3. The reasons reach the worktree they are sitting in — no web UI.
    const reopened = await ensureDevWorktree(
      TEST_IDS.repositoryId,
      CR_ID,
      BRANCH,
      'johann',
      new ClaudeUserSessionLauncher(),
    );
    expect(reopened.path).toBe(opened.path);
    expect(devReads(stepFileRel(7, 'demo', STEP_KEY, REJECTION_MD))).toContain('Result refused');

    // 4. Round 2: a new cycle folder, a new ticket, a new brief — and the
    //    SAME worktree carries it once it is opened again.
    const cycle2Key = 'step-1/cycle-2';
    const cycle2 = await park(cycle2Key);
    expect(cycle2).not.toBe(cycle1);
    const round2 = await ensureDevWorktree(
      TEST_IDS.repositoryId,
      CR_ID,
      BRANCH,
      'johann',
      new ClaudeUserSessionLauncher(),
    );
    expect(round2.path).toBe(opened.path);
    expect(devReads(stepFileRel(7, 'demo', cycle2Key, INSTRUCTIONS_MD))).toContain(
      stepFileRel(7, 'demo', cycle2Key, RESULT_JSON),
    );

    // Not one commit on either tree: the whole trip ran through Rogo's store.
    expect(harness.store.worktreesByPath.get(devWorktreePath)?.commits).toEqual([]);
    expect(
      await git.readCommittedFile(worktreePath, stepFileRel(7, 'demo', STEP_KEY, RESULT_JSON)),
    ).toBeNull();
  });
});

// vscode-producer-steps Phase 4 — the switch generalises. Every structured
// producer is a `structuredSpec` row in `core/deliverables/roster.ts` and
// takes the identical path: the assignment parks it, `human-loop` writes the
// brief, the reconciler finalizes the delivered payload. Nothing about the
// flow is `solution_architect`-specific, and this holds that true.
describe('every structured producer takes the same path', () => {
  let harness: TestHarness;

  beforeEach(() => {
    harness = buildTestApp();
    getAgentFactory().registerCreator(
      'auto_session:claude_code',
      (config) => new HumanLoopAgent(config),
    );
  });
  afterEach(() => {
    resetAllPorts();
  });

  const PRODUCERS = [
    ['design_triage', 'design_triage@1'],
    ['solution_architect', SOLUTION_DESIGN_CONTRACT_ID],
    ['planning_triage', 'planning_triage@1'],
    ['release_planner', 'release_plan@1'],
  ] as const;

  it.each(PRODUCERS)('%s parks with a schema-bearing brief', async (activityType, contractId) => {
    const wt = `/fake/repos/${TEST_IDS.repositoryId}/worktrees/cr-${activityType}`;
    const branch = `feature/cr-7-${activityType}`;
    await getGitService().createWorktree(TEST_IDS.repositoryId, activityType, branch, 'main');
    const result = await runHumanLoop(
      {
        ...context(),
        activityType,
        changeRequestId: activityType,
        changeRequestBranch: branch,
        structuredContract: contractId,
        worktreePath: wt,
      },
      'auto_session',
    );
    expect(result.status).toBe('waiting');

    const brief = await briefOf(activityType, wt);
    expect(brief).toContain(stepFileRel(7, 'demo', STEP_KEY, RESULT_JSON));
    expect(brief).toContain(getStructuredContract(contractId).submitTool);
    expect(brief).toContain('## Output schema');
    expect(brief).not.toContain('tool call');
    expect(harness.store.interactiveTickets.size).toBe(1);
  });
});
