// @vitest-environment jsdom

// A Bug's severity: the four levels Critical to Low, each with its bars and
// what it means, picked by pointer or keyboard.

import type { Severity } from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Label } from '@/shared/components/ui/label';

import { SeverityPicker } from './SeverityPicker';

afterEach(cleanup);

function Harness({ onChange }: { readonly onChange?: (value: Severity) => void }) {
  const [value, setValue] = useState<Severity>('medium');
  return (
    <>
      <Label htmlFor="f-sev">Severity</Label>
      <SeverityPicker
        id="f-sev"
        value={value}
        onChange={(next) => {
          onChange?.(next);
          setValue(next);
        }}
      />
    </>
  );
}

function item(name: string): HTMLElement {
  return screen.getByRole('menuitemcheckbox', {
    name: (accessible) => accessible.startsWith(name),
  });
}

describe('SeverityPicker', () => {
  it('is named by its label and shows the current level with its bars', () => {
    const { container } = render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Severity' });
    expect(trigger.textContent).toBe('Medium');
    expect(container.querySelectorAll('rect[data-filled="true"]')).toHaveLength(2);
  });

  it('offers the four levels in order, each with its meaning and bars, the current one checked', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Severity' }));
    const menu = screen.getByRole('menu', { name: 'Severity' });
    const levels = within(menu).getAllByRole('menuitemcheckbox');
    expect(levels.map((level) => level.textContent)).toEqual([
      'CriticalCrashes, data loss or corruption, or a core function unusable, with no workaround',
      'HighA major function is wrong or broken; the workaround is poor',
      'MediumWrong, incomplete or inconsistent results',
      'LowCosmetic or minor; an easy workaround exists',
    ]);
    expect(
      levels.map((level) => level.querySelectorAll('rect[data-filled="true"]').length),
    ).toEqual([4, 3, 2, 1]);
    expect(item('Medium').getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(item('Medium'));
  });

  it('picks a level by pointer and closes', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.click(screen.getByRole('button', { name: 'Severity' }));
    await user.click(item('Critical'));
    expect(onChange).toHaveBeenCalledExactlyOnceWith('critical');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('button', { name: 'Severity' }).textContent).toBe('Critical');
  });

  it('picks a level from the keyboard and returns focus to the trigger', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.tab();
    await user.keyboard('{Enter}');
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenCalledExactlyOnceWith('low');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Severity' }));
  });
});
