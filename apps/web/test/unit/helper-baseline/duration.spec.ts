// Durations in the web, as each copy words one fixed set of spans today (Phase 0, step 0.1 of
// _plans/one-citation-reader-and-shared-helpers.md; how a row works and how it changes later:
// ./baseline.ts). Phase 6.7 keeps one web `formatDuration` (`shared/lib/formatDuration.ts`) with
// each site's format as a named option; a deleted copy's row then calls it with that option.
//
// The spans: 0, under and at a second, the rounding edges of a second and a minute, a minute, an
// hour and a day and their neighbours, the day/week/month buckets of "ago", and a negative span (a
// clock a little ahead). A site that takes two timestamps reads a span as `start + ms`.
//
// Not rows here: wall-clock stamps (`formatDuration.ts:formatStamp`, `RedoPreview.tsx:when`,
// `RedoHost.tsx:judgementWords`, `ActedLog.tsx:ActedTime`, `local-time.tsx`), which word a time of
// day in the viewer's locale and timezone, not a span; `attentionWords.ts:msSince`, which computes
// the span `formatAge` words.

import { formatDuration as formatSpan } from '@rogo/api-schemas/primitives';
import { describe, expect, it } from 'vitest';

import { ageWords } from '../../../src/dispatch/components/dispatchWords';
import { formatAge, formatAgo } from '../../../src/dispatch/lib/inFlightWords';
import { formatDuration } from '../../../src/shared/lib/formatDuration';
import { formatUsageOrLegacy } from '../../../src/shared/lib/formatUsage';
import { baseline, type Cases, cut, site } from './baseline';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const SPANS: Cases<number> = {
  zero: 0,
  ms1: 1,
  ms499: 499,
  ms500: 500,
  ms999: 999,
  oneSecond: SECOND,
  s1_499: 1499,
  s1_5: 1500,
  s59: 59 * SECOND,
  s59_499: 59 * SECOND + 499,
  s59_5: 59 * SECOND + 500,
  oneMinute: MINUTE,
  m1s1: MINUTE + SECOND,
  m1s30: MINUTE + 30 * SECOND,
  m59s59: HOUR - SECOND,
  m59s59_5: HOUR - 500,
  oneHour: HOUR,
  h1m1: HOUR + MINUTE,
  h1m30: HOUR + 30 * MINUTE,
  h23m59: DAY - MINUTE,
  almostDay: DAY - 1,
  oneDay: DAY,
  day1h12: DAY + 12 * HOUR,
  twoDays: 2 * DAY,
  sixDays: 6 * DAY,
  sevenDays: 7 * DAY,
  thirteenDays: 13 * DAY,
  fourteenDays: 14 * DAY,
  twentyNineDays: 29 * DAY,
  thirtyDays: 30 * DAY,
  fiftyNineDays: 59 * DAY,
  sixtyDays: 60 * DAY,
  year: 365 * DAY,
  negative: -5 * SECOND,
};

const START = Date.UTC(2026, 9, 29, 9, 0, 0);
const iso = (ms: number): string => new Date(ms).toISOString();

const SRC = 'apps/web/src';
const FORMAT_DURATION = `${SRC}/shared/lib/formatDuration.ts:formatDuration`;
const TOOL_SECONDS = `${SRC}/agent-execution/components/agent-session/rows.tsx:seconds`;
const SESSION_ELAPSED = `${SRC}/agent-execution/components/agent-session/AgentSession.tsx:formatElapsed`;
const ACTIVITY_ELAPSED = `${SRC}/agent-execution/components/agent-session/ActivityLine.tsx:formatElapsed`;
const COST_LINE = `${SRC}/run-insights/components/run-retrospectives/RetrospectivesView.tsx:costLine`;
const RELATIVE = `${SRC}/shared/components/ui/relative-time.tsx:formatRelative`;

// Phase 6.7: the copies are `primitives`' `formatDuration` now, each with its site's style; a site
// that kept its name (`seconds`, `costLine`, `ageWords`, `formatAge`, `formatAgo`) still runs as
// itself, through the shared function.
const seconds = cut<(ms: number) => string>(TOOL_SECONDS, { formatDuration: formatSpan });
const costLine = cut<(cost: Record<string, unknown> | null) => string | null>(COST_LINE, {
  formatDuration: formatSpan,
  // The money's words (tokens-and-cost-everywhere 5.2); never reached here, the cost unknown.
  formatUsageOrLegacy,
});

// What `formatDuration` says when it has no span to measure.
const UNMEASURED: Cases<readonly [string | null, string | null, number | null]> = {
  noStart: [null, iso(START), START],
  runningNoClock: [iso(START), null, null],
  runningWithClock: [iso(START), null, START + 90 * SECOND],
  unparseableStart: ['not a time', iso(START), null],
  unparseableEnd: [iso(START), 'not a time', null],
};

const table = baseline('duration', [
  // A step's span, finished (two timestamps) and still running (against the caller's clock).
  site(FORMAT_DURATION, SPANS, (ms) => ({
    finished: formatDuration(iso(START), iso(START + ms), null),
    running: formatDuration(iso(START), null, START + ms),
  })),
  site(`${FORMAT_DURATION} (nothing to measure)`, UNMEASURED, ([startedAt, completedAt, nowMs]) =>
    formatDuration(startedAt, completedAt, nowMs),
  ),
  // A tool call's duration: "350ms", "1.5s".
  site(TOOL_SECONDS, SPANS, (ms) => seconds(ms)),
  site(SESSION_ELAPSED, SPANS, (ms) => formatSpan(ms, { style: 'session' })),
  site(ACTIVITY_ELAPSED, SPANS, (ms) => formatSpan(ms, { style: 'glance' })),
  // A retrospective's cost line with only its duration known: "12 s".
  site(COST_LINE, SPANS, (ms) =>
    costLine({ costUsd: null, tokensInput: null, tokensOutput: null, durationMs: ms, model: null }),
  ),
  site(`${SRC}/dispatch/components/dispatchWords.ts:ageWords`, SPANS, (ms) =>
    ageWords(iso(START), START + ms),
  ),
  site(`${SRC}/dispatch/features/in-flight/attentionWords.ts:formatAge`, SPANS, (ms) =>
    formatAge(ms),
  ),
  site(`${SRC}/dispatch/features/in-flight/attentionWords.ts:formatAgo`, SPANS, (ms) =>
    formatAgo(ms),
  ),
  // Worded over now − then, as `RelativeTime` calls it.
  site(RELATIVE, SPANS, (ms) => formatSpan(START + ms - START, { style: 'relative' })),
]);

describe('duration: every copy as it answers today', () => {
  it('stores exactly the sites of the table, each once', () => {
    expect(table.storedIds()).toEqual(table.ids());
  });

  for (const row of table.sites) {
    it(row.id, async () => {
      const { now, stored } = await table.outputs(row);
      expect(now).toEqual(stored);
    });
  }
});
