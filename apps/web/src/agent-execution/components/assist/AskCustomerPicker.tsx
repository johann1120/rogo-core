// Plain Ask's customer, asked for (_plans/intake-reruns-and-ask-about-intake.md, decision 3): a
// person who may ask about several customers and opened plain Ask without one is offered them here,
// on the opener page (`POST /api/assist` answered PICK_CUSTOMER with the list). Each is a link to the
// same opener with `?customerId=`, so the pick opens the person's Ask there — nothing is remembered.

import Link from 'next/link';

import { Button } from '@/shared/components/ui/button';

import { askOpenerPath } from './askRef';

export interface AskCustomerChoice {
  readonly id: string;
  readonly name: string;
}

// The customers a PICK_CUSTOMER refusal offers; null for any other failure.
export function pickableCustomersOf(error: unknown): AskCustomerChoice[] | null {
  if (error === null || typeof error !== 'object') return null;
  const { code, details } = error as { code?: unknown; details?: unknown };
  if (code !== 'PICK_CUSTOMER' || details === null || typeof details !== 'object') return null;
  const { customers } = details as { customers?: unknown };
  if (!Array.isArray(customers)) return null;
  return customers.flatMap((customer: unknown) => {
    if (customer === null || typeof customer !== 'object') return [];
    const { id, name } = customer as { id?: unknown; name?: unknown };
    return typeof id === 'string' && typeof name === 'string' ? [{ id, name }] : [];
  });
}

export function AskCustomerPicker({
  customers,
}: {
  readonly customers: readonly AskCustomerChoice[];
}) {
  return (
    <section className="m-6 flex flex-col gap-3" data-testid="ask-customer-picker">
      <h1 className="font-medium">Which customer is this about?</h1>
      <p className="text-muted-foreground text-sm">
        You work for more than one. The assistant reads and acts for the one you pick, with your
        permissions there.
      </p>
      <ul className="flex flex-col gap-2">
        {customers.map((customer) => (
          <li key={customer.id}>
            <Button asChild variant="outline" size="sm">
              <Link
                href={askOpenerPath({ kind: 'ask', customerId: customer.id })}
                data-testid="ask-customer-choice"
              >
                {customer.name}
              </Link>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
