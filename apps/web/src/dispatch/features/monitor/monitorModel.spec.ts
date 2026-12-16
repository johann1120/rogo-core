import type { InFlightReadyWorkItem, InFlightView } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { cr, intake, uid } from '../in-flight/__fixtures__/inFlightView';
import {
  boardColumns,
  doneFor,
  monitorCounts,
  monitorViewOf,
  openMonitorItems,
  rangeMs,
  timelineBars,
} from './monitorModel';

const NOW = Date.parse('2026-11-13T15:00:00.000Z');
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();

const moving = cr({ id: uid(701), number: 701, state: 'moving', enteredAt: ago(120) });
const stuck = cr({
  id: uid(702),
  number: 702,
  state: 'stuck',
  station: 'build',
  enteredAt: ago(30),
});
const yours = cr({ id: uid(703), number: 703, state: 'yours', enteredAt: ago(60) });
const queued = cr({
  id: uid(704),
  number: 704,
  state: 'queued',
  station: 'queued',
  enteredAt: ago(10),
});
const anIntake = intake({ id: uid(705), workItemId: uid(705), state: 'moving', enteredAt: ago(5) });
const ready: InFlightReadyWorkItem = {
  type: 'work_item_ready',
  id: uid(706),
  number: 706,
  displayNumber: 'RQ-706',
  title: 'Ready',
  state: 'yours',
  workItemId: uid(706),
  since: ago(1),
  href: '/x',
};
const finished = cr({
  id: uid(707),
  number: 707,
  state: 'done',
  station: 'done',
  enteredAt: ago(300),
  history: [
    { station: 'design', ms: 60 * 60_000 },
    { station: 'build', ms: 120 * 60_000 },
  ],
  done: { merged: true, prUrl: null, mergeSha: null, at: ago(120) },
});
const VIEW = { items: [moving, stuck, yours, queued, anIntake, ready, finished] } as Pick<
  InFlightView,
  'items'
>;

describe('monitor — the items and their order', () => {
  it('shows CRs and intakes only, open ones, waiting first, then by when they entered', () => {
    expect(openMonitorItems(VIEW).map((item) => item.id)).toEqual([
      yours.id,
      stuck.id,
      moving.id,
      queued.id,
      anIntake.id,
    ]);
    expect(monitorCounts(openMonitorItems(VIEW))).toEqual({ open: 5, yours: 1 });
  });
  it('remembers only a known view', () => {
    expect(monitorViewOf('board')).toBe('board');
    expect(monitorViewOf('nope')).toBe('matrix');
    expect(monitorViewOf(null)).toBe('matrix');
  });
});

describe('monitor — Board', () => {
  it('has a column per station, the waiting colour where anything waits', () => {
    const columns = boardColumns(openMonitorItems(VIEW));
    expect(columns).toHaveLength(9);
    const build = columns.find((column) => column.station === 'build');
    expect(build?.items.map((item) => item.id)).toEqual([stuck.id]);
    expect(build?.waiting).toBe(true);
    expect(columns.find((column) => column.station === 'queued')?.waiting).toBe(false);
    expect(columns.find((column) => column.station === 'intake')?.items).toHaveLength(1);
  });
});

describe('monitor — Timeline', () => {
  it('lays an open CR’s stations end to end, the current one to now, not counted twice', () => {
    const open = cr({
      id: uid(710),
      number: 710,
      state: 'moving',
      station: 'build',
      enteredAt: ago(180),
      history: [
        { station: 'design', ms: 60 * 60_000 },
        { station: 'build', ms: 30 * 60_000 },
      ],
    });
    const [bar] = timelineBars({ items: [open] }, '6h', NOW, false);
    const span = rangeMs('6h');
    expect(bar?.segments.map((s) => [s.station, s.current])).toEqual([
      ['design', false],
      ['build', true],
    ]);
    expect(bar?.segments[0]?.left).toBeCloseTo(((span - 180 * 60_000) / span) * 100);
    expect(bar?.segments[0]?.ms).toBe(60 * 60_000);
    expect(bar?.segments[1]?.ms).toBe(120 * 60_000);
    const last = bar?.segments[1];
    expect((last?.left ?? 0) + (last?.width ?? 0)).toBeCloseTo(100);
  });
  it('clips a bar that started before the range', () => {
    const old = cr({ id: uid(711), number: 711, enteredAt: ago(600), history: [] });
    const [bar] = timelineBars({ items: [old] }, '6h', NOW, false);
    expect(bar?.segments[0]?.left).toBe(0);
    expect(bar?.segments[0]?.width).toBeCloseTo(100);
  });
  it('hides finished CRs unless asked, then adds them muted, ending when they finished', () => {
    expect(timelineBars(VIEW, '24h', NOW, false).some((bar) => bar.finished)).toBe(false);
    const bars = timelineBars(VIEW, '24h', NOW, true);
    const done = bars.find((bar) => bar.item.id === finished.id);
    expect(done?.finished).toBe(true);
    expect(bars.at(-1)?.item.id).toBe(finished.id);
    const end = done?.segments.at(-1);
    const span = rangeMs('24h');
    expect((end?.left ?? 0) + (end?.width ?? 0)).toBeCloseTo(((span - 120 * 60_000) / span) * 100);
    expect(done?.segments.every((segment) => !segment.current)).toBe(true);
  });
  it('leaves out finished work that ended before the range', () => {
    expect(timelineBars(VIEW, '6h', NOW - 0, true).some((bar) => bar.item.id === finished.id)).toBe(
      true,
    );
    const later = NOW + rangeMs('6h');
    expect(timelineBars(VIEW, '6h', later, true).some((bar) => bar.item.id === finished.id)).toBe(
      false,
    );
  });
  it('asks the Done read for today or 7 days, as the range needs', () => {
    const noon = new Date(2026, 10, 13, 12, 0, 0).getTime();
    expect(doneFor('6h', noon)).toBe('today');
    expect(doneFor('24h', noon)).toBe('7d');
    expect(doneFor('7d', noon)).toBe('7d');
    const early = new Date(2026, 10, 13, 3, 0, 0).getTime();
    expect(doneFor('6h', early)).toBe('7d');
  });
});
