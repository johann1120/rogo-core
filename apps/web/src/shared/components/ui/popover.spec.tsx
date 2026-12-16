// @vitest-environment jsdom

// The panel under every picker and menu. jsdom has no Popover API, so
// `vitest.setup.ts` stands in for the platform (the showing state, the
// `toggle` event, Esc and light dismiss) — the first block pins that the
// polyfill ran, so a dropped `setupFiles` entry fails here rather than as
// "showPopover is not a function" in every picker spec.

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Menu } from './menu';
import { Popover } from './popover';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Harness({
  align,
  onOpenChange,
}: {
  readonly align?: 'start' | 'end';
  readonly onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        aria-expanded={open}
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        Actions
      </button>
      <button type="button">Elsewhere</button>
      <Popover
        open={open}
        onOpenChange={(next) => {
          onOpenChange?.(next);
          setOpen(next);
        }}
        anchorRef={anchorRef}
        {...(align === undefined ? {} : { align })}
        width={240}
      >
        <Menu
          aria-label="Actions"
          items={[
            { id: 'edit', label: 'Edit' },
            { id: 'delete', label: 'Delete', danger: true },
          ]}
          onSelect={() => {
            setOpen(false);
          }}
        />
      </Popover>
    </>
  );
}

function panel(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[data-slot="popover"]');
  if (el === null) throw new Error('no popover');
  return el;
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    x: left,
    y: top,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  };
}

describe('the jsdom polyfill', () => {
  it('gives elements showPopover/hidePopover, :popover-open and the toggle event', () => {
    const el = document.createElement('div');
    el.popover = 'auto';
    document.body.append(el);
    const states: string[] = [];
    el.addEventListener('toggle', (event) => {
      states.push((event as unknown as { newState: string }).newState);
    });
    el.showPopover();
    expect(el.matches(':popover-open')).toBe(true);
    el.hidePopover();
    expect(el.matches(':popover-open')).toBe(false);
    expect(states).toEqual(['open', 'closed']);
    el.remove();
  });
});

describe('Popover', () => {
  it('renders nothing inside while closed, and shows its content on open', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(panel().getAttribute('popover')).toBe('auto');
    expect(panel().matches(':popover-open')).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Actions' }));
    expect(panel().matches(':popover-open')).toBe(true);
    expect(screen.getByRole('menu', { name: 'Actions' })).toBeTruthy();
    // The content takes focus once the panel is on screen.
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Edit' }));
  });

  it('closes on Esc, reports it, and returns focus to the trigger', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<Harness onOpenChange={onOpenChange} />);
    const trigger = screen.getByRole('button', { name: 'Actions' });
    await user.click(trigger);

    await user.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
    expect(panel().matches(':popover-open')).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('closes on a click outside, leaving focus where the click put it', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<Harness onOpenChange={onOpenChange} />);
    await user.click(screen.getByRole('button', { name: 'Actions' }));

    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    await user.click(elsewhere);
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(elsewhere);
  });

  it('closes, not reopens, when its trigger is clicked again', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Actions' });
    await user.click(trigger);
    await user.click(trigger);
    expect(panel().matches(':popover-open')).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('hides when the caller closes it, without reporting that close back', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<Harness onOpenChange={onOpenChange} />);
    const trigger = screen.getByRole('button', { name: 'Actions' });
    await user.click(trigger);

    // Picking an item makes the caller set `open` to false.
    await user.keyboard('{Enter}');
    expect(panel().matches(':popover-open')).toBe(false);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
  });

  it('opens and picks from the keyboard alone', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Actions' }));
    await user.keyboard('{Enter}');
    expect(screen.getByRole('menu')).toBeTruthy();
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Delete' }));
    await user.keyboard(' ');
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

/** Stub the layout jsdom does not compute: the viewport's width, the panel's height, the anchor's rect. */
function layout(anchor: DOMRect, { viewportWidth = 1024, height = 200 } = {}) {
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    value: viewportWidth,
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function offset(
    this: HTMLElement,
  ) {
    return this.dataset['slot'] === 'popover' ? height : 0;
  });
  const trigger = screen.getByRole('button', { name: 'Actions' });
  vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(anchor);
  return trigger;
}

describe('Popover placement', () => {
  it('sits under its anchor, at its start edge, at the width asked for', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(layout(rect(100, 40, 80, 32)));
    expect(panel().style.top).toBe('76px'); // bottom 72 + the 4px gap
    expect(panel().style.left).toBe('100px');
    expect(panel().style.width).toBe('240px');
  });

  it('flips above when there is no room below', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    // jsdom's viewport is 768px tall: 732 + 4 + 200 would overflow it.
    await user.click(layout(rect(100, 700, 80, 32)));
    expect(panel().style.top).toBe('496px'); // 700 - 4 - 200
  });

  it('aligns to the end edge, and stays inside a narrow viewport', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Harness align="end" />);
    await user.click(layout(rect(700, 40, 200, 32)));
    expect(panel().style.left).toBe('660px'); // right 900 - 240
    unmount();

    render(<Harness />);
    await user.click(layout(rect(100, 40, 80, 32), { viewportWidth: 200 }));
    expect(panel().style.width).toBe('184px'); // 200 - 8px each side
    expect(panel().style.left).toBe('8px');
  });
});
