// An agent's subscription chain (_plans/subscription-fallback/design.md, D4):
// the row's own profile and effort is the main; up to two `{profile, effort}`
// links follow it, each a catalog profile on a subscription harness. A run
// moves along the chain when its subscription is used up, down or cooling off
// (D5, D6). Families may differ — crossing vendors is the point; independence
// is decided at run time (D9).
//
// Each link runs its OWN profile's model and caps: `maxTurns` means model turns
// on Claude and tool calls over ACP, so a cap copied from the main would mean
// something else on the next harness. Only the mode and the permission mode are
// the row's, for every link.

import { EFFORT_RUNGS, type SubscriptionLink } from '@rogo/api-schemas';

import {
  type Effort,
  type HarnessId,
  harnessCapabilities,
} from '../../../../agent-execution/core/domain/execution-profile.js';
import {
  executionProfile,
  isKnownProfile,
} from '../../../../agent-execution/core/domain/profile-catalog.js';
import { isSubscriptionHarness, subscriptionHarnesses } from './subscription.js';

export type { SubscriptionLink } from '@rogo/api-schemas';

// A chain read from storage: what parses is kept, in order; the rest is left
// out. A write refuses what is malformed; a read never throws for it.
export function parseSubscriptionLinks(raw: unknown): SubscriptionLink[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item: unknown) => {
    if (typeof item !== 'object' || item === null) return [];
    const { profile, effort } = item as { profile?: unknown; effort?: unknown };
    if (typeof profile !== 'string' || profile === '') return [];
    if (typeof effort !== 'string' || !(EFFORT_RUNGS as readonly string[]).includes(effort)) {
      return [];
    }
    return [{ profile, effort: effort as Effort }];
  });
}

export interface ChainMain {
  readonly harness: HarnessId;
  readonly mode: string | null;
  readonly model: string | null;
  readonly modelEntryId: string | null;
  readonly fallbackEntryIds: readonly string[];
}

function subscriptionHarness(harness: HarnessId): boolean {
  return isSubscriptionHarness(harnessCapabilities(harness));
}

// Why a chain cannot be saved on this agent, or null when it can (D4).
export function chainRefusal(main: ChainMain, links: readonly SubscriptionLink[]): string | null {
  if (links.length === 0) return null;
  if (links.length > 2) return 'A subscription chain holds at most two fallbacks.';
  if (main.mode !== 'headless') {
    return 'Only a headless agent takes a subscription chain: hosted chats are not chained (Q2).';
  }
  if (!subscriptionHarness(main.harness)) {
    return `Harness '${main.harness}' runs on no subscription: a subscription chain starts on Claude Code, Codex or Grok.`;
  }
  if (main.modelEntryId !== null || main.fallbackEntryIds.length > 0) {
    return 'A subscription chain and a model-entry chain do not mix: an agent fails over along one.';
  }
  const seen = new Set([`${main.harness}/${main.model ?? ''}`]);
  for (const link of links) {
    const refusal = linkRefusal(link, main.mode, seen);
    if (refusal !== null) return refusal;
  }
  return null;
}

// Why one link cannot follow, or null; `seen` holds every harness/model before
// it, and gains this one.
function linkRefusal(link: SubscriptionLink, mode: string, seen: Set<string>): string | null {
  if (!isKnownProfile(link.profile)) {
    return `Unknown execution profile '${link.profile}' in the chain.`;
  }
  const profile = executionProfile(link.profile);
  if (!subscriptionHarness(profile.harness)) {
    return `Fallback '${link.profile}' is on harness '${profile.harness}', which runs on no subscription.`;
  }
  if (profile.mode !== mode) {
    return `Fallback '${link.profile}' runs '${String(profile.mode)}', not '${mode}' like the agent.`;
  }
  const efforts = harnessCapabilities(profile.harness).efforts;
  if (!efforts.includes(link.effort)) {
    return `Harness '${profile.harness}' cannot express effort '${link.effort}' (fallback '${link.profile}'). Supported: ${efforts.join(', ')}.`;
  }
  const key = `${profile.harness}/${profile.model ?? ''}`;
  if (seen.has(key)) {
    return `Fallback '${link.profile}' repeats ${profile.harness} ${String(profile.model)}, already in the chain.`;
  }
  seen.add(key);
  return null;
}

// The effort a link runs at: its own, raised to at least `xhigh` on an L3 run
// as the main's is (review-levels Phase 6), capped at the highest its harness
// takes — a raise never sends a harness an effort it cannot express (review
// #4).
export function linkEffort(own: Effort, raiseTo: Effort | null, harness: HarnessId): Effort {
  const efforts = harnessCapabilities(harness).efforts;
  const wanted =
    raiseTo !== null && EFFORT_RUNGS.indexOf(raiseTo) > EFFORT_RUNGS.indexOf(own) ? raiseTo : own;
  if (efforts.includes(wanted)) return wanted;
  const below = EFFORT_RUNGS.slice(0, EFFORT_RUNGS.indexOf(wanted)).filter((rung) =>
    efforts.includes(rung),
  );
  return below.at(-1) ?? own;
}

// The subscription harnesses an agent row runs on: its own, when it is one,
// and each fallback link's (D11 — what the readiness check counts as in use).
export function subscriptionHarnessesOf(harness: string, fallbacks: unknown): HarnessId[] {
  const subscriptions = new Set<string>(subscriptionHarnesses());
  const links = parseSubscriptionLinks(fallbacks)
    .filter((link) => isKnownProfile(link.profile))
    .map((link) => executionProfile(link.profile).harness);
  return [...new Set([harness, ...links])].filter((id): id is HarnessId => subscriptions.has(id));
}
