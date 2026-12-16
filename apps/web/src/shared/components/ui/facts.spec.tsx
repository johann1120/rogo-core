// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Facts } from './facts';

afterEach(cleanup);

describe('Facts', () => {
  it('renders nothing for an empty list', () => {
    const { container } = render(<Facts items={[]} />);
    expect(container.innerHTML).toBe('');
  });

  it('renders one fact as an inline span, not a one-bullet list', () => {
    const { container } = render(<Facts items={['Only this.']} />);
    const facts = screen.getByTestId('facts');
    expect(facts.tagName).toBe('SPAN');
    expect(facts.textContent).toBe('Only this.');
    expect(container.querySelector('ul')).toBeNull();
  });

  it('renders two or more facts as a list with one item each', () => {
    render(<Facts items={['First.', 'Second.', 'Third.']} />);
    const facts = screen.getByTestId('facts');
    expect(facts.tagName).toBe('UL');
    const items = facts.querySelectorAll('li');
    expect(items).toHaveLength(3);
    expect(
      [...items].map((li) => li.querySelector('span:not([aria-hidden])')?.textContent),
    ).toEqual(['First.', 'Second.', 'Third.']);
  });

  it('applies the muted tone to both shapes', () => {
    render(<Facts items={['One.']} muted />);
    expect(screen.getByTestId('facts').className).toContain('text-muted-foreground');
    cleanup();
    render(<Facts items={['One.', 'Two.']} muted />);
    expect(screen.getByTestId('facts').className).toContain('text-muted-foreground');
  });

  it('passes className through to the root element', () => {
    render(<Facts items={['One.', 'Two.']} className="font-mono text-xs" />);
    const facts = screen.getByTestId('facts');
    expect(facts.className).toContain('font-mono');
    expect(facts.className).toContain('space-y-0.5');
  });

  it('renders duplicate facts without a key warning', () => {
    // Not silenced on purpose: a duplicate-key warning that does slip through
    // should be visible in the run, not swallowed.
    const consoleError = vi.spyOn(console, 'error');
    try {
      render(<Facts items={['Same.', 'Same.']} />);
      expect(screen.getByTestId('facts').querySelectorAll('li')).toHaveLength(2);
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });
});
