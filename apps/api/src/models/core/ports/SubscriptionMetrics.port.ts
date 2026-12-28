// The subscriptions on the worker's `/metrics` (_plans/subscription-fallback/design.md,
// D11), in the Prometheus text format, beside the activity counters and in the same
// way (`ActivityMetrics.port.ts`: no new dependency).
//
//   rogo_subscription_failover_total{from,to,reason}  counter — kept in this process,
//     where the gate runs; resets on restart, so read it with `increase()`.
//   rogo_subscription_percent_left{harness,window}    gauge — from the table at scrape
//     time, so a usage the api read (Refresh usage) shows too.
//   rogo_subscription_leases{harness,kind}            gauge — the live leases, from the
//     table, so the api's text-completion leases are counted with the worker's runs.
//
// Every label is bounded: harness ids, error classes, lease kinds, a plan's window
// names.

import type { HarnessId } from '../../../agent-execution/core/domain/execution-profile.js';
import type { ErrorClass } from '../domain/providers/errors.js';
import type { LeaseKind } from '../domain/subscriptions/subscription.js';

import type { SubscriptionStateView } from './SubscriptionStore.port.js';

export interface SubscriptionFailoverSample {
  readonly from: HarnessId;
  readonly to: HarnessId;
  readonly reason: ErrorClass;
}

const LEASE_KINDS: readonly LeaseKind[] = [
  'headless',
  'text',
  'usage_probe',
  'analysis',
  'judge',
  'question',
];

const failovers = new Map<string, { sample: SubscriptionFailoverSample; count: number }>();

/** One run moved from one link to the next. Called by the gate; never throws. */
export function observeSubscriptionFailover(sample: SubscriptionFailoverSample): void {
  const key = `${sample.from} ${sample.to} ${sample.reason}`;
  const entry = failovers.get(key);
  if (entry === undefined) failovers.set(key, { sample, count: 1 });
  else entry.count += 1;
}

// A label value escapes `\`, `"` and newline (the exposition format).
function escapeLabel(value: string): string {
  return value
    .replaceAll('\\', String.raw`\\`)
    .replaceAll('"', String.raw`\"`)
    .replaceAll('\n', String.raw`\n`);
}

function block(name: string, type: string, help: string, samples: readonly string[]): string[] {
  return samples.length === 0
    ? []
    : [`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, ...samples];
}

function failoverSamples(): string[] {
  return [...failovers.values()].map(
    ({ sample, count }) =>
      `rogo_subscription_failover_total{from="${sample.from}",to="${sample.to}",reason="${sample.reason}"} ${String(count)}`,
  );
}

// A window whose reset has passed is full again, as the link choice reads it.
function percentLeftSamples(rows: readonly SubscriptionStateView[], now: Date): string[] {
  return rows.flatMap((row) =>
    (row.usage?.windows ?? []).map((window) => {
      const reset = window.resetsAt !== null && window.resetsAt.getTime() <= now.getTime();
      const left = reset ? 100 : Math.max(0, 100 - window.usedPercent);
      return `rogo_subscription_percent_left{harness="${row.harness}",window="${escapeLabel(window.name)}"} ${String(left)}`;
    }),
  );
}

function leaseSamples(rows: readonly SubscriptionStateView[]): string[] {
  return rows.flatMap((row) =>
    LEASE_KINDS.map((kind) => {
      const held = row.leases.filter((lease) => lease.kind === kind).length;
      return `rogo_subscription_leases{harness="${row.harness}",kind="${kind}"} ${String(held)}`;
    }),
  );
}

/** The failovers this process saw, and the subscriptions as `rows` hold them. */
export function renderSubscriptionMetrics(
  rows: readonly SubscriptionStateView[],
  now: Date,
): string {
  const lines = [
    ...block(
      'rogo_subscription_failover_total',
      'counter',
      'Headless runs that moved to the next subscription link, by the link they left, the one they moved to and why.',
      failoverSamples(),
    ),
    ...block(
      'rogo_subscription_percent_left',
      'gauge',
      'Percent of a subscription plan window left, as last read; a window past its reset counts as full.',
      percentLeftSamples(rows, now),
    ),
    ...block(
      'rogo_subscription_leases',
      'gauge',
      'Live leases held on a subscription, by kind — runs counted against its max concurrent.',
      leaseSamples(rows),
    ),
  ];
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}

/** Tests only. */
export function resetSubscriptionMetrics(): void {
  failovers.clear();
}
