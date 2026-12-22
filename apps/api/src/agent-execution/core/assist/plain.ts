// Plain "Ask" as an Ask start (_plans/intake-reruns-and-ask-about-intake.md, 6.2): the `ask` entry
// of the Ask registry — no subject, no code, a generic line for its prompt. It belongs to the
// framework itself (it is about no one feature), so it lives beside the registry.
//
// Its customer (decision 3): the one the person picked (`start.customerId`), when it is one they
// may open an Ask on; else their only one; with several and none picked, PICK_CUSTOMER (409, the
// customers in `details`, which the opener page offers as a picker); with none, NO_CUSTOMER (422).
// "May open an Ask on" is the person's own grants on that customer (`customersOf`, read through the
// purpose's open rule in the composition root), and every tool and card after it is held to the
// same grants (12) — never Rogo-wide ones.
//
// One open plain Ask per person and customer (the purpose's open rule, `findOpen` on ref
// `{ kind: 'ask' }` at the customer).

import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { person } from '../../../shared/core/domain/actor.js';
import type { GrantPlace } from '../../../shared/core/domain/permission.js';
import type { IConversationAccess } from '../ports/ConversationAccess.port.js';

import { AskRefusedError } from './errors.js';
import { ASSIST_PURPOSE } from './feature.js';
import type { AskStartKind, AskSubject } from './starts.js';

export interface PlainAskCustomer {
  readonly id: string;
  readonly name: string;
}

export interface PlainAskStartDeps {
  // The customers the person may open an Ask on, by their own grants.
  customersOf: (by: string, viewer: Viewer) => Promise<readonly PlainAskCustomer[]>;
}

// The org as plain Ask reads it: every client's customers (the composition root's `OrgDirectory`).
export interface PlainAskOrg {
  clients(places?: readonly GrantPlace[]): Promise<readonly { readonly id: string }[]>;
  customers(clientId: string, places?: readonly GrantPlace[]): Promise<readonly PlainAskCustomer[]>;
}

// The customers a person may open plain Ask on: every customer, held to the purpose's open rule
// for them — their own grants, never Rogo-wide ones.
export async function askableCustomers(
  by: string,
  org: PlainAskOrg,
  access: Pick<IConversationAccess, 'canOpen'>,
  viewer: Viewer,
): Promise<PlainAskCustomer[]> {
  const out: PlainAskCustomer[] = [];
  const places = viewer.restrictedTo('work.edit');
  for (const client of await org.clients(places)) {
    for (const customer of await org.customers(client.id, places)) {
      const allowed = await access.canOpen(person(by), ASSIST_PURPOSE, {
        type: 'ask',
        customerId: customer.id,
      });
      if (!allowed.ok && allowed.code === 'UNAVAILABLE')
        throw new AskRefusedError('UNAVAILABLE', allowed.says);
      if (allowed.ok) out.push({ id: customer.id, name: customer.name });
    }
  }
  return out;
}

export const PLAIN_ASK_SUBJECT: AskSubject = {
  name: 'Ask',
  title: 'Ask',
  promptLines: [
    'You help a person with their work in Rogo: its work items, intakes and change requests, and how they run.',
    'You read them through the Rogo tools you are given, and say what you found and where.',
  ].join('\n'),
  codeLine:
    'The folders below are the customer’s repositories at their default branches and the live worktrees on this stack. Live worktrees include uncommitted work and can change between reads; they are not snapshots. Search the named folders with Read, Grep and Glob.',
  intro: 'The person opened you. Wait: they ask.',
};

export function plainAskStart(deps: PlainAskStartDeps): AskStartKind {
  return {
    kind: 'ask',
    hasSubject: false,
    type: 'ask',
    read: 'work.view',
    customerOf: async (start, by, viewer: Viewer) => {
      const customers = await deps.customersOf(by, viewer);
      if (start.customerId !== undefined) {
        // One they may not open an Ask on reads as one that is not there (R7.2).
        return customers.some((customer) => customer.id === start.customerId)
          ? start.customerId
          : null;
      }
      const [only, ...more] = customers;
      if (only === undefined) {
        throw new AskRefusedError('NO_CUSTOMER', 'You have no customer to ask about.');
      }
      if (more.length > 0) {
        throw new AskRefusedError('PICK_CUSTOMER', 'Pick the customer to ask about.', {
          customers: customers.map(({ id, name }) => ({ id, name })),
        });
      }
      return only.id;
    },
    subjectOf: () => Promise.resolve(PLAIN_ASK_SUBJECT),
    codeOf: () => Promise.resolve([]),
  };
}
