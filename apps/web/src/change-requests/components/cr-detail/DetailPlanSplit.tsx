'use client';

// The right-hand column of the CR page: the selected activity's detail on
// top, a tabbed bottom panel underneath (the plan checklist, the high-level
// design, …, like VS Code's panel), and a draggable separator between them
// so the operator decides how much of each they want. The panel collapses to
// its tab bar and stays there — a thing you can put away is a thing you can
// leave open.
//
// The split is a percentage of the column, not a pixel height: the column is
// sized by the page’s step row, so a percentage keeps
// the same proportions on a laptop and on a monitor. Both regions own their
// own scroll box; nothing here nests two.

import { useCallback, useMemo, useRef, useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { TabPanel, Tabs } from '@/shared/components/ui/tabs';
import { useStoredString } from '@/shared/hooks/useStoredString';
import { cn } from '@/shared/lib/utils';

const STORAGE_KEY = 'rogo.cr.planSplit';
// Below this the plan is a line of text and above it the detail is, so the
// drag stops rather than letting either region collapse by accident. Putting
// the plan away is the Hide button's job, and it is reversible in one click.
const MIN_PCT = 15;
const MAX_PCT = 75;
const DEFAULT_PCT = 35;
const KEY_STEP_PCT = 5;

// The ARIA window-splitter key map: each entry says how far to move from
// where the split currently is.
const KEY_BY = new Map<string, (pct: number) => number>([
  ['ArrowUp', () => KEY_STEP_PCT],
  ['ArrowDown', () => -KEY_STEP_PCT],
  ['Home', (pct) => MIN_PCT - pct],
  ['End', (pct) => MAX_PCT - pct],
]);

interface StoredSplit {
  readonly pct: number;
  readonly hidden: boolean;
  /** The tab last picked; null (or a tab this page does not have) is the first. */
  readonly tab: string | null;
}

/** One tab of the bottom panel. */
export interface BottomPanelTab {
  readonly id: string;
  readonly label: React.ReactNode;
  readonly content: React.ReactNode;
}

function clampPct(pct: number): number {
  return Math.min(MAX_PCT, Math.max(MIN_PCT, pct));
}

// The stored value is whatever a previous version (or a person) left in the
// key, so it is parsed defensively and anything unreadable reads as the
// default. Parsing is a function of the raw string at render time — the
// `useStoredString` contract, no effect and no second source of truth.
function parseSplit(raw: string | null): StoredSplit {
  const fallback: StoredSplit = { pct: DEFAULT_PCT, hidden: false, tab: null };
  if (raw === null) return fallback;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fallback;
  }
  if (typeof parsed !== 'object' || parsed === null) return fallback;
  const { pct, hidden, tab } = parsed as { pct?: unknown; hidden?: unknown; tab?: unknown };
  return {
    pct: typeof pct === 'number' ? clampPct(pct) : DEFAULT_PCT,
    hidden: hidden === true,
    tab: typeof tab === 'string' ? tab : null,
  };
}

/**
 * Opens the bottom panel on a tab from anywhere on the page — "Show cycle N" on a gate card
 * opens the gate cycles tab. It writes the same stored split the tab bar does (the shown panel
 * reads it back, same tab, `useStoredString`), so a put-away panel comes back on that tab. A tab
 * the page does not have reads as the first, as a stored one always has.
 */
export function useOpenBottomTab(): (id: string) => void {
  const [raw, setRaw] = useStoredString(STORAGE_KEY, 'local');
  return useCallback(
    (id: string) => {
      setRaw(JSON.stringify({ ...parseSplit(raw), tab: id, hidden: false }));
    },
    [raw, setRaw],
  );
}

export function DetailPlanSplit({
  detail,
  tabs,
  className,
}: {
  readonly detail: React.ReactNode;
  /** The bottom panel's tabs, in order; the first is the default. */
  readonly tabs: readonly [BottomPanelTab, ...BottomPanelTab[]];
  readonly className?: string;
}) {
  const [raw, setRaw] = useStoredString(STORAGE_KEY, 'local');
  // While the pointer is down the split is local state at 60fps; it reaches
  // storage once, on release. `null` the rest of the time, so a change from
  // another tab still wins.
  const [dragPct, setDragPct] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const stored = useMemo(() => parseSplit(raw), [raw]);
  const split: StoredSplit = useMemo(
    () => (dragPct === null ? stored : { ...stored, pct: dragPct }),
    [dragPct, stored],
  );

  const commit = useCallback(
    (next: StoredSplit) => {
      setRaw(JSON.stringify(next));
    },
    [setRaw],
  );

  // The pointer is captured on the separator, so the drag survives the cursor
  // leaving it — a resize that stops when you move too fast is worse than none.
  const onPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragPct((p) => p ?? DEFAULT_PCT);
  }, []);

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (dragPct === null) return;
      const box = containerRef.current?.getBoundingClientRect();
      if (box === undefined || box.height === 0) return;
      // The plan's share is what is left BELOW the pointer.
      setDragPct(clampPct(((box.bottom - e.clientY) / box.height) * 100));
    },
    [dragPct],
  );

  const onPointerUp = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      e.currentTarget.releasePointerCapture(e.pointerId);
      if (dragPct !== null) commit({ ...stored, pct: dragPct });
      setDragPct(null);
    },
    [commit, dragPct, stored],
  );

  // The ARIA window-splitter keys: arrows resize, Home/End go to the stops.
  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLElement>) => {
      const delta = KEY_BY.get(e.key)?.(split.pct);
      if (delta === undefined) return;
      e.preventDefault();
      commit({ ...split, pct: clampPct(split.pct + delta) });
    },
    [commit, split],
  );

  const dragging = dragPct !== null;
  const planPct = split.hidden ? 0 : split.pct;
  const shown = tabs.find((t) => t.id === split.tab) ?? tabs[0];

  // Picking a tab while the panel is put away brings it back on that tab; picking the tab already
  // open puts the panel away — the tab is its own toggle.
  const pick = useCallback(
    (id: string) => {
      if (!split.hidden && id === shown.id) commit({ ...split, hidden: true });
      else commit({ ...split, tab: id, hidden: false });
    },
    [commit, split, shown.id],
  );

  return (
    <div
      ref={containerRef}
      className={cn('flex min-h-0 flex-col', className)}
      data-testid="detail-plan-split"
    >
      {/* From lg up the pane has the page's height, so it is a size container: a docked
          conversation in it sizes to the pane (`dockedBox`), not to the window. */}
      <div
        className="min-h-0 flex-1 overflow-auto lg:[container-type:size]"
        style={{ flexBasis: `${String(100 - planPct)}%` }}
        data-testid="detail-pane"
      >
        {detail}
      </div>

      {/* The panel's bar: its tabs, the grip that resizes it beside them,
          and the button that puts it away. Hidden, the bar stays — the tabs
          bring the panel back on the one clicked. The bar and the panel sit on the muted
          surface, so the panel reads apart from the step above it. */}
      <div
        className={cn(
          'mt-2 flex shrink-0 items-center gap-1 rounded-t-lg border border-b-0 bg-muted/60 px-2 pt-2',
          split.hidden && 'rounded-b-lg border-b pb-2',
        )}
      >
        <Tabs
          aria-label="Bottom panel"
          idBase="bottom"
          items={tabs.map((tab) => ({ value: tab.id, label: tab.label }))}
          selected={split.hidden ? null : shown.id}
          focusTab={shown.id}
          onSelect={pick}
        />
        {!split.hidden && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize bottom panel"
            aria-valuenow={Math.round(split.pct)}
            aria-valuemin={MIN_PCT}
            aria-valuemax={MAX_PCT}
            data-testid="plan-split-handle"
            className={cn(
              'h-auto w-10 shrink-0 cursor-row-resize py-0.5 text-xs',
              dragging && 'bg-accent/10',
            )}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onKeyDown={onKeyDown}
          >
            <span aria-hidden="true" className="text-muted-foreground">
              ⋯
            </span>
          </Button>
        )}
        <span className="flex-1" />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-auto py-0.5 text-xs"
          aria-expanded={!split.hidden}
          data-testid="plan-toggle"
          onClick={() => {
            commit({ ...split, hidden: !split.hidden });
          }}
        >
          {split.hidden ? 'Show' : 'Hide'}
        </Button>
      </div>

      {!split.hidden && (
        <TabPanel
          idBase="bottom"
          value={shown.id}
          className="min-h-0 overflow-auto rounded-b-lg border border-t-0 bg-muted/60 px-3 pt-2 pb-3"
          style={{ flexBasis: `${String(planPct)}%` }}
          data-testid="plan-pane"
        >
          {shown.content}
        </TabPanel>
      )}
    </div>
  );
}
