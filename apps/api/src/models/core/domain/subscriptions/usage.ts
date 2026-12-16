// How much of a plan is left, for one link (_plans/subscription-fallback/design.md,
// D5): 100 − the highest `usedPercent` among the windows that apply to it — the
// account's windows (five-hour, weekly) and the link model's own window when
// one is reported. A window whose reset has passed counts as unused. No
// snapshot at all is null: unknown counts as available.

import type { UsageSnapshot, UsageWindow } from './subscription.js';

// The windows that bind a run of `model` now: every account window, and the
// model's own; none whose reset has passed.
export function bindingWindows(usage: UsageSnapshot, model: string, now: Date): UsageWindow[] {
  return usage.windows.filter(
    (w) =>
      (w.model === undefined || w.model === model) &&
      (w.resetsAt === null || w.resetsAt.getTime() > now.getTime()),
  );
}

export function percentLeft(usage: UsageSnapshot | null, model: string, now: Date): number | null {
  if (usage === null) return null;
  const used = bindingWindows(usage, model, now).map((w) => w.usedPercent);
  return used.length === 0 ? 100 : Math.max(0, 100 - Math.max(...used));
}

// The fullest binding window — the one a low-usage skip names.
export function fullestWindow(
  usage: UsageSnapshot | null,
  model: string,
  now: Date,
): UsageWindow | null {
  if (usage === null) return null;
  const windows = bindingWindows(usage, model, now);
  return windows.reduce<UsageWindow | null>(
    (fullest, w) => (fullest === null || w.usedPercent > fullest.usedPercent ? w : fullest),
    null,
  );
}
