// @vitest-environment jsdom

// The buckets, the full local time on hover, the clock moving the text on,
// and the one thing that breaks silently: the server's render and the first
// client render must agree, so neither may read the clock or the timezone.

import { formatDuration } from '@rogo/api-schemas/primitives';
import { act, cleanup, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RelativeTime } from './relative-time';

const NOW = Date.parse('2026-09-27T10:00:00Z');
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function ago(ms: number): string {
  return new Date(NOW - ms).toISOString();
}

// The buckets: `primitives`' `formatDuration` in its `relative` style, over now − then.
describe('the relative buckets', () => {
  it.each([
    [0, 'just now'],
    [59 * SECOND, 'just now'],
    [-5 * MINUTE, 'just now'],
    [MINUTE, '1 min ago'],
    [90 * SECOND, '2 min ago'],
    [2 * HOUR, '2 h ago'],
    [23 * HOUR, '23 h ago'],
    [DAY, 'yesterday'],
    [36 * HOUR, '2 days ago'],
    [6 * DAY, '6 days ago'],
    [7 * DAY, 'last week'],
    [13 * DAY, 'last week'],
    [14 * DAY, '2 weeks ago'],
    [29 * DAY, '4 weeks ago'],
    [30 * DAY, 'last month'],
    [59 * DAY, 'last month'],
    [60 * DAY, '2 months ago'],
    [400 * DAY, '13 months ago'],
  ])('%i ms ago reads "%s"', (msAgo, expected) => {
    expect(formatDuration(msAgo, { style: 'relative' })).toBe(expected);
  });
});

describe('RelativeTime', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('says how long ago, in a <time> carrying the instant, with the local time on hover', () => {
    const iso = ago(2 * HOUR);
    render(<RelativeTime iso={iso} />);
    const time = screen.getByText('2 h ago');
    expect(time.tagName).toBe('TIME');
    expect(time.getAttribute('datetime')).toBe(iso);
    expect(time.getAttribute('title')).toBe(
      new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
    );
  });

  it('moves on as time passes', () => {
    render(<RelativeTime iso={ago(30 * SECOND)} />);
    expect(screen.getByText('just now')).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(MINUTE);
    });
    expect(screen.getByText('2 min ago')).toBeTruthy();
  });

  it('shows the fallback for a missing or unreadable timestamp', () => {
    render(
      <>
        <RelativeTime iso={null} />
        <RelativeTime iso="not a date" fallback="never" />
      </>,
    );
    expect(screen.getByText('—').tagName).toBe('SPAN');
    expect(screen.getByText('never').tagName).toBe('SPAN');
  });

  it('renders on the server without the clock or the timezone', () => {
    const iso = ago(2 * HOUR);
    const html = renderToString(<RelativeTime iso={iso} />);
    expect(html).toContain(`dateTime="${iso}"`);
    expect(html).toContain('—');
    expect(html).not.toContain('ago');
    expect(html).not.toContain('title=');
  });

  it('hydrates the server render without a mismatch, then fills in', () => {
    const iso = ago(3 * DAY);
    const ui = <RelativeTime iso={iso} />;
    const container = document.createElement('div');
    container.innerHTML = renderToString(ui);
    document.body.append(container);
    const consoleError = vi.spyOn(console, 'error');

    render(ui, { container, hydrate: true });

    expect(consoleError).not.toHaveBeenCalled();
    expect(screen.getByText('3 days ago').getAttribute('title')).not.toBeNull();
    container.remove();
  });
});
