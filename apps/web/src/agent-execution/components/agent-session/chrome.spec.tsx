// @vitest-environment jsdom

// The view's small print (03 3.3): why the composer says a session stopped, and the detail level.
// What the session is doing — 02 S1's "received", "starting again" and a parked session's quiet —
// is the one live state's now (`conversation/live-state.spec.ts`), shown by `<Conversation>`'s
// status line (`StepSessionView.spec.tsx`); the header's own verb and dot are retired.

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { closedReason, DetailLevelControl } from './chrome';
import { projectSession } from './projection';

afterEach(cleanup);

describe('closedReason', () => {
  it('names an error, says an ended session ended, and says nothing while it can take a message', () => {
    const base = { id: 'e', seq: 1, ticketId: 't', turnId: 't1', ts: '2026-10-19T10:00:00.000Z' };
    expect(
      closedReason(
        projectSession([
          { ...base, kind: 'session.status', actor: 'system', status: 'error', reason: 'quit' },
        ]),
      ),
    ).toBe('Stopped — quit');
    expect(
      closedReason(
        projectSession([{ ...base, kind: 'session.status', actor: 'system', status: 'ended' }]),
      ),
    ).toBe('This session has ended.');
    expect(
      closedReason(
        projectSession([{ ...base, kind: 'session.status', actor: 'system', status: 'paused' }]),
      ),
    ).toBeNull();
  });
});

describe('DetailLevelControl', () => {
  it('marks the level in force and says which one was picked', async () => {
    const onChange = vi.fn();
    render(<DetailLevelControl value="normal" onChange={onChange} />);
    expect(screen.getByRole('button', { name: 'Normal' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Verbose' }));
    expect(onChange).toHaveBeenCalledWith('verbose');
  });
});
