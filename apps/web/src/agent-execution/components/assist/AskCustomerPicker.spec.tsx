// @vitest-environment jsdom

// Plain Ask's customer picker (_plans/intake-reruns-and-ask-about-intake.md, decision 3): a
// PICK_CUSTOMER refusal's customers, each a link to the opener with `?customerId=`; any other
// failure is not a pick.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { AskCustomerPicker, pickableCustomersOf } from './AskCustomerPicker';

afterEach(() => {
  cleanup();
});

describe('AskCustomerPicker', () => {
  it('reads the customers off a PICK_CUSTOMER refusal only', () => {
    const customers = [
      { id: 'c-1', name: 'Acme' },
      { id: 'c-2', name: 'Initech' },
    ];
    expect(pickableCustomersOf({ code: 'PICK_CUSTOMER', details: { customers } })).toEqual(
      customers,
    );
    expect(pickableCustomersOf({ code: 'NO_CUSTOMER', details: { customers } })).toBeNull();
    expect(pickableCustomersOf(new Error('down'))).toBeNull();
    expect(
      pickableCustomersOf({
        code: 'PICK_CUSTOMER',
        details: { customers: [{ id: 1 }, ...customers] },
      }),
    ).toEqual(customers);
  });

  it('offers each customer as a link to its own plain Ask', () => {
    render(
      <AskCustomerPicker
        customers={[
          { id: 'c-1', name: 'Acme' },
          { id: 'c-2', name: 'Initech' },
        ]}
      />,
    );
    const links = screen.getAllByTestId('ask-customer-choice');
    expect(links.map((link) => link.textContent)).toEqual(['Acme', 'Initech']);
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/conversations/assist/ask?customerId=c-1',
      '/conversations/assist/ask?customerId=c-2',
    ]);
  });
});
