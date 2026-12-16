import type { HarnessId } from '../../../agent-execution/core/domain/execution-profile.js';
import { percentLeft } from '../../../models/core/domain/subscriptions/usage.js';
import type {
  ISubscriptionStore,
  SubscriptionStateView,
} from '../../../models/core/ports/SubscriptionStore.port.js';
import type { ReadinessOutcome } from '../domain/system-status.js';
import type { IReadinessCheck } from '../ports/ReadinessCheck.port.js';

// "Can the subscriptions run what is assigned to them?"
// (_plans/subscription-fallback/design.md, D11).
//
// NON-BLOCKING, like the providers check: a subscription that cannot run parks
// the steps on it, naming it, while everything else runs on. It fails only on
// what parks a step here and needs the operator: an enabled subscription that
// an assigned agent runs on — as its main or as a fallback — with no login on
// this box, or cooling down for its login. A plan cooling down after it ran
// out, one low on usage and one disabled are listed without failing: each is
// a state the subscription leaves by itself or by the operator's choice. A
// subscription no assigned agent runs on is listed and never fails, so an
// environment that does not use Codex is not told every page that it is not
// logged in.
const ACCOUNT_WINDOWS = '';

export interface SubscriptionsReadinessDeps {
  readonly store: Pick<ISubscriptionStore, 'list'>;
  readonly hasLogin: (harness: HarnessId) => Promise<boolean>;
  // The subscription harnesses an agent named by an assignment runs on, as
  // its main or a fallback.
  readonly inUse: () => Promise<ReadonlySet<HarnessId>>;
  readonly now?: () => Date;
}

interface Line {
  readonly failing: boolean;
  readonly text: string;
}

export class SubscriptionsReadinessCheck implements IReadinessCheck {
  readonly id = 'subscriptions';
  readonly title = 'Subscriptions can run';
  readonly blocking = false;

  constructor(private readonly deps: SubscriptionsReadinessDeps) {}

  async run(): Promise<ReadinessOutcome> {
    const [rows, inUse] = await Promise.all([this.deps.store.list(), this.deps.inUse()]);
    if (rows.length === 0) return { passed: true, detail: 'no subscription rows' };
    const now = this.deps.now?.() ?? new Date();
    const lines = await Promise.all(
      rows
        .toSorted((a, b) => a.harness.localeCompare(b.harness))
        .map((row) => this.lineFor(row, inUse.has(row.harness), now)),
    );
    const failing = lines.filter((line) => line.failing);
    // What fails first: the banner shows this one line, and the rest is context.
    const detail = [...failing, ...lines.filter((line) => !line.failing)]
      .map((line) => line.text)
      .join('; ');
    return {
      passed: failing.length === 0,
      detail,
      ...(failing.length > 0 && { fix: { label: 'Subscriptions', href: '/subscriptions' } }),
    };
  }

  private async lineFor(row: SubscriptionStateView, used: boolean, now: Date): Promise<Line> {
    const name = row.harness;
    if (!row.enabled) return { failing: false, text: `${name}: disabled` };
    // A cooldown whose time has passed holds nothing back.
    const cooldown =
      row.cooldown !== null && row.cooldown.until.getTime() > now.getTime() ? row.cooldown : null;
    if (cooldown?.reason === 'needs_login') {
      return {
        failing: used,
        text: `${name}: needs login (cooling down until ${cooldown.until.toISOString()})`,
      };
    }
    if (!(await this.deps.hasLogin(row.harness))) {
      const unused = used ? '' : ' (no assigned agent runs on it)';
      return { failing: used, text: `${name}: no login on this box${unused}` };
    }
    if (cooldown !== null) {
      const what = cooldown.model === null ? '' : `${cooldown.model} `;
      return {
        failing: false,
        text: `${name}: ${what}${cooldown.reason} until ${cooldown.until.toISOString()}`,
      };
    }
    const left = percentLeft(row.usage, ACCOUNT_WINDOWS, now);
    if (left !== null && left <= row.minPercentLeft) {
      return {
        failing: false,
        text: `${name}: ${String(left)} % left (stops at ${String(row.minPercentLeft)} %)`,
      };
    }
    return { failing: false, text: `${name}: available` };
  }
}
