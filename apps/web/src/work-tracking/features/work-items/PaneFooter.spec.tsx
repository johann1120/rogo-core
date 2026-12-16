// @vitest-environment jsdom

// The pane's footer for a stored work item: who created it (stage 4, 11) — a
// person as the reporter is written, a system by its name, "(a system)" — and
// nothing when the request that created it carried no identity. A new one's
// footer (CR-13): with Assist suggestions waiting, Create is disabled and a note
// says how many — "1 suggestion" or "N suggestions" to accept or dismiss — and
// asks the pane to jump, by click or keyboard; with none, no note.

import type { WorkItem, WorkItemCreatedBy } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { NewFooter, StoredFooter } from './PaneFooter';

afterEach(cleanup);

const BUG: WorkItem = {
  id: '00000000-0000-4000-8000-000000000b21',
  clientId: '00000000-0000-4000-8000-000000000001',
  customerId: '00000000-0000-4000-8000-000000000002',
  number: 21,
  displayNumber: 'B-21',
  title: 'Refund webhook retries forever',
  description: 'The postmortem of 27 Sep found the retry has no ceiling.',
  acceptanceCriteria: null,
  guidance: null,
  status: 'todo',
  cancelReason: null,
  duplicateOfId: null,
  reporter: 'Postmortems',
  projectIds: [],
  functionalAreas: [],
  createdBy: null,
  createdAt: '2026-09-28T09:00:00.000Z',
  updatedAt: '2026-09-28T09:00:00.000Z',
  kind: 'bug',
  severity: 'high',
  expected: 'A refund webhook is retried five times at most.',
  steps: null,
  environment: null,
  evidence: null,
  proposedFix: null,
};

function renderFooter(createdBy: WorkItemCreatedBy | null) {
  render(
    <StoredFooter
      item={{ ...BUG, createdBy }}
      dirty={false}
      saving={false}
      flash={null}
      onSave={vi.fn()}
      onDiscard={vi.fn()}
    />,
  );
  return screen.getByText(/^Created/).textContent;
}

describe('StoredFooter — created by', () => {
  it('names a system, and says it is one', () => {
    const line = renderFooter({ kind: 'system', name: 'Postmortems' });
    expect(line).toMatch(/^Created .+ by Postmortems \(a system\)$/);
    expect(screen.getByText('Postmortems').className).toContain('font-medium');
  });

  it('names a person as today, without saying what they are', () => {
    const line = renderFooter({ kind: 'person', name: 'jana@ledgerly.test' });
    expect(line).toMatch(/ by jana$/);
    expect(line).not.toContain('(a system)');
  });

  it('says only when, for a work item created with no identity', () => {
    const line = renderFooter(null);
    expect(line).not.toContain(' by ');
  });
});

function renderNew(waiting: number, saving = false) {
  const handlers = { onCreate: vi.fn(), onJump: vi.fn(), onDiscard: vi.fn() };
  render(
    <NewFooter
      kind="bug"
      createAnother={false}
      onCreateAnother={vi.fn()}
      saving={saving}
      waiting={waiting}
      flash={null}
      {...handlers}
    />,
  );
  return handlers;
}

const create = () => screen.getByRole('button', { name: 'Create bug' });
const note = () => screen.queryByRole('button', { name: /to accept or dismiss$/ });

describe('NewFooter — suggestions waiting', () => {
  it('shows no note and an enabled Create with nothing waiting', () => {
    renderNew(0);
    expect(note()).toBeNull();
    expect(screen.queryByText(/suggestions? to accept or dismiss/)).toBeNull();
    expect(create()).toHaveProperty('disabled', false);
  });

  it('says one suggestion in the singular, and disables Create', () => {
    renderNew(1);
    expect(note()?.textContent).toBe('1 suggestion to accept or dismiss');
    expect(create()).toHaveProperty('disabled', true);
  });

  it('says more in the plural, and disables Create', () => {
    renderNew(2);
    expect(note()?.textContent).toBe('2 suggestions to accept or dismiss');
    expect(create()).toHaveProperty('disabled', true);
  });

  it('disables Create while saving, as before, with nothing waiting', () => {
    renderNew(0, true);
    expect(create()).toHaveProperty('disabled', true);
  });

  it('puts the note before Discard, which stays enabled', () => {
    renderNew(2);
    const discard = screen.getByRole('button', { name: 'Discard' });
    expect(discard).toHaveProperty('disabled', false);
    const shown = note();
    if (shown === null) throw new Error('no note');
    expect(shown.compareDocumentPosition(discard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('asks to jump on a click, and creates nothing', async () => {
    const user = userEvent.setup();
    const { onJump, onCreate } = renderNew(2);
    const shown = note();
    if (shown === null) throw new Error('no note');
    await user.click(shown);
    expect(onJump).toHaveBeenCalledTimes(1);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('asks to jump from the keyboard, Enter and Space', async () => {
    const user = userEvent.setup();
    const { onJump } = renderNew(1);
    note()?.focus();
    await user.keyboard('{Enter}');
    expect(onJump).toHaveBeenCalledTimes(1);
    await user.keyboard(' ');
    expect(onJump).toHaveBeenCalledTimes(2);
  });

  it('a click on the disabled Create does nothing', async () => {
    const user = userEvent.setup();
    const { onCreate } = renderNew(1);
    await user.click(create());
    expect(onCreate).not.toHaveBeenCalled();
  });
});
