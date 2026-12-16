// @vitest-environment jsdom
// One conflict, open (_plans/merge-conflict-with-main.md 4.4, 4.5): the target's side left, this
// change request's right, the lines around them, Claude's suggestion with why; each button asks
// for what it says — Approve (only once Claude proposed), Edit then approve (the edit box, then its
// text approved), Use left, Use right, Ask Claude; a whole-file conflict says what each side did
// and offers the sides only; a failed proposal offers Propose again. A suggestion from the
// assistant waits in place of Claude's, and Accept only hands it to the pane — primary since CR-13,
// with the same meaning.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type FormAssist, FormAssistProvider } from '@/shared/components/form-assist/useFormAssist';

import { conflictView, withItem } from './__fixtures__/conflict';
import { ConflictPane, type ConflictPaneProps } from './ConflictPane';

afterEach(cleanup);

const WHY = ['Keeps both changes.', 'develop renamed it; this CR changed its value.'];

function pane(over: Partial<ConflictPaneProps> = {}, key = 'c1', assist: FormAssist | null = null) {
  const view =
    over.view === undefined
      ? withItem(conflictView(), 'c1', {
          proposal: { choice: 'merged', text: 'both lines\n', why: WHY },
        })
      : (over.view as ReturnType<typeof conflictView>);
  const item = view.items.find((i) => i.key === key);
  if (item === undefined) throw new Error('no item');
  const props: ConflictPaneProps = {
    item,
    view,
    draft: null,
    editing: false,
    busy: false,
    onDecide: vi.fn(),
    onEdit: vi.fn(),
    onDraft: vi.fn(),
    onCancelEdit: vi.fn(),
    onAsk: vi.fn(),
    onProposeAgain: vi.fn(),
    ...over,
  };
  const node = <ConflictPane {...props} />;
  render(assist === null ? node : <FormAssistProvider value={assist}>{node}</FormAssistProvider>);
  return props;
}

function button(name: string): HTMLElement {
  return screen.getByRole('button', { name });
}

describe('ConflictPane', () => {
  it('shows each side with the lines around it, and Claude’s suggestion with why', () => {
    pane();
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(
      'c1 · apps/web/src/components/TenantSwitcher.tsx, from line 12',
    );
    // One line each: the line before, the side's own, the line after.
    const lines = (id: string) =>
      [...screen.getByTestId(id).querySelectorAll('span')].map((span) => span.textContent);
    expect(lines('conflict-left')).toEqual(['before', "develop's line 1", 'after']);
    expect(lines('conflict-right')).toEqual(['before', "this CR's line 1", 'after']);
    expect(screen.getByText('Left · develop')).toBeTruthy();
    expect(screen.getByText('Right · this change request')).toBeTruthy();
    const suggestion = screen.getByTestId('conflict-suggestion').textContent;
    expect(suggestion).toContain('both lines');
    expect(suggestion).toContain('Keeps both changes.');
    expect(screen.getByTestId('conflict-decision').textContent).toBe('Not decided yet.');
  });

  it('each button asks for what it says', () => {
    const props = pane();
    fireEvent.click(button('Approve'));
    expect(props.onDecide).toHaveBeenLastCalledWith('approved');
    fireEvent.click(button('Use left'));
    expect(props.onDecide).toHaveBeenLastCalledWith('left');
    fireEvent.click(button('Use right'));
    expect(props.onDecide).toHaveBeenLastCalledWith('right');
    fireEvent.click(button('Edit then approve'));
    expect(props.onEdit).toHaveBeenCalledTimes(1);
    fireEvent.click(button('Ask Claude'));
    expect(props.onAsk).toHaveBeenCalledTimes(1);
  });

  it('Approve waits for Claude’s proposal', () => {
    pane({}, 'c2');
    expect(button('Approve')).toHaveProperty('disabled', true);
    expect(screen.getByTestId('conflict-suggestion').textContent).toBe(
      'Claude is proposing a fix…',
    );
  });

  it('Edit then approve: the draft in a text box, approved as an edit', () => {
    const props = pane({ editing: true, draft: 'my own lines\n' });
    const box = screen.getByLabelText<HTMLTextAreaElement>('The lines to keep');
    expect(box.value).toBe('my own lines\n');
    fireEvent.change(box, { target: { value: 'changed\n' } });
    expect(props.onDraft).toHaveBeenCalledWith('changed\n');
    fireEvent.click(button('Approve this edit'));
    expect(props.onDecide).toHaveBeenCalledWith('edited', 'my own lines\n');
    fireEvent.click(button('Cancel the edit'));
    expect(props.onCancelEdit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('a whole-file conflict says what each side did and offers the sides only', () => {
    const props = pane({}, 'c3');
    expect(screen.getByText(/Both sides changed this file, and it is not text/)).toBeTruthy();
    expect(screen.queryByTestId('conflict-left')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit then approve' })).toBeNull();
    fireEvent.click(button('Use right'));
    expect(props.onDecide).toHaveBeenCalledWith('right');
  });

  it('a failed proposal says why and offers Propose again', () => {
    const view = conflictView({
      proposalState: 'failed',
      proposalError: 'the model ran out of turns',
    });
    const props = pane({ view }, 'c2');
    expect(screen.getByTestId('conflict-suggestion').textContent).toBe(
      'Claude could not propose a fix: the model ran out of turns',
    );
    fireEvent.click(button('Propose again'));
    expect(props.onProposeAgain).toHaveBeenCalledTimes(1);
  });

  it('a decision says what was decided and by whom', () => {
    const view = withItem(conflictView(), 'c2', {
      decision: { outcome: 'right', text: null, by: 'ada', at: '2026-10-08T10:00:00.000Z' },
    });
    pane({ view }, 'c2');
    expect(screen.getByTestId('conflict-decision').textContent).toBe(
      'Decided: this change request’s side (ada).',
    );
  });

  it('the assistant’s suggestion waits in place of Claude’s; Accept hands it over, nothing more', () => {
    const accept = vi.fn(() => Promise.resolve());
    const assist: FormAssist = {
      pending: (field) =>
        field === 'c1'
          ? {
              proposalId: 'p-1',
              field: 'c1',
              value: 'the assistant’s lines\n',
              rationale: 'Keeps the rename.',
              changedSince: false,
            }
          : null,
      pendingFields: ['c1'],
      accept,
      dismiss: vi.fn(() => Promise.resolve()),
    };
    const props = pane({}, 'c1', assist);
    const field = document.querySelector('[data-field="c1"]');
    expect(field?.textContent).toContain('the assistant’s lines');
    expect(field?.textContent).toContain('Suggested');
    fireEvent.click(button('Accept the suggested resolution of c1'));
    expect(accept).toHaveBeenCalledWith('c1');
    expect(props.onDecide).not.toHaveBeenCalled();
  });

  it('the primary Accept still only hands the text over: no approve, no edit, no apply', () => {
    const accept = vi.fn(() => Promise.resolve());
    const assist: FormAssist = {
      pending: (field) =>
        field === 'c1'
          ? {
              proposalId: 'p-1',
              field: 'c1',
              value: 'the assistant’s lines\n',
              rationale: 'Keeps the rename.',
              changedSince: false,
            }
          : null,
      pendingFields: ['c1'],
      accept,
      dismiss: vi.fn(() => Promise.resolve()),
    };
    const props = pane({}, 'c1', assist);
    const primary = button('Accept the suggested resolution of c1');
    expect(primary.className).toContain('bg-primary');
    expect(primary.dataset['assistAccept']).toBe('c1');
    fireEvent.click(primary);
    expect(accept).toHaveBeenCalledTimes(1);
    expect(accept).toHaveBeenCalledWith('c1');
    expect(props.onDecide).not.toHaveBeenCalled();
    expect(props.onEdit).not.toHaveBeenCalled();
    expect(props.onDraft).not.toHaveBeenCalled();
    // Approving the conflict stays its own action.
    expect(button('Approve')).toBeTruthy();
  });
});
