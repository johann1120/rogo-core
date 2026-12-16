// Which links of a subscription chain may run a step (_plans/subscription-fallback/design.md,
// D5). Pure: the gate hands in each link's subscription as it stands, whether
// its harness has a login, the producer families to keep away from, whether
// the run is read-only, and the clock. Rule 6 — a free slot — is the gate's:
// it tries the usable links in order and moves on from a busy one (Q1).
//
// Each link, in order:
//   1. its subscription is disabled (or has no row)        → `disabled`
//      its harness has no login                            → `needs_login`
//   2. it is cooling down (the whole plan, or this model)  → `cooldown`
//   3. its usage left is at or below the threshold         → `low_usage` (the last link too, Q3)
//   4. its family must not review this producer            → `same_family_as_producer`
//   5. the run is look-only, its harness cannot hold it (`checked`) and the
//      run carries no copy of the worktree to run it in   → `not_read_only`
//      (Q11, narrowed by codex-look-only-steps.md: only the executor hands a
//      copy in, so the feature headless runs and the headless intake keep a
//      `checked` harness off as before; a run with no tool at all is not
//      look-only here — the gate passes it as a writer, `isToolless`)

import type {
  HarnessId,
  ReadOnlyHold,
} from '../../../../agent-execution/core/domain/execution-profile.js';
import type { SkippedLink } from './errors.js';
import type { SubscriptionRecord } from './subscription.js';
import { fullestWindow, percentLeft } from './usage.js';

export interface ChainLink {
  // 0 = the main.
  readonly index: number;
  readonly harness: HarnessId;
  readonly model: string;
  readonly family: string | null;
  // How the harness keeps a look-only run from writing (D2): `held` by its
  // own surface, or `checked` by Rogo in a copy of the worktree.
  readonly readOnly: ReadOnlyHold;
}

export interface LinkSubscription {
  // Null: this environment has no row for the harness.
  readonly subscription: SubscriptionRecord | null;
  readonly loggedIn: boolean;
}

export interface ChoiceInput {
  readonly links: readonly ChainLink[];
  readonly stateOf: (harness: HarnessId) => LinkSubscription;
  readonly now: Date;
  readonly excludeFamilies?: readonly string[];
  readonly readOnly?: boolean;
  // The run carries a copy of the worktree for a `checked` link to work in
  // (`SubscriptionRunContext.lookOnlyCopy`).
  readonly lookOnlyCopy?: boolean;
}

export interface Choice {
  // In chain order: the links the gate may try for a slot.
  readonly usable: readonly ChainLink[];
  readonly skipped: readonly SkippedLink[];
}

function iso(at: Date): string {
  return at.toISOString();
}

// Why `link` is passed over, or null when it may run.
export function skipOf(link: ChainLink, input: ChoiceInput): SkippedLink | null {
  const { subscription, loggedIn } = input.stateOf(link.harness);
  const skip = (reason: SkippedLink['reason'], detail: string): SkippedLink => ({
    harness: link.harness,
    model: link.model,
    reason,
    detail,
  });
  if (subscription?.enabled !== true) return skip('disabled', 'disabled');
  if (!loggedIn) return skip('needs_login', 'needs login');
  const { cooldown } = subscription;
  if (
    cooldown !== null &&
    cooldown.until.getTime() > input.now.getTime() &&
    (cooldown.model === null || cooldown.model === link.model)
  ) {
    return skip(
      'cooldown',
      cooldown.reason === 'needs_login'
        ? 'cooldown: needs login (log in again and clear it)'
        : `cooldown: ${cooldown.reason} until ${iso(cooldown.until)}`,
    );
  }
  const left = percentLeft(subscription.usage, link.model, input.now);
  if (left !== null && left <= subscription.minPercentLeft) {
    const fullest = fullestWindow(subscription.usage, link.model, input.now);
    const resets = fullest?.resetsAt == null ? '' : `, resets ${iso(fullest.resetsAt)}`;
    return skip('low_usage', `low usage: ${String(Math.round(left))}% left${resets}`);
  }
  if (link.family !== null && (input.excludeFamilies ?? []).includes(link.family)) {
    return skip('same_family_as_producer', `same family as the producer (${link.family})`);
  }
  if (input.readOnly === true && link.readOnly === 'checked' && input.lookOnlyCopy !== true) {
    return skip('not_read_only', 'cannot hold a read-only run in the container');
  }
  return null;
}

export function chooseLinks(input: ChoiceInput): Choice {
  const usable: ChainLink[] = [];
  const skipped: SkippedLink[] = [];
  for (const link of input.links) {
    const skip = skipOf(link, input);
    if (skip === null) usable.push(link);
    else skipped.push(skip);
  }
  return { usable, skipped };
}
