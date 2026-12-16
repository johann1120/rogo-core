// Sets a change request's frozen independence policy, or the policy at a settings scope, (_plans/review-independence-setting.md) for a
// spec that tests enforcement: the default demands nothing at any level. Merges into a snapshot the
// change request already froze, as an admin's override at its start would have.

import type { AssuranceLevel } from '../../src/change-requests/core/domain/assurance-level.js';
import type { IndependenceRequirement } from '../../src/change-requests/core/domain/independence.js';
import { INDEPENDENCE_SETTINGS } from '../../src/change-requests/core/domain/independence-policy.js';
import {
  GLOBAL_SCOPE,
  type SettingScope,
} from '../../src/platform/core/domain/settings/setting.js';
import { getFrozenSettings } from '../../src/platform/core/ports/FrozenSettings.port.js';
import { getSettings } from '../../src/platform/core/ports/Settings.port.js';
import { FakeFrozenSettings } from '../../src/shared/core/ports/__fakes__/FakeFrozenSettings.js';

// The strictest ladder, as the rule stood before it was a setting: none, agent, family.
export const STRICT_INDEPENDENCE: Readonly<Record<AssuranceLevel, IndependenceRequirement>> = {
  1: 'none',
  2: 'agent',
  3: 'family',
};

export async function freezeIndependence(
  changeRequestId: string,
  policy: Partial<Record<AssuranceLevel, IndependenceRequirement>> = STRICT_INDEPENDENCE,
): Promise<void> {
  const values: Record<string, string> = {};
  for (const [level, requirement] of Object.entries(policy)) {
    values[INDEPENDENCE_SETTINGS[Number(level) as AssuranceLevel].key] = requirement;
  }
  const frozen = getFrozenSettings();
  if (frozen instanceof FakeFrozenSettings) {
    const held = frozen.snapshots.get(changeRequestId) ?? {};
    frozen.snapshots.set(changeRequestId, Object.freeze({ ...held, ...values }));
    return;
  }
  await frozen.record(changeRequestId, values);
}

// Sets the independence policy as an admin's override at a settings scope (global by default),
// for a spec of the assignment save or the `assignments.independence` status.
export async function setIndependencePolicy(
  policy: Partial<Record<AssuranceLevel, IndependenceRequirement>> = STRICT_INDEPENDENCE,
  at: SettingScope = GLOBAL_SCOPE,
): Promise<void> {
  for (const [level, requirement] of Object.entries(policy)) {
    const setting = INDEPENDENCE_SETTINGS[Number(level) as AssuranceLevel];
    await getSettings().set(setting.key, at, requirement, 'test');
  }
}
