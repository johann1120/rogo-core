import { describe, expect, it } from 'vitest';

import { formatDuration } from './formatDuration';

const T0 = '2026-01-01T00:00:00Z';

describe('formatDuration', () => {
  it('has nothing to say about a step that never started', () => {
    expect(formatDuration(null, null, null)).toBeNull();
    expect(formatDuration(null, '2026-01-01T00:00:10Z', Date.parse(T0))).toBeNull();
  });

  it('renders under a minute in seconds', () => {
    expect(formatDuration(T0, '2026-01-01T00:00:42Z', null)).toBe('42s');
  });

  it('drops the seconds when they are zero', () => {
    expect(formatDuration(T0, '2026-01-01T00:03:00Z', null)).toBe('3m');
  });

  it('keeps the remainder otherwise', () => {
    expect(formatDuration(T0, '2026-01-01T00:03:07Z', null)).toBe('3m7s');
  });

  it('measures a still-running step against the clock it is handed', () => {
    expect(formatDuration(T0, null, Date.parse('2026-01-01T00:00:30Z'))).toBe('30s');
    expect(formatDuration(T0, null, Date.parse('2026-01-01T00:00:31Z'))).toBe('31s');
  });

  it('says nothing for a running step before the clock exists', () => {
    // Server render and the first client paint both see `null`, so they agree.
    expect(formatDuration(T0, null, null)).toBeNull();
  });

  it('ignores the clock once the step has completed', () => {
    expect(formatDuration(T0, '2026-01-01T00:00:42Z', Date.parse('2026-01-01T01:00:00Z'))).toBe(
      '42s',
    );
  });

  it('never renders negative time when the clock disagrees', () => {
    expect(formatDuration('2026-01-01T00:00:10Z', T0, null)).toBe('0s');
    expect(formatDuration('2026-01-01T00:00:10Z', null, Date.parse(T0))).toBe('0s');
  });
});
