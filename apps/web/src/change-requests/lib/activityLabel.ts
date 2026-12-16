// A step's on-screen name comes from the activity roster (`Activity.displayName`,
// carried on the snapshot as `activities`) — never from the slug. One lookup,
// built once per snapshot, used by every card, rail row and graph node.

import type { CrSnapshot } from './snapshotTypes';

export type ActivityLabels = ReadonlyMap<string, string>;

export function activityLabels(snapshot: Pick<CrSnapshot, 'activities'>): ActivityLabels {
  return new Map(snapshot.activities.map((a) => [a.activityType, a.displayName]));
}

// The roster is seeded and complete, so a miss is a snapshot from before the
// roster shipped: humanize the slug rather than print it raw.
export function activityLabel(labels: ActivityLabels, activityType: string): string {
  return labels.get(activityType) ?? activityType.replaceAll('_', ' ');
}
