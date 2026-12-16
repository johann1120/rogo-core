// G's facts from a run's conversation (live.ts, _plans/activity-view-rework/implementation-plan.md
// 4.2): the stages, the last few actions, how long it has run.

import { describe, expect, it } from 'vitest';

import { record } from '@/shared/lib/__fixtures__/snapshot';

import { said, tool } from './__fixtures__/thread';
import { actionOf, feedOf, liveOf, stagesOf } from './live';

describe('stagesOf', () => {
  it('reading, changing, checking, handing in — counted, in the order each began', () => {
    const items = [
      tool('Read', 'read', 'plan.yaml'),
      tool('Grep', 'search', 'export'),
      tool('Edit', 'write', 'api/export.ts'),
      tool('Bash', 'exec', 'pnpm test'),
      tool('Read', 'read', 'api/export.ts'),
      tool('mcp__rogo__submit_code', 'exec', ''),
    ];
    expect(stagesOf(items)).toEqual([
      { label: 'Reading', count: 3 },
      { label: 'Changing', count: 1 },
      { label: 'Checking', count: 1 },
      { label: 'Handing in', count: 1 },
    ]);
  });

  it('a thread with no action yet has no stage', () => {
    expect(stagesOf([said('Let me look.')])).toEqual([]);
  });
});

describe('feedOf / actionOf', () => {
  it('the last four actions in plain words, newest last; text by its first line', () => {
    const items = [
      tool('Read', 'read', 'a.ts'),
      tool('Read', 'read', 'b.ts'),
      said('\nNow the exporter.\nMore detail.'),
      tool('Edit', 'write', 'api/export.ts'),
      tool('Bash', 'exec', 'pnpm test'),
      tool('submit_code', 'exec', 'payload'),
    ];
    expect(feedOf(items)).toEqual([
      'Now the exporter.',
      'Changed api/export.ts',
      'Ran pnpm test',
      'Handed in its result',
    ]);
  });

  it('a tool with no label says its verb; a long line is cut', () => {
    expect(actionOf(tool('Task', 'subagent', ''))).toBe('Asked a helper');
    expect(actionOf(said('x'.repeat(300)))?.length).toBe(100);
  });
});

describe('liveOf', () => {
  const running = record({ startedAt: '2026-01-01T00:00:00Z', completedAt: null });
  const now = Date.parse('2026-01-01T00:02:03Z');

  it('how long it has been running, its stages and feed; the newest action is "now"', () => {
    const live = liveOf({
      items: [tool('Read', 'read', 'a.ts')],
      record: running,
      rounds: 1,
      nowMs: now,
    });
    expect(live).toMatchObject({
      duration: '2m3s',
      now: 'Read a.ts',
      stages: [{ label: 'Reading', count: 1 }],
      note: null,
    });
  });

  it('no thread: only the time; while it reconnects, it says so', () => {
    expect(liveOf({ items: [], record: running, rounds: 1, nowMs: now })).toMatchObject({
      stages: [],
      feed: [],
      now: null,
      duration: '2m3s',
    });
    expect(
      liveOf({ items: [], record: running, rounds: 1, nowMs: now, connected: false }).note,
    ).toBe('Reconnecting to the run…');
  });
});
