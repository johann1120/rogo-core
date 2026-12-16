// The cycle brief reaches every way a step runs (design-review-convergence 8.7), not only a
// headless run. A session step's message is built ONCE, when its ticket opens: the human loop
// renders the same `buildUserMessage` the headless agent sends — the brief and the trimmed flat
// list included (no open-threads section since the threads went, 5.4) — into the ticket's
// `promptSeed`. An `auto_session` opens on that seed as its first turn; a `user_session` gets it
// inside the `instructions.md` its person opens in their own editor — written into their dev
// worktree from Rogo's store, never committed (_plans/cr-lands-as-one-commit.md D4) — and delivers
// with `/rogo-verdict`. No second renderer.

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureDevWorktree } from '../../src/agent-execution/core/dev-workspace/ensureDevWorktree.js';
import type { AgentConfig, AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import {
  registerAgentSessionRunner,
  resetAgentSessionRunner,
} from '../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import { ClaudeUserSessionLauncher } from '../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeUserSessionLauncher.js';
import { AgentSessionService } from '../../src/agent-execution/infrastructure/agents/sessions/AgentSessionService.js';
import { createInteractiveHost } from '../../src/agent-execution/infrastructure/agents/sessions/interactive-host.js';
import { registerActivityContracts } from '../../src/change-requests/core/activities/index.js';
import { INSTRUCTIONS_MD, stepFileRel } from '../../src/change-requests/core/deliverables/index.js';
import { runHumanLoop } from '../../src/change-requests/infrastructure/agents/execution/human-loop.js';
import { getLogger } from '../../src/logger.js';
import { FakeAgentSessionRunner } from '../../src/shared/core/ports/__fakes__/FakeAgentSessionRunner.js';
import type { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import { ARCHITECT_TYPE, briefFor, DOER_KEY, Gate, L2, SECTION } from '../_helpers/review-gate.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const WORKTREE = `/fake/repos/${TEST_IDS.repositoryId}/worktrees/cr-cr-1`;
const BRANCH = 'feature/cr-7-demo';
const SESSION_AGENT_ID = '00000000-0000-4000-8000-0000000000ab';
const CARRIED = `[cycle 1][${L2}] [${SECTION}] must_fix: The retry writes the row twice.`;
const PERSON = '[cycle 1][human] Please also cover the refund path.';

const config: AgentConfig = {
  id: '00000000-0000-4000-8000-000000000031',
  name: 'architect-session',
  type: 'model',
  mode: 'auto_session',
  harness: 'claude_code',
  effort: null,
  model: 'claude-sonnet-5',
  modelEntryId: null,
  fallbackEntryIds: [],
  maxTurns: null,
  maxBudgetUsd: null,
  taskBudgetTokens: null,
  permissionMode: null,
  authMode: 'subscription',
  contextWindow: null,
  parameters: {},
};

beforeAll(() => {
  registerActivityContracts();
});

// The doer's revise turn after round 1, as the gatherer hands it to the human loop: the brief from
// the real renderer, and the gate's accumulated comments.
function reviseContext(): AgentContext {
  const { brief } = briefFor(Gate.roundOne(), ARCHITECT_TYPE, DOER_KEY, 'doer');
  if (brief === null) throw new Error('expected a brief');
  return {
    correlationId: 'corr-1',
    activityType: ARCHITECT_TYPE,
    activityRecordId: 'record-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 7,
    changeRequestTitle: 'demo',
    changeRequestSlug: 'demo',
    changeRequestBranch: BRANCH,
    repositoryId: TEST_IDS.repositoryId,
    repositoryName: 'r',
    worktreePath: WORKTREE,
    crDocsDir: `${WORKTREE}/_rogo/change-requests/CR-7-demo`,
    activityRole: 'designer',
    activityOutputShape: 'document',
    structuredContract: null,
    stepKey: DOER_KEY,
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [CARRIED, PERSON],
    history: '',
    cycleBrief: brief,
    phase: null,
    areas: null,
    agentConfig: config,
  };
}

function ticketOf(harness: TestHarness): InteractiveTicketRow {
  const ticket = [...harness.store.interactiveTickets.values()][0];
  if (ticket === undefined) throw new Error('expected a ticket');
  return ticket;
}

// What every session path must carry: the brief, no open threads, and only the flat lines the
// brief does not carry.
function expectBriefed(text: string): void {
  expect(text).toContain('## Cycle brief\n');
  expect(text).not.toContain('## Open review threads');
  expect(text).toContain(`## Review Comments (address every one)\n\n${PERSON}`);
  expect(text).not.toContain(CARRIED);
}

describe('the cycle brief on the session paths', () => {
  let harness: TestHarness;

  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
    resetAgentSessionRunner();
  });

  it("auto_session: the ticket's seed carries it, and the ticket keeps every comment", async () => {
    await runHumanLoop(reviseContext(), 'auto_session');

    const ticket = ticketOf(harness);
    expectBriefed(ticket.promptSeed ?? '');
    // The person's ticket still reads the whole list.
    expect(ticket.priorComments).toEqual([CARRIED, PERSON]);
  });

  it('auto_session: the hosted session opens on that seed', async () => {
    await runHumanLoop(reviseContext(), 'auto_session');
    const ticket = ticketOf(harness);
    seedSessionAgent(harness);

    const runner = new FakeAgentSessionRunner();
    registerAgentSessionRunner(runner);
    const service = new AgentSessionService(getLogger(), 10, 0, createInteractiveHost());
    await service.startForTicket(ticket.id);

    const opened = runner.opened[0];
    expect(opened).toBeDefined();
    expectBriefed(opened?.initialPrompt ?? '');
    expect(opened?.initialPrompt).toBe(ticket.promptSeed);
  });

  it("user_session: the instructions.md the person's editor opens carries it", async () => {
    await runHumanLoop(reviseContext(), 'user_session');
    expect(ticketOf(harness).kind).toBe('user_session');
    seedCrRow(harness);

    // The person opens their own worktree: the CR folder is written into it from the store.
    const opened = await ensureDevWorktree(
      TEST_IDS.repositoryId,
      'cr-1',
      BRANCH,
      'johann',
      new ClaudeUserSessionLauncher(),
    );
    const git = getGitService() as FakeGitService;
    const rel = stepFileRel(7, 'demo', DOER_KEY, INSTRUCTIONS_MD);
    expectBriefed(git.worktreeFile(opened.path, rel) ?? '');
    // …and nothing of it was committed on the CR branch.
    expect(await git.readCommittedFile(WORKTREE, rel)).toBeNull();
  });
});

// A repository-scoped session agent for the architect, and the CR row with its branch — what
// `startForTicket` resolves before it opens.
function seedSessionAgent(harness: TestHarness): void {
  const now = new Date('2026-10-15T00:00:00.000Z');
  harness.store.agents.set(SESSION_AGENT_ID, {
    id: SESSION_AGENT_ID,
    name: 'claude-sdk-interactive',
    description: 'Steerable SDK session agent.',
    type: 'model',
    family: 'anthropic',
    harness: 'claude_code',
    model: 'claude-sonnet-5',
    mode: 'auto_session',
    effort: null,
    maxBudgetUsd: 10,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: 'subscription',
    contextWindow: null,
    configuration: {},
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  harness.store.activityAgents.set('aa-session', {
    id: 'aa-session',
    activityType: ARCHITECT_TYPE,
    agentId: SESSION_AGENT_ID,
    scopeLevel: 'repository',
    scopeId: TEST_IDS.repositoryId,
    assuranceLevel: null,
    source: 'operator',
    clientId: null,
    customerId: null,
    repositoryId: TEST_IDS.repositoryId,
    changeRequestId: null,
    panelMemberIds: [],
    createdAt: now,
    updatedAt: now,
  });
  seedCrRow(harness);
}

function seedCrRow(harness: TestHarness): void {
  harness.store.changeRequests.set('cr-1', {
    id: 'cr-1',
    title: 'demo',
    crNumber: 7,
    slug: 'demo',
    featureBranchName: BRANCH,
  } as never);
}
