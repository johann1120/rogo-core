// @vitest-environment jsdom

// "Nothing here": what is missing as a heading, the line under it, and the
// actions that start something — each slot rendered only when given.

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Button } from './button';
import { EmptyState } from './empty-state';

afterEach(cleanup);

describe('EmptyState', () => {
  it('shows the title as a heading, the line, the icon hidden from assistive tech, and the actions', async () => {
    const user = userEvent.setup();
    const start = vi.fn();
    render(
      <EmptyState
        icon={<svg data-testid="icon" />}
        title="Nothing is tracked for Rogo yet"
        description="Add the work you already know about."
        actions={<Button onClick={start}>New request</Button>}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Nothing is tracked for Rogo yet' })).toBeTruthy();
    expect(screen.getByText('Add the work you already know about.')).toBeTruthy();
    expect(screen.getByTestId('icon').parentElement?.getAttribute('aria-hidden')).toBe('true');

    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New request' }));
    await user.keyboard('{Enter}');
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('renders only the title when that is all it is given', () => {
    render(<EmptyState title="No work items match" />);
    const root = document.querySelector('[data-slot="empty-state"]');
    expect(root?.children).toHaveLength(1);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
