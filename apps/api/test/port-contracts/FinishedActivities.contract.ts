import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import type {
  ChangeHistory,
  FinishedActivities,
  FinishedActivity,
} from '../../src/change-requests/core/ports/FinishedActivities.port.js';

export interface ContractChange {
  id: string;
  history: ChangeHistory;
}

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 1, 10, minutes)).toISOString();

function activity(
  station: FinishedActivity['station'],
  activityType: string,
  over: Partial<FinishedActivity> = {},
): FinishedActivity {
  return {
    station,
    activityType,
    phaseNumber: null,
    outcome: 'done',
    rounds: 1,
    startedAt: null,
    finishedAt: null,
    ...over,
  };
}

const skipped = { outcome: 'skipped', rounds: 0 } as const;

export function contractChanges(): ContractChange[] {
  return [
    {
      id: randomUUID(),
      history: {
        ending: 'open',
        startedAt: at(-2),
        running: {
          station: 'build',
          activityType: 'phase_planner',
          phaseNumber: 3,
          rounds: 1,
          startedAt: at(12),
        },
        activities: [
          activity('design', 'design_triage', { startedAt: at(0), finishedAt: at(1) }),
          activity('design', 'solution_architect', {
            rounds: 2,
            startedAt: at(1),
            finishedAt: at(3),
          }),
          activity('design', 'detailed_design', skipped),
          activity('design_review', 'design_review_l2', {
            rounds: 2,
            startedAt: at(2),
            finishedAt: at(4),
          }),
          activity('design_review', 'detailed_design_review_l1', skipped),
          activity('plan', 'release_planner', { startedAt: at(4), finishedAt: at(5) }),
          activity('plan_review', 'plan_review_l2', { startedAt: at(5), finishedAt: null }),
          activity('build', 'developer', {
            phaseNumber: 1,
            startedAt: at(6),
            finishedAt: at(9),
          }),
          activity('build', 'local_verification', {
            phaseNumber: 1,
            startedAt: at(7),
            finishedAt: at(8),
          }),
          activity('build', 'developer', {
            phaseNumber: 2,
            outcome: 'failed',
            startedAt: at(10),
            finishedAt: at(11),
          }),
        ],
      },
    },
    {
      id: randomUUID(),
      history: {
        ending: 'completed',
        startedAt: null,
        running: null,
        activities: [
          activity('final_review', 'cr_closer', { startedAt: at(20), finishedAt: at(21) }),
        ],
      },
    },
    {
      id: randomUUID(),
      history: { ending: 'cancelled', activities: [], startedAt: null, running: null },
    },
    {
      id: randomUUID(),
      history: {
        ending: 'open',
        startedAt: at(0),
        activities: [],
        running: {
          station: 'design',
          activityType: 'solution_architect',
          phaseNumber: null,
          rounds: 1,
          startedAt: at(1),
        },
      },
    },
  ];
}

export function describeFinishedActivities(
  name: string,
  setup: (changes: readonly ContractChange[]) => FinishedActivities,
) {
  describe(`FinishedActivities — ${name}`, () => {
    const changes = contractChanges();
    let port: FinishedActivities;
    beforeAll(() => {
      port = setup(changes);
    });

    it('answers several change requests at once and leaves out one it does not know', async () => {
      const ids = changes.map((change) => change.id);
      const found = await port.of([...ids, randomUUID(), ...ids]);
      expect([...found.keys()].toSorted((a, b) => a.localeCompare(b))).toEqual(
        ids.toSorted((a, b) => a.localeCompare(b)),
      );
      expect(await port.of([])).toEqual(new Map());
    });

    it('gives each finished activity its outcome, rounds and times, in station order', async () => {
      const [first, second, third] = changes;
      if (!first || !second || !third) throw new Error('three changes');
      const found = await port.of([first.id, second.id, third.id]);
      expect(found.get(first.id)).toEqual(first.history);
      expect(found.get(second.id)).toEqual(second.history);
      expect(found.get(third.id)).toEqual(third.history);
    });

    it('keeps a skipped step apart from a finished one, and leaves out what still runs', async () => {
      const [first] = changes;
      if (!first) throw new Error('a change');
      const { activities } = (await port.of([first.id])).get(first.id) ?? { activities: [] };
      const outcomes = activities.map((entry) => `${entry.activityType}:${entry.outcome}`);
      expect(outcomes).toContain('detailed_design:skipped');
      expect(outcomes).toContain('solution_architect:done');
      expect(outcomes).toContain('developer:failed');
      expect(outcomes.some((entry) => entry.startsWith('phase_planner'))).toBe(false);
      expect(
        activities.find((entry) => entry.activityType === 'plan_review_l2')?.finishedAt,
      ).toBeNull();
    });

    it('reports actual start independently of finished or still running activities', async () => {
      const [, completed, , first] = changes;
      if (!completed || !first) throw new Error('missing change');
      const found = await port.of([completed.id, first.id]);
      expect(found.get(first.id)).toEqual(first.history);
      expect(found.get(completed.id)?.startedAt).toBeNull();
    });

    it('hands out a copy', async () => {
      const [first] = changes;
      if (!first) throw new Error('a change');
      const read = (await port.of([first.id])).get(first.id);
      read?.activities.splice(0);
      expect((await port.of([first.id])).get(first.id)?.activities).toHaveLength(
        first.history.activities.length,
      );
    });
  });
}
