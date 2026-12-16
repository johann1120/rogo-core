// An agent's subscription fallbacks, resolved to what each link runs
// (_plans/subscription-fallback/design.md, D4, D6): the link profile's own
// model and budgets, its turn cap from the run's caps in the unit the link's
// harness counts (`effectiveMaxTurns`, _plans/agent-run-caps-as-settings.md 2.2)
// — model turns on Claude and tool calls over ACP, so a cap copied from the main
// would mean something else on the next harness — and its effort, raised for an
// L3 run as the main's is and capped at what its harness takes (review #4). A
// profile gone from the catalog, or one naming no model, is passed over by name
// (`unknown_profile`).

import type { SubscriptionLink } from '@rogo/api-schemas';
import type { HeadlessRunCaps } from '../../../../agent-execution/core/domain/agent.js';
import { harnessCapabilities } from '../../../../agent-execution/core/domain/execution-profile.js';
import {
  executionProfile,
  isKnownProfile,
} from '../../../../agent-execution/core/domain/profile-catalog.js';
import {
  effectiveMaxTurns,
  maxTurnsSettingOf,
} from '../../../../agent-execution/core/domain/run-caps.js';
import type { SubscriptionRunLink } from '../../../../agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { toldAssuranceLevel } from '../../../../change-requests/core/domain/assurance-level.js';
import { linkEffort } from '../../../core/domain/subscriptions/chain.js';
import type { SkippedLink } from '../../../core/domain/subscriptions/errors.js';

export function resolveLinks(
  fallbacks: readonly SubscriptionLink[],
  stepParameters: Record<string, unknown>,
  // The run's caps; absent on a legacy context, which reads the setting defaults.
  caps?: HeadlessRunCaps,
): { links: SubscriptionRunLink[]; unresolved: SkippedLink[] } {
  const raise = toldAssuranceLevel(stepParameters) === 3 ? 'xhigh' : null;
  const links: SubscriptionRunLink[] = [];
  const unresolved: SkippedLink[] = [];
  for (const [i, link] of fallbacks.entries()) {
    const profile = isKnownProfile(link.profile) ? executionProfile(link.profile) : null;
    const maxTurns = profile === null ? null : effectiveMaxTurns(profile, caps);
    if (profile?.model == null || maxTurns === null) {
      unresolved.push({
        harness: profile?.harness ?? 'unknown',
        model: link.profile,
        reason: 'unknown_profile',
        detail: `no profile '${link.profile}' in the catalog`,
      });
      continue;
    }
    links.push({
      index: i + 1,
      harness: profile.harness,
      profile: link.profile,
      model: profile.model,
      effort: linkEffort(link.effort, raise, profile.harness),
      maxTurns,
      maxTurnsSetting: maxTurnsSettingOf(profile),
      ...(profile.maxBudgetUsd !== null && { maxBudgetUsd: profile.maxBudgetUsd }),
      ...(profile.taskBudgetTokens !== null && { taskBudgetTokens: profile.taskBudgetTokens }),
      family: harnessCapabilities(profile.harness).family,
    });
  }
  return { links, unresolved };
}
