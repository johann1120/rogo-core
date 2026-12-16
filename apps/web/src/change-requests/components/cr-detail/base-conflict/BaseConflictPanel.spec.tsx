// @vitest-environment jsdom
// The merge-conflict panel (_plans/merge-conflict-with-main.md 3.3): what conflicts on `Brief`,
// Claude's state and the decided count, Resolve the conflicts linking to the tool's page,
// Redo… opening the page's redo dialog with the target's changes taken in, Cancel the bar's —
// both greyed while the workflow is stuck.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type RedoContextValue, RedoScope } from '../RedoHost';
import { conflictSummary } from './__fixtures__/conflict';
import { BaseConflictPanel } from './BaseConflictPanel';

afterEach(cleanup);

function redoScope(): RedoContextValue {
  return {
    offered: true,
    open: vi.fn(),
    targetOf: () => null,
    dispatchLabel: () => null,
  };
}

function panel(
  over: Partial<Parameters<typeof BaseConflictPanel>[0]> = {},
  redo: RedoContextValue | null = redoScope(),
) {
  const onCancel = vi.fn();
  const node = (
    <BaseConflictPanel
      crId="cr-1"
      conflict={conflictSummary()}
      stepLabel="Final review (merge gate)"
      stuck={false}
      busy={false}
      onCancel={onCancel}
      {...over}
    />
  );
  render(redo === null ? node : <RedoScope redo={redo}>{node}</RedoScope>);
  return { onCancel, redo };
}

describe('BaseConflictPanel', () => {
  it('says what conflicts, folded on its brief, and where Claude and the person stand', () => {
    panel({
      conflict: conflictSummary({ proposalState: 'proposed', proposed: 3, decided: 1 }),
    });
    const text = screen.getByTestId('cr-base-conflict').textContent;
    expect(text).toContain('⚠ Merge conflict with develop at Final review (merge gate)');
    expect(screen.getByTestId('brief-line').textContent).toBe(
      '2 commits on develop not yet in this change request conflict with it in 2 files.',
    );
    expect(screen.getByTestId('brief-details').textContent).toContain('Details (4)');
    expect(text).toContain('02814bb fix(web): the picker the other way');
    expect(text).toContain('apps/web/src/components/TenantSwitcher.tsx: 2 conflicts');
    expect(screen.getByTestId('cr-base-conflict-proposal').textContent).toBe(
      'Claude proposed a fix for 3 of 3 conflicts.',
    );
    expect(screen.getByTestId('cr-base-conflict-decided').textContent).toBe('Decided: 1 of 3.');
  });

  it('a proposal that failed says why', () => {
    panel({
      conflict: conflictSummary({
        proposalState: 'failed',
        proposalError: 'merge_resolution: no agent is assigned',
      }),
    });
    expect(screen.getByTestId('cr-base-conflict-proposal').textContent).toBe(
      'Claude could not propose a fix: merge_resolution: no agent is assigned',
    );
  });

  it('leads to the tool’s page, the redo dialog and the bar’s cancel — never Override or Resume', () => {
    const { onCancel, redo } = panel();
    expect(screen.getByRole('link', { name: 'Resolve the conflicts' }).getAttribute('href')).toBe(
      '/change-requests/cr-1/merge-conflict',
    );
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Redo…', 'Cancel']);

    fireEvent.click(screen.getByRole('button', { name: 'Redo…' }));
    expect(redo?.open).toHaveBeenCalledWith({ updateBase: true });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('offers no Redo… outside a page that can redo', () => {
    panel({}, { ...redoScope(), offered: false });
    expect(screen.queryByRole('button', { name: 'Redo…' })).toBeNull();
    cleanup();
    panel({}, null);
    expect(screen.queryByRole('button', { name: 'Redo…' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
  });

  it('greys Redo… and Cancel while the workflow is stuck or a signal is on its way', () => {
    panel({ stuck: true });
    for (const name of ['Redo…', 'Cancel']) {
      const button = screen.getByRole('button', { name });
      expect(button).toHaveProperty('disabled', true);
      expect(button.getAttribute('title')).toContain('stuck');
    }
    cleanup();
    panel({ busy: true });
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveProperty('disabled', true);
    // Reading the conflicts is never held back.
    expect(screen.getByRole('link', { name: 'Resolve the conflicts' })).toBeTruthy();
  });
});
