import { flatLegacyView, readDelivery } from '@rogo/api-schemas';
import { DOCUMENT_COMPLETION } from '../../src/change-requests/core/doer-reviewer/completion-sources.js';
import { registerCompletionWorkspaceFactory } from '../../src/change-requests/core/ports/CompletionWorkspaceFactory.port.js';
import { getCrControlInputs } from '../../src/change-requests/core/ports/CrControlInputs.port.js';
import { getProducedDocumentRepository } from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import { FakeCompletionWorkspaceFactory } from '../../src/shared/core/ports/__fakes__/FakeCompletionWorkspaceFactory.js';
import { completionHandoffFor } from '../_helpers/completion-handoff.js';
import { installProjectedInputUpdates, projectedInputsOf } from '../_helpers/cr-state-controls.js';
import { installTicketWaitFixture } from '../_helpers/ticket-wait-fixture.js';
// Phase 2 (interactive SDK session) — the orchestrator binds a steerable
// AgentSession (the FAKE runner here) to a pending interactive ticket, lets a
// caller drive it (send / approve / deny), and on submit resolves the ticket
// through the EXISTING path: InteractiveTicketService.resolve(...) then the
// `submitHumanVerdict` signal — exactly what resolveTicketHandler does — so the
// parked workflow would resume. We assert against the fakes (the live workflow
// resume is e2e territory).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import {
  registerAgentSessionRunner,
  resetAgentSessionRunner,
} from '../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import {
  AgentSessionService,
  RejectedRequiresCommentsError,
  SessionCapReachedError,
  WorkflowSignalFailedError,
} from '../../src/agent-execution/infrastructure/agents/sessions/AgentSessionService.js';
import { HostedSessions } from '../../src/agent-execution/infrastructure/agents/sessions/HostedSessions.js';
import { InMemoryHostedSessionStore } from '../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import { createInteractiveHost } from '../../src/agent-execution/infrastructure/agents/sessions/interactive-host.js';
import { CR_REVIEW_CONTRACT_ID } from '../../src/change-requests/core/activities/cr-reviewer/tools.js';
import { nullDesignPayload } from '../../src/change-requests/core/activities/solution-design/null-payload.js';
import { DELIVERED_TREE_KEY } from '../../src/change-requests/core/review-protocol/revise-base.js';
import {
  getStructuredContract,
  listStructuredContracts,
  registerStructuredContract,
  resetStructuredContracts,
} from '../../src/change-requests/core/structured-contract/index.js';
import { getLogger } from '../../src/logger.js';
import {
  SESSION_MAX_TOOL_CALLS,
  SESSION_MAX_TURNS,
} from '../../src/platform/core/domain/settings/sessions.js';
import { FakeAgentSessionRunner } from '../../src/shared/core/ports/__fakes__/FakeAgentSessionRunner.js';
import type { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';

import { sessionEvent } from '../_helpers/session-events.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const ACTIVITY = 'solution_architect';
const WORKTREE = '/data/rogo/repos/repo-x/worktrees/cr-cr-1';
// The CR's recorded branch — on the row, and on every ticket that names it.
const BRANCH = 'feature/cr-7-demo';
// A configured agent (the seeded Null agent has model:null) so resolveAgentConfig
// has a model + authMode to read.
const SDK_AGENT_ID = '00000000-0000-4000-8000-0000000000aa';

function seedTicket(harness: TestHarness): InteractiveTicketRow {
  const now = new Date('2026-06-22T00:00:00.000Z');

  // A repository-scoped assignment → a configured agent. Most-specific wins
  // over the seeded global Null assignment, so the orchestrator reads a real
  // model + authMode.
  harness.store.agents.set(SDK_AGENT_ID, {
    id: SDK_AGENT_ID,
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
  harness.store.activityAgents.set('aa-sdk', {
    id: 'aa-sdk',
    activityType: ACTIVITY,
    agentId: SDK_AGENT_ID,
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

  // The CR the ticket belongs to, with its branch recorded: the fake worktree
  // at `WORKTREE` is on that branch, the way a real one would be.
  harness.store.changeRequests.set('cr-1', {
    id: 'cr-1',
    title: 'demo',
    crNumber: 7,
    slug: 'demo',
    featureBranchName: BRANCH,
  } as never);

  const ticket: InteractiveTicketRow = {
    id: 'ticket-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: ACTIVITY,
    activityRecordId: 'record-1',
    kind: 'auto_session',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: 7,
    crSlug: 'demo',
    repositoryId: TEST_IDS.repositoryId,
    worktreePath: WORKTREE,
    branch: BRANCH,
    promptSeed: 'You are the solution architect.\n\n---\n\nDesign the thing.',
    priorComments: [],
    stepKey: 'step-1/cycle-1',
    assigneeUserId: null,
    correlationId: 'corr-1',
    createdAt: now,
    resolvedAt: null,
    resolvedByUserId: null,
  };
  harness.store.interactiveTickets.set(ticket.id, ticket);
  installTicketWaitFixture(harness.store, ticket);
  return ticket;
}

// Git-derived done-ness: a structured step delivers its accepted submit
// payload as result.json, so a submit() needs the draft the session would
// have mirrored onto the record (`submitted`).
function seedDraft(harness: TestHarness): void {
  const now = new Date('2026-06-22T00:00:00.000Z');
  harness.store.activityRecords.set('record-1', {
    id: 'record-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: ACTIVITY,
    agentId: null,
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: { submitted: nullDesignPayload('minimal', ['R1', 'R2']) },
    errorMessage: null,
    correlationId: 'corr-1',
    deliveredSha: null,
    startedAt: now,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  });
}

// The merge gate as production wires it: the catalog row names `cr_review@1`,
// the CR exists (the reconciler's finalize needs its title), and the record
// carries no submitted draft — so the scribe falls through to the contract's
// one-click payload, exactly as the resolve button does.
function seedMergeGate(harness: TestHarness): void {
  const now = new Date('2026-06-22T00:00:00.000Z');
  const activity = harness.store.activities.get('cr_reviewer');
  if (activity) activity.structuredContract = 'cr_review@1';
  harness.store.changeRequests.set('cr-1', {
    id: 'cr-1',
    title: 'Merge gate',
    crNumber: 7,
    slug: 'demo',
    featureBranchName: BRANCH,
  } as never);
  harness.store.activityRecords.set('record-1', {
    id: 'record-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'cr_reviewer',
    agentId: null,
    status: 'waiting',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: 'corr-1',
    deliveredSha: null,
    startedAt: now,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  });
}

// Clone the seeded ticket under a new id so the concurrency-cap tests can open
// more than one session at once (same activity → same resolved agent config).
function seedExtraTicket(harness: TestHarness, id: string): void {
  const base = harness.store.interactiveTickets.get('ticket-1');
  if (!base) throw new Error('seedTicket must run before seedExtraTicket');
  harness.store.interactiveTickets.set(id, { ...base, id });
}

describe('AgentSessionService — orchestrator (Phase 2)', () => {
  let harness: TestHarness;
  let runner: FakeAgentSessionRunner;
  let service: AgentSessionService;
  // The host's rows: where a session's resume anchor and last result are kept.
  let anchors: InMemoryHostedSessionStore;

  beforeEach(() => {
    harness = buildTestApp();
    installProjectedInputUpdates(harness.store);
    runner = new FakeAgentSessionRunner();
    registerAgentSessionRunner(runner);
    anchors = new InMemoryHostedSessionStore();
    service = new AgentSessionService(
      getLogger(),
      10,
      0,
      createInteractiveHost(),
      new HostedSessions(getLogger(), 10, 0, anchors),
    );
  });
  afterEach(() => {
    resetAllPorts();
    resetAgentSessionRunner();
  });

  it('startForTicket opens a session with params derived from the ticket + agent config', async () => {
    seedTicket(harness);
    runner.setScript([sessionEvent.started('sdk-1')]);

    const sessionId = await service.startForTicket('ticket-1');

    expect(sessionId).toBe('fake_ias_1');
    expect(service.hasSession('ticket-1')).toBe(true);
    expect(runner.opened).toHaveLength(1);
    const params = runner.opened[0];
    expect(params?.cwd).toBe(WORKTREE);
    expect(params?.initialPrompt).toContain('Design the thing.');
    expect(params?.model).toBe('claude-sonnet-5');
    expect(params?.authMode).toBe('subscription');
    // 'default' so each tool execution drives a permission_request to the human.
    expect(params?.permissionMode).toBe('default');
    expect(params?.correlationId).toBe('corr-1');
    // `sessions.maxTurns`' default: the agent row carries no cap (agent-run-caps-as-settings 2.4, 3.2).
    expect(params?.maxTurns).toBe(1000);
  });

  it('caps the session at sessions.maxTurns set for the ticket’s repository', async () => {
    seedTicket(harness);
    const at = { level: 'repository', id: TEST_IDS.repositoryId } as const;
    await harness.settings.override(SESSION_MAX_TURNS, 13, at);
    runner.setScript([sessionEvent.started('sdk-1')]);
    await service.startForTicket('ticket-1');
    expect(runner.opened[0]?.maxTurns).toBe(13);
  });

  it('caps a dsh session at sessions.maxToolCalls, in tool calls', async () => {
    seedTicket(harness);
    const agent = harness.store.agents.get(SDK_AGENT_ID);
    if (agent === undefined) throw new Error('no agent');
    harness.store.agents.set(SDK_AGENT_ID, {
      ...agent,
      harness: 'dsh',
      model: 'qwen3-coder',
      family: 'qwen',
      authMode: 'none',
    });
    const at = { level: 'repository', id: TEST_IDS.repositoryId } as const;
    await harness.settings.override(SESSION_MAX_TURNS, 13, at);
    await harness.settings.override(SESSION_MAX_TOOL_CALLS, 29, at);
    runner.setScript([sessionEvent.started('sdk-1')]);
    await service.startForTicket('ticket-1');
    expect(runner.opened[0]?.maxTurns).toBe(29);
  });

  it('records what actually ran onto the ticket activity record (Phase 6)', async () => {
    seedTicket(harness);
    const now = new Date('2026-06-22T00:00:00.000Z');
    harness.store.activityRecords.set('record-1', {
      id: 'record-1',
      changeRequestId: 'cr-1',
      phaseId: null,
      activityType: ACTIVITY,
      agentId: null,
      status: 'waiting',
      attemptNumber: 1,
      maxAttempts: 3,
      // A stale resolution from record creation — session start must
      // overwrite it with what the FRESH resolve actually picked (SDK_AGENT_ID
      // via the repository-scoped assignment, not this).
      inputData: {
        execution: {
          agentId: 'stale-agent',
          mode: null,
          harness: 'none',
          model: null,
          effort: null,
        },
      },
      outputData: null,
      errorMessage: null,
      correlationId: 'corr-1',
      deliveredSha: null,
      startedAt: now,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    runner.setScript([sessionEvent.started('sdk-1')]);

    await service.startForTicket('ticket-1');

    expect(harness.store.activityRecords.get('record-1')?.inputData).toEqual({
      execution: {
        agentId: SDK_AGENT_ID,
        mode: 'auto_session',
        harness: 'claude_code',
        model: 'claude-sonnet-5',
        effort: null,
        // subscription-fallback D9: the lineage that ran, and the main link.
        family: 'anthropic',
        link: 0,
      },
    });
  });

  it('frees a slot on teardown so a new session can open after the cap', async () => {
    const capped = new AgentSessionService(getLogger(), 1, 0, createInteractiveHost());
    seedTicket(harness);
    seedExtraTicket(harness, 'ticket-2');
    runner.setScript([sessionEvent.started('sdk-1')]);

    await capped.startForTicket('ticket-1');
    await expect(capped.startForTicket('ticket-2')).rejects.toBeInstanceOf(SessionCapReachedError);

    // cancel() tears the first session down → frees the one slot.
    await capped.cancel('ticket-1');
    await expect(capped.startForTicket('ticket-2')).resolves.toBeDefined();
    expect(capped.hasSession('ticket-2')).toBe(true);
  });

  it('rejects a non-pending / non-interactive ticket', async () => {
    const ticket = seedTicket(harness);
    ticket.status = 'resolved';
    await expect(service.startForTicket('ticket-1')).rejects.toThrow(/not a pending session/);
  });

  // harness-session-modes D3 — a `user_session` is the developer's own editor
  // on their own credential. Hosting one here would run the step twice; the
  // refusal names the editor path instead of surfacing "no authMode".
  it('refuses to host a user-session ticket, naming the editor path', async () => {
    const ticket = seedTicket(harness);
    ticket.kind = 'user_session';
    await expect(service.startForTicket('ticket-1')).rejects.toThrow(/own editor/);
    expect(service.hasSession('ticket-1')).toBe(false);
  });

  it('drives the session: sendMessage, answerPermission allow + deny', async () => {
    seedTicket(harness);
    runner.setScript([
      sessionEvent.started('sdk-1'),
      sessionEvent.permissionRequested('tool-allow', 'Edit'),
      sessionEvent.permissionRequested('tool-deny', 'Bash'),
    ]);
    await service.startForTicket('ticket-1');

    // Drain enough events so the fake registers the two outstanding permission
    // prompts before we answer them.
    const seen: string[] = [];
    const iterator = service.events('ticket-1')[Symbol.asyncIterator]();
    for (let i = 0; i < 4; i += 1) {
      const next = await iterator.next();
      if (next.done) break;
      seen.push(next.value.kind);
    }
    expect(seen).toContain('permission.requested');

    await service.sendMessage('ticket-1', 'use TypeScript please');
    await service.answerPermission('ticket-1', 'tool-allow', 'allow');
    await service.answerPermission('ticket-1', 'tool-deny', 'deny', 'too risky');
    await service.interrupt('ticket-1');

    const session = runner.lastSession;
    expect(session?.sentUserMessages).toEqual(['use TypeScript please']);
    expect(session?.permissionAnswers).toEqual([
      { toolUseId: 'tool-allow', decision: 'allow' },
      { toolUseId: 'tool-deny', decision: 'deny', message: 'too risky' },
    ]);
    expect(session?.interruptCount).toBe(1);
  });

  it('submit resolves the ticket AND signals submitHumanVerdict, then closes + unregisters', async () => {
    seedTicket(harness);
    seedDraft(harness);
    runner.setScript([sessionEvent.started('sdk-1')]);
    await service.startForTicket('ticket-1');

    await service.submit('ticket-1', {
      outcome: 'completed',
      comments: 'shipped it',
      resolvedByUserId: 'user-9',
    });

    // The ticket was resolved through the existing path (read-model/audit).
    const ticket = harness.store.interactiveTickets.get('ticket-1');
    expect(ticket?.status).toBe('resolved');
    expect(ticket?.outcome).toBe('completed');
    // Store-derived done-ness: a structured step's record is its delivered
    // payload; a side note on the submit is not part of the deliverable.
    expect(ticket?.comments).toBeNull();
    // Who resolved it: the submitter the session passed on, not a commit author.
    expect(ticket?.resolvedByUserId).toBe('user-9');
    // Delivered into Rogo's store under the ticket's attempt, never committed
    // (_plans/cr-lands-as-one-commit.md 1.1).
    const delivered = await getProducedDocumentRepository().byRecord('cr-1', 'record-1');
    expect(delivered.map((document) => document.path)).toEqual([
      expect.stringMatching(/\/result\.json$/u),
    ]);
    expect(
      [...harness.store.worktreesByPath.values()].flatMap((worktree) => worktree.commits),
    ).toEqual([]);

    // The verdict reached the workflow via the SAME signal the resolve route
    // sends — the parked interpreter would resume on this.
    const signals = projectedInputsOf(harness.store, 'verdict');
    expect(signals).toHaveLength(1);
    expect(signals[0]?.workflowId).toBe('cr-cr-1');
    expect(signals[0]?.args[0]).toMatchObject({
      activityType: ACTIVITY,
      outcome: 'completed',
    });

    // Session closed + unregistered.
    expect(runner.lastSession?.closed).toBe(true);
    expect(service.hasSession('ticket-1')).toBe(false);
  });

  it.each([
    false,
    true,
    'unavailable',
  ])('hosted completion retains its accepted report and routes one compact recovery handoff (recovered=%s)', async (mode) => {
    const recovered = mode === true;
    seedTicket(harness);
    seedDraft(harness);
    const record = harness.store.activityRecords.get('record-1');
    if (record === undefined) throw new Error('fixture record missing');
    record.inputData = {
      activityType: ACTIVITY,
      stepKey: 'step-1/cycle-1',
      upstream: [],
      completionGeneration: 0,
      completionPolicy: DOCUMENT_COMPLETION,
    };
    const payload = nullDesignPayload('minimal', ['R1', 'R2']);
    const architect = harness.store.activities.get('solution_architect');
    if (architect) {
      architect.structuredContract = 'solution_design@1';
      architect.contextRequirements = [
        { kind: 'prior_output', activity_type: 'design_triage' },
      ] as never;
    }
    harness.store.activityRecords.set('triage-for-completion', {
      ...record,
      id: 'triage-for-completion',
      activityType: 'design_triage',
      status: 'success',
      inputData: null,
      outputData: { depth: 'minimal', payload: { mustCover: [], requiredAnalyses: [], risks: [] } },
    });
    const owned = completionHandoffFor('record-1', payload);
    if (recovered)
      record.outputData = {
        shape: 'structured',
        contractId: 'solution_design@1',
        payload,
        completion: { assessments: [owned.assessment], handoff: owned },
      };
    const base = getStructuredContract('solution_design@1');
    const originalChecks = base.ioCompletionChecks;
    const restoreChecks = () => {
      if (originalChecks === undefined) delete base.ioCompletionChecks;
      else base.ioCompletionChecks = originalChecks;
    };
    base.ioCompletionChecks = [
      {
        id: 'fixture.recovery',
        check: async (_ctx, workspace) => {
          await workspace.verification(1000);
          if (recovered) return null;
          return { checkId: 'fixture.recovery', message: 'Environment recovery', handoff: owned };
        },
      },
    ];
    let commands = 0;
    if (mode !== 'unavailable')
      registerCompletionWorkspaceFactory(
        new FakeCompletionWorkspaceFactory(() => ({
          verification: () => {
            commands++;
            return Promise.resolve({ packageManager: 'pnpm', checks: [] });
          },
        })),
      );
    runner.setScript([sessionEvent.started('sdk-1')]);
    try {
      await service.startForTicket('ticket-1');
      await service.submit('ticket-1', { outcome: 'completed', resolvedByUserId: 'user-9' });
      expect(commands).toBe(mode === 'unavailable' ? 0 : 1);
      expect(harness.store.activityRecords.get('record-1')?.status).toBe(
        recovered ? 'success' : 'blocked',
      );
      const saved = readDelivery(harness.store.activityRecords.get('record-1')?.outputData);
      expect(saved.payload).toEqual(payload);
      if (mode === 'unavailable')
        expect(saved.completion?.handoff?.assessment.unresolved[0]?.evidence?.state).toBe(
          'unavailable',
        );
      else expect(saved.completion?.handoff).toEqual(recovered ? undefined : owned);
      const delivery = await getCrControlInputs().findBySource('cr-1', {
        kind: 'ticket',
        id: 'ticket-1',
      });
      if (recovered) expect(saved.completion?.assessments).toContainEqual(owned.assessment);
      if (recovered) expect(delivery?.data).not.toHaveProperty('routing.completionPark');
      else
        expect(delivery?.data).toMatchObject({
          routing: {
            completionPark: {
              parkOutcome: {
                kind: 'failure',
                reason: 'environment',
              },
              assessmentDigest: expect.any(String),
            },
          },
        });
      expect(delivery?.data).not.toHaveProperty('routing.completion');
      expect(service.hasSession('ticket-1')).toBe(false);
    } finally {
      restoreChecks();
    }
  });

  // obligation-list-review-and-scoped-revision 3.5 — a worktree-writing step hosted in a session
  // delivers through the scribe and the reconciler's finalize, not the headless executor, and its
  // record still carries the tree it delivered: the base a revise of it is diffed against. The
  // merge gate stands in for the doer (its contract finalizes from a one-click payload, as below),
  // given the one capability the stamp keys on.
  async function submitMergeGate(writesWorktree: boolean): Promise<FakeGitService> {
    if (writesWorktree) {
      const contracts = listStructuredContracts();
      resetStructuredContracts();
      for (const contract of contracts) {
        registerStructuredContract(
          contract.id === CR_REVIEW_CONTRACT_ID ? { ...contract, writesWorktree: true } : contract,
        );
      }
    }
    expect(getStructuredContract(CR_REVIEW_CONTRACT_ID).writesWorktree === true).toBe(
      writesWorktree,
    );
    const seeded = seedTicket(harness);
    const git = getGitService() as FakeGitService;
    await git.writeFile(WORKTREE, 'src/feature.ts', 'export const feature = true;\n');
    runner.setScript([sessionEvent.started('sdk-1')]);
    await service.startForTicket('ticket-1');
    seeded.activityType = 'cr_reviewer';
    seedMergeGate(harness);

    await service.submit('ticket-1', {
      outcome: 'rejected',
      comments: 'needs a different approach',
      resolvedByUserId: 'user-9',
    });
    expect(harness.store.interactiveTickets.get('ticket-1')?.status).toBe('resolved');
    return git;
  }

  function recordOutput(): Record<string, unknown> | undefined {
    return harness.store.activityRecords.get('record-1')?.outputData ?? undefined;
  }

  it('submit stamps a worktree-writing step’s record with the tree it delivered', async () => {
    const git = await submitMergeGate(true);

    const tree = git.deliveredTreeRefs.get('refs/rogo/delivered/cr-1/record-1');
    expect(tree).toBeDefined();
    expect(flatLegacyView(recordOutput() ?? {})).toHaveProperty(DELIVERED_TREE_KEY, tree);
    expect(recordOutput()?.['shape']).toBe('structured');
    // The stamp is the record's, never the routing the workflow is signalled with.
    const signal = projectedInputsOf(harness.store, 'verdict')[0];
    expect(signal).toBeDefined();
    expect(JSON.stringify(signal?.args[0])).not.toContain(DELIVERED_TREE_KEY);
  });

  it('submit stamps no tree for a step that does not write the worktree', async () => {
    const git = await submitMergeGate(false);

    expect(git.deliveredTreeRefs.size).toBe(0);
    expect(recordOutput()?.['shape']).toBe('structured');
    expect(recordOutput()).not.toHaveProperty(DELIVERED_TREE_KEY);
  });

  it('submit with outcome rejected forwards comments in the signal payload', async () => {
    const seeded = seedTicket(harness);
    runner.setScript([sessionEvent.started('sdk-1')]);
    await service.startForTicket('ticket-1');
    // Only a REVIEW can be "rejected", and every review is a structured
    // contract now — the merge gate included (claude-5-prompt-alignment
    // Phase 4.2). So this is the production wiring: the catalog row names the
    // contract, the record carries no draft (nobody submitted through the
    // session), and `cr_review@1`'s one-click payload is what gets delivered.
    // The comments then reach the workflow through the contract's own hoisted
    // summary rather than through a `result.md` verdict line.
    seeded.activityType = 'cr_reviewer';
    seedMergeGate(harness);

    await service.submit('ticket-1', {
      outcome: 'rejected',
      comments: 'needs a different approach',
      resolvedByUserId: 'user-9',
    });

    const ticket = harness.store.interactiveTickets.get('ticket-1');
    expect(ticket?.status).toBe('resolved');
    expect(ticket?.outcome).toBe('rejected');

    const signals = projectedInputsOf(harness.store, 'verdict');
    expect(signals).toHaveLength(1);
    expect(signals[0]?.args[0]).toMatchObject({
      activityType: 'cr_reviewer',
      outcome: 'rejected',
    });
    const inputId = (signals[0]?.args[0] as { id: string }).id;
    const delivered = await getCrControlInputs().read('cr-1', inputId);
    expect(delivered?.data).toMatchObject({
      // What the person said, rendered by the contract with its issue list —
      // the same one string channel the gate, the event log and the review
      // card all read.
      comments: expect.stringContaining('needs a different approach'),
      routing: {
        // `inferVerdict` reads exactly this, past the Temporal payload
        // boundary, and nothing else decides whether the CR merges.
        decision: 'rejected',
        structuredVerdict: {
          decision: 'rejected',
          comments: ['needs a different approach'],
          issues: [{ severity: 'blocker', description: ['needs a different approach'] }],
        },
      },
    });
  });

  it('submit with outcome rejected and no comments throws and does NOT resolve or signal', async () => {
    seedTicket(harness);
    runner.setScript([sessionEvent.started('sdk-1')]);
    await service.startForTicket('ticket-1');

    await expect(
      service.submit('ticket-1', { outcome: 'rejected', resolvedByUserId: 'user-9' }),
    ).rejects.toBeInstanceOf(RejectedRequiresCommentsError);
    await expect(
      service.submit('ticket-1', { outcome: 'rejected', comments: '   ', resolvedByUserId: null }),
    ).rejects.toBeInstanceOf(RejectedRequiresCommentsError);

    // Guard fires before Beat 1 — ticket stays pending, no signal, session live.
    expect(harness.store.interactiveTickets.get('ticket-1')?.status).toBe('pending');
    expect(harness.store.sentSignals).toHaveLength(0);
    expect(service.hasSession('ticket-1')).toBe(true);
  });

  it('a second submit() throws (double-submit guard) and emits exactly one signal', async () => {
    seedTicket(harness);
    seedDraft(harness);
    runner.setScript([sessionEvent.started('sdk-1')]);
    await service.startForTicket('ticket-1');

    await service.submit('ticket-1', { outcome: 'completed', resolvedByUserId: 'user-9' });

    // The ticket is now resolved + the session is gone, so a re-submit hits the
    // non-pending guard — exactly-once verdict delivery.
    await expect(
      service.submit('ticket-1', { outcome: 'completed', resolvedByUserId: 'user-9' }),
    ).rejects.toThrow(/not a pending session/);
    expect(projectedInputsOf(harness.store, 'verdict')).toHaveLength(1);
  });

  it('submit() on an already-resolved ticket (never started) throws', async () => {
    const ticket = seedTicket(harness);
    ticket.status = 'resolved';
    await expect(
      service.submit('ticket-1', { outcome: 'completed', resolvedByUserId: null }),
    ).rejects.toThrow(/not a pending session/);
  });

  it('submit() with a failing workflow signal: ticket stays pending, session torn down, typed throw', async () => {
    seedTicket(harness);
    seedDraft(harness);
    runner.setScript([sessionEvent.started('sdk-1')]);
    await service.startForTicket('ticket-1');
    harness.store.updateShouldFail = new Error('temporal unreachable');

    await expect(
      service.submit('ticket-1', { outcome: 'completed', resolvedByUserId: 'user-9' }),
    ).rejects.toBeInstanceOf(WorkflowSignalFailedError);

    // Mirror the route's 502 contract: the verdict is in Rogo's store but
    // the signal did not land, so the ticket stays PENDING for the next
    // reconcile sweep to retry...
    const ticket = harness.store.interactiveTickets.get('ticket-1');
    expect(ticket?.status).toBe('pending');
    expect(projectedInputsOf(harness.store, 'verdict')).toHaveLength(0);
    // ...and the dead session is NOT leaked — teardown ran in finally.
    expect(runner.lastSession?.closed).toBe(true);
    expect(service.hasSession('ticket-1')).toBe(false);
  });

  it('cancel closes + unregisters WITHOUT resolving the ticket or signalling', async () => {
    seedTicket(harness);
    runner.setScript([sessionEvent.started('sdk-1')]);
    await service.startForTicket('ticket-1');

    await service.cancel('ticket-1');

    expect(harness.store.interactiveTickets.get('ticket-1')?.status).toBe('pending');
    expect(projectedInputsOf(harness.store, 'verdict')).toHaveLength(0);
    expect(runner.lastSession?.closed).toBe(true);
    expect(service.hasSession('ticket-1')).toBe(false);
  });

  it('after cancel the ticket is still usable: a fresh startForTicket succeeds', async () => {
    seedTicket(harness);
    runner.setScript([sessionEvent.started('sdk-1')]);
    await service.startForTicket('ticket-1');
    await service.cancel('ticket-1');

    // The registry slot was freed and the ticket is still pending — the whole
    // point of cancel-not-resolve is that the operator can re-open it.
    await expect(service.startForTicket('ticket-1')).resolves.toBeDefined();
    expect(service.hasSession('ticket-1')).toBe(true);
  });

  // 03 3.1, `cr_step`: cancel parks the conversation — the ticket stays pending, the resume anchor
  // is gone — so the next message (the base's re-open, `firstMessage`) opens a FRESH session: no
  // resume, the seed and then the message, never the transcript that was cancelled.
  it('after cancel, a message opens a fresh session: no resume, the seed then the message', async () => {
    seedTicket(harness);
    runner.setScript([sessionEvent.started('sdk-1')]);
    await service.startForTicket('ticket-1');
    const iterator = service.events('ticket-1')[Symbol.asyncIterator]();
    await iterator.next(); // status:running
    await iterator.next(); // init
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    expect(anchors.rows.get('ticket-1')?.providerSessionId).toBe('sdk-1');

    await service.cancel('ticket-1');
    expect(harness.store.interactiveTickets.get('ticket-1')?.status).toBe('pending');

    runner.setScript([sessionEvent.started('sdk-2')]);
    await service.startForTicket('ticket-1', { firstMessage: 'Start over from the brief.' });
    const params = runner.opened[1];
    expect(params?.resume).toBeUndefined();
    expect(params?.initialPrompt).toContain('Design the thing.');
    expect(params?.initialPrompt).toContain('Start over from the brief.');
    expect(params?.initialPrompt.indexOf('Design the thing.')).toBeLessThan(
      params?.initialPrompt.indexOf('Start over from the brief.') ?? -1,
    );
  });

  it('cancel() on a never-started ticket is a silent no-op', async () => {
    seedTicket(harness);
    await expect(service.cancel('ticket-1')).resolves.toBeUndefined();
    expect(harness.store.interactiveTickets.get('ticket-1')?.status).toBe('pending');
  });

  it('drops the session from the registry on a terminal error event', async () => {
    seedTicket(harness);
    runner.setScript([sessionEvent.started('sdk-1'), sessionEvent.errored('sdk crashed')]);
    await service.startForTicket('ticket-1');

    const iterator = service.events('ticket-1')[Symbol.asyncIterator]();
    for (let i = 0; i < 5; i += 1) {
      const next = await iterator.next();
      if (next.done) break;
    }
    await runner.lastSession?.onClosed();
    await Promise.resolve();

    expect(service.hasSession('ticket-1')).toBe(false);
  });

  it('persists the terminal session result onto the ticket ActivityRecord (one save path)', async () => {
    const ticket = seedTicket(harness);
    // The record the ticket points at — the interactive activity's row.
    const now = new Date('2026-06-22T00:00:00.000Z');
    harness.store.activityRecords.set(ticket.activityRecordId, {
      id: ticket.activityRecordId,
      changeRequestId: ticket.changeRequestId,
      phaseId: null,
      activityType: ACTIVITY,
      agentId: SDK_AGENT_ID,
      status: 'success',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: null,
      outputData: { shape: 'notified' },
      errorMessage: null,
      correlationId: 'corr-1',
      startedAt: now,
      completedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    runner.setScript([sessionEvent.started('sdk-1'), sessionEvent.ended()]);
    runner.setTerminalResult({
      finalText: 'Assessment complete.',
      sessionId: 'sdk-1',
      usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
      totalCostUsd: 0.12,
      resultSubtype: 'success',
    });
    await service.startForTicket('ticket-1');

    const iterator = service.events('ticket-1')[Symbol.asyncIterator]();
    for (let i = 0; i < 5; i += 1) {
      const next = await iterator.next();
      if (next.done) break;
    }
    await runner.lastSession?.onClosed();
    // The persist path awaits ticket lookup + the persister before dropping the
    // registry entry — flush those microtasks.
    for (let i = 0; i < 10; i += 1) await Promise.resolve();

    // The result is durable on the record, merged beside the existing output.
    const record = harness.store.activityRecords.get(ticket.activityRecordId);
    expect(record?.outputData).toEqual({
      shape: 'notified',
      sessionResult: {
        finalText: 'Assessment complete.',
        sessionId: 'sdk-1',
        usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
        totalCostUsd: 0.12,
        resultSubtype: 'success',
      },
    });
    expect(service.hasSession('ticket-1')).toBe(false);
  });

  it('a cancelled close (cancel / idle reclaim) persists nothing — the session is resumable', async () => {
    seedTicket(harness);
    runner.setScript([sessionEvent.started('sdk-1')]);
    await service.startForTicket('ticket-1');

    await service.cancel('ticket-1');
    for (let i = 0; i < 10; i += 1) await Promise.resolve();

    // No record write happened: nothing terminal was produced.
    expect(harness.store.activityRecords.get('record-1')?.outputData).toBeUndefined();
    expect(service.hasSession('ticket-1')).toBe(false);
  });

  it('answerPermission is a no-op for an unknown toolUseId, and records a given id only once', async () => {
    seedTicket(harness);
    runner.setScript([
      sessionEvent.started('sdk-1'),
      sessionEvent.permissionRequested('tool-1', 'Edit'),
    ]);
    await service.startForTicket('ticket-1');

    const iterator = service.events('ticket-1')[Symbol.asyncIterator]();
    for (let i = 0; i < 3; i += 1) {
      const next = await iterator.next();
      if (next.done) break;
    }

    // Unknown id: no-op (the correlation contract consumers depend on).
    await service.answerPermission('ticket-1', 'unknown-id', 'allow');
    expect(runner.lastSession?.permissionAnswers).toEqual([]);

    // Known id once, then again: the second answer is a no-op.
    await service.answerPermission('ticket-1', 'tool-1', 'allow');
    await service.answerPermission('ticket-1', 'tool-1', 'deny', 'changed my mind');
    expect(runner.lastSession?.permissionAnswers).toEqual([
      { toolUseId: 'tool-1', decision: 'allow' },
    ]);
  });

  it('accessors throw for an unknown ticket', async () => {
    seedTicket(harness);
    expect(() => service.sessionFor('nope')).toThrow(/no interactive session/);
    await expect(service.sendMessage('nope', 'hi')).rejects.toThrow(/no interactive session/);
  });

  // ── Resume and cap plumbing (design §9/§10) ──

  // execution-profiles Phase 3 — effort has to reach the interactive port too,
  // or a profile that raises it only means something for headless runs.
  describe('effort', () => {
    it("sends none when the agent's profile names none", async () => {
      seedTicket(harness);
      await service.startForTicket('ticket-1');
      // The seeded agent names no effort.
      expect(runner.opened[0]?.effort).toBeUndefined();
    });

    it("sends the profile's effort when it names one", async () => {
      seedTicket(harness);
      const agent = harness.store.agents.get(SDK_AGENT_ID);
      if (!agent) throw new Error('agent missing');
      // The agent IS its own profile now (admin-ui-execution-and-defaults
      // Phase 10) — swapping "which profile it runs" means changing its own
      // fields directly, not a `configuration.profile` lookup.
      agent.model = 'claude-opus-5';
      agent.effort = 'xhigh';
      await service.startForTicket('ticket-1');
      expect(runner.opened[0]?.effort).toBe('xhigh');
      expect(runner.opened[0]?.model).toBe('claude-opus-5');
    });
  });

  it("resumes from the host's row and raises a spent budget cap (§9/§10)", async () => {
    seedTicket(harness);
    // The cap comes from the agent's execution profile ($10 on the seeded
    // agent). The previous session died on the budget cap, and the host kept
    // its anchor and its cumulative spend on the ticket's row.
    await anchors.markLive('ticket-1', { owner: null, maxBudgetUsd: 10 });
    await anchors.setProviderSessionId('ticket-1', 'sdk-prev');
    await anchors.recordResult('ticket-1', {
      costUsd: 0.5,
      resultSubtype: 'error_max_budget_usd',
    });
    await anchors.setStatus('ticket-1', 'ended');

    await service.startForTicket('ticket-1');
    const params = runner.opened[0];
    expect(params?.resume).toBe('sdk-prev');
    // cap = the profile's budget + cumulative spend (the counter is cumulative
    // across the resumed transcript — spike-verified).
    expect(params?.maxBudgetUsd).toBe(10.5);
  });

  it.each([
    ['error_max_budget_usd', 'budget'],
    ['error_max_turns', 'max_turns'],
    ['error_gate_defect', 'gate_defect'],
  ] as const)('signals the typed session stop for %s', async (resultSubtype, reason) => {
    seedTicket(harness);
    seedDraft(harness);
    runner.setScript([sessionEvent.started('sdk-1'), sessionEvent.ended()]);
    runner.setTerminalResult({
      finalText: '',
      sessionId: 'sdk-1',
      totalCostUsd: 1.2,
      resultSubtype,
    });
    await service.startForTicket('ticket-1');

    const iterator = service.events('ticket-1')[Symbol.asyncIterator]();
    for (let i = 0; i < 5; i += 1) {
      const next = await iterator.next();
      if (next.done) break;
    }
    await runner.lastSession?.onClosed();
    for (let i = 0; i < 10; i += 1) await Promise.resolve();

    await vi.waitFor(() => {
      expect(projectedInputsOf(harness.store, 'session_cap')).toHaveLength(1);
    });
    expect(projectedInputsOf(harness.store, 'session_cap')[0]?.args[0]).toMatchObject({
      kind: 'session_cap',
      reason,
      activityType: ACTIVITY,
      sessionId: 'ticket-1',
    });

    // The cumulative spend is durable on the record, where the page reads it.
    const record = harness.store.activityRecords.get('record-1');
    expect(record?.outputData?.['sessionResult']).toMatchObject({
      resultSubtype,
      totalCostUsd: 1.2,
    });
  });
});

// Phase 11 — the service is the one owner of a session's idle/parked state:
// it arms the idle clock, the bridge touches it, and on expiry the service
// parks (SDK process gone, resume anchor kept) and tells its listeners.
describe('AgentSessionService — park / idle (Phase 11)', () => {
  const IDLE = 900_000;
  let harness: TestHarness;
  let runner: FakeAgentSessionRunner;
  // The host's rows: where the resume anchor is kept.
  let anchors: InMemoryHostedSessionStore;

  beforeEach(() => {
    vi.useFakeTimers();
    harness = buildTestApp();
    installProjectedInputUpdates(harness.store);
    runner = new FakeAgentSessionRunner();
    registerAgentSessionRunner(runner);
    anchors = new InMemoryHostedSessionStore();
    seedTicket(harness);
  });
  afterEach(() => {
    vi.useRealTimers();
    resetAllPorts();
    resetAgentSessionRunner();
  });

  function serviceWith(idleTimeoutMs: number): AgentSessionService {
    return new AgentSessionService(
      getLogger(),
      10,
      idleTimeoutMs,
      createInteractiveHost(),
      new HostedSessions(getLogger(), 10, idleTimeoutMs, anchors),
    );
  }

  // Open a session and drain the stream through the scripted 'started' so the
  // init watcher persists the provider session id — the resume anchor.
  async function openWithAnchor(service: AgentSessionService): Promise<void> {
    runner.setScript([sessionEvent.started('sdk-1')]);
    await service.startForTicket('ticket-1');
    const iterator = service.events('ticket-1')[Symbol.asyncIterator]();
    await iterator.next(); // started
    await iterator.next(); // thinking
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    expect(anchors.rows.get('ticket-1')?.providerSessionId).toBe('sdk-1');
  }

  // The service over a host the spec keeps, for `shutdown()` (the service does not expose it),
  // and the order of what happened: each listener's call and the session's close.
  async function recorded(): Promise<{
    service: AgentSessionService;
    hosted: HostedSessions;
    calls: string[];
  }> {
    const hosted = new HostedSessions(getLogger(), 10, IDLE, anchors);
    const service = new AgentSessionService(getLogger(), 10, IDLE, createInteractiveHost(), hosted);
    const calls: string[] = [];
    service.onParked((key, reason) => {
      calls.push(`first:${key}:${reason}`);
    });
    hosted.onParked((key, reason) => {
      calls.push(`second:${key}:${reason}`);
    });
    await openWithAnchor(service);
    const session = runner.lastSession;
    if (session === undefined) throw new Error('no session opened');
    const close = session.close.bind(session);
    vi.spyOn(session, 'close').mockImplementation(async () => {
      calls.push('session.close');
      await close();
    });
    return { service, hosted, calls };
  }

  it('park(relay_failed) then startForTicket resumes the kept anchor and clears parked', async () => {
    const service = serviceWith(IDLE);
    await openWithAnchor(service);

    await service.park('ticket-1', 'relay_failed');
    expect(service.isParked('ticket-1')).toBe(true);
    expect(service.parkedFor('ticket-1')?.reason).toBe('relay_failed');
    expect(service.hasSession('ticket-1')).toBe(false);
    expect(service.idleTimerActive('ticket-1')).toBe(false);
    expect(runner.lastSession?.closed).toBe(true);
    expect(anchors.rows.get('ticket-1')?.providerSessionId).toBe('sdk-1');

    await service.startForTicket('ticket-1');
    expect(runner.opened).toHaveLength(2);
    expect(runner.opened[1]?.resume).toBe('sdk-1');
    expect(service.isParked('ticket-1')).toBe(false);
    expect(service.hasSession('ticket-1')).toBe(true);
    expect(service.idleTimerActive('ticket-1')).toBe(true);
  });

  it('cancel still clears the anchor — and the parked mark', async () => {
    const service = serviceWith(IDLE);
    await openWithAnchor(service);
    await service.park('ticket-1', 'idle');
    expect(service.isParked('ticket-1')).toBe(true);

    await service.cancel('ticket-1');
    expect(service.isParked('ticket-1')).toBe(false);
    expect(anchors.rows.get('ticket-1')?.providerSessionId).toBeNull();
    expect(harness.store.interactiveTickets.get('ticket-1')?.status).toBe('pending');
  });

  it('submit clears the parked mark', async () => {
    const service = serviceWith(IDLE);
    seedDraft(harness);
    await openWithAnchor(service);
    await service.park('ticket-1', 'idle');

    await service.submit('ticket-1', { outcome: 'completed', resolvedByUserId: 'user-9' });
    expect(service.isParked('ticket-1')).toBe(false);
    expect(harness.store.interactiveTickets.get('ticket-1')?.status).toBe('resolved');
  });

  it('park() on a ticket with no live session is a no-op', async () => {
    const service = serviceWith(IDLE);
    const parks: string[] = [];
    service.onParked((ticketId) => {
      parks.push(ticketId);
    });
    await expect(service.park('ticket-1', 'idle')).resolves.toBeUndefined();
    expect(service.isParked('ticket-1')).toBe(false);
    expect(parks).toEqual([]);
  });

  it('a throwing park listener is logged and the park still completes', async () => {
    const service = serviceWith(IDLE);
    service.onParked(() => {
      throw new Error('listener exploded');
    });
    await openWithAnchor(service);
    await expect(service.park('ticket-1', 'idle')).resolves.toBeUndefined();
    expect(service.isParked('ticket-1')).toBe(true);
    expect(runner.lastSession?.closed).toBe(true);
  });

  // Baseline (_plans/chats-read-code.md, 0.3): every global park listener is called once, with
  // the key and the reason, before the teardown closes the session; a `shutdown()` passes
  // `'shutdown'`. 1.6 releases a workspace from such a listener, so both are pinned first.
  describe('baseline: the global park listeners', () => {
    it('a park calls each listener once with its key and reason, before the teardown', async () => {
      const { service, calls } = await recorded();
      await service.park('ticket-1', 'idle');
      expect(calls).toEqual(['first:ticket-1:idle', 'second:ticket-1:idle', 'session.close']);
      expect(runner.lastSession?.closed).toBe(true);
    });

    it("shutdown() parks every session it holds with the reason 'shutdown'", async () => {
      const { service, hosted, calls } = await recorded();
      await hosted.shutdown();
      expect(calls).toEqual([
        'first:ticket-1:shutdown',
        'second:ticket-1:shutdown',
        'session.close',
      ]);
      expect(service.parkedFor('ticket-1')?.reason).toBe('shutdown');
    });
  });

  it('onParked returns an unsubscribe handle', async () => {
    const service = serviceWith(IDLE);
    const parks: string[] = [];
    const off = service.onParked((ticketId) => {
      parks.push(ticketId);
    });
    off();
    await openWithAnchor(service);
    await service.park('ticket-1', 'idle');
    expect(parks).toEqual([]);
  });
});
