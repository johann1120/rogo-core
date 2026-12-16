import type {
  InFlightChangeRequestItem,
  InFlightIntakeItem,
  InFlightReadyWorkItem,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { FeatureActivity } from '../../../src/product/core/activity/FeatureActivity.js';

const now = new Date('2026-11-11T12:00:00.000Z');
function item(
  n: number,
  state: InFlightChangeRequestItem['state'],
  merged = false,
  at = '2026-11-10T00:00:00.000Z',
): InFlightChangeRequestItem {
  return {
    type: 'change_request',
    id: String(n),
    number: n,
    displayNumber: `CR-${n}`,
    title: `Work ${n}`,
    state,
    done:
      state === 'done'
        ? { merged, at, mergedAt: merged ? at : null, mergeSha: null, prUrl: null }
        : null,
  } as InFlightChangeRequestItem;
}
describe('FeatureActivity', () => {
  it('shows open work before its first CR and replaces its dot with the CR dot', () => {
    const work = {
      id: 'work',
      displayNumber: 'RQ-1',
      title: 'New work',
      status: 'todo' as const,
    };
    expect(FeatureActivity.of([], now, [work]).dots).toEqual([
      { id: 'work', label: 'RQ-1 New work', state: 'queued', href: '/work-items?item=RQ-1' },
    ]);
    const cr = { ...item(1, 'moving'), workItemId: work.id };
    expect(FeatureActivity.of([cr], now, [work]).dots).toEqual([
      { id: '1', label: 'CR-1 Work 1', state: 'moving' },
    ]);
    expect(FeatureActivity.of([], now, [{ ...work, status: 'done' }]).dots).toEqual([]);
    expect(FeatureActivity.of([], now, [{ ...work, status: 'canceled' }]).dots).toEqual([]);
  });
  it('uses the ready work item state and destination', () => {
    const work = {
      id: 'work',
      displayNumber: 'RQ-1',
      title: 'Ready work',
      status: 'in_progress' as const,
    };
    const ready: InFlightReadyWorkItem = {
      ...work,
      type: 'work_item_ready',
      number: 1,
      workItemId: work.id,
      state: 'yours',
      since: now.toISOString(),
      href: '/work-items?item=RQ-1',
    };
    expect(FeatureActivity.of([ready], now, [work]).dots).toEqual([
      { id: 'work', label: 'RQ-1 Ready work', state: 'yours', href: ready.href },
    ]);
  });
  it('caps work-item dots together with CR dots', () => {
    const work = Array.from({ length: 10 }, (_, n) => ({
      id: `work-${String(n)}`,
      displayNumber: `RQ-${String(n)}`,
      title: 'New work',
      status: 'todo' as const,
    }));
    const result = FeatureActivity.of([item(1, 'moving')], now, work);
    expect(result.dots).toHaveLength(8);
    expect(result.more).toBe(3);
  });
  it('ships only merged work within a week, orders dots and caps them at eight', () => {
    const rows = [
      item(1, 'done', false),
      item(2, 'done', true, '2026-10-01T00:00:00.000Z'),
      item(3, 'moving'),
      item(4, 'yours'),
      item(5, 'stuck'),
      item(6, 'queued'),
      item(7, 'done', true),
      item(8, 'held'),
      item(9, 'paused'),
      item(10, 'moving'),
      item(11, 'moving'),
      item(12, 'moving'),
    ];
    const activity = FeatureActivity.of(rows, now);
    expect(activity).toMatchObject({
      needsYou: 1,
      stuck: 1,
      inFlight: 6,
      upNext: 1,
      shippedThisWeek: 1,
      more: 2,
    });
    expect(activity.dots.map((dot) => dot.id)).toEqual(['6', '5', '4', '3', '8', '9', '10', '11']);
  });
  it('counts old files newly linked and notes edited after the person last looked', () => {
    expect(
      FeatureActivity.newSince(
        [{ updatedAt: '2026-11-11T11:00:00Z' }, { updatedAt: '2026-11-10T11:00:00Z' }],
        [{ linkedAt: new Date('2026-11-11T10:30:00Z') }, { linkedAt: '2026-11-10T00:00:00Z' }],
        '2026-11-11T10:00:00Z',
      ),
    ).toEqual({ notes: 1, files: 1 });
  });
});

it('keeps outstanding intakes separate from CR dots, waiting first and oldest first', () => {
  const moving: InFlightIntakeItem = {
    type: 'intake',
    id: 'moving',
    workItemId: 'work',
    number: 1,
    station: 'intake',
    state: 'moving',
    status: 'reading',
    since: '2026-11-09T00:00:00Z',
    enteredAt: '2026-11-09T00:00:00Z',
    questionsWaiting: 0,
    proposes: null,
    href: '/work-items/RQ-1/intake/1',
  };
  const waiting: InFlightIntakeItem = {
    ...moving,
    id: 'waiting',
    number: 2,
    state: 'yours',
    status: 'asking',
    since: '2026-11-10T00:00:00Z',
    href: '/work-items/RQ-1/intake/2',
  };
  const review: InFlightIntakeItem = {
    ...waiting,
    id: 'review',
    number: 3,
    status: 'submitted',
    since: '2026-11-11T00:00:00Z',
    href: '/work-items/RQ-1/intake/3',
  };
  const result = FeatureActivity.of([review, moving, waiting, item(1, 'moving')], now);
  expect(result.intakes.map((i) => i.id)).toEqual(['waiting', 'review', 'moving']);
  expect(result).toMatchObject({ needsYou: 2, inFlight: 2 });
  expect(result.dots.map((d) => d.id)).toEqual(['1']);
  const work = { id: 'work', displayNumber: 'RQ-1', title: 'Intake work', status: 'todo' as const };
  expect(FeatureActivity.of([moving], now, [work]).dots).toEqual([
    { id: 'work', label: 'RQ-1 Intake work', state: 'moving', href: moving.href },
  ]);
  expect(FeatureActivity.of([moving, review, waiting], now, [work]).dots).toEqual([
    { id: 'work', label: 'RQ-1 Intake work', state: 'yours', href: waiting.href },
  ]);
  expect(FeatureActivity.of([], now).intakes).toEqual([]);
});
