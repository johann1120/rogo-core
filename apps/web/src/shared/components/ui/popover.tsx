'use client';

// The panel under every picker and menu. Built on the platform's `popover`
// attribute (`popover="auto"`): the top layer (no portal, no z-index, no
// clipping by a scrolling ancestor), light dismiss on a click outside and Esc
// all come from the browser. React only shows and hides it — the same shape
// as `Dialog` over `<dialog>`.
//
// Controlled by `open`. The browser closing it on its own (Esc, a click
// outside) arrives as a `toggle` event and is reported through
// `onOpenChange(false)`; every close, whoever caused it, returns focus to the
// anchor unless the person has already put it somewhere else.
//
// Placement is computed from the anchor's rect: below it, or above when there
// is no room below, aligned to its start or end edge and kept inside the
// viewport. CSS anchor positioning would do this in the stylesheet, but it is
// not in every browser yet. The anchor is also passed as the popover's
// `source`, so a click on the trigger does not count as "outside" and the
// trigger's own toggle closes it cleanly.
//
// The children mount only while open, so each opening starts fresh (an empty
// search, focus on the first item) and a closed picker renders nothing.

import {
  type ComponentProps,
  type ReactNode,
  type RefObject,
  type ToggleEvent,
  useLayoutEffect,
  useRef,
} from 'react';

import { cn } from '@/shared/lib/utils';

// `source` (the invoker, for light dismiss and nesting) is newer than the DOM
// types this repo compiles against.
declare global {
  interface HTMLElement {
    showPopover(options?: { source?: HTMLElement }): void;
  }
}

/** Gap between the anchor and the panel, and the least distance kept from the viewport's edges. */
const GAP = 4;
const EDGE = 8;

function place(
  popover: HTMLElement,
  anchor: HTMLElement,
  align: 'start' | 'end',
  width: number,
): void {
  const rect = anchor.getBoundingClientRect();
  const viewportWidth = document.documentElement.clientWidth;
  const viewportHeight = window.innerHeight;
  const w = Math.min(width, viewportWidth - 2 * EDGE);
  const left = Math.max(
    EDGE,
    Math.min(align === 'end' ? rect.right - w : rect.left, viewportWidth - w - EDGE),
  );
  popover.style.width = `${String(w)}px`;
  const h = popover.offsetHeight;
  let top = rect.bottom + GAP;
  if (top + h > viewportHeight - EDGE) {
    const above = rect.top - GAP - h;
    top = above >= EDGE ? above : Math.max(EDGE, viewportHeight - EDGE - h);
  }
  popover.style.left = `${String(left)}px`;
  popover.style.top = `${String(top)}px`;
}

function Popover({
  open,
  onOpenChange,
  anchorRef,
  align = 'start',
  width = 288,
  className,
  children,
  ...props
}: Omit<ComponentProps<'div'>, 'popover' | 'onToggle' | 'children'> & {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The element the panel sits next to — its trigger. Focus returns to it on close. */
  readonly anchorRef: RefObject<HTMLElement | null>;
  readonly align?: 'start' | 'end';
  /** In px; narrowed to fit the viewport. */
  readonly width?: number;
  readonly children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);

  // Show or hide the element to match `open`. A layout effect, so the panel
  // is shown — and placed, below — before the browser paints.
  useLayoutEffect(() => {
    const popover = ref.current;
    if (popover === null) return;
    const showing = popover.matches(':popover-open');
    if (open && !showing) {
      const source = anchorRef.current;
      popover.showPopover(source === null ? {} : { source });
    } else if (!open && showing) {
      popover.hidePopover();
    }
  }, [open, anchorRef]);

  // Keep it next to the anchor while open: now, when the window resizes, when
  // anything scrolls, and when its own content changes size (a search that
  // narrows the list would otherwise leave a flipped panel floating).
  useLayoutEffect(() => {
    const popover = ref.current;
    const anchor = anchorRef.current;
    if (!open || popover === null || anchor === null) return;
    const update = () => {
      place(popover, anchor, align, width);
    };
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && popover.contains(event.target)) return;
      update();
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(popover);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', onScroll, { capture: true });
      observer?.disconnect();
    };
  }, [open, anchorRef, align, width]);

  const handleToggle = (event: ToggleEvent<HTMLDivElement>) => {
    if (event.newState !== 'closed') return;
    const active = document.activeElement;
    if (active === null || active === document.body || event.currentTarget.contains(active)) {
      anchorRef.current?.focus();
    }
    // Only a close the browser made is news to the caller; one it made by
    // setting `open` is not reported back to it.
    if (open) onOpenChange(false);
  };

  return (
    <div
      ref={ref}
      popover="auto"
      data-slot="popover"
      className={cn(
        'fixed inset-auto m-0 max-h-[calc(100dvh-1rem)] overflow-auto rounded-lg border bg-popover p-0 text-[13px] text-popover-foreground shadow-lg',
        'transition-[opacity,translate] duration-100 ease-out starting:-translate-y-1 starting:opacity-0 motion-reduce:transition-none',
        className,
      )}
      onToggle={handleToggle}
      {...props}
    >
      {open ? children : null}
    </div>
  );
}

export { Popover };
