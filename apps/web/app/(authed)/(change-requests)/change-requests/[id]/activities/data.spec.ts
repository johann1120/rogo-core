// `buildLockedRuns` — which run locks a CR-level step's row on the CR's activities page: the
// step's latest completed run, by the agent that delivered it. A panel's step is delivered by
// its consolidator, so a member's run never locks the row (review-panels 5.1).

import type { Agent } from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';

import { panelConsolidator, panelMember, record } from '@/shared/lib/__fixtures__/snapshot';

import { buildLockedRuns } from './data';

// `data.ts` fetches on the server (`server-only`); only its pure part runs here.
vi.mock('@/shared/lib/serverFetch', () => ({ serverFetch: vi.fn() }));

const agents = [
  { id: 'agent-consolidator', name: 'Opus consolidator' },
  { id: 'agent-m1', name: 'Sonnet reviewer' },
  { id: 'agent-m2', name: 'Sol reviewer' },
  { id: 'agent-1', name: 'Planner' },
] as unknown as Agent[];

const stages = new Map<string, string | null>([
  ['design_review_l2', 'design'],
  ['release_planner', 'planning'],
  ['code_review_l2', 'implementation'],
]);

describe('buildLockedRuns', () => {
  it('locks a panel step on its consolidator’s run, never a member’s', () => {
    const m1 = panelMember('m1', 1, { activityType: 'design_review_l2' });
    const m2 = panelMember('m2', 1, {
      activityType: 'design_review_l2',
      // Finished after the consolidator's record: still not the step's run.
      completedAt: '2026-01-01T00:09:00Z',
    });
    const consolidator = panelConsolidator([m1, m2], 1, {
      activityType: 'design_review_l2',
      completedAt: '2026-01-01T00:05:00Z',
    });
    const locked = buildLockedRuns([m1, consolidator, m2], agents, stages);
    expect(locked.get('design_review_l2')).toMatchObject({
      agentName: 'Opus consolidator',
      completedAt: '2026-01-01T00:05:00Z',
    });
  });

  it('a panel whose members ran and whose consolidator did not locks nothing', () => {
    const locked = buildLockedRuns(
      [
        panelMember('m1', 1, { activityType: 'design_review_l2' }),
        panelMember('m2', 1, { activityType: 'design_review_l2', status: 'failed' }),
      ],
      agents,
      stages,
    );
    expect(locked.has('design_review_l2')).toBe(false);
  });

  it('a single agent’s run locks its row as before; an implementation step never does', () => {
    const locked = buildLockedRuns(
      [
        record({ activityType: 'release_planner', agentId: 'agent-1' }),
        record({ id: 'cr', activityType: 'code_review_l2', agentId: 'agent-1' }),
      ],
      agents,
      stages,
    );
    expect(locked.get('release_planner')?.agentName).toBe('Planner');
    expect(locked.has('code_review_l2')).toBe(false);
  });
});
