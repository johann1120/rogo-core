'use client';

// The line holds still while it is live (decision 8): each re-read's natural
// order (`naturalOrder`) is laid over the order already on screen
// (`holdOrder`), so a row and a group keep their place and what is new goes
// last. The order is kept per customer and grouping (`scope`): a switch of
// either starts from the natural order again.
//
// Kept in state, set during render when it moves — React's pattern for a
// value derived from the renders before — so there is no effect and no
// second paint with the rows in the wrong place.

import { useState } from 'react';

import { holdOrder, type Order } from '@/dispatch/lib/inFlightModel';

function same(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((key, index) => key === b.at(index));
}

export function useHeldOrder(natural: Order, scope: string): Order {
  const [held, setHeld] = useState<{ scope: string; order: Order }>({ scope, order: natural });
  const base = held.scope === scope ? held.order : { groups: [], items: [] };
  const groups = holdOrder(base.groups, natural.groups);
  const items = holdOrder(base.items, natural.items);
  const moved =
    held.scope !== scope || !same(groups, held.order.groups) || !same(items, held.order.items);
  if (moved) setHeld({ scope, order: { groups, items } });
  return moved ? { groups, items } : held.order;
}
