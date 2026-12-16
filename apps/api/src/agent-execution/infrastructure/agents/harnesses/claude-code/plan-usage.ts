// A `rate_limit_event` as a usage snapshot (_plans/subscription-fallback/design.md,
// D7; spike 2026-10-03, CLI 2.1.281). The CLI sends one at the first API
// response of a run and one more on each change; each carries the whole state.
//
//   - the windows: `unifiedWindows` (`five_hour`, `seven_day`, …), each a 0–1
//     `utilization` and an epoch-second `resetsAt`;
//   - a rejection names the window that refused (`rateLimitType`): a per-model
//     weekly window (`seven_day_opus`, `seven_day_sonnet`) counts for the run's
//     model only;
//   - overage (Q12): `isUsingOverage` (set only beside a rejection), or
//     `overageInUse`, or a rejection on the `overage` window itself.
//     `overageStatus: 'allowed'` alone is extra usage switched on and unused.

import type {
  UsageSnapshot,
  UsageWindow,
} from '../../../../../models/core/domain/subscriptions/subscription.js';
import type { SdkRateLimitInfo } from './sdk.js';

const MODEL_WINDOWS: ReadonlySet<string> = new Set(['seven_day_opus', 'seven_day_sonnet']);

function at(epochSeconds: number | undefined): Date | null {
  return epochSeconds === undefined ? null : new Date(epochSeconds * 1000);
}

function percent(utilization: number): number {
  return Math.round(utilization * 1000) / 10;
}

export function isOverage(info: SdkRateLimitInfo): boolean {
  return (
    info.isUsingOverage === true ||
    info.overageInUse === true ||
    (info.rateLimitType === 'overage' && info.status === 'rejected')
  );
}

// Whether the plan refused a request for a window of `model`'s — the whole
// account's, or this model's weekly one.
export function isWindowModel(rateLimitType: string | undefined): boolean {
  return rateLimitType !== undefined && MODEL_WINDOWS.has(rateLimitType);
}

// The named window's use: all of it on a rejection, else what the event says.
function usedOf(info: SdkRateLimitInfo): number | null {
  if (info.status === 'rejected') return 100;
  return info.utilization === undefined ? null : percent(info.utilization);
}

export function planUsageOf(
  info: SdkRateLimitInfo,
  model: string,
  observedAt: Date,
  overageSeen: boolean,
): UsageSnapshot {
  const windows: UsageWindow[] = [];
  for (const [name, w] of Object.entries(info.unifiedWindows ?? {})) {
    if (w?.utilization === undefined) continue;
    windows.push({ name, usedPercent: percent(w.utilization), resetsAt: at(w.resetsAt) });
  }
  const type = info.rateLimitType;
  if (type !== undefined && type !== 'overage' && !windows.some((w) => w.name === type)) {
    const used = usedOf(info);
    if (used !== null) {
      windows.push({
        name: type,
        usedPercent: used,
        resetsAt: at(info.resetsAt),
        ...(isWindowModel(type) && { model }),
      });
    }
  }
  return {
    windows,
    source: 'rate_limit_event',
    observedAt,
    overage: overageSeen || isOverage(info),
  };
}
