// How long something took, or how long ago it was, as text — the one duration formatter of the
// api, the web and the editor bridge (_plans/one-citation-reader-and-shared-helpers.md, 6.7).
// Zod-free (eslint.config.js). Each site's wording is a named `style` of this one function, not a
// function of its own; a site that measures its span from timestamps (the web's
// `shared/lib/formatDuration.ts`) measures, then calls this.
//
// Every style keeps the exact arithmetic of the copy it replaced, rounding and negative spans
// included, so its text did not change (the Phase 0 baselines `text-duration` and the web's
// `duration` pin each one).

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * The wordings, by name. Examples are for 0.5 s, 90 s and 1 h 1 min unless noted.
 *
 * - `compact` — `1s`, `1m 30s`, `1h 1m`: the two largest units (an MCP answer's "took").
 * - `minutesSeconds` — `1s`, `1m30s`, `61m01s`: minutes and padded seconds, no hours (timing tables).
 * - `wait` — `0.5s`, `1m30s`: tenths of a second under ten seconds, then `minutesSeconds`.
 * - `clock` — `00:00:01`, `00:01:30`, `01:01:00`: hours unbounded (`25:01:01`).
 * - `seconds` — `1 s`, `90 s`, `3660 s`: whole seconds only.
 * - `minutes` — `0 min`, `2 min`, `61 min`: whole minutes only.
 * - `secondsThenMinutes` — `1 s`, `90 s`, `61 min`: seconds below two minutes, then minutes.
 * - `decimalMinutes` — `0`, `1.5`, `61`: minutes to one decimal, a bare number.
 * - `prose` — `under a minute`, `2 minutes`, `61 minutes`; `2 hours` from two hours, `2 days`
 *   from two days.
 * - `daysOrHours` — whole days as `1 day` / `30 days`, anything else as rounded `hours`.
 * - `step` — `1s`, `1m30s`, `61m`: seconds dropped when zero, never negative (a step's run time).
 * - `toolCall` — `500ms`, `90.0s`: milliseconds under a second, then tenths of a second.
 * - `session` — `1s`, `1m 30s`, `61m 0s`: minutes and seconds, no hours.
 * - `glance` — `1 s`, `1 min`, `1 h 1 min`: the largest unit, hours with their minutes, never
 *   negative.
 * - `age` — `just now`, `1 min`, `1 h 1 min`, `3 days`: whole units, floored, under a minute is
 *   `just now`.
 * - `ago` — `age` followed by `ago`: `just now`, `1 min ago`, `1 h 1 min ago`.
 * - `relative` — `just now`, `2 min ago`, `1 h ago`, `yesterday`, `last week`, `2 weeks ago`,
 *   `last month`, `2 months ago`: rounded buckets.
 */
export type DurationStyle =
  | 'compact'
  | 'minutesSeconds'
  | 'wait'
  | 'clock'
  | 'seconds'
  | 'minutes'
  | 'secondsThenMinutes'
  | 'decimalMinutes'
  | 'prose'
  | 'daysOrHours'
  | 'step'
  | 'toolCall'
  | 'session'
  | 'glance'
  | 'age'
  | 'ago'
  | 'relative';

export interface DurationOptions {
  readonly style: DurationStyle;
}

export interface NullableDurationOptions extends DurationOptions {
  /** What a span that is not known (`null`) reads as, e.g. `–`. */
  readonly none: string;
}

/**
 * `ms` milliseconds as text, in the named `style`. A `null` span takes `none`, which a caller that
 * passes `null` must name.
 */
export function formatDuration(ms: number, options: DurationOptions): string;
export function formatDuration(ms: number | null, options: NullableDurationOptions): string;
export function formatDuration(
  ms: number | null,
  options: DurationOptions & { readonly none?: string },
): string {
  if (ms === null) return options.none ?? '';
  return worded(ms, options.style);
}

function worded(ms: number, style: DurationStyle): string {
  switch (style) {
    case 'compact': {
      return compact(ms);
    }
    case 'minutesSeconds': {
      return minutesSeconds(ms);
    }
    case 'wait': {
      return ms < 10 * SECOND ? `${(ms / SECOND).toFixed(1)}s` : minutesSeconds(ms);
    }
    case 'clock': {
      return clock(ms);
    }
    case 'seconds': {
      return `${String(Math.round(ms / SECOND))} s`;
    }
    case 'minutes': {
      return `${String(Math.round(ms / MINUTE))} min`;
    }
    case 'secondsThenMinutes': {
      const seconds = Math.round(ms / SECOND);
      return seconds < 120 ? `${String(seconds)} s` : `${String(Math.round(seconds / 60))} min`;
    }
    case 'decimalMinutes': {
      return String(Number((ms / MINUTE).toFixed(1)));
    }
    case 'prose': {
      return prose(ms);
    }
    case 'daysOrHours': {
      return daysOrHours(ms);
    }
    case 'step': {
      return step(ms);
    }
    case 'toolCall': {
      return ms < SECOND ? `${String(ms)}ms` : `${(ms / SECOND).toFixed(1)}s`;
    }
    case 'session': {
      const total = Math.round(ms / SECOND);
      const minutes = Math.floor(total / 60);
      return minutes === 0 ? `${String(total)}s` : `${String(minutes)}m ${String(total % 60)}s`;
    }
    case 'glance': {
      return glance(ms);
    }
    case 'age': {
      return age(ms);
    }
    case 'ago': {
      return ms < MINUTE ? 'just now' : `${age(ms)} ago`;
    }
    case 'relative': {
      return relative(ms);
    }
  }
}

function compact(ms: number): string {
  const seconds = Math.round(ms / SECOND);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  if (hours > 0) return `${String(hours)}h ${String(minutes)}m`;
  if (minutes > 0) return `${String(minutes)}m ${String(rest)}s`;
  return `${String(rest)}s`;
}

function minutesSeconds(ms: number): string {
  const s = Math.round(ms / SECOND);
  if (s < 60) return `${String(s)}s`;
  return `${String(Math.floor(s / 60))}m${String(s % 60).padStart(2, '0')}s`;
}

function clock(ms: number): string {
  const s = Math.round(ms / SECOND);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function prose(ms: number): string {
  const minutes = Math.round(ms / MINUTE);
  if (minutes < 1) return 'under a minute';
  if (minutes === 1) return '1 minute';
  if (minutes < 120) return `${String(minutes)} minutes`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${String(hours)} hours`;
  return `${String(Math.round(hours / 24))} days`;
}

function daysOrHours(ms: number): string {
  if (ms % DAY === 0) {
    const days = ms / DAY;
    return `${String(days)} ${days === 1 ? 'day' : 'days'}`;
  }
  const hours = Math.round(ms / HOUR);
  return `${String(hours)} ${hours === 1 ? 'hour' : 'hours'}`;
}

function step(ms: number): string {
  const secs = Math.max(0, Math.round(ms / SECOND));
  if (secs < 60) return `${String(secs)}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  if (rem === 0) return `${String(mins)}m`;
  return `${String(mins)}m${String(rem)}s`;
}

function glance(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / SECOND));
  if (seconds < 60) return `${String(seconds)} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${String(minutes)} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(rest)} min`;
}

function age(ms: number): string {
  if (ms < MINUTE) return 'just now';
  if (ms < HOUR) return `${String(Math.floor(ms / MINUTE))} min`;
  if (ms < DAY) {
    const hours = Math.floor(ms / HOUR);
    const minutes = Math.floor((ms % HOUR) / MINUTE);
    return minutes === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(minutes)} min`;
  }
  const days = Math.floor(ms / DAY);
  return days === 1 ? '1 day' : `${String(days)} days`;
}

// A span below a minute — a future time included (a clock a little ahead) — is `just now`.
function relative(ms: number): string {
  const s = ms / SECOND;
  if (s < 60) return 'just now';
  if (s < 3600) return `${String(Math.round(s / 60))} min ago`;
  if (s < 86_400) return `${String(Math.round(s / 3600))} h ago`;
  const d = Math.round(s / 86_400);
  if (d === 1) return 'yesterday';
  if (d < 7) return `${String(d)} days ago`;
  if (d < 14) return 'last week';
  if (d < 30) return `${String(Math.round(d / 7))} weeks ago`;
  if (d < 60) return 'last month';
  return `${String(Math.round(d / 30))} months ago`;
}
