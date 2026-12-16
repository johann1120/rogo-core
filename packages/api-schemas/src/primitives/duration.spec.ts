// `formatDuration`'s contract (_plans/one-citation-reader-and-shared-helpers.md, 6.7): one function,
// each site's wording a named style. Every style's text over the copies' full input set is pinned
// by the Phase 0 baselines (apps/api `text-duration`, apps/web `duration`); this names each style's
// rule on the spans that tell it apart.

import { describe, expect, it } from 'vitest';
import { type DurationStyle, formatDuration } from './duration.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const at = (style: DurationStyle, ms: number): string => formatDuration(ms, { style });

describe('formatDuration', () => {
  it('reads a null span as the caller’s `none`', () => {
    expect(formatDuration(null, { style: 'compact', none: '—' })).toBe('—');
    expect(formatDuration(null, { style: 'minutesSeconds', none: '–' })).toBe('–');
  });

  it.each<[DurationStyle, number, string]>([
    ['compact', 499, '0s'],
    ['compact', 59_500, '1m 0s'],
    ['compact', HOUR + MINUTE + SECOND, '1h 1m'],
    ['compact', DAY, '24h 0m'],
    ['minutesSeconds', 59_499, '59s'],
    ['minutesSeconds', MINUTE + SECOND, '1m01s'],
    ['minutesSeconds', HOUR, '60m00s'],
    ['wait', 499, '0.5s'],
    ['wait', 9999, '10.0s'],
    ['wait', 10 * SECOND, '10s'],
    ['wait', 90 * SECOND, '1m30s'],
    ['clock', 1500, '00:00:02'],
    ['clock', DAY + HOUR + MINUTE + SECOND, '25:01:01'],
    ['seconds', 500, '1 s'],
    ['seconds', HOUR, '3600 s'],
    ['minutes', 29_999, '0 min'],
    ['minutes', 30 * SECOND, '1 min'],
    ['minutes', HOUR, '60 min'],
    ['secondsThenMinutes', 119_499, '119 s'],
    ['secondsThenMinutes', 119_500, '2 min'],
    ['decimalMinutes', 9999, '0.2'],
    ['decimalMinutes', 90 * SECOND, '1.5'],
    ['decimalMinutes', HOUR, '60'],
    ['prose', 29_999, 'under a minute'],
    ['prose', MINUTE, '1 minute'],
    ['prose', 119 * MINUTE, '119 minutes'],
    ['prose', 2 * HOUR, '2 hours'],
    ['prose', 48 * HOUR, '2 days'],
    ['daysOrHours', 0, '0 days'],
    ['daysOrHours', DAY, '1 day'],
    ['daysOrHours', HOUR, '1 hour'],
    ['daysOrHours', DAY + HOUR, '25 hours'],
    ['step', 59_499, '59s'],
    ['step', MINUTE, '1m'],
    ['step', MINUTE + SECOND, '1m1s'],
    ['step', DAY, '1440m'],
    ['toolCall', 999, '999ms'],
    ['toolCall', 1500, '1.5s'],
    ['session', 59_499, '59s'],
    ['session', MINUTE, '1m 0s'],
    ['session', HOUR, '60m 0s'],
    ['glance', 59_499, '59 s'],
    ['glance', MINUTE + 30 * SECOND, '1 min'],
    ['glance', HOUR, '1 h'],
    ['glance', HOUR + MINUTE, '1 h 1 min'],
    ['age', MINUTE - 1, 'just now'],
    ['age', HOUR - 1, '59 min'],
    ['age', HOUR + 30 * MINUTE, '1 h 30 min'],
    ['age', DAY, '1 day'],
    ['age', 2 * DAY, '2 days'],
    ['ago', MINUTE - 1, 'just now'],
    ['ago', MINUTE, '1 min ago'],
    ['ago', DAY, '1 day ago'],
    ['relative', MINUTE - 1, 'just now'],
    ['relative', 90 * SECOND, '2 min ago'],
    ['relative', DAY - 1, '24 h ago'],
    ['relative', DAY, 'yesterday'],
    ['relative', 7 * DAY, 'last week'],
    ['relative', 14 * DAY, '2 weeks ago'],
    ['relative', 30 * DAY, 'last month'],
    ['relative', 60 * DAY, '2 months ago'],
  ])('%s words %d ms as %j', (style, ms, text) => {
    expect(at(style, ms)).toBe(text);
  });

  it('keeps each style’s reading of a negative span', () => {
    // A clock a little ahead: some styles clamp to zero, the others keep the sign they always had.
    expect(at('step', -5 * SECOND)).toBe('0s');
    expect(at('glance', -5 * SECOND)).toBe('0 s');
    expect(at('age', -5 * SECOND)).toBe('just now');
    expect(at('relative', -5 * SECOND)).toBe('just now');
    expect(at('compact', -SECOND)).toBe('-1s');
    expect(at('session', -5 * SECOND)).toBe('-1m -5s');
    expect(at('toolCall', -5 * SECOND)).toBe('-5000ms');
    expect(at('minutes', -SECOND)).toBe('0 min');
  });
});
