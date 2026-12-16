// @vitest-environment jsdom

// The ARIA tabs pattern: a tablist of tabs, one tab stop on the selected tab,
// each selected tab naming its panel and the panel naming its tab; the arrows
// move and select (wrapping), Home/End go to the ends, a click selects. A
// list with nothing selected keeps its tab stop on `focusTab`.

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type TabItem, TabPanel, Tabs, tabId, tabPanelId } from './tabs';

afterEach(cleanup);

type Pane = 'plan' | 'files' | 'design';

const ITEMS: TabItem<Pane>[] = [
  { value: 'plan', label: 'Plan' },
  { value: 'files', label: 'Files changed' },
  { value: 'design', label: 'High-level design' },
];

function Harness({
  initial = 'plan',
  focusTab,
  onSelect,
}: {
  readonly initial?: Pane | null;
  readonly focusTab?: Pane;
  readonly onSelect?: (value: Pane) => void;
}) {
  const [selected, setSelected] = useState<Pane | null>(initial);
  return (
    <>
      <button type="button">Before</button>
      <Tabs
        aria-label="Bottom panel"
        idBase="bottom"
        items={ITEMS}
        selected={selected}
        {...(focusTab === undefined ? {} : { focusTab })}
        onSelect={(next) => {
          onSelect?.(next);
          setSelected(next);
        }}
      />
      {selected !== null && (
        <TabPanel idBase="bottom" value={selected}>
          {`the ${selected} panel`}
        </TabPanel>
      )}
      <button type="button">After</button>
    </>
  );
}

function tab(name: string): HTMLElement {
  return screen.getByRole('tab', { name });
}

function tabStops(): HTMLElement[] {
  return screen.getAllByRole('tab').filter((t) => t.tabIndex === 0);
}

describe('Tabs', () => {
  it('is a named tablist of tabs, the selected one marked', () => {
    render(<Harness />);
    expect(screen.getByRole('tablist', { name: 'Bottom panel' })).toBeTruthy();
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    expect(tab('Plan').getAttribute('aria-selected')).toBe('true');
    expect(tab('Files changed').getAttribute('aria-selected')).toBe('false');
    expect(tab('High-level design').getAttribute('aria-selected')).toBe('false');
  });

  it('names the panel from the selected tab only, and the panel names its tab', () => {
    render(<Harness />);
    const panel = screen.getByRole('tabpanel');
    expect(panel.id).toBe(tabPanelId('bottom', 'plan'));
    expect(tab('Plan').id).toBe(tabId('bottom', 'plan'));
    expect(tab('Plan').getAttribute('aria-controls')).toBe(panel.id);
    expect(tab('Files changed').hasAttribute('aria-controls')).toBe(false);
    expect(tab('High-level design').hasAttribute('aria-controls')).toBe(false);
    expect(panel.getAttribute('aria-labelledby')).toBe(tab('Plan').id);
    expect(screen.getByRole('tabpanel', { name: 'Plan' }).textContent).toBe('the plan panel');
  });

  it('is one tab stop, on the selected tab', async () => {
    const user = userEvent.setup();
    render(<Harness initial="files" />);
    expect(tabStops()).toEqual([tab('Files changed')]);
    await user.click(screen.getByRole('button', { name: 'Before' }));
    await user.tab();
    expect(document.activeElement).toBe(tab('Files changed'));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'After' }));
  });

  it('with nothing selected: no tab selected, no panel, the tab stop on focusTab', () => {
    render(<Harness initial={null} focusTab="design" />);
    for (const t of screen.getAllByRole('tab')) {
      expect(t.getAttribute('aria-selected')).toBe('false');
      expect(t.hasAttribute('aria-controls')).toBe(false);
    }
    expect(screen.queryByRole('tabpanel')).toBeNull();
    expect(tabStops()).toEqual([tab('High-level design')]);
  });

  it('with nothing selected and no focusTab, the tab stop is the first tab', () => {
    render(<Harness initial={null} />);
    expect(tabStops()).toEqual([tab('Plan')]);
  });

  it('moves, selects and focuses with Left/Right, wrapping at both ends', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn<(value: Pane) => void>();
    render(<Harness onSelect={onSelect} />);
    await user.click(screen.getByRole('button', { name: 'Before' }));
    await user.tab();
    expect(document.activeElement).toBe(tab('Plan'));

    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(tab('Files changed'));
    expect(tab('Files changed').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel').textContent).toBe('the files panel');
    await user.keyboard('{ArrowRight}{ArrowRight}');
    // Wrapped past the last tab to the first.
    expect(document.activeElement).toBe(tab('Plan'));
    await user.keyboard('{ArrowLeft}');
    // Wrapped past the first tab to the last.
    expect(document.activeElement).toBe(tab('High-level design'));
    expect(tab('High-level design').getAttribute('aria-selected')).toBe('true');
    expect(tabStops()).toEqual([tab('High-level design')]);
    expect(onSelect.mock.calls.map(([value]) => value)).toEqual([
      'files',
      'design',
      'plan',
      'design',
    ]);
  });

  it('goes to the ends with Home/End', async () => {
    const user = userEvent.setup();
    render(<Harness initial="files" />);
    await user.click(screen.getByRole('button', { name: 'Before' }));
    await user.tab();
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(tab('High-level design'));
    expect(tab('High-level design').getAttribute('aria-selected')).toBe('true');
    await user.keyboard('{Home}');
    expect(document.activeElement).toBe(tab('Plan'));
    expect(tab('Plan').getAttribute('aria-selected')).toBe('true');
  });

  it('ignores other keys', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn<(value: Pane) => void>();
    render(<Harness onSelect={onSelect} />);
    await user.click(screen.getByRole('button', { name: 'Before' }));
    await user.tab();
    await user.keyboard('{ArrowDown}{ArrowUp}a');
    expect(onSelect).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(tab('Plan'));
  });

  it('with nothing selected, the arrows start from focusTab', async () => {
    const user = userEvent.setup();
    render(<Harness initial={null} focusTab="files" />);
    await user.click(screen.getByRole('button', { name: 'Before' }));
    await user.tab();
    expect(document.activeElement).toBe(tab('Files changed'));
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(tab('High-level design'));
    expect(tab('High-level design').getAttribute('aria-selected')).toBe('true');
  });

  it('selects on a click', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(tab('High-level design'));
    expect(tab('High-level design').getAttribute('aria-selected')).toBe('true');
    expect(tab('Plan').getAttribute('aria-selected')).toBe('false');
    expect(tab('High-level design').tabIndex).toBe(0);
    expect(tab('Plan').tabIndex).toBe(-1);
    expect(screen.getByRole('tabpanel', { name: 'High-level design' }).textContent).toBe(
      'the design panel',
    );
  });
});
