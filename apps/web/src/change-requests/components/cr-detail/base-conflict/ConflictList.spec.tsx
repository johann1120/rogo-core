// @vitest-environment jsdom
// The list of conflicts (_plans/merge-conflict-with-main.md 4.4): grouped by file in the merge's
// order, each with where it sits and its state; a click opens it.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { conflictView, withItem } from './__fixtures__/conflict';
import { ConflictList } from './ConflictList';

afterEach(cleanup);

describe('ConflictList', () => {
  it('groups the conflicts by file, each with its line and its state', () => {
    const view = withItem(
      withItem(conflictView({ proposalState: 'proposed' }), 'c1', {
        proposal: { choice: 'merged', text: 'x\n', why: ['Keeps both.'] },
      }),
      'c2',
      {
        proposal: { choice: 'right', text: null, why: ['Keeps this CR.'] },
        decision: { outcome: 'left', text: null, by: 'ada', at: '2026-10-08T10:00:00.000Z' },
      },
    );
    render(<ConflictList view={view} selectedId="item-1" onSelect={vi.fn()} />);

    const files = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(files).toEqual([
      'apps/web/src/components/TenantSwitcher.tsx',
      'apps/web/src/shared/components/ui/logo.png',
    ]);
    expect(screen.getByTestId('conflict-row-c1').textContent).toBe(
      'c1 · line 12Claude proposed a merged fix',
    );
    expect(screen.getByTestId('conflict-row-c1').getAttribute('aria-current')).toBe('true');
    expect(screen.getByTestId('conflict-row-c2').textContent).toBe(
      'c2 · line 40Decided: develop’s side',
    );
    expect(screen.getByTestId('conflict-row-c3').textContent).toBe(
      'c3 · whole fileClaude is proposing',
    );
  });

  it('opens the conflict clicked', () => {
    const onSelect = vi.fn();
    render(<ConflictList view={conflictView()} selectedId={null} onSelect={onSelect} />);
    fireEvent.click(within(screen.getByTestId('conflict-list')).getByTestId('conflict-row-c2'));
    expect(onSelect).toHaveBeenCalledWith('item-2');
  });
});
