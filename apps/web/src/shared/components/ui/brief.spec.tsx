// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Brief } from './brief';

afterEach(cleanup);

describe('Brief', () => {
  it('renders nothing for an empty list', () => {
    const { container } = render(<Brief items={[]} />);
    expect(container.innerHTML).toBe('');
  });

  it('renders one entry as its line alone — an inline span, nothing folded', () => {
    const { container } = render(<Brief items={['Only this.']} />);
    const brief = screen.getByTestId('brief');
    expect(brief.tagName).toBe('SPAN');
    expect(brief.textContent).toBe('Only this.');
    expect(container.querySelector('details')).toBeNull();
  });

  it('shows the first entry as the line and folds the rest under Details (N)', () => {
    render(<Brief items={['The summary.', 'First fact.', 'Second fact.']} />);
    expect(screen.getByTestId('brief-line').textContent).toBe('The summary.');
    const details = screen.getByTestId('brief-details');
    expect(details.tagName).toBe('DETAILS');
    expect(details.querySelector('summary')?.textContent).toBe('Details (2)');
    const facts = details.querySelector('[data-testid="facts"]');
    expect(facts?.querySelectorAll('li')).toHaveLength(2);
    expect(facts?.textContent).toContain('First fact.');
    expect(facts?.textContent).toContain('Second fact.');
    expect(facts?.textContent).not.toContain('The summary.');
  });

  it('is folded by default', () => {
    render(<Brief items={['The summary.', 'A fact.']} />);
    expect(screen.getByTestId('brief-details').hasAttribute('open')).toBe(false);
  });

  it('opens on a click on Details, and closes again', async () => {
    const user = userEvent.setup();
    render(<Brief items={['The summary.', 'A fact.']} />);
    const details = screen.getByTestId('brief-details');
    await user.click(screen.getByText('Details (1)'));
    expect(details.hasAttribute('open')).toBe(true);
    await user.click(screen.getByText('Details (1)'));
    expect(details.hasAttribute('open')).toBe(false);
  });

  // jsdom does not run a <summary>'s keyboard activation (a browser opens it
  // on Enter and Space natively); what is checked here is that the keyboard
  // reaches it — a native <summary>, in the tab order.
  it('puts Details in the tab order as a native summary', async () => {
    const user = userEvent.setup();
    render(<Brief items={['The summary.', 'A fact.']} />);
    await user.tab();
    const focused = document.activeElement;
    expect(focused?.tagName).toBe('SUMMARY');
    expect(focused?.textContent).toBe('Details (1)');
  });

  it('applies the muted tone and className to both shapes, lineClassName to the line only', () => {
    render(<Brief items={['One.']} muted className="text-xs" lineClassName="font-semibold" />);
    const one = screen.getByTestId('brief');
    expect(one.className).toContain('text-muted-foreground');
    expect(one.className).toContain('text-xs');
    expect(one.className).toContain('font-semibold');
    cleanup();
    render(
      <Brief items={['One.', 'Two.']} muted className="text-xs" lineClassName="font-semibold" />,
    );
    const two = screen.getByTestId('brief');
    expect(two.className).toContain('text-muted-foreground');
    expect(two.className).toContain('text-xs');
    expect(two.className).not.toContain('font-semibold');
    expect(screen.getByTestId('brief-line').className).toContain('font-semibold');
  });

  it('keeps its column when a caller passes `block` for the one-line shape', () => {
    render(<Brief items={['One.', 'Two.']} className="mt-1 block" />);
    const brief = screen.getByTestId('brief');
    expect(brief.className).toContain('flex');
    expect(brief.className).not.toContain('block');
    expect(brief.className).toContain('mt-1');
  });

  it('renders duplicate facts without a key warning', () => {
    // Not silenced on purpose: a duplicate-key warning that does slip through
    // should be visible in the run, not swallowed.
    const consoleError = vi.spyOn(console, 'error');
    try {
      render(<Brief items={['Same.', 'Same.', 'Same.']} />);
      expect(screen.getByTestId('brief-details').querySelectorAll('li')).toHaveLength(2);
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });
});
