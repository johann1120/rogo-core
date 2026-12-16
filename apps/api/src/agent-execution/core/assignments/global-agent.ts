// The agent the global assignment names for one activity type, with no repository to resolve
// through (`IEffectiveAgentResolver` needs one): what an analysis no customer owns runs on
// (_plans/tech-debt-from-retros/top-improvements-tool.md, 2.5). The row in force at `global`, by
// the one precedence rule (`pickAlongChain`); null when there is none or it names no agent.

import { getActivityAssignmentService } from '../ports/ActivityAssignmentService.port.js';
import { pickAlongChain } from './resolve-effective-for-scope.js';

const GLOBAL = [{ scopeLevel: 'global' as const, scopeId: null }];

export async function globalAgentFor(activityType: string): Promise<string | null> {
  const rows = await getActivityAssignmentService().listByScopeRefs(GLOBAL);
  const row = pickAlongChain(
    rows.filter((r) => r.activityType === activityType),
    GLOBAL,
  );
  return row?.agentId ?? null;
}
