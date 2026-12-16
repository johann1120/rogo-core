'use client';

// Two panes side by side — a list and the item open beside it — with a
// divider the person drags (or moves with the arrow keys) to decide how much
// of each they want. The width is remembered per `storageKey`.
//
// The secondary pane's width is a share of the view, not pixels, so it keeps
// its proportion on a laptop and on a monitor. The minimums are pixels, and
// CSS enforces them (`clamp()` below): nothing here measures the layout in an
// effect. The view is a size container, so below 920px CSS alone shows one
// pane at a time — the secondary one when it is open. Content that should
// only appear when narrow (a back button) can use the same container:
// `hidden @max-[920px]/split:inline-flex`.
//
// The divider is the ARIA window splitter: a focusable `separator` whose
// value is the secondary pane's share; ←/→ move it, Home/End go to the stops.

import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
} from 'react';

import { useStoredString } from '@/shared/hooks/useStoredString';
import { cn } from '@/shared/lib/utils';

const KEY_STEP_PCT = 2;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

// Whatever a previous version or a person left under the key: anything that
// is not a share between 0 and 100 reads as the default.
function parsePct(raw: string | null, fallback: number): number {
  if (raw === null) return fallback;
  const pct = Number(raw);
  return Number.isFinite(pct) && pct > 0 && pct < 100 ? pct : fallback;
}

export function SplitView({
  primary,
  secondary,
  secondaryHidden = false,
  storageKey,
  defaultSecondaryPercent = 43,
  minPrimaryWidth = 380,
  minSecondaryWidth = 420,
  separatorLabel = 'Resize the panes',
  narrowPane = 'secondary',
  className,
}: {
  readonly primary: ReactNode;
  // `null` when nothing is open: the primary pane takes the whole width.
  readonly secondary: ReactNode | null;
  /** Collapse without unmounting a conversation or losing its draft/scroll state. */
  readonly secondaryHidden?: boolean;
  // The localStorage key the secondary pane's share is remembered under.
  readonly storageKey: string;
  readonly defaultSecondaryPercent?: number;
  readonly minPrimaryWidth?: number;
  readonly minSecondaryWidth?: number;
  readonly separatorLabel?: string;
  /** The pane to show below 920px while both remain mounted. */
  readonly narrowPane?: 'primary' | 'secondary';
  readonly className?: string;
}) {
  const [raw, setRaw] = useStoredString(storageKey);
  // While the pointer is down the share is local state; it reaches storage
  // once, on release. `null` the rest of the time, so another tab still wins.
  const [dragPct, setDragPct] = useState<number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const secondaryId = useId();

  const stored = parsePct(raw, defaultSecondaryPercent);
  const pct = dragPct ?? stored;
  const open = secondary !== null && !secondaryHidden;

  // The share the minimums allow at the view's current width. Read in the
  // handlers only — the render leaves the same limits to `clamp()` in CSS.
  const limits = (): { min: number; max: number; right: number; width: number } | null => {
    const box = rootRef.current?.getBoundingClientRect();
    if (box === undefined || box.width === 0) return null;
    const min = (minSecondaryWidth / box.width) * 100;
    const max = Math.max(min, 100 - (minPrimaryWidth / box.width) * 100);
    return { min, max, right: box.right, width: box.width };
  };

  const commit = (next: number): void => {
    setRaw(String(Math.round(next * 10) / 10));
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    // Captured, so the drag survives the cursor outrunning the divider.
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragPct(pct);
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>): void => {
    if (dragPct === null) return;
    const lim = limits();
    if (lim === null) return;
    // The secondary pane is what lies right of the pointer.
    setDragPct(clamp(((lim.right - e.clientX) / lim.width) * 100, lim.min, lim.max));
  };

  const onPointerEnd = (e: PointerEvent<HTMLDivElement>): void => {
    if (dragPct === null) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    commit(dragPct);
    setDragPct(null);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const lim = limits() ?? { min: 0, max: 100 };
    const next = new Map<string, number>([
      // The divider moves the way the arrow points: left grows the secondary.
      ['ArrowLeft', pct + KEY_STEP_PCT],
      ['ArrowRight', pct - KEY_STEP_PCT],
      ['Home', lim.min],
      ['End', lim.max],
    ]).get(e.key);
    if (next === undefined) return;
    e.preventDefault();
    commit(clamp(next, lim.min, lim.max));
  };

  const vars = {
    '--split-pct': `${String(pct)}%`,
    '--split-min-primary': `${String(minPrimaryWidth)}px`,
    '--split-min-secondary': `${String(minSecondaryWidth)}px`,
  } as CSSProperties;

  return (
    <div
      ref={rootRef}
      data-slot="split-view"
      className={cn('@container/split flex min-h-0 min-w-0', className)}
      style={vars}
    >
      <div
        data-slot="split-view-primary"
        className={cn(
          'flex min-h-0 min-w-0 flex-1 flex-col overflow-auto',
          open && narrowPane === 'secondary' && '@max-[920px]/split:hidden',
        )}
      >
        {primary}
      </div>
      {secondary !== null && (
        <>
          {open && (
            <>
              {/* A focusable separator that resizes is the ARIA window splitter — a
              widget (ARIA 1.2), which jsx-a11y and <hr> both take for a static rule. */}
              {/* eslint-disable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex -- the window splitter is interactive */}
              {/* biome-ignore lint/a11y/useSemanticElements: the window splitter is a widget; <hr> is a static rule */}
              <div
                role="separator"
                tabIndex={0}
                aria-orientation="vertical"
                aria-label={separatorLabel}
                aria-controls={secondaryId}
                aria-valuenow={Math.round(pct)}
                aria-valuemin={0}
                aria-valuemax={100}
                data-slot="split-view-separator"
                data-dragging={dragPct === null ? undefined : ''}
                className="relative z-10 -mx-[3px] w-[7px] flex-none cursor-col-resize touch-none outline-none after:absolute after:inset-y-0 after:left-[3px] after:w-px after:bg-border hover:after:left-[2.5px] hover:after:w-0.5 hover:after:bg-ring focus-visible:after:left-[2.5px] focus-visible:after:w-0.5 focus-visible:after:bg-ring data-[dragging]:after:left-[2.5px] data-[dragging]:after:w-0.5 data-[dragging]:after:bg-ring @max-[920px]/split:hidden"
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerEnd}
                onPointerCancel={onPointerEnd}
                onKeyDown={onKeyDown}
              />
              {/* eslint-enable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex */}
            </>
          )}
          <div
            hidden={secondaryHidden}
            id={secondaryId}
            data-slot="split-view-secondary"
            className={cn(
              'flex min-h-0 w-[clamp(var(--split-min-secondary),var(--split-pct),calc(100%-var(--split-min-primary)))] min-w-0 flex-none flex-col overflow-auto @max-[920px]/split:w-full',
              narrowPane === 'primary' && '@max-[920px]/split:hidden',
              secondaryHidden && 'hidden',
            )}
          >
            {secondary}
          </div>
        </>
      )}
    </div>
  );
}
