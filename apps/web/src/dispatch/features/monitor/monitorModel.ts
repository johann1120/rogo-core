// The CR monitor's model (_plans/delivery-list-and-cr-monitor.md, Phase 3): what each view shows,
// worked out from the one in-flight read. The views only draw what these return.
//
// - Only change requests and intakes: a ready work item has no station.
// - Waiting rows (yours, stuck) first, then the order work entered the line.
// - The Timeline lays a CR's stations end to end from when it entered the line, each as long as
//   the time it spent there (`history`: total per station, revisits merged); an open CR's current
//   station runs to now, coloured by its state, and is not counted twice.

import {
  type InFlightChangeRequestItem,
  type InFlightDone,
  type InFlightIntakeItem,
  type InFlightState,
  type InFlightView,
  STATION_IDS,
  type StationId,
} from '@rogo/api-schemas';

import { deliverySections } from '@/dispatch/lib/deliverySections';

export type MonitorItem = InFlightChangeRequestItem | InFlightIntakeItem;

export type MonitorView = 'matrix' | 'board' | 'timeline';
export const MONITOR_VIEWS: readonly MonitorView[] = ['matrix', 'board', 'timeline'];
export function monitorViewOf(stored: string | null): MonitorView {
  return MONITOR_VIEWS.find((view) => view === stored) ?? 'matrix';
}

export type TimelineRange = '6h' | '24h' | '7d';
const HOUR_MS = 3_600_000;
/** How long a range is, in ms. */
export function rangeMs(range: TimelineRange): number {
  if (range === '6h') return 6 * HOUR_MS;
  if (range === '24h') return 24 * HOUR_MS;
  return 7 * 24 * HOUR_MS;
}

export function isMonitored(item: InFlightView['items'][number]): item is MonitorItem {
  return item.type === 'change_request' || item.type === 'intake';
}

export function waits(state: InFlightState): boolean {
  return state === 'yours' || state === 'stuck';
}

function enteredMs(item: MonitorItem): number {
  const ms = Date.parse(item.enteredAt);
  return Number.isNaN(ms) ? Number.POSITIVE_INFINITY : ms;
}

/** The open work the monitor shows: waiting first, then by when it entered the line. */
export function openMonitorItems(view: Pick<InFlightView, 'items'>): MonitorItem[] {
  return view.items
    .filter((item) => isMonitored(item))
    .filter((item) => item.state !== 'done')
    .toSorted(
      (a, b) =>
        Number(waits(b.state)) - Number(waits(a.state)) ||
        enteredMs(a) - enteredMs(b) ||
        a.number - b.number,
    );
}

export function matrixProjects(
  items: readonly MonitorItem[],
  view: Pick<InFlightView, 'workItems' | 'repositories' | 'projects'>,
) {
  return deliverySections({ items, view, groupBy: 'project', drafts: [], functionalAreas: [] })
    .map(({ key, label, rows }) => ({
      key,
      label,
      items: rows.flatMap((row) =>
        row.kind === 'item' && 'enteredAt' in row.item && isMonitored(row.item) ? [row.item] : [],
      ),
    }))
    .filter((group) => group.items.length > 0);
}

/** The header's counts. */
export function monitorCounts(items: readonly MonitorItem[]): { open: number; yours: number } {
  return { open: items.length, yours: items.filter((item) => item.state === 'yours').length };
}

export interface BoardColumn {
  readonly station: StationId;
  readonly items: readonly MonitorItem[];
  readonly waiting: boolean;
}

/** One column per station, each with its CRs in the monitor's order. */
export function boardColumns(items: readonly MonitorItem[]): BoardColumn[] {
  return STATION_IDS.map((station) => {
    const here = items.filter((item) => item.station === station);
    return { station, items: here, waiting: here.some((item) => waits(item.state)) };
  });
}

// ── Timeline ────────────────────────────────────────────────────────────────

export interface TimelineSegment {
  readonly station: StationId;
  /** Percent of the range, from its left edge. */
  readonly left: number;
  readonly width: number;
  /** The time it covers inside the range. */
  readonly ms: number;
  /** The station it is at now (an open CR's last segment). */
  readonly current: boolean;
}

export interface TimelineBar {
  readonly item: MonitorItem;
  readonly finished: boolean;
  readonly segments: readonly TimelineSegment[];
}

/** The finished work the Done read must cover for a range ending now. */
export function doneFor(range: TimelineRange, nowMs: number): InFlightDone {
  if (range === '7d') return '7d';
  const midnight = new Date(nowMs);
  midnight.setHours(0, 0, 0, 0);
  return nowMs - rangeMs(range) >= midnight.getTime() ? 'today' : '7d';
}

function finishedAt(item: MonitorItem): number | null {
  if (item.type !== 'change_request' || item.done === null) return null;
  const ms = Date.parse(item.done.at);
  return Number.isNaN(ms) ? null : ms;
}

function spans(item: MonitorItem, endMs: number): { station: StationId; ms: number }[] {
  if (item.type === 'intake') return [{ station: 'intake', ms: endMs - enteredMs(item) }];
  if (item.state === 'done') return item.history.filter((step) => step.station !== 'done');
  // The current station runs from the end of the others to now: its time is not counted twice.
  const passed = item.history.filter((step) => step.station !== item.station);
  const used = passed.reduce((sum, step) => sum + step.ms, 0);
  return [...passed, { station: item.station, ms: Math.max(0, endMs - enteredMs(item) - used) }];
}

function barOf(item: MonitorItem, startMs: number, nowMs: number): TimelineBar | null {
  const finished = item.state === 'done';
  const endMs = finished ? finishedAt(item) : nowMs;
  const enteredAt = enteredMs(item);
  if (endMs === null || !Number.isFinite(enteredAt) || endMs < startMs) return null;
  const span = nowMs - startMs;
  const segments: TimelineSegment[] = [];
  let at = enteredAt;
  const parts = spans(item, endMs);
  parts.forEach((part, index) => {
    const from = Math.max(at, startMs);
    const to = Math.min(at + part.ms, endMs, nowMs);
    at += part.ms;
    if (to <= from) return;
    segments.push({
      station: part.station,
      left: ((from - startMs) / span) * 100,
      width: ((to - from) / span) * 100,
      ms: to - from,
      current: !finished && index === parts.length - 1,
    });
  });
  return segments.length === 0 ? null : { item, finished, segments };
}

/** A bar per CR inside the range; finished CRs only when asked for, after the open ones. */
export function timelineBars(
  view: Pick<InFlightView, 'items'>,
  range: TimelineRange,
  nowMs: number,
  showFinished: boolean,
): TimelineBar[] {
  const startMs = nowMs - rangeMs(range);
  const open = openMonitorItems(view);
  const done = showFinished
    ? view.items
        .filter((item) => isMonitored(item))
        .filter((item) => item.state === 'done')
        .toSorted((a, b) => (finishedAt(b) ?? 0) - (finishedAt(a) ?? 0))
    : [];
  return [...open, ...done]
    .map((item) => barOf(item, startMs, nowMs))
    .filter((bar): bar is TimelineBar => bar !== null);
}
