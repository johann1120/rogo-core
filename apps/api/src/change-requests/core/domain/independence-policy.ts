// The independence policy read from its settings (_plans/review-independence-setting.md):
// `review-and-ship.independence.l1|l2|l3`, one per assurance level. Kept apart from
// `independence.ts`, which the workflow bundle reaches and which must not import the settings
// declarations.

import { type FrozenSettings, frozenValue } from '../../../platform/core/domain/settings/frozen.js';
import {
  REVIEW_INDEPENDENCE_L1,
  REVIEW_INDEPENDENCE_L2,
  REVIEW_INDEPENDENCE_L3,
} from '../../../platform/core/domain/settings/review-and-ship.js';
import type { Setting } from '../../../platform/core/domain/settings/setting.js';
import type { AssuranceLevel } from './assurance-level.js';
import type { IndependencePolicy, IndependenceRequirement } from './independence.js';

// The setting that decides each level.
export const INDEPENDENCE_SETTINGS: Readonly<Record<AssuranceLevel, Setting<'enum'>>> = {
  1: REVIEW_INDEPENDENCE_L1,
  2: REVIEW_INDEPENDENCE_L2,
  3: REVIEW_INDEPENDENCE_L3,
};

const REQUIREMENTS: ReadonlySet<string> = new Set(['none', 'agent', 'family']);

function asRequirement(value: string): IndependenceRequirement {
  return REQUIREMENTS.has(value) ? (value as IndependenceRequirement) : 'none';
}

// The policy from values read setting by setting — a change request's frozen ones, or a scope's.
export async function independencePolicyOf(
  read: (setting: Setting<'enum'>) => string | Promise<string>,
): Promise<IndependencePolicy> {
  return {
    1: asRequirement(await read(INDEPENDENCE_SETTINGS[1])),
    2: asRequirement(await read(INDEPENDENCE_SETTINGS[2])),
    3: asRequirement(await read(INDEPENDENCE_SETTINGS[3])),
  };
}

// The policy a change request runs with: its frozen values, or the defaults.
export function independencePolicyFromFrozen(
  frozen: FrozenSettings | null,
): Promise<IndependencePolicy> {
  return independencePolicyOf((setting) => frozenValue(frozen, setting));
}
