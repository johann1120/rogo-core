// The CR snapshot's resolved agents carry the panel (_plans/review-panels.md 5.4): the step's
// agent is the panel's consolidator, `panelMemberIds` its members in order; a single agent's
// step carries none.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getActivityAssignmentService } from '../../src/agent-execution/core/ports/ActivityAssignmentService.port.js';
import { getCrSnapshotService } from '../../src/change-requests/core/ports/CrSnapshotService.port.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const MEMBER_A = '00000000-0000-4000-8000-0000000000a1';
const MEMBER_B = '00000000-0000-4000-8000-0000000000a2';
const CONSOLIDATOR = '00000000-0000-4000-8000-0000000000a3';

describe('the CR snapshot’s resolved agents', () => {
  let h: TestHarness;
  beforeEach(() => {
    h = buildTestApp();
    const base = h.store.agents.get(TEST_IDS.nullAgentId);
    if (!base) throw new Error('the harness seeds the null agent');
    for (const [id, name] of [
      [MEMBER_A, 'Member A'],
      [MEMBER_B, 'Member B'],
      [CONSOLIDATOR, 'Consolidator'],
    ] as const) {
      h.store.agents.set(id, { ...base, id, name });
    }
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('a panel row: the consolidator and the members in order; a single row: no members', async () => {
    const cr = await seedChangeRequest(h);
    await getActivityAssignmentService().upsert({
      activityType: 'design_review_l1',
      agentId: CONSOLIDATOR,
      scopeLevel: 'change_request',
      scopeId: cr.id,
      panelMemberIds: [MEMBER_B, MEMBER_A],
    });

    const snapshot = await getCrSnapshotService().getSnapshot(cr.id, null);
    const byType = new Map(snapshot?.resolvedAgents.map((r) => [r.activityType, r]));
    expect(byType.get('design_review_l1')).toEqual({
      activityType: 'design_review_l1',
      agentId: CONSOLIDATOR,
      agentName: 'Consolidator',
      scopeLevel: 'change_request',
      panelMemberIds: [MEMBER_B, MEMBER_A],
    });
    expect(byType.get('solution_architect')).toMatchObject({
      agentId: TEST_IDS.nullAgentId,
      scopeLevel: 'global',
      panelMemberIds: [],
    });
  });
});
