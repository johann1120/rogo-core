// `assignments.independence` in system status (_plans/review-panels.md, 2.7; Decisions R1), over
// the integration harness's in-memory store: a configured L3 reviewer in its producer's model
// family is a WARNING — `degraded`, naming the scope and where to fix it — and work still starts.
// The reviewer and the producer in force are judged at every configured scope where either has a
// row, so a producer overridden below its reviewer is caught there. Configured rows only: a
// change-request pin is not judged (its violation is the run's warning, 3.3). The check is registered as `wireSharedPorts` registers it, its snapshot read from the
// fake store the way `assignmentSnapshot` reads the database.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  type AssignmentSnapshot,
  independencePolicyAt,
} from '../../src/agent-execution/core/assignments/family-rule-check.js';
import { chainForScope } from '../../src/agent-execution/core/assignments/resolve-effective-for-scope.js';
import type { Mode } from '../../src/agent-execution/core/domain/execution-profile.js';
import type { ScopeRef } from '../../src/agent-execution/core/ports/ActivityAssignmentService.port.js';
import { getAgentService } from '../../src/agent-execution/core/ports/AgentService.port.js';
import { refusesNewWork } from '../../src/platform/core/domain/system-status.js';
import { IndependenceReadinessCheck } from '../../src/platform/core/health/IndependenceReadinessCheck.js';
import { ReadinessGuardedWorkflowEngine } from '../../src/platform/core/health/ReadinessGuardedWorkflowEngine.js';
import { invalidateSystemStatus } from '../../src/platform/core/health/report.js';
import { registerReadinessCheck } from '../../src/platform/core/ports/ReadinessCheck.port.js';
import type { Agent } from '../../src/shared/core/domain/types.js';
import {
  getWorkflowEngine,
  registerWorkflowEngine,
} from '../../src/shared/core/ports/WorkflowEngine.port.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { setIndependencePolicy } from '../_helpers/independence-policy.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };
const REPO = TEST_IDS.repositoryId;
const SESSION_AGENT_ID = '00000000-0000-4000-8000-000000000030';
const AGENTS = {
  claudeA: '00000000-0000-4000-8000-0000000000f1',
  claudeB: '00000000-0000-4000-8000-0000000000f2',
  gptA: '00000000-0000-4000-8000-0000000000f3',
  gptB: '00000000-0000-4000-8000-0000000000f4',
} as const;

// Agent names are computed from the row (`computeAgentName`): `claude-headless-<model>`,
// `codex-headless-<model>`.
function seatModelAgent(
  h: TestHarness,
  id: string,
  model: string,
  family: 'anthropic' | 'openai',
  mode: Mode = 'headless',
): void {
  const base = h.store.agents.get(SESSION_AGENT_ID);
  if (base === undefined) throw new Error('the harness seeds no session agent');
  const agent: Agent = {
    ...base,
    id,
    model,
    family,
    harness: family === 'anthropic' ? 'claude_code' : 'codex',
    mode,
  };
  h.store.agents.set(id, agent);
}

const scopeKey = (scope: ScopeRef): string => `${scope.scopeLevel}:${scope.scopeId ?? ''}`;

// Every row, the agents (named as the service names them, as `mapAgent` does) and each row's
// chain, over the fake ports. Change-request pins are handed over too, though
// `assignmentSnapshot` reads none, so a spec here shows the check itself does not judge them.
function fakeSnapshot(h: TestHarness): () => Promise<AssignmentSnapshot> {
  return async () => {
    const rows = [...h.store.activityAgents.values()];
    const chains = new Map<string, readonly ScopeRef[] | null>();
    for (const row of rows) {
      const scope = { scopeLevel: row.scopeLevel, scopeId: row.scopeId };
      chains.set(scopeKey(scope), await chainForScope(row.scopeLevel, row.scopeId));
    }
    const agents = new Map<string, Agent>();
    for (const id of h.store.agents.keys()) {
      const agent = await getAgentService().findById(id);
      if (agent !== null) agents.set(id, agent);
    }
    return { rows, agents, chainFor: (scope) => chains.get(scopeKey(scope)) ?? null };
  };
}

// The design's panel row at the repository: Claude A consolidates, over these members.
function designPanelRow(members: string[]): Record<string, unknown> {
  return {
    activityType: 'solution_architect',
    agentId: AGENTS.claudeA,
    scopeLevel: 'repository',
    scopeId: REPO,
    panelMemberIds: members,
  };
}

describe('assignments.independence in system status (2.7)', () => {
  let harness: TestHarness;
  const put = (body: Record<string, unknown>) =>
    request(harness.app).put('/api/activity-assignments').set(auth).send(body);
  const status = async () => {
    invalidateSystemStatus();
    const res = await request(harness.app).get('/api/system-status').set(auth);
    expect(res.status).toBe(200);
    return res.body.data as {
      status: 'operational' | 'degraded' | 'down';
      checks: {
        id: string;
        blocking: boolean;
        passed: boolean;
        detail?: string;
        fix?: { label: string; href: string };
      }[];
    };
  };
  const independence = async () => {
    const report = await status();
    const check = report.checks.find((c) => c.id === 'assignments.independence');
    if (check === undefined) throw new Error('assignments.independence is not registered');
    return { report, check };
  };

  beforeEach(async () => {
    harness = buildTestApp();
    seatModelAgent(harness, AGENTS.claudeA, 'alpha', 'anthropic');
    seatModelAgent(harness, AGENTS.claudeB, 'bravo', 'anthropic');
    seatModelAgent(harness, AGENTS.gptA, 'delta', 'openai');
    seatModelAgent(harness, AGENTS.gptB, 'echo', 'openai');
    await setIndependencePolicy();
    registerReadinessCheck(
      new IndependenceReadinessCheck({
        snapshot: fakeSnapshot(harness),
        policyAt: independencePolicyAt,
      }),
    );
    registerWorkflowEngine(new ReadinessGuardedWorkflowEngine(getWorkflowEngine(), 'test'));
    // Claude develops, GPT reviews at L3: the rule holds.
    for (const [activityType, agentId] of [
      ['developer', AGENTS.claudeA],
      ['code_review_l3', AGENTS.gptA],
    ] as const) {
      const res = await put({ activityType, agentId, scopeLevel: 'repository', scopeId: REPO });
      expect(res.status).toBe(200);
    }
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('passes on a clean configuration', async () => {
    const { report, check } = await independence();
    expect(report.status).toBe('operational');
    expect(check).toMatchObject({ blocking: false, passed: true });
  });

  it('turns degraded, never down, when the producer is edited into the reviewer’s family — and work still starts', async () => {
    // A producer's row is not an L3 reviewer's: the save goes through.
    const edited = await put({
      activityType: 'developer',
      agentId: AGENTS.gptB,
      scopeLevel: 'repository',
      scopeId: REPO,
    });
    expect(edited.status).toBe(200);

    const { report, check } = await independence();
    expect(report.status).toBe('degraded');
    expect(refusesNewWork(report.status)).toBe(false);
    expect(check.blocking).toBe(false);
    expect(check.passed).toBe(false);
    expect(check.detail).toBe(
      `code_review_l3 at repository ${REPO}: validator 'codex-headless-delta' vs producer 'codex-headless-echo': both are model family 'openai'. ` +
        'A second pass by the same family is not an independent review — assign an agent of a different family.',
    );
    expect(check.fix).toEqual({
      label: 'Activities (repository)',
      href: `/activities?scope=repository&id=${REPO}`,
    });

    const cr = await request(harness.app).post('/api/dev/change-requests').set(auth).send({
      repositoryId: REPO,
      title: 'Tune the engine',
      requirements: 'Make the engine faster.',
    });
    expect(cr.status).toBe(201);
    const started = await request(harness.app)
      .post(`/api/change-requests/${cr.body.data.id as string}/start`)
      .set(auth);
    expect(started.status).toBe(202);
  });

  it('turns degraded when an agent’s family is edited under an existing L3 reviewer', async () => {
    const claudeA = harness.store.agents.get(AGENTS.claudeA);
    if (claudeA === undefined) throw new Error('no claude-a');
    harness.store.agents.set(AGENTS.claudeA, { ...claudeA, family: 'openai' });

    const { report, check } = await independence();
    expect(report.status).toBe('degraded');
    expect(check.detail).toContain(
      "validator 'codex-headless-delta' vs producer 'claude-headless-alpha'",
    );
  });

  // A review runs one reviewer (obligation-list-review-and-scoped-revision 1.4): a review panel
  // saved before runs as its consolidator alone, and is judged so — its members aside.
  it('judges a review panel saved before as its consolidator alone', async () => {
    const row = [...harness.store.activityAgents.values()].find(
      (r) => r.activityType === 'code_review_l3' && r.scopeLevel === 'repository',
    );
    if (row === undefined) throw new Error('no repository code_review_l3 row');
    // A GPT consolidator over a Claude + GPT panel: the GPT consolidator is what runs — passes.
    harness.store.activityAgents.set(row.id, {
      ...row,
      agentId: AGENTS.gptA,
      panelMemberIds: [AGENTS.claudeB, AGENTS.gptB],
    });
    expect((await independence()).check.passed).toBe(true);

    // A Claude consolidator over the same panel: the GPT member does not run, so the review is
    // Claude's alone, of the producer's family — named as one agent.
    harness.store.activityAgents.set(row.id, {
      ...row,
      agentId: AGENTS.claudeB,
      panelMemberIds: [AGENTS.claudeB, AGENTS.gptB],
    });
    const { report, check } = await independence();
    expect(report.status).toBe('degraded');
    expect(check.detail).toContain(
      `code_review_l3 at repository ${REPO}: validator 'claude-headless-bravo' vs producer 'claude-headless-alpha': both are model family 'anthropic'.`,
    );
  });

  it('leaves out level-2 rows and an every-level row a level-3 row shadows', async () => {
    const claudeOnL2 = await put({
      activityType: 'code_review_l3',
      agentId: AGENTS.claudeB,
      scopeLevel: 'repository',
      scopeId: REPO,
      assuranceLevel: 2,
    });
    expect(claudeOnL2.status).toBe(200);
    // The every-level GPT reviewer becomes Claude's family, but a level-3 GPT row shadows it.
    const l3 = await put({
      activityType: 'code_review_l3',
      agentId: AGENTS.gptB,
      scopeLevel: 'repository',
      scopeId: REPO,
      assuranceLevel: 3,
    });
    expect(l3.status).toBe(200);
    const gptA = harness.store.agents.get(AGENTS.gptA);
    if (gptA === undefined) throw new Error('no gpt-a');
    harness.store.agents.set(AGENTS.gptA, { ...gptA, family: 'anthropic' });

    expect((await independence()).check.passed).toBe(true);
  });

  it('does not judge a change-request pin — its violation is the run’s warning (3.3)', async () => {
    const cr = await createCrWithBranch(
      { repositoryId: REPO, title: 'Pinned reviewer', requirements: 'x' },
      'tester',
    );
    // A Claude L3 reviewer pinned on a CR whose developer (inherited) is Claude: accepted on save.
    const pinned = await put({
      activityType: 'code_review_l3',
      agentId: AGENTS.claudeB,
      scopeLevel: 'change_request',
      scopeId: cr.id,
    });
    expect(pinned.status).toBe(200);
    // And a GPT developer pinned on another CR, under the repository's GPT reviewer.
    const other = await createCrWithBranch(
      { repositoryId: REPO, title: 'Pinned developer', requirements: 'x' },
      'tester',
    );
    const pinnedProducer = await put({
      activityType: 'developer',
      agentId: AGENTS.gptB,
      scopeLevel: 'change_request',
      scopeId: other.id,
    });
    expect(pinnedProducer.status).toBe(200);

    const { report, check } = await independence();
    expect(check.passed).toBe(true);
    expect(report.status).toBe('operational');
  });

  // The reviewer and the producer in force are judged at every configured scope where either has
  // a row — not only where a reviewer row sits — so a producer overridden below its reviewer is
  // caught at the scope that overrides it.
  describe('a producer set at a narrower scope than its L3 reviewer', () => {
    // Globally GPT reviews at L3 and Claude develops; the repository keeps no reviewer of its own.
    beforeEach(async () => {
      const own = [...harness.store.activityAgents.values()].find(
        (row) => row.activityType === 'code_review_l3' && row.scopeLevel === 'repository',
      );
      if (own === undefined) throw new Error('no repository reviewer');
      const cleared = await request(harness.app)
        .delete(`/api/activity-assignments/${own.id}`)
        .set(auth);
      expect(cleared.status).toBe(204);
      for (const [activityType, agentId] of [
        ['developer', AGENTS.claudeA],
        ['code_review_l3', AGENTS.gptA],
      ] as const) {
        const res = await put({ activityType, agentId, scopeLevel: 'global', scopeId: null });
        expect(res.status).toBe(200);
      }
      expect((await independence()).check.passed).toBe(true);
    });

    it('turns degraded, naming the repository, when the repository’s developer is moved into the reviewer’s family', async () => {
      // A producer's save is never refused (2.4).
      const edited = await put({
        activityType: 'developer',
        agentId: AGENTS.gptB,
        scopeLevel: 'repository',
        scopeId: REPO,
      });
      expect(edited.status).toBe(200);

      const { report, check } = await independence();
      expect(report.status).toBe('degraded');
      expect(refusesNewWork(report.status)).toBe(false);
      expect(check.passed).toBe(false);
      // One violation, at the repository; the global pair still holds.
      expect(check.detail).toBe(
        `code_review_l3 at repository ${REPO} (reviewer from global): validator 'codex-headless-delta' vs producer 'codex-headless-echo': both are model family 'openai'. ` +
          'A second pass by the same family is not an independent review — assign an agent of a different family.',
      );
      expect(check.fix).toEqual({
        label: 'Activities (repository)',
        href: `/activities?scope=repository&id=${REPO}`,
      });
    });

    it('stays green when the repository’s developer override keeps the families apart', async () => {
      const edited = await put({
        activityType: 'developer',
        agentId: AGENTS.claudeB,
        scopeLevel: 'repository',
        scopeId: REPO,
      });
      expect(edited.status).toBe(200);

      const { report, check } = await independence();
      expect(check.passed).toBe(true);
      expect(report.status).toBe('operational');
    });

    it('reports a scope once, judging the level-3 reviewer in force there', async () => {
      // A level-3 GPT reviewer beside the every-level one at global, then a GPT developer there.
      const l3 = await put({
        activityType: 'code_review_l3',
        agentId: AGENTS.gptB,
        scopeLevel: 'global',
        scopeId: null,
        assuranceLevel: 3,
      });
      expect(l3.status).toBe(200);
      const edited = await put({
        activityType: 'developer',
        agentId: AGENTS.gptA,
        scopeLevel: 'global',
        scopeId: null,
      });
      expect(edited.status).toBe(200);

      // The repository's own Claude developer keeps it apart: only global is named, once.
      const { check } = await independence();
      expect(check.detail).toBe(
        "code_review_l3 at global (reviewer from global at level 3): validator 'codex-headless-echo' vs producer 'codex-headless-delta': both are model family 'openai'. " +
          'A second pass by the same family is not an independent review — assign an agent of a different family.',
      );
      expect(check.fix).toEqual({ label: 'Activities (global)', href: '/activities?scope=global' });
    });
  });

  // A design panel (mvp-rework 09): at L2+ a reviewer sitting on its producer's panel is refused on
  // save, and one that arrives by changing the panel is a warning, never blocking.
  describe('a reviewer on its producer’s panel (09)', () => {
    it('refuses an L2 design reviewer that sits on the design panel, naming its seat', async () => {
      expect((await put(designPanelRow([AGENTS.claudeA, AGENTS.gptB]))).status).toBe(200);
      const refused = await put({
        activityType: 'design_review_l2',
        agentId: AGENTS.gptB,
        scopeLevel: 'repository',
        scopeId: REPO,
      });
      expect(refused.status).toBe(422);
      expect(refused.body.error.code).toBe('PANEL_SEAT');
      expect(refused.body.error.message).toContain('sits on the solution_architect panel as m2');
      // Another reviewer goes through, and an L1 reviewer is not held to it.
      const other = await put({
        activityType: 'design_review_l2',
        agentId: AGENTS.gptA,
        scopeLevel: 'repository',
        scopeId: REPO,
      });
      expect(other.status).toBe(200);
      const l1 = await put({
        activityType: 'design_review_l1',
        agentId: AGENTS.gptB,
        scopeLevel: 'repository',
        scopeId: REPO,
      });
      expect(l1.status).toBe(200);
      expect((await independence()).check.passed).toBe(true);
    });

    it('warns, degraded and never blocking, when the panel is changed under the reviewer', async () => {
      expect(
        (
          await put({
            activityType: 'design_review_l2',
            agentId: AGENTS.gptB,
            scopeLevel: 'repository',
            scopeId: REPO,
          })
        ).status,
      ).toBe(200);
      // The producer's row is no reviewer's: its save goes through.
      expect((await put(designPanelRow([AGENTS.claudeA, AGENTS.gptB]))).status).toBe(200);
      const { report, check } = await independence();
      expect(report.status).toBe('degraded');
      expect(check.blocking).toBe(false);
      expect(check.passed).toBe(false);
      expect(check.detail).toContain(
        `design_review_l2 at repository ${REPO}: 'codex-headless-echo' sits on the solution_architect panel as m2`,
      );
    });
  });
});
