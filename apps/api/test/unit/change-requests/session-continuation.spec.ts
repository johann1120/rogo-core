// 04-join-any-session, "The shared core": `continueRun` hands 01's `HeadlessSessionDriver` the
// continuation, the fresh section and the anchor's seat, and rebuilds none of 01's rules.
//
//   - a run a person stepped into ends its drive `stepped_in`: the anchor is kept for the chat and
//     the carry-on
//   - the carried-on run drives the ANCHOR's key (in a gate it may run under another seat), resumes
//     it with the person's words as its first prompt, with the agent's full caps
//   - 01's match failing (another model) starts fresh: the run's own prompt and the fresh section,
//     told `resumed: false`
//   - the trigger is the caller's: `carry_on` (04), `answer` (05)
//   - the carried-on row is claimed once: two claims at once, one wins

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AgentConfig, AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import {
  type SessionSeat,
  seatSessionKey,
} from '../../../src/agent-execution/core/domain/session-anchor.js';
import { InMemorySessionLeaseStore } from '../../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';
import {
  registerHostedSessionStore,
  resetHostedSessionStore,
} from '../../../src/agent-execution/core/ports/HostedSessionStore.port.js';
import { registerSessionLeaseStore } from '../../../src/agent-execution/core/ports/SessionLease.port.js';
import { ClaudeCodeHeadlessAgent } from '../../../src/agent-execution/infrastructure/agents/model-agent.js';
import { InMemoryHostedSessionStore } from '../../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import {
  carryOnContinuation,
  continueRun,
} from '../../../src/change-requests/infrastructure/agents/execution/session-continuation.js';
import { FakeClaudeCodeRunner } from '../../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';
import { FakePromptResolver } from '../../../src/shared/core/ports/__fakes__/FakePromptResolver.js';
import { TestStepIns } from '../../_helpers/store-records.js';
import { buildTestApp, resetAllPorts } from '../../integration/_setup.js';

const CR = '0c0c0c0c-0000-4000-8000-000000000004';
// The revise at cycle 2 a person stepped into…
const ANCHOR_SEAT: SessionSeat = {
  changeRequestId: CR,
  stepId: 'design--solution_architect',
  phaseId: null,
  cycle: 2,
  activityType: 'solution_architect',
  member: null,
};
// …and the carried-on gate's first run of the same step, at cycle 1.
const RERUN_SEAT: SessionSeat = { ...ANCHOR_SEAT, cycle: 1 };

const config: AgentConfig = agentConfigFromProfile('headless-claude-sonnet-5-5', {
  id: '00000000-0000-4000-8000-000000000011',
  name: 'designer',
  type: 'model',
});

function ctx(over: Partial<AgentContext> = {}): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'solution_architect',
    activityRecordId: 'rec-1',
    changeRequestId: CR,
    changeRequestNumber: 1,
    changeRequestTitle: 'Title',
    changeRequestSlug: 'title',
    changeRequestBranch: 'feature/cr-1-title',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-1-title',
    activityRole: 'designer',
    activityOutputShape: 'document',
    structuredContract: null,
    stepKey: 'design--solution_architect/cycle-2',
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: config,
    seat: ANCHOR_SEAT,
    ...over,
  };
}

// The run a person stepped into: it stops, and its drive keeps the anchor.
async function steppedInRun(runner: FakeClaudeCodeRunner): Promise<void> {
  runner.setHandler(() => ({ finalText: 'Looking at the table.', stopReason: 'stepped_in' }));
  const agent = new ClaudeCodeHeadlessAgent(config, new FakePromptResolver(), runner);
  const stopped = await agent.execute(ctx({ activityRecordId: 'rec-1' }));
  expect(stopped.status).toBe('blocked');
}

describe('the shared core: carrying a stepped-in session on', () => {
  let anchors: InMemoryHostedSessionStore;
  let leases: InMemorySessionLeaseStore;

  beforeEach(() => {
    buildTestApp();
    leases = new InMemorySessionLeaseStore();
    registerSessionLeaseStore(leases);
    anchors = new InMemoryHostedSessionStore(() => leases);
    registerHostedSessionStore(anchors);
  });
  afterEach(() => {
    resetHostedSessionStore();
    resetAllPorts();
  });

  it('a stepped-in drive keeps its anchor, ended stepped_in', async () => {
    await steppedInRun(new FakeClaudeCodeRunner());
    expect(anchors.rows.get(seatSessionKey(ANCHOR_SEAT))).toMatchObject({
      providerSessionId: 'fake-session',
      endReason: 'stepped_in',
      status: 'parked',
      activityRecordId: 'rec-1',
    });
  });

  it('the carried-on run drives the anchor’s key, resumed with the person’s words, full caps', async () => {
    const runner = new FakeClaudeCodeRunner();
    await steppedInRun(runner);
    const { message, freshSection } = carryOnContinuation('Ann', 'Use the existing table.');
    const decided: boolean[] = [];
    const rerun = continueRun(ctx({ activityRecordId: 'rec-2', seat: RERUN_SEAT }), {
      anchorSeat: ANCHOR_SEAT,
      message,
      freshSection,
      trigger: 'carry_on',
      onResumeDecided: (resumed) => decided.push(resumed),
    });
    runner.setHandler(() => ({ finalText: '# Design' }));
    const agent = new ClaudeCodeHeadlessAgent(config, new FakePromptResolver(), runner);
    const out = await agent.execute(rerun);

    expect(out.status).toBe('success');
    expect(decided).toEqual([true]);
    const [first, carried] = runner.calls;
    expect(carried?.resume).toBe('fake-session');
    expect(carried?.prompt).toBe(message);
    expect(carried?.prompt).toContain('Ann stepped in and talked with you above');
    expect(carried?.prompt).toContain('Ann added: Use the existing table.');
    expect(carried?.maxTurns).toBe(first?.maxTurns);
    expect(carried?.maxBudgetUsd).toBe(first?.maxBudgetUsd);
    // The anchor's key carried the drive; the rerun's own seat's key was never touched.
    expect(anchors.rows.get(seatSessionKey(ANCHOR_SEAT))).toMatchObject({
      activityRecordId: 'rec-2',
      endReason: 'delivered',
    });
    expect(anchors.rows.has(seatSessionKey(RERUN_SEAT))).toBe(false);
  });

  it('01’s match failing starts fresh: its own prompt and the fresh section, resumed false', async () => {
    const runner = new FakeClaudeCodeRunner();
    await steppedInRun(runner);
    const other: AgentConfig = agentConfigFromProfile('headless-claude-opus-5-5', {
      id: '00000000-0000-4000-8000-000000000012',
      name: 'designer-opus',
      type: 'model',
    });
    const { message, freshSection } = carryOnContinuation('Ann', null);
    const decided: boolean[] = [];
    const rerun = continueRun(ctx({ activityRecordId: 'rec-2', agentConfig: other }), {
      anchorSeat: ANCHOR_SEAT,
      message,
      freshSection,
      trigger: 'carry_on',
      onResumeDecided: (resumed) => decided.push(resumed),
    });
    runner.setHandler(() => ({ finalText: '# Design' }));
    await new ClaudeCodeHeadlessAgent(other, new FakePromptResolver(), runner).execute(rerun);

    expect(decided).toEqual([false]);
    const fresh = runner.calls.at(-1);
    expect(fresh?.resume).toBeUndefined();
    expect(fresh?.prompt).toContain('## A person stepped in');
    expect(fresh?.prompt).not.toBe(message);
    expect(fresh?.prompt.startsWith(runner.calls[0]?.prompt ?? '')).toBe(true);
  });

  it('the trigger is the caller’s: a carry-on and a model’s answer use the same core', () => {
    for (const trigger of ['carry_on', 'answer'] as const) {
      const context = continueRun(ctx({ seat: RERUN_SEAT }), {
        anchorSeat: ANCHOR_SEAT,
        message: 'm',
        freshSection: 'f',
        trigger,
      });
      expect(context.seat).toEqual(ANCHOR_SEAT);
      expect(context.continuation).toEqual({ message: 'm', freshSection: 'f' });
    }
  });

  it('the carried-on row is claimed once: two claims at once, one wins', async () => {
    const stepIns = new TestStepIns();
    const row = await stepIns.create({
      changeRequestId: CR,
      activityRecordId: 'rec-1',
      stepKey: 'design--solution_architect/cycle-2',
      phaseId: null,
      mode: 'steer',
      requestedBy: 'ann',
      conversationId: null,
      outcome: 'pending',
    });
    await stepIns.transition(row.id, ['pending'], 'stopped');
    await stepIns.transition(row.id, ['stopped'], 'carried_on');
    const claims = await Promise.all([
      stepIns.claimCarriedOn(CR, 'design--solution_architect', 'rec-2'),
      stepIns.claimCarriedOn(CR, 'design--solution_architect', 'rec-3'),
    ]);
    expect(claims.filter((c) => c !== null)).toHaveLength(1);
    // Another step of the CR never claims it.
    expect(await stepIns.claimCarriedOn(CR, 'review--design_review_l2', 'rec-4')).toBeNull();
  });

  it('bounds the person’s words', () => {
    const { message } = carryOnContinuation('Ann', 'x'.repeat(20_000));
    expect(message.length).toBeLessThan(9000);
  });
});
