// Saving a panel, and the L3 family rule on save (_plans/review-panels.md, 2.4;
// Decisions R1), over the integration harness's in-memory store.
//
//   - A review takes no new panel (obligation-list-review-and-scoped-revision 1.4): a PUT with
//     members on a type whose contract reviews is a 422 `PANEL_REFUSED`, nothing written; one
//     agent goes through, and clears a review panel saved before.
//
// No type is panel-capable since the review contracts dropped their consolidate mode (5.2), and the
// panel machinery stays for a panel that is not a review (_plans/design-panel.md): the blocks after
// the first run the review types as the panel types they were, their contracts' reviewer
// capabilities taken off (`registerReviewsAsNonReviews`).
//
//   - A PUT carries `panelMemberIds`: stored in order, read back by every read; a PUT without
//     them (or with []) replaces the row as one agent and clears the panel.
//   - A panel `panelRefusal` refuses is a 422 `PANEL_REFUSED` naming the rule, and nothing is
//     written; a member that does not exist is a 404.
//   - An L3 reviewer row — one agent or a panel — in its producer's model family, against the
//     producer in force at the row's own scope at level 3, is a 422 `FAMILY_RULE`, single and
//     panel alike; the same save on a level-2 row, or a panel with one member of another family,
//     goes through. A change-request pin is not configuration: it goes through, its violation
//     the run's warning (3.3); the panel rules still hold there.

import { activityAgentSchema, effectiveAssignmentRowSchema } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Mode } from '../../src/agent-execution/core/domain/execution-profile.js';
import type { ActivityAgent, Agent, ScopeLevel } from '../../src/shared/core/domain/types.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { setIndependencePolicy } from '../_helpers/independence-policy.js';
import { registerReviewsAsNonReviews } from '../_helpers/reviews-as-non-reviews.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };
const REPO = TEST_IDS.repositoryId;
// The seeded hosted-session agent (test/integration/_setup.ts): a model, Claude, `auto_session`.
const SESSION_AGENT_ID = '00000000-0000-4000-8000-000000000030';
// The seeded `human` agent.
const PERSON_ID = '00000000-0000-4000-8000-000000000031';

const AGENTS = {
  claudeA: '00000000-0000-4000-8000-0000000000e1',
  claudeB: '00000000-0000-4000-8000-0000000000e2',
  claudeC: '00000000-0000-4000-8000-0000000000e3',
  gptA: '00000000-0000-4000-8000-0000000000e4',
  gptB: '00000000-0000-4000-8000-0000000000e5',
  editor: '00000000-0000-4000-8000-0000000000e6',
} as const;
const UNKNOWN_AGENT = '00000000-0000-4000-8000-0000000000ef';

// A headless model agent of one family, cloned from the seeded session agent. Agent names are
// computed from the row (`computeAgentName`): `claude-headless-<model>`, `codex-headless-<model>`.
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

describe('a review takes no new panel (obligation-list-review 1.4)', () => {
  let harness: TestHarness;
  const put = (body: Record<string, unknown>) =>
    request(harness.app).put('/api/activity-assignments').set(auth).send(body);
  const rowsOf = (activityType: string): ActivityAgent[] =>
    [...harness.store.activityAgents.values()].filter((r) => r.activityType === activityType);

  beforeEach(() => {
    harness = buildTestApp();
    seatModelAgent(harness, AGENTS.claudeA, 'alpha', 'anthropic');
    seatModelAgent(harness, AGENTS.gptA, 'delta', 'openai');
  });
  afterEach(() => {
    resetAllPorts();
  });

  const REVIEWS = [
    'design_review_l1',
    'design_review_l2',
    'design_review_l3',
    'design_review_security',
    'design_review_ops',
    'design_review_cost',
    'plan_review_l1',
    'plan_review_l2',
    'plan_review_l3',
    'code_review_l1',
    'code_review_l2',
    'code_review_l3',
    'cr_reviewer',
  ];

  it('refuses a panel on every review, by capability, naming why — nothing written', async () => {
    for (const activityType of REVIEWS) {
      const shot = structuredClone(rowsOf(activityType));
      const res = await put({
        activityType,
        agentId: AGENTS.claudeA,
        scopeLevel: 'repository',
        scopeId: REPO,
        panelMemberIds: [AGENTS.gptA, AGENTS.claudeA],
      });
      expect(res.status, activityType).toBe(422);
      expect(res.body.error.code, activityType).toBe('PANEL_REFUSED');
      expect(res.body.error.message, activityType).toContain(
        `'${activityType}' is a review, and a review runs one reviewer`,
      );
      expect(rowsOf(activityType), activityType).toEqual(shot);
    }
  });

  it('accepts one agent on a review, and that save clears a review panel saved before', async () => {
    const global = rowsOf('design_review_l2').find((r) => r.scopeLevel === 'global');
    if (global === undefined) throw new Error('the harness seeds no global design_review_l2 row');
    harness.store.activityAgents.set(global.id, {
      ...global,
      agentId: AGENTS.claudeA,
      panelMemberIds: [AGENTS.gptA, AGENTS.claudeA],
    });

    const res = await put({
      activityType: 'design_review_l2',
      agentId: AGENTS.gptA,
      scopeLevel: 'global',
      scopeId: null,
    });
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(global.id);
    expect(res.body.data.panelMemberIds).toEqual([]);
    expect(harness.store.activityAgents.get(global.id)?.panelMemberIds).toEqual([]);
  });

  it('tells the Activities page no review can be made a panel — only the two designs and the test decision', async () => {
    const list = await request(harness.app).get('/api/activities?limit=100').set(auth);
    expect(list.status).toBe(200);
    const capable = (list.body.data as { activityType: string; panelCapable: boolean }[])
      .filter((a) => a.panelCapable)
      .map((a) => a.activityType)
      .toSorted((a, b) => a.localeCompare(b));
    expect(capable).toEqual(['detailed_design', 'solution_architect', 'test_determination']);
  });
});

describe('saving a panel (2.4), on the review types as if they were no reviews', () => {
  let harness: TestHarness;

  const put = (body: Record<string, unknown>) =>
    request(harness.app).put('/api/activity-assignments').set(auth).send(body);
  const rowsOf = (activityType: string): ActivityAgent[] =>
    [...harness.store.activityAgents.values()].filter((r) => r.activityType === activityType);
  // A save the L3 family rule refuses: a 422 naming it, and the activity's rows untouched.
  const refusedForFamily = async (body: Record<string, unknown>, message: RegExp) => {
    const shot = structuredClone(rowsOf(body['activityType'] as string));
    const res = await put(body);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('FAMILY_RULE');
    expect(res.body.error.message).toMatch(message);
    expect(rowsOf(body['activityType'] as string)).toEqual(shot);
  };
  const effectiveAt = async (activityType: string, scopeLevel: ScopeLevel, scopeId?: string) => {
    const res = await request(harness.app)
      .get('/api/activity-assignments/effective')
      .query({ scopeLevel, ...(scopeId !== undefined && { scopeId }) })
      .set(auth);
    expect(res.status).toBe(200);
    const row = (res.body.data as { activityType: string }[]).find(
      (r) => r.activityType === activityType,
    );
    return effectiveAssignmentRowSchema.parse(row).effective;
  };

  beforeEach(async () => {
    harness = buildTestApp();
    registerReviewsAsNonReviews();
    seatModelAgent(harness, AGENTS.claudeA, 'alpha', 'anthropic');
    seatModelAgent(harness, AGENTS.claudeB, 'bravo', 'anthropic');
    seatModelAgent(harness, AGENTS.claudeC, 'charlie', 'anthropic');
    seatModelAgent(harness, AGENTS.gptA, 'delta', 'openai');
    seatModelAgent(harness, AGENTS.gptB, 'echo', 'openai');
    seatModelAgent(harness, AGENTS.editor, 'foxtrot', 'anthropic', 'user_session');
    // The rule as it stood before it was a setting (review-independence-setting).
    await setIndependencePolicy();
  });
  afterEach(() => {
    resetAllPorts();
  });

  describe('members', () => {
    it('stores the members in order, and every read hands them back so', async () => {
      const res = await put({
        activityType: 'design_review_l2',
        agentId: AGENTS.claudeA,
        scopeLevel: 'repository',
        scopeId: REPO,
        panelMemberIds: [AGENTS.gptA, AGENTS.claudeA, AGENTS.claudeB],
      });
      expect(res.status).toBe(200);
      const saved = activityAgentSchema.parse(res.body.data);
      expect(saved.agentId).toBe(AGENTS.claudeA);
      expect(saved.panelMemberIds).toEqual([AGENTS.gptA, AGENTS.claudeA, AGENTS.claudeB]);

      const listed = await request(harness.app)
        .get(`/api/activity-assignments/by-repository/${REPO}`)
        .set(auth);
      const row = (listed.body.data as { id: string }[]).find((r) => r.id === saved.id);
      expect(activityAgentSchema.parse(row).panelMemberIds).toEqual([
        AGENTS.gptA,
        AGENTS.claudeA,
        AGENTS.claudeB,
      ]);
      expect(await effectiveAt('design_review_l2', 'repository', REPO)).toEqual({
        id: saved.id,
        agentId: AGENTS.claudeA,
        from: 'repository',
        panelMemberIds: [AGENTS.gptA, AGENTS.claudeA, AGENTS.claudeB],
      });
    });

    it('a PUT replaces the row: new members replace the old, none clears the panel', async () => {
      const row = {
        activityType: 'design_review_l2',
        agentId: AGENTS.claudeA,
        scopeLevel: 'repository',
        scopeId: REPO,
      };
      const first = await put({ ...row, panelMemberIds: [AGENTS.gptA, AGENTS.claudeB] });
      const second = await put({ ...row, panelMemberIds: [AGENTS.claudeB, AGENTS.gptB] });
      expect(second.body.data.id).toBe(first.body.data.id);
      expect(second.body.data.panelMemberIds).toEqual([AGENTS.claudeB, AGENTS.gptB]);

      // Absent: one agent again.
      const single = await put(row);
      expect(single.status).toBe(200);
      expect(single.body.data.id).toBe(first.body.data.id);
      expect(single.body.data.panelMemberIds).toEqual([]);
      expect(
        harness.store.activityAgents.get(first.body.data.id as string)?.panelMemberIds,
      ).toEqual([]);
      expect((await effectiveAt('design_review_l2', 'repository', REPO))?.panelMemberIds).toEqual(
        [],
      );

      // [] says the same.
      await put({ ...row, panelMemberIds: [AGENTS.gptA, AGENTS.claudeB] });
      const cleared = await put({ ...row, panelMemberIds: [] });
      expect(cleared.body.data.panelMemberIds).toEqual([]);
    });
  });

  describe('a panel the rules refuse is a 422 naming the rule, and nothing is written', () => {
    const existing = {
      activityType: 'design_review_l2',
      agentId: AGENTS.claudeA,
      scopeLevel: 'repository',
      scopeId: REPO,
    };
    let before: ActivityAgent[];
    beforeEach(async () => {
      expect(
        (await put({ ...existing, panelMemberIds: [AGENTS.gptA, AGENTS.claudeB] })).status,
      ).toBe(200);
      before = structuredClone(rowsOf('design_review_l2'));
    });

    const refused = async (
      body: Record<string, unknown>,
      message: RegExp,
      activityType = 'design_review_l2',
    ) => {
      const shot = structuredClone(rowsOf(activityType));
      const res = await put({ ...existing, activityType, ...body });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('PANEL_REFUSED');
      expect(res.body.error.message).toMatch(message);
      expect(rowsOf(activityType)).toEqual(shot);
      expect(rowsOf('design_review_l2')).toEqual(before);
    };

    it('one member', async () => {
      await refused({ panelMemberIds: [AGENTS.gptA] }, /at least 2 members; this one has 1/);
    });

    it('five members', async () => {
      await refused(
        {
          panelMemberIds: [
            AGENTS.claudeA,
            AGENTS.claudeB,
            AGENTS.claudeC,
            AGENTS.gptA,
            AGENTS.gptB,
          ],
        },
        /at most 4 members; this one has 5/,
      );
    });

    it('a member twice', async () => {
      await refused(
        { panelMemberIds: [AGENTS.gptA, AGENTS.gptA] },
        /'codex-headless-delta' is on the panel twice/,
      );
    });

    it('no consolidator', async () => {
      await refused(
        { agentId: null, panelMemberIds: [AGENTS.gptA, AGENTS.claudeB] },
        /A panel needs a consolidator/,
      );
    });

    it('an activity with no consolidate mode', async () => {
      await refused(
        { panelMemberIds: [AGENTS.gptA, AGENTS.claudeB] },
        /'integration_review' cannot have a panel: its contract declares no consolidate mode/,
        'integration_review',
      );
    });

    it('a member in a user session, a person, a consolidator in a session', async () => {
      await refused(
        { panelMemberIds: [AGENTS.gptA, AGENTS.editor] },
        /Member 'claude-session-human-foxtrot' runs as a session \(user_session\)\. People and sessions on a panel come in a follow-up plan/,
      );
      await refused({ panelMemberIds: [AGENTS.gptA, PERSON_ID] }, /Member 'human' is a person/);
      await refused(
        { agentId: SESSION_AGENT_ID, panelMemberIds: [AGENTS.gptA, AGENTS.claudeB] },
        /Consolidator 'claude-session-system-sonnet-5' runs as a session \(auto_session\)/,
      );
    });

    it('a member that does not exist is a 404, nothing written', async () => {
      const res = await put({ ...existing, panelMemberIds: [AGENTS.gptA, UNKNOWN_AGENT] });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
      expect(res.body.error.message).toContain(UNKNOWN_AGENT);
      expect(rowsOf('design_review_l2')).toEqual(before);
    });
  });

  describe('the L3 family rule on save (Decisions R1)', () => {
    const reviewer = { activityType: 'code_review_l3', scopeLevel: 'repository', scopeId: REPO };

    // The developer — `code_review_l3`'s producer — runs on Claude at the repository.
    beforeEach(async () => {
      const producer = await put({
        activityType: 'developer',
        agentId: AGENTS.claudeA,
        scopeLevel: 'repository',
        scopeId: REPO,
      });
      expect(producer.status).toBe(200);
    });

    it('refuses a single reviewer of the producer’s family, on every-level and level-3 rows', async () => {
      const sameFamily =
        /validator 'claude-headless-bravo' vs producer 'claude-headless-alpha': both are model family 'anthropic'\. A second pass by the same family is not an independent review/;
      await refusedForFamily({ ...reviewer, agentId: AGENTS.claudeB }, sameFamily);
      await refusedForFamily(
        { ...reviewer, agentId: AGENTS.claudeB, assuranceLevel: 3 },
        sameFamily,
      );
      // The design gate's L3 reviewer, of the architect.
      await put({
        activityType: 'solution_architect',
        agentId: AGENTS.gptA,
        scopeLevel: 'repository',
        scopeId: REPO,
      });
      await refusedForFamily(
        {
          activityType: 'design_review_l3',
          agentId: AGENTS.gptB,
          scopeLevel: 'repository',
          scopeId: REPO,
        },
        /validator 'codex-headless-echo' vs producer 'codex-headless-delta': both are model family 'openai'/,
      );
      // A retired design lens reviews at no level any more: the rule does not apply to it.
      const lens = await put({
        activityType: 'design_review_security',
        agentId: AGENTS.gptB,
        scopeLevel: 'repository',
        scopeId: REPO,
      });
      expect(lens.status).toBe(200);
    });

    it('refuses a panel with no member of another family', async () => {
      await refusedForFamily(
        { ...reviewer, agentId: AGENTS.claudeB, panelMemberIds: [AGENTS.claudeB, AGENTS.claudeC] },
        /No panel member \('claude-headless-bravo', 'claude-headless-charlie'\) is of a model family other than that of the producer 'claude-headless-alpha' \(anthropic\)\./,
      );
    });

    it('accepts a panel with one member of another family', async () => {
      const res = await put({
        ...reviewer,
        agentId: AGENTS.claudeB,
        panelMemberIds: [AGENTS.claudeB, AGENTS.gptA],
      });
      expect(res.status).toBe(200);
      expect(res.body.data.panelMemberIds).toEqual([AGENTS.claudeB, AGENTS.gptA]);
    });

    it('accepts the same save on a level-2 row, and on a reviewer that is not L3’s', async () => {
      const l2 = await put({ ...reviewer, agentId: AGENTS.claudeB, assuranceLevel: 2 });
      expect(l2.status).toBe(200);
      const notL3 = await put({
        ...reviewer,
        activityType: 'code_review_l2',
        agentId: AGENTS.claudeB,
      });
      expect(notL3.status).toBe(200);
    });

    it('accepts a reviewer of another family, and one nobody runs', async () => {
      expect((await put({ ...reviewer, agentId: AGENTS.gptA })).status).toBe(200);
      expect((await put({ ...reviewer, agentId: null })).status).toBe(200);
    });

    it('judges against the producer in force at the row’s scope, walking up the cascade', async () => {
      // The repository's developer row goes; the customer's Claude developer is inherited.
      const repoDeveloper = rowsOf('developer').find((r) => r.scopeLevel === 'repository');
      if (repoDeveloper === undefined) throw new Error('no repository developer row');
      await request(harness.app).delete(`/api/activity-assignments/${repoDeveloper.id}`).set(auth);
      await put({
        activityType: 'developer',
        agentId: AGENTS.claudeC,
        scopeLevel: 'customer',
        scopeId: TEST_IDS.customerId,
      });
      await refusedForFamily(
        { ...reviewer, agentId: AGENTS.claudeB },
        /vs producer 'claude-headless-charlie': both are model family 'anthropic'/,
      );
      // At global the developer is still the canned Null agent: nothing to be independent of.
      const atGlobal = await put({
        activityType: 'code_review_l3',
        agentId: AGENTS.claudeB,
        scopeLevel: 'global',
        scopeId: null,
      });
      expect(atGlobal.status).toBe(200);
    });

    it('judges against the producer at level 3', async () => {
      // A level-3 developer row of another family beats the every-level Claude one at L3.
      await put({
        activityType: 'developer',
        agentId: AGENTS.gptA,
        scopeLevel: 'repository',
        scopeId: REPO,
        assuranceLevel: 3,
      });
      expect((await put({ ...reviewer, agentId: AGENTS.claudeB })).status).toBe(200);
      await refusedForFamily(
        { ...reviewer, agentId: AGENTS.gptB },
        /validator 'codex-headless-echo' vs producer 'codex-headless-delta'/,
      );
    });

    it('does not refuse when the producer resolves to nobody', async () => {
      await put({
        activityType: 'developer',
        agentId: null,
        scopeLevel: 'repository',
        scopeId: REPO,
      });
      expect((await put({ ...reviewer, agentId: AGENTS.claudeB })).status).toBe(200);
    });

    // A change-request pin is not configuration (2.7): the save goes through, and a violation it
    // brings is that run's warning (3.3). The panel rules still hold at that scope.
    it('accepts a change-request pin of the producer’s family; still refuses a bad panel there', async () => {
      const cr = await createCrWithBranch(
        { repositoryId: REPO, title: 'Pinned reviewers', requirements: 'x' },
        'tester',
      );
      const pin = { activityType: 'code_review_l3', scopeLevel: 'change_request', scopeId: cr.id };
      // The CR inherits the repository's Claude developer, so the same pin at the repository is
      // refused.
      await refusedForFamily({ ...reviewer, agentId: AGENTS.claudeB }, /both are model family/);

      const single = await put({ ...pin, agentId: AGENTS.claudeB });
      expect(single.status).toBe(200);
      expect(single.body.data).toMatchObject({ scopeLevel: 'change_request', scopeId: cr.id });
      const panel = await put({
        ...pin,
        agentId: AGENTS.claudeB,
        panelMemberIds: [AGENTS.claudeB, AGENTS.claudeC],
      });
      expect(panel.status).toBe(200);
      expect(panel.body.data.panelMemberIds).toEqual([AGENTS.claudeB, AGENTS.claudeC]);

      const onePinned = await put({
        ...pin,
        agentId: AGENTS.claudeB,
        panelMemberIds: [AGENTS.gptA],
      });
      expect(onePinned.status).toBe(422);
      expect(onePinned.body.error.code).toBe('PANEL_REFUSED');
    });
  });
});
