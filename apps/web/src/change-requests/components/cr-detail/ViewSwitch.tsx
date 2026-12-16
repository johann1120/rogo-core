'use client';

// Which view the CR page is showing — the overview, or one of the three step
// views (the rail, the graph or nothing at all). Split out of `CrLiveView` (rogo-own-code-map §2: 683
// lines edited from 13 areas); it is page chrome, so it belongs to
// `change-requests` and to no stage.

import { Button } from '@/shared/components/ui/button';

// The detail panel is the working surface, so the step view is what gives way:
// a narrow rail by default, the full canvas only when you ask for the map, and
// nothing at all in focus. Grid classes must stay literal for Tailwind.
// The overview (activity-view-rework 6.3) is the change request's one page for its owner: the first
// view and the default, it takes the whole row, the detail aside hidden.
export type CrView = 'overview' | 'rail' | 'graph' | 'focus';

export const GRID_FOR_VIEW: Record<CrView, string> = {
  rail: 'lg:grid-cols-[17rem_minmax(0,1fr)]',
  graph: 'lg:grid-cols-[minmax(0,1fr)_minmax(0,32rem)]',
  focus: 'lg:grid-cols-1',
  overview: 'lg:grid-cols-1',
};

const VIEWS: { key: CrView; label: string }[] = [
  { key: 'overview', label: 'Overview' },
  { key: 'rail', label: 'Steps' },
  { key: 'graph', label: 'Graph' },
  { key: 'focus', label: 'Focus' },
];

// Holds the last view picked.
export const VIEW_STORAGE_KEY = 'rogo.cr.view';

export function isCrView(value: string): value is CrView {
  return VIEWS.some((v) => v.key === value);
}

export function ViewSwitch({
  view,
  onChange,
}: {
  readonly view: CrView;
  readonly onChange: (v: CrView) => void;
}) {
  return (
    <fieldset className="flex items-center gap-1">
      <legend className="sr-only">View</legend>
      {VIEWS.map((v) => (
        <Button
          key={v.key}
          type="button"
          size="sm"
          variant={view === v.key ? 'secondary' : 'ghost'}
          aria-pressed={view === v.key}
          data-testid={`view-${v.key}`}
          onClick={() => {
            onChange(v.key);
          }}
        >
          {v.label}
        </Button>
      ))}
    </fieldset>
  );
}
