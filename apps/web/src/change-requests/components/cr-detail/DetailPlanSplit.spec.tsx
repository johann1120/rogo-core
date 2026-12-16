// @vitest-environment jsdom
// The detail/bottom-panel split: both panes present, the panel's tabs picking
// what it shows, the panel collapsible to its bar, the separator resizable
// from the keyboard, and the preference remembered.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { Button } from '@/shared/components/ui/button';

import { DetailPlanSplit, useOpenBottomTab } from './DetailPlanSplit';

const STORAGE_KEY = 'rogo.cr.planSplit';

function renderSplit() {
  return render(
    <DetailPlanSplit
      detail={<p>the detail</p>}
      tabs={[
        { id: 'plan', label: 'Plan', content: <p>the plan</p> },
        { id: 'hld', label: 'High-level design', content: <p>the design</p> },
      ]}
    />,
  );
}

describe('DetailPlanSplit', () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
  });
  afterEach(cleanup);

  it('shows the detail above the plan', () => {
    renderSplit();
    expect(screen.getByTestId('detail-pane').textContent).toBe('the detail');
    expect(screen.getByTestId('plan-pane').textContent).toBe('the plan');
  });

  it('shows the picked tab, and remembers it', () => {
    renderSplit();
    expect(screen.getByRole('tab', { name: 'Plan' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: 'High-level design' }));
    expect(screen.getByRole('tabpanel').textContent).toBe('the design');

    cleanup();
    renderSplit();
    expect(screen.getByTestId('plan-pane').textContent).toBe('the design');
  });

  it('moves between tabs with the arrow keys, wrapping', () => {
    renderSplit();
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Plan' }), { key: 'ArrowRight' });
    expect(screen.getByTestId('plan-pane').textContent).toBe('the design');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'High-level design' }), {
      key: 'ArrowRight',
    });
    expect(screen.getByTestId('plan-pane').textContent).toBe('the plan');
  });

  it('brings a hidden panel back on the tab picked', () => {
    renderSplit();
    fireEvent.click(screen.getByTestId('plan-toggle'));
    fireEvent.click(screen.getByRole('tab', { name: 'High-level design' }));
    expect(screen.getByTestId('plan-pane').textContent).toBe('the design');
  });

  it('puts the panel away when the open tab is clicked again, and back on a third click', () => {
    renderSplit();
    fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
    expect(screen.queryByTestId('plan-pane')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
    expect(screen.getByTestId('plan-pane').textContent).toBe('the plan');
  });

  it('falls back to the first tab when the remembered one is not on this page', () => {
    globalThis.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ pct: 35, hidden: false, tab: 'gone' }),
    );
    renderSplit();
    expect(screen.getByTestId('plan-pane').textContent).toBe('the plan');
  });

  it('hides the plan but keeps the bar that brings it back', () => {
    renderSplit();
    fireEvent.click(screen.getByTestId('plan-toggle'));
    expect(screen.queryByTestId('plan-pane')).toBeNull();
    expect(screen.getByTestId('plan-toggle').textContent).toBe('Show');
    fireEvent.click(screen.getByTestId('plan-toggle'));
    expect(screen.getByTestId('plan-pane')).not.toBeNull();
  });

  it('resizes from the keyboard and stops at the ends', () => {
    renderSplit();
    const handle = screen.getByTestId('plan-split-handle');
    const before = Number(handle.getAttribute('aria-valuenow'));
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect(Number(handle.getAttribute('aria-valuenow'))).toBeGreaterThan(before);
    fireEvent.keyDown(handle, { key: 'End' });
    expect(handle.getAttribute('aria-valuenow')).toBe(handle.getAttribute('aria-valuemax'));
    fireEvent.keyDown(handle, { key: 'Home' });
    expect(handle.getAttribute('aria-valuenow')).toBe(handle.getAttribute('aria-valuemin'));
  });

  it('remembers the split and the hidden state', () => {
    renderSplit();
    fireEvent.keyDown(screen.getByTestId('plan-split-handle'), { key: 'End' });
    fireEvent.click(screen.getByTestId('plan-toggle'));
    const stored: unknown = JSON.parse(globalThis.localStorage.getItem(STORAGE_KEY) ?? 'null');
    expect(stored).toEqual({ pct: 75, hidden: true, tab: null });

    cleanup();
    renderSplit();
    expect(screen.queryByTestId('plan-pane')).toBeNull();
  });

  // The key predates the tabs: a value stored then has no `tab`. It still
  // loads — its split and its hidden state as stored, on the first tab.
  it('loads a value stored before the tabs, on the first tab', () => {
    globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify({ pct: 50, hidden: false }));
    renderSplit();
    expect(screen.getByTestId('plan-split-handle').getAttribute('aria-valuenow')).toBe('50');
    expect(screen.getByTestId('plan-pane').textContent).toBe('the plan');
    expect(screen.getByRole('tab', { name: 'Plan' }).getAttribute('aria-selected')).toBe('true');
    expect(
      screen.getByRole('tab', { name: 'High-level design' }).getAttribute('aria-selected'),
    ).toBe('false');
  });

  it('loads a hidden value stored before the tabs as hidden, and shows it at its split', () => {
    globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify({ pct: 40, hidden: true }));
    renderSplit();
    expect(screen.queryByTestId('plan-pane')).toBeNull();
    expect(screen.queryByTestId('plan-split-handle')).toBeNull();
    expect(screen.getByTestId('plan-toggle').textContent).toBe('Show');
    fireEvent.click(screen.getByTestId('plan-toggle'));
    expect(screen.getByTestId('plan-split-handle').getAttribute('aria-valuenow')).toBe('40');
    expect(screen.getByTestId('plan-pane').textContent).toBe('the plan');
  });

  // A blocked or unreadable store is a private window, not a bug: the pane
  // renders at its default rather than throwing on first paint.
  it('renders at the default when the stored value is junk', () => {
    globalThis.localStorage.setItem(STORAGE_KEY, 'not json');
    renderSplit();
    expect(screen.getByTestId('plan-split-handle').getAttribute('aria-valuenow')).toBe('35');
  });
});

function storedSplit(): unknown {
  return JSON.parse(globalThis.localStorage.getItem(STORAGE_KEY) ?? 'null');
}

// Phase 3.6 — the tab rides along with the split: a resize keeps it, a
// fallback is computed at render and never written, the grip keeps its
// window-splitter keys beside the tablist, and the hidden bar is still a
// tablist with nothing selected.
describe('DetailPlanSplit — tabs and the split', () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
  });
  afterEach(cleanup);

  it('keeps the picked tab across a keyboard resize', () => {
    renderSplit();
    fireEvent.click(screen.getByRole('tab', { name: 'High-level design' }));
    const handle = screen.getByTestId('plan-split-handle');
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect(handle.getAttribute('aria-valuenow')).toBe('40');
    expect(storedSplit()).toEqual({ pct: 40, hidden: false, tab: 'hld' });
    expect(screen.getByTestId('plan-pane').textContent).toBe('the design');
    expect(
      screen.getByRole('tab', { name: 'High-level design' }).getAttribute('aria-selected'),
    ).toBe('true');
  });

  it('does not write the fallback over a stored tab this page does not have', () => {
    globalThis.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ pct: 35, hidden: false, tab: 'gone' }),
    );
    renderSplit();
    expect(screen.getByTestId('plan-pane').textContent).toBe('the plan');
    expect(screen.getByRole('tab', { name: 'Plan' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(screen.getByTestId('plan-split-handle'), { key: 'ArrowUp' });
    expect(storedSplit()).toEqual({ pct: 40, hidden: false, tab: 'gone' });
    expect(screen.getByTestId('plan-pane').textContent).toBe('the plan');
  });

  it('the grip is a window splitter beside the tablist, resized with Up/Down', () => {
    renderSplit();
    const handle = screen.getByRole('separator', { name: 'Resize bottom panel' });
    expect(handle).toBe(screen.getByTestId('plan-split-handle'));
    expect(handle.getAttribute('aria-valuenow')).toBe('35');
    expect(handle.getAttribute('aria-valuemin')).toBe('15');
    expect(handle.getAttribute('aria-valuemax')).toBe('75');
    // Beside the tablist, not inside it.
    expect(screen.getByRole('tablist', { name: 'Bottom panel' }).contains(handle)).toBe(false);
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect(handle.getAttribute('aria-valuenow')).toBe('40');
    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    expect(handle.getAttribute('aria-valuenow')).toBe('30');
    // A tab key on the grip resizes nothing and picks no tab.
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(handle.getAttribute('aria-valuenow')).toBe('30');
    expect(screen.getByTestId('plan-pane').textContent).toBe('the plan');
  });

  it('the tabs move with Left/Right and do not resize the split', () => {
    renderSplit();
    const handle = screen.getByTestId('plan-split-handle');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Plan' }), { key: 'ArrowLeft' });
    expect(screen.getByTestId('plan-pane').textContent).toBe('the design');
    expect(handle.getAttribute('aria-valuenow')).toBe('35');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'High-level design' }), { key: 'Home' });
    expect(screen.getByTestId('plan-pane').textContent).toBe('the plan');
  });

  it('hidden: the bar shows the tab labels, none selected', () => {
    renderSplit();
    fireEvent.click(screen.getByRole('tab', { name: 'High-level design' }));
    fireEvent.click(screen.getByTestId('plan-toggle'));
    expect(screen.queryByRole('tabpanel')).toBeNull();
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Plan', 'High-level design']);
    for (const t of tabs) expect(t.getAttribute('aria-selected')).toBe('false');
    // The tab stop stays on the tab last shown.
    expect(screen.getByRole('tab', { name: 'High-level design' }).tabIndex).toBe(0);
    expect(screen.getByRole('tab', { name: 'Plan' }).tabIndex).toBe(-1);
  });

  it('hidden: clicking a tab shows the panel on that tab, and stores it shown', () => {
    renderSplit();
    fireEvent.click(screen.getByTestId('plan-toggle'));
    fireEvent.click(screen.getByRole('tab', { name: 'High-level design' }));
    expect(screen.getByRole('tabpanel', { name: 'High-level design' }).textContent).toBe(
      'the design',
    );
    expect(screen.getByTestId('plan-toggle').textContent).toBe('Hide');
    expect(storedSplit()).toEqual({ pct: 35, hidden: false, tab: 'hld' });

    fireEvent.click(screen.getByTestId('plan-toggle'));
    fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
    expect(screen.getByRole('tabpanel', { name: 'Plan' }).textContent).toBe('the plan');
  });
  it('opens a tab from elsewhere on the page — also a put-away panel', () => {
    function Opener() {
      const open = useOpenBottomTab();
      return (
        <Button
          onClick={() => {
            open('hld');
          }}
        >
          open the design
        </Button>
      );
    }
    render(<Opener />);
    renderSplit();
    fireEvent.click(screen.getByTestId('plan-toggle'));
    expect(screen.queryByTestId('plan-pane')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'open the design' }));
    expect(screen.getByRole('tabpanel', { name: 'High-level design' }).textContent).toBe(
      'the design',
    );
    expect(storedSplit()).toEqual({ pct: 35, hidden: false, tab: 'hld' });
  });
});
