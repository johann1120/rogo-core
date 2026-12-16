// The round grant's form (_plans/next-actions.md 4.5), for the park's `grant_rounds` offer: one
// more of the exhausted lane by default, the gate's budget as it stands under it, an invalid or
// overflowing count refused, and what it submits is the count alone — the offer carries the park
// it was made on, and the park subject sends the grant (`grantGateBudget`).
// @vitest-environment jsdom
import type { CommandOffer } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { definition, gateStep, record, snapshot } from '@/shared/lib/__fixtures__/snapshot';
import { GrantRoundsOfferForm } from './GrantGateBudgetForm';

function fixture(budget: 'review' | 'checks') {
  const step = gateStep();
  const state = snapshot({
    workflowDefinition: definition([step]),
    crActivityRecords: [record({ inputData: { parameters: { cycle: 8 } } })],
  }).projection;
  const key = `cr/${step.id}`;
  const gate = new Map(Object.entries(state.state.gates)).get(key);
  if (gate === undefined) throw new Error('missing fixture gate');
  Object.assign(gate, {
    reviewRounds: 1,
    roundAllowance: 5,
    baseRoundAllowance: 5,
    checkFailures: 3,
    checkAllowance: 3,
    outcome: 'exhausted',
    at: 'exhausted',
  });
  state.state.park = {
    id: 'park-eight',
    kind: 'exhausted',
    cause: { kind: 'work', code: 'exhausted' },
    reasonRef: null,
    stepKey: key,
    cycle: 8,
    recordIds: [],
    since: '2026-10-23T12:00:00Z',
    allowedInputs: ['grant_rounds', 'override', 'redo'],
    sourceRef: null,
    exhaustedBudget: budget,
  };
  return state;
}
const offer = (budget: 'review' | 'checks'): CommandOffer => ({
  subject: { type: 'park', id: 'cr-1', version: 'v1' },
  kind: 'grant_rounds',
  mode: 'command',
  label: `Grant ${budget === 'review' ? 'review rounds' : 'local check failures'} and continue`,
  meaning: 'Gives the gate more and goes on with its existing findings.',
  consequence: { keeps: 'Keeps the branch and its work.', drops: null },
  primary: true,
  args: { form: 'grant_rounds', initial: { rounds: 1 } },
});

function renderForm(budget: 'review' | 'checks', onSubmit = vi.fn(), pending = false) {
  render(
    <GrantRoundsOfferForm
      offer={offer(budget)}
      pending={pending}
      onSubmit={onSubmit}
      onCancel={vi.fn()}
      state={fixture(budget).state}
    />,
  );
  return onSubmit;
}

afterEach(() => {
  cleanup();
});

describe('the round grant form', () => {
  it.each([
    'review',
    'checks',
  ] as const)('submits one more %s by default, the budget shown', (budget) => {
    const onSubmit = renderForm(budget);
    expect(screen.getByText('attempt 8 · reviews 1/5 · local check failures 3/3')).toBeTruthy();
    expect(
      screen.getByLabelText(
        budget === 'review' ? 'Additional review rounds' : 'Additional local check failures',
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Grant .* and continue/ }));
    expect(onSubmit).toHaveBeenCalledWith({ rounds: 1 });
  });

  it.each([
    '0',
    '-1',
    '1.5',
    '9007199254740991',
  ])('refuses an invalid or overflowing grant %s', (rounds) => {
    const onSubmit = renderForm('checks');
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: rounds } });
    const button = screen.getByRole('button', { name: /Grant .* and continue/ });
    expect(button).toHaveProperty('disabled', true);
    fireEvent.submit(button.closest('form') ?? button);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('says it is granting while the act is out, and sends nothing twice', () => {
    const onSubmit = renderForm('review', vi.fn(), true);
    const button = screen.getByRole('button', { name: 'Granting…' });
    expect(button).toHaveProperty('disabled', true);
    fireEvent.submit(button.closest('form') ?? button);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
