import { installProjectedInputUpdates, projectedInputsOf } from '../_helpers/cr-state-controls.js';
import { installTicketWaitFixture } from '../_helpers/ticket-wait-fixture.js';
// Every developer host owes the final statuses in its actual plan phase.
// P7 is deliberately row number 1: ids can be non-contiguous after a deviation.

import type { PlanFile } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CATALOG_AGENT_IDS } from '../../src/agent-execution/core/assignments/global-default-policy.js';
import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import {
  registerAgentSessionRunner,
  resetAgentSessionRunner,
} from '../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import { AgentSessionService } from '../../src/agent-execution/infrastructure/agents/sessions/AgentSessionService.js';
import { HostedSessions } from '../../src/agent-execution/infrastructure/agents/sessions/HostedSessions.js';
import { InMemoryHostedSessionStore } from '../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import { createInteractiveHost } from '../../src/agent-execution/infrastructure/agents/sessions/interactive-host.js';
import {
  crDocsDirRel,
  REJECTION_MD,
  RESULT_JSON,
  stepFileRel,
} from '../../src/change-requests/core/deliverables/index.js';
import { getPlanFileStore } from '../../src/change-requests/core/ports/PlanFileStore.port.js';
import { getProducedDocumentRepository } from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import { reconcileTicket } from '../../src/change-requests/core/reconcile/reconcile-ticket.js';
import { getLogger } from '../../src/logger.js';
import { FakeAgentSessionRunner } from '../../src/shared/core/ports/__fakes__/FakeAgentSessionRunner.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { sessionEvent } from '../_helpers/session-events.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const PHASE = 'phase-row-one';
const RECORD = 'developer-record';
const STEP = 'phase-1--default-phase-1--developer/cycle-1';
const DONE = [
  { step: 'S7', status: 'done' },
  { step: 'S8', status: 'done' },
];

function plan(): PlanFile {
  return {
    version: 1,
    cr: 'CR-1',
    summary: 'Two non-contiguous phases',
    status: 'in_progress',
    phases: [
      {
        id: 'P7',
        title: 'The first phase',
        status: 'in_progress',
        satisfies: ['R1'],
        files: ['src/change.ts'],
        beyondCode: [],
        steps: ['S7', 'S8'].map((id) => ({
          id,
          title: id,
          does: [`Do ${id}`],
          files: ['src/change.ts'],
          doneMeans: [`${id} holds`],
          after: [],
          status: 'pending',
        })),
      },
      {
        id: 'P11',
        title: 'A later phase',
        status: 'pending',
        satisfies: ['R2'],
        files: ['src/later.ts'],
        beyondCode: [],
        steps: [
          {
            id: 'S99',
            title: 'Later work',
            does: ['Do the later work'],
            files: ['src/later.ts'],
            doneMeans: ['The later work holds'],
            after: [],
            status: 'pending',
          },
        ],
      },
    ],
  };
}

function payload(steps?: typeof DONE): Record<string, unknown> {
  return {
    summary: ['Implemented both steps.'],
    fileChanges: [
      {
        filePath: 'src/change.ts',
        operation: 'create',
        isTest: false,
        summary: ['Implements the planned behavior.'],
      },
    ],
    ...(steps !== undefined && { steps }),
  };
}

describe('developer final steps across interactive delivery modes', () => {
  let h: TestHarness;
  let ticket: InteractiveTicketRow;
  let service: AgentSessionService | undefined;

  beforeEach(async () => {
    h = buildTestApp();
    installProjectedInputUpdates(h.store);
    const activity = h.store.activities.get('developer');
    if (activity === undefined) throw new Error('no developer activity');
    activity.structuredContract = 'developer@1';
    const cr = await createCrWithBranch({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Final step statuses',
      requirements: '# r',
    });
    if (cr.worktreePath === null || cr.featureBranchName === null) throw new Error('no worktree');
    h.store.changeRequests.set(cr.id, { ...cr, status: 'implementation' });
    h.store.implementationPhases.set(PHASE, {
      id: PHASE,
      changeRequestId: cr.id,
      phaseNumber: 1,
      phaseName: 'P7',
      status: 'in_progress',
      description: null,
      commitSha: null,
    });
    await getPlanFileStore().write(
      cr.worktreePath,
      `${cr.worktreePath}/${crDocsDirRel(cr.crNumber, cr.slug)}`,
      plan(),
      cr.id,
    );
    const at = new Date();
    ticket = {
      id: 'developer-ticket',
      changeRequestId: cr.id,
      phaseId: PHASE,
      activityType: 'developer',
      activityRecordId: RECORD,
      kind: 'human',
      status: 'pending',
      outcome: null,
      comments: null,
      crNumber: cr.crNumber,
      crSlug: cr.slug,
      repositoryId: cr.repositoryId,
      worktreePath: cr.worktreePath,
      branch: cr.featureBranchName,
      stepKey: STEP,
      promptSeed: 'Implement this phase.',
      priorComments: [],
      assigneeUserId: null,
      correlationId: 'corr-final-steps',
      createdAt: at,
      resolvedAt: null,
      resolvedByUserId: null,
    };
    h.store.interactiveTickets.set(ticket.id, ticket);
    h.store.activityRecords.set(RECORD, {
      id: RECORD,
      changeRequestId: cr.id,
      phaseId: PHASE,
      activityType: 'developer',
      agentId: null,
      status: 'waiting',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: { activityType: 'developer', stepKey: STEP },
      outputData: null,
      errorMessage: null,
      correlationId: 'corr-final-steps',
      deliveredSha: null,
      startedAt: at,
      completedAt: null,
      createdAt: at,
      updatedAt: at,
    });
    installTicketWaitFixture(h.store, ticket);
    service = undefined;
  });

  afterEach(async () => {
    if (service?.hasSession(ticket.id)) await service.cancel(ticket.id);
    resetAgentSessionRunner();
    resetAllPorts();
  });

  // The developer's result as a delivery leaves it: a revision of the ticket's attempt in Rogo's
  // store — never a commit (_plans/cr-lands-as-one-commit.md 1.1, D3).
  async function deliver(value: Record<string, unknown>): Promise<void> {
    await getProducedDocumentRepository().save(
      ticket.changeRequestId,
      RECORD,
      stepFileRel(ticket.crNumber, ticket.crSlug, STEP, RESULT_JSON),
      JSON.stringify(value),
    );
  }

  it.each([
    ['missing', undefined, 'S7, S8'],
    ['partial', DONE.slice(0, 1), 'S8'],
  ] as const)('refuses %s final statuses from a delivered result without resolving or signaling', async (_label, steps, missing) => {
    await deliver(payload(steps === undefined ? undefined : [...steps]));
    const result = await reconcileTicket(ticket.id);
    expect(result).toMatchObject({ done: false, state: 'invalid' });
    if (result.done) throw new Error('expected refusal');
    expect(result.reasons?.join('\n')).toContain(`Step(s) ${missing}`);
    expect(h.store.interactiveTickets.get(ticket.id)?.status).toBe('pending');
    expect(projectedInputsOf(h.store, 'verdict')).toEqual([]);
    // The notice is in the store and written into the step folder, never committed.
    const noticePath = stepFileRel(ticket.crNumber, ticket.crSlug, STEP, REJECTION_MD);
    expect(
      (await getProducedDocumentRepository().latest(ticket.changeRequestId, noticePath))?.content,
    ).toContain(`Step(s) ${missing}`);
    const git = getGitService();
    expect(await git.readFile(ticket.repositoryId, ticket.changeRequestId, noticePath)).toContain(
      `Step(s) ${missing}`,
    );
    expect(await git.readCommittedFile(ticket.worktreePath, noticePath)).toBeNull();
  });

  it('accepts every final status in the actual first phase even though its id is P7', async () => {
    await deliver(payload(DONE));
    expect(await reconcileTicket(ticket.id)).toMatchObject({ done: true, outcome: 'completed' });
    expect(h.store.interactiveTickets.get(ticket.id)?.status).toBe('resolved');
    expect(h.store.activityRecords.get(RECORD)?.outputData?.['payload']).toMatchObject({
      steps: DONE,
    });
    expect(projectedInputsOf(h.store, 'verdict')).toHaveLength(1);
  });

  async function hosted() {
    h.store.interactiveTickets.set(ticket.id, { ...ticket, kind: 'auto_session' });
    const at = new Date();
    h.store.agents.set(CATALOG_AGENT_IDS.claudeChain, {
      id: CATALOG_AGENT_IDS.claudeChain,
      name: 'Hosted developer',
      description: null,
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
      createdAt: at,
      updatedAt: at,
    });
    h.store.activityAgents.set('developer-session-assignment', {
      id: 'developer-session-assignment',
      activityType: 'developer',
      agentId: CATALOG_AGENT_IDS.claudeChain,
      scopeLevel: 'repository',
      scopeId: ticket.repositoryId,
      assuranceLevel: null,
      source: 'operator',
      clientId: null,
      customerId: null,
      repositoryId: ticket.repositoryId,
      changeRequestId: null,
      panelMemberIds: [],
      createdAt: at,
      updatedAt: at,
    });
    const runner = new FakeAgentSessionRunner();
    registerAgentSessionRunner(runner);
    runner.setScript([sessionEvent.started('provider-developer')]);
    service = new AgentSessionService(
      getLogger(),
      10,
      0,
      createInteractiveHost(),
      new HostedSessions(getLogger(), 10, 0, new InMemoryHostedSessionStore()),
    );
    await service.startForTicket(ticket.id);
    const session = runner.lastSession;
    if (session === undefined) throw new Error('no hosted session');
    return session;
  }

  it.each([
    ['missing', undefined, 'S7, S8'],
    ['partial', DONE.slice(0, 1), 'S8'],
  ] as const)('refuses %s final statuses in a hosted developer session', async (_label, steps, missing) => {
    const session = await hosted();
    const result = await session.invokeTool(
      'submit_file_changes',
      payload(steps === undefined ? undefined : [...steps]),
    );
    expect(result).toMatchObject({ outcome: 'error' });
    if (result.outcome !== 'error') throw new Error('expected refusal');
    expect(result.message).toContain(`Step(s) ${missing}`);
    expect(h.store.activityRecords.get(RECORD)?.outputData?.['submitted']).toBeUndefined();
    expect(h.store.interactiveTickets.get(ticket.id)?.status).toBe('pending');
    expect(projectedInputsOf(h.store, 'verdict')).toEqual([]);
  });

  it('accepts all actual first-phase steps in a hosted developer session with non-contiguous phase ids', async () => {
    const session = await hosted();
    expect(await session.invokeTool('submit_file_changes', payload(DONE))).toMatchObject({
      outcome: 'result',
    });
    expect(h.store.activityRecords.get(RECORD)?.outputData?.['submitted']).toMatchObject({
      steps: DONE,
    });
  });
});
