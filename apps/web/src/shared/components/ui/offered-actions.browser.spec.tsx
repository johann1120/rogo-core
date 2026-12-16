// `<OfferedActions>` in a real browser (_plans/next-actions.md 2.2): in a 23rem column — the
// Dashboard's attention card — the offers wrap onto lines of their own, no button and no drops line
// runs past the column, and nothing scrolls sideways.

import type { ActionOffer } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OfferedActions } from './offered-actions';

const subject = { type: 'park', id: 'cr-21', version: 'v1' };
const offer = (kind: string, label: string, drops: string | null = null): ActionOffer => ({
  subject,
  kind,
  mode: 'command',
  label,
  meaning: label,
  consequence: { keeps: 'Keeps the branch.', drops },
  primary: kind === 'resume',
});

afterEach(() => {
  cleanup();
});

describe('<OfferedActions> layout', () => {
  it('wraps in a 23rem column, nothing past its edge', () => {
    render(
      <div data-testid="column" style={{ width: '23rem' }}>
        <OfferedActions
          offers={[
            offer('resume', 'Revise again'),
            offer('override', 'Override the review as it stands'),
            offer('grant_rounds', 'Grant review rounds and continue'),
            offer(
              'redo',
              'Redo from Solution architect',
              'Drops 45 commits, including a merge that settled 8 conflicts, and every review since.',
            ),
          ]}
          onAct={vi.fn()}
        />
      </div>,
    );
    const column = screen.getByTestId('column').getBoundingClientRect();
    const items = [...document.querySelectorAll('[data-slot="offered-actions"] li')];
    const tops = new Set(items.map((li) => Math.round(li.getBoundingClientRect().top)));
    expect(tops.size).toBeGreaterThan(1);
    for (const li of items) {
      const box = li.getBoundingClientRect();
      expect(box.right).toBeLessThanOrEqual(column.right + 0.5);
      expect(box.left).toBeGreaterThanOrEqual(column.left - 0.5);
    }
    const drops = screen.getByText(/Drops 45 commits/).getBoundingClientRect();
    expect(drops.right).toBeLessThanOrEqual(column.right + 0.5);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  });
});
