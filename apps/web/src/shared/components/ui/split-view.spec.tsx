// @vitest-environment jsdom

// The list beside the item: the divider is a window splitter a keyboard can
// move as well as a pointer, it stops at the minimums, the share is
// remembered under its key, and the narrow switch is CSS on the view's own
// container — asserted here as the classes it hangs on, since jsdom has no
// layout to query.

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SplitView } from './split-view';

const KEY = 'rogo.test.split';

beforeAll(() => {
  // jsdom has no pointer capture; the drag only needs the calls to exist.
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
});

beforeEach(() => {
  globalThis.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderSplit(secondary: string | null = 'the item') {
  return render(
    <SplitView
      storageKey={KEY}
      primary={<p>the list</p>}
      secondary={secondary === null ? null : <p>{secondary}</p>}
      separatorLabel="Resize the item pane"
    />,
  );
}

function slot(name: string): HTMLElement {
  const el = document.querySelector(`[data-slot="${name}"]`);
  if (el === null) throw new Error(`no [data-slot="${name}"]`);
  return el as HTMLElement;
}

// A 1000px view: 380px for the list and 420px for the item leave the item a
// share between 42% and 62%.
function layOut(width = 1000): void {
  vi.spyOn(slot('split-view'), 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, width, 600),
  );
}

describe('SplitView', () => {
  it('shows both panes, the divider controlling the secondary one', () => {
    renderSplit();
    expect(screen.getByText('the list')).toBeTruthy();
    expect(screen.getByText('the item')).toBeTruthy();
    const divider = screen.getByRole('separator', { name: 'Resize the item pane' });
    expect(divider.getAttribute('aria-orientation')).toBe('vertical');
    expect(divider.getAttribute('aria-valuenow')).toBe('43');
    const controls = divider.getAttribute('aria-controls') ?? '';
    expect(document.querySelector(`[id="${controls}"]`)).toBe(slot('split-view-secondary'));
  });

  it('gives the primary pane the whole width when nothing is open', () => {
    renderSplit(null);
    expect(screen.queryByRole('separator')).toBeNull();
    expect(document.querySelector('[data-slot="split-view-secondary"]')).toBeNull();
    expect(slot('split-view-primary').className).not.toContain('@max-[920px]/split:hidden');
  });

  it('shows only the open pane when narrow — by container query, not measurement', () => {
    renderSplit();
    expect(slot('split-view').className).toContain('@container/split');
    expect(slot('split-view-primary').className).toContain('@max-[920px]/split:hidden');
    expect(slot('split-view-separator').className).toContain('@max-[920px]/split:hidden');
    expect(slot('split-view-secondary').className).toContain('@max-[920px]/split:w-full');
  });

  it('resizes from the keyboard, the divider moving the way the arrow points', async () => {
    const user = userEvent.setup();
    renderSplit();
    layOut();
    await user.tab();
    const divider = screen.getByRole('separator');
    expect(document.activeElement).toBe(divider);

    await user.keyboard('{ArrowLeft}');
    expect(divider.getAttribute('aria-valuenow')).toBe('45');
    // Two steps right would be 41%; the item's 420px minimum stops it at 42%.
    await user.keyboard('{ArrowRight}{ArrowRight}');
    expect(divider.getAttribute('aria-valuenow')).toBe('42');
    await user.keyboard('{End}');
    expect(divider.getAttribute('aria-valuenow')).toBe('62');
    await user.keyboard('{Home}');
    expect(divider.getAttribute('aria-valuenow')).toBe('42');
  });

  it('follows a pointer drag and stops at the minimums', async () => {
    const user = userEvent.setup();
    renderSplit();
    layOut();
    const divider = screen.getByRole('separator');

    await user.pointer([
      { keys: '[MouseLeft>]', target: divider, coords: { clientX: 570 } },
      { coords: { clientX: 500 } },
    ]);
    expect(divider.getAttribute('aria-valuenow')).toBe('50');
    expect(divider.dataset['dragging']).toBe('');
    // Nothing is stored until the pointer lets go.
    expect(globalThis.localStorage.getItem(KEY)).toBeNull();

    await user.pointer([{ coords: { clientX: 100 } }, { keys: '[/MouseLeft]' }]);
    expect(divider.getAttribute('aria-valuenow')).toBe('62');
    expect(divider.dataset['dragging']).toBeUndefined();
    expect(globalThis.localStorage.getItem(KEY)).toBe('62');
  });

  it('remembers the share under its key', async () => {
    const user = userEvent.setup();
    renderSplit();
    screen.getByRole('separator').focus();
    await user.keyboard('{ArrowLeft}');
    expect(globalThis.localStorage.getItem(KEY)).toBe('45');

    cleanup();
    renderSplit();
    expect(screen.getByRole('separator').getAttribute('aria-valuenow')).toBe('45');
  });

  it('reads a junk stored value as the default', () => {
    globalThis.localStorage.setItem(KEY, 'wide');
    renderSplit();
    expect(screen.getByRole('separator').getAttribute('aria-valuenow')).toBe('43');
  });
});

it('collapses the secondary pane without unmounting its content or resetting width', async () => {
  const input = <input aria-label="Assistant draft" defaultValue="Keep this draft" />;
  const ui = (hidden: boolean) => (
    <SplitView storageKey={KEY} primary={<p>CR</p>} secondary={input} secondaryHidden={hidden} />
  );
  const rendered = render(ui(false));
  const draft = screen.getByRole('textbox', { name: 'Assistant draft' });
  layOut();
  await userEvent.click(screen.getByRole('separator'));
  await userEvent.keyboard('{ArrowLeft}');
  const width = screen.getByRole('separator').getAttribute('aria-valuenow');
  rendered.rerender(ui(true));
  expect(screen.queryByRole('separator')).toBeNull();
  expect(slot('split-view-secondary').hidden).toBe(true);
  expect(draft.isConnected).toBe(true);
  rendered.rerender(ui(false));
  expect(screen.getByRole('textbox', { name: 'Assistant draft' })).toBe(draft);
  expect(draft).toHaveProperty('value', 'Keep this draft');
  expect(screen.getByRole('separator').getAttribute('aria-valuenow')).toBe(width);
});
