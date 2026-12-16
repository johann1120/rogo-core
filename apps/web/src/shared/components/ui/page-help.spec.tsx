// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import { Button } from './button';
import { PageHelp } from './page-help';

afterEach(cleanup);
const TEXT = 'An exact explanation — including punctuation.';

describe('PageHelp', () => {
  it('exact text and accessible association', async () => {
    const user = userEvent.setup();
    render(<PageHelp text={TEXT} />);
    const trigger = screen.getByRole('button', { name: 'About this page' });
    const id = trigger.getAttribute('aria-controls');
    expect(id).toBeTruthy();
    expect(document.querySelector('[role="region"]')?.textContent).toBe('');
    expect(screen.queryByText(TEXT)).toBeNull();
    expect(trigger.querySelector('[aria-hidden="true"]')?.textContent).toBe('?');
    await user.click(trigger);
    const region = screen.getByRole('region', { name: 'About this page' });
    expect(region.id).toBe(id);
    expect(region.textContent).toBe(TEXT);
  });

  it('keyboard activation and expanded state', async () => {
    const user = userEvent.setup();
    render(<PageHelp text={TEXT} />);
    const trigger = screen.getByRole('button', { name: 'About this page' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    await user.tab();
    expect(document.activeElement).toBe(trigger);
    await user.keyboard('{Enter}');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    await user.keyboard(' ');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps focus in a picker opened before the native close notification', async () => {
    const user = userEvent.setup();
    render(
      <>
        <PageHelp text={TEXT} />
        <section popover="manual" aria-label="Another picker">
          <Button>Picker option</Button>
        </section>
      </>,
    );
    const trigger = screen.getByRole('button', { name: 'About this page' });
    await user.click(trigger);
    const help = screen.getByRole('region', { name: 'About this page' });
    const picker = document.querySelector<HTMLElement>('[aria-label="Another picker"]');
    if (!picker) throw new Error('missing picker');
    // Native toggle arrives after the dismissing click has opened and focused
    // the other panel; reproduce that ordering without changing Popover.
    act(() => {
      picker.showPopover({ source: help });
      screen.getByRole('button', { name: 'Picker option' }).focus();
      help.hidePopover();
    });
    await waitFor(() => {
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
    });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Picker option' }));
    expect(picker.matches(':popover-open')).toBe(true);
    expect(screen.queryByText(TEXT)).toBeNull();
    picker.hidePopover();
  });

  it('close returns focus', async () => {
    const user = userEvent.setup();
    render(
      <>
        <PageHelp text={TEXT} />
        <Button>Elsewhere</Button>
        <p>Outside</p>
      </>,
    );
    const trigger = screen.getByRole('button', { name: 'About this page' });
    for (const close of [
      () => user.keyboard('{Escape}'),
      () => user.click(screen.getByText('Outside')),
      () => user.click(screen.getByRole('button', { name: 'Elsewhere' })),
      () => user.click(trigger),
    ]) {
      await user.click(trigger);
      await close();
      await waitFor(() => {
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).toBe(trigger);
      });
      expect(screen.queryByText(TEXT)).toBeNull();
    }
  });
});
