// The subscription chain the agent form builds (_plans/subscription-fallback/design.md, D4, R3):
// on a headless agent of a subscription harness (Claude Code, Codex, Grok — a harness that owns
// its model access and signs in with a plan), up to two fallbacks, each a headless catalog profile
// on a subscription harness and the effort it runs at. The api checks every rule again on save;
// this offers only what would pass.

import {
  type Effort,
  type ExecutionProfileDto,
  type HarnessCapabilitiesDto,
  MAX_SUBSCRIPTION_FALLBACKS,
  type SubscriptionLink,
} from '@rogo/api-schemas';

export function isSubscriptionHarness(caps: HarnessCapabilitiesDto | undefined): boolean {
  return caps !== undefined && !caps.routed && caps.authModes.includes('subscription');
}

// The profiles a fallback may name: headless, on a subscription harness.
export function linkProfiles(
  profiles: readonly ExecutionProfileDto[],
  harnesses: readonly HarnessCapabilitiesDto[],
): ExecutionProfileDto[] {
  return profiles.filter(
    (p) =>
      p.mode === 'headless' &&
      p.model !== null &&
      isSubscriptionHarness(harnesses.find((h) => h.id === p.harness)),
  );
}

function keyOf(profile: { harness: string; model: string | null }): string {
  return `${profile.harness}/${profile.model ?? ''}`;
}

// The efforts a link's harness takes.
export function linkEfforts(
  profile: ExecutionProfileDto | undefined,
  harnesses: readonly HarnessCapabilitiesDto[],
): readonly Effort[] {
  return harnesses.find((h) => h.id === profile?.harness)?.efforts ?? [];
}

export interface ChainState {
  // The links kept, in order: each names a profile still offered, at an effort
  // its harness takes, and repeats neither the main nor another link.
  readonly links: readonly SubscriptionLink[];
  // What the "add" list offers now.
  readonly choices: readonly ExecutionProfileDto[];
}

export function chainState(
  main: ExecutionProfileDto | null,
  picked: readonly SubscriptionLink[],
  profiles: readonly ExecutionProfileDto[],
  harnesses: readonly HarnessCapabilitiesDto[],
): ChainState {
  if (main?.mode !== 'headless') return { links: [], choices: [] };
  if (!isSubscriptionHarness(harnesses.find((h) => h.id === main.harness))) {
    return { links: [], choices: [] };
  }
  const offered = linkProfiles(profiles, harnesses);
  const seen = new Set([keyOf(main)]);
  const links: SubscriptionLink[] = [];
  for (const link of picked) {
    const profile = offered.find((p) => p.id === link.profile);
    if (profile === undefined || seen.has(keyOf(profile))) continue;
    if (links.length >= MAX_SUBSCRIPTION_FALLBACKS) break;
    seen.add(keyOf(profile));
    const efforts = linkEfforts(profile, harnesses);
    const effort = efforts.includes(link.effort) ? link.effort : (profile.effort ?? efforts[0]);
    if (effort === undefined) continue;
    links.push({ profile: link.profile, effort });
  }
  const choices =
    links.length >= MAX_SUBSCRIPTION_FALLBACKS ? [] : offered.filter((p) => !seen.has(keyOf(p)));
  return { links, choices };
}

// A new link on `profile` at the profile's own effort.
export function linkFor(profile: ExecutionProfileDto): SubscriptionLink | null {
  return profile.effort === null ? null : { profile: profile.id, effort: profile.effort };
}
