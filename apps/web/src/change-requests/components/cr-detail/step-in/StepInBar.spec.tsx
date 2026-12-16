// @vitest-environment jsdom
// The row under the run's conversation (_plans/run-thread-as-conversation.md, Phase 3; 04's step-in
// bar before it): Ask a copy on a running run where the harness forks, and why a run cannot be
// stepped into; "Stopping…" with Withdraw; "waiting for the other reviewers" with nothing to
// press; Continue once parked; nothing once over. Typing is the step-in (`StepInPanel.spec`), so
// there is no Step in button.
//
// Each case is the successor of a case of the bar's spec before Phase 3 (the plan's 0.2 mapping).

import type { StepInOffer, StepInWire } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { StepInBar, type StepInBarProps } from './StepInBar';

const OFFER: StepInOffer = {
  stepIn: true,
  chat: true,
  copy: true,
  reason: null,
  conversationId: 'conv-1',
};

const ROW = { id: 'si-1', conversationId: 'conv-1' } as StepInWire;

function bar(over: Partial<StepInBarProps> = {}) {
  const props: StepInBarProps = {
    state: { kind: 'offer' },
    offer: OFFER,
    onAskCopy: vi.fn(),
    onWithdraw: vi.fn(),
    onCarryOn: vi.fn(),
    ...over,
  };
  render(<StepInBar {...props} />);
  return props;
}

afterEach(() => {
  cleanup();
});

describe('StepInBar', () => {
  // Was: "offers Step in and Ask a copy on a running run, each calling its own act".
  it('offers Ask a copy on a running run, and no Step in button (typing steps in)', () => {
    const props = bar();
    expect(screen.queryByRole('button', { name: 'Step in' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Ask a copy' }));
    expect(props.onAskCopy).toHaveBeenCalledOnce();
  });

  // Was: "offers no copy where the harness does not fork, and says when a stopped run cannot be
  // talked to".
  it('offers no copy where the harness does not fork, and says when a stopped run cannot be talked to', () => {
    bar({ offer: { ...OFFER, copy: false, chat: false } });
    expect(screen.queryByRole('button', { name: 'Ask a copy' })).toBeNull();
    expect(screen.getByText(/cannot be talked to once stopped/)).toBeTruthy();
  });

  // Was: "says why a run cannot be stepped into, with no button".
  it('says why a run cannot be stepped into, with no button', () => {
    bar({
      offer: {
        ...OFFER,
        stepIn: false,
        copy: false,
        reason: 'A panel member cannot be stepped into',
      },
    });
    expect(screen.getByText('A panel member cannot be stepped into')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  // Was: "says it is stopping after the current tool call, and offers Withdraw".
  it('says it is stopping after the current tool call, and offers Withdraw', () => {
    const props = bar({ state: { kind: 'stopping', stepIn: ROW } });
    expect(screen.getByRole('status').textContent).toBe('Stopping after the current tool call…');
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }));
    expect(props.onWithdraw).toHaveBeenCalledOnce();
  });

  // Was: "waits for the other reviewers with Carry on disabled".
  it('waits for the other reviewers with nothing to press', () => {
    bar({ state: { kind: 'waiting', stepIn: ROW } });
    expect(screen.getByRole('status').textContent).toContain('waiting for the other reviewers');
    expect(screen.queryByRole('button')).toBeNull();
  });

  // Was: "once parked, carries on with the person’s words (or none); in a gate it says the
  // reviewers run first" — the words are the composer's now (`StepInPanel.spec`).
  it('once parked, Continue carries on; in a gate it says the reviewers run first', () => {
    const props = bar({ state: { kind: 'parked', stepIn: ROW }, inGate: true });
    expect(screen.getByText(/after the round’s reviewers/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(props.onCarryOn).toHaveBeenCalledOnce();
  });

  it('once parked, offers a message the run cannot answer as what it carries on with', () => {
    bar({ state: { kind: 'parked', stepIn: ROW }, carryOnText: 'Use the existing table.' });
    expect(screen.getByTestId('step-in-carry-on-offer').textContent).toContain(
      'Use the existing table.',
    );
    expect(screen.getByText(/remembering the chat/)).toBeTruthy();
  });

  // Was: "shows the act’s error, and nothing at all once the step-in is over".
  it('shows the act’s error, and nothing at all once the step-in is over', () => {
    bar({ error: 'The step-in could not reach the run' });
    expect(screen.getByRole('alert').textContent).toBe('The step-in could not reach the run');
    cleanup();
    bar({ state: { kind: 'none' } });
    expect(screen.queryByTestId('step-in-bar')).toBeNull();
  });
});
