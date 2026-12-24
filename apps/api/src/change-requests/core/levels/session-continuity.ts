import type { FrozenSettings } from '../../../platform/core/domain/settings/frozen.js';
import { frozenValue } from '../../../platform/core/domain/settings/frozen.js';
import {
  SESSION_ARCHITECT_DOER,
  SESSION_ARCHITECT_REVIEWER,
  SESSION_DETAILED_DESIGN_DOER,
  SESSION_DETAILED_DESIGN_REVIEWER,
  SESSION_DEVELOPER_DOER,
  SESSION_DEVELOPER_REVIEWER,
  SESSION_PLANNER_DOER,
  SESSION_PLANNER_REVIEWER,
} from '../../../platform/core/domain/settings/review-and-ship.js';
import type { Setting } from '../../../platform/core/domain/settings/setting.js';
import { LEVEL_REGISTRY } from './registry.js';

export type PairRole = 'doer' | 'reviewer';
export type RoundSessionMode = 'fresh' | 'resume';

type PairSettings = Readonly<Record<PairRole, Setting<'enum'>>>;

const SETTINGS: ReadonlyMap<string, PairSettings> = new Map<string, PairSettings>([
  ['architect', { doer: SESSION_ARCHITECT_DOER, reviewer: SESSION_ARCHITECT_REVIEWER }],
  [
    'detailed_design',
    { doer: SESSION_DETAILED_DESIGN_DOER, reviewer: SESSION_DETAILED_DESIGN_REVIEWER },
  ],
  ['planner', { doer: SESSION_PLANNER_DOER, reviewer: SESSION_PLANNER_REVIEWER }],
  ['developer', { doer: SESSION_DEVELOPER_DOER, reviewer: SESSION_DEVELOPER_REVIEWER }],
]);

export function sessionSettingOf(levelId: string, role: PairRole): Setting<'enum'> | undefined {
  const pair = SETTINGS.get(levelId);
  if (pair === undefined) return undefined;
  return role === 'doer' ? pair.doer : pair.reviewer;
}

export function pairRoleOf(activityType: string): { levelId: string; role: PairRole } | null {
  const doing = LEVEL_REGISTRY.levelOfDoer(activityType);
  if (doing !== undefined) return { levelId: doing.id, role: 'doer' };
  const reviewing = LEVEL_REGISTRY.levelOfReviewer(activityType);
  return reviewing === undefined ? null : { levelId: reviewing.id, role: 'reviewer' };
}

export function roundSessionModeOf(
  frozen: FrozenSettings | null,
  activityType: string,
): RoundSessionMode {
  const pair = pairRoleOf(activityType);
  const setting = pair === null ? undefined : sessionSettingOf(pair.levelId, pair.role);
  if (setting === undefined) return 'fresh';
  return frozenValue(frozen, setting) === 'resume' ? 'resume' : 'fresh';
}
