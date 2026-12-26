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
import { linkEffort } from '../../../core/domain/subscriptions/chain.js';
import type { SkippedLink } from '../../../core/domain/subscriptions/errors.js';

export function resolveLinks(
  fallbacks: readonly SubscriptionLink[],
  // The run's caps; absent on a legacy context, which reads the setting defaults.
  caps?: HeadlessRunCaps,
): { links: SubscriptionRunLink[]; unresolved: SkippedLink[] } {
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
      effort: linkEffort(link.effort, profile.harness),
      maxTurns,
      maxTurnsSetting: maxTurnsSettingOf(profile),
      ...(profile.maxBudgetUsd !== null && { maxBudgetUsd: profile.maxBudgetUsd }),
      ...(profile.taskBudgetTokens !== null && { taskBudgetTokens: profile.taskBudgetTokens }),
      family: harnessCapabilities(profile.harness).family,
    });
  }
  return { links, unresolved };
}
