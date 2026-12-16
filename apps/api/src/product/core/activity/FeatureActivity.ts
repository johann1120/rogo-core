import type {
  InFlightChangeRequestItem,
  InFlightIntakeItem,
  InFlightItem,
  InFlightReadyWorkItem,
  ProductFeatureActivity,
  ProductWorkSummary,
} from '@rogo/api-schemas';

export interface FeatureActivityResult {
  intakes: InFlightIntakeItem[];
  needsYou: number;
  stuck: number;
  inFlight: number;
  upNext: number;
  shippedThisWeek: number;
  dots: ProductFeatureActivity['dots'];
  more: number;
}
const DOT_ORDER = {
  queued: 0,
  stuck: 1,
  yours: 2,
  moving: 3,
  held: 3,
  paused: 3,
  done: 4,
} as const;
const WEEK = 7 * 86_400_000;
export const FeatureActivity = {
  of(
    items: readonly InFlightItem[],
    now = new Date(),
    workItems: readonly Pick<
      ProductWorkSummary,
      'id' | 'displayNumber' | 'title' | 'status'
    >[] = [],
  ): FeatureActivityResult {
    const current = items.filter(
      (item): item is InFlightChangeRequestItem =>
        item.type === 'change_request' &&
        (item.state !== 'done' ||
          (item.done?.merged === true &&
            Date.parse(item.done.mergedAt ?? item.done.at) >= now.getTime() - WEEK)),
    );
    const intakes = items
      .filter((item): item is InFlightIntakeItem => item.type === 'intake')
      .toSorted(
        (a, b) =>
          Number(b.state === 'yours') - Number(a.state === 'yours') ||
          Date.parse(a.since) - Date.parse(b.since) ||
          a.id.localeCompare(b.id),
      );
    const dots: ProductFeatureActivity['dots'] = current
      .toSorted((a, b) => DOT_ORDER[a.state] - DOT_ORDER[b.state] || a.number - b.number)
      .map((item) => ({
        id: item.id,
        label: `${item.displayNumber} ${item.title}`,
        state: item.state,
      }));
    const withCr = new Set(
      items.filter((item) => item.type === 'change_request').map((item) => item.workItemId),
    );
    for (const work of workItems) {
      if (withCr.has(work.id) || !['todo', 'in_progress'].includes(work.status)) continue;
      const intake = intakes.find((item) => item.workItemId === work.id);
      const ready = items.find(
        (item): item is InFlightReadyWorkItem =>
          item.type === 'work_item_ready' && item.workItemId === work.id,
      );
      dots.push({
        id: work.id,
        label: `${work.displayNumber} ${work.title}`,
        href:
          intake?.href ??
          ready?.href ??
          `/work-items?item=${encodeURIComponent(work.displayNumber)}`,
        state: intake?.state ?? ready?.state ?? 'queued',
      });
    }
    dots.sort((a, b) => DOT_ORDER[a.state] - DOT_ORDER[b.state]);
    return {
      intakes,
      needsYou: items.filter((item) => item.state === 'yours').length,
      stuck: current.filter((item) => item.state === 'stuck').length,
      inFlight:
        current.filter((item) => ['moving', 'held', 'paused'].includes(item.state)).length +
        intakes.filter((item) => item.state === 'moving').length,
      upNext: current.filter((item) => item.state === 'queued').length,
      shippedThisWeek: current.filter((item) => item.state === 'done' && item.done?.merged === true)
        .length,
      dots: dots.slice(0, 8),
      more: Math.max(0, dots.length - 8),
    };
  },
  newSince(
    notes: readonly { updatedAt: string }[],
    files: readonly { linkedAt: string | Date }[],
    seen: string | null,
  ): { notes: number; files: number } {
    const at = seen === null ? 0 : Date.parse(seen);
    return {
      notes: notes.filter((note) => Date.parse(note.updatedAt) > at).length,
      files: files.filter((file) => new Date(file.linkedAt).getTime() > at).length,
    };
  },
};
