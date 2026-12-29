import type { EditorTools } from '../../../platform/core/agent-toolsets/EditorTools.port.js';
import { actorId } from '../../../shared/core/domain/actor.js';
import {
  changeSitePersonEmail,
  inviteSitePerson,
  registerSite,
  removeSite,
  removeSitePerson,
} from '../../core/identity/site-administration.js';
import { getSitePeople } from '../../core/identity/site-people.js';
import { getOrgDirectory } from '../../core/ports/OrgDirectory.port.js';
import { getOrgSetup } from '../../core/ports/OrgSetup.port.js';
import { getSiteStore } from '../../core/ports/SiteStore.port.js';
import { siteAdmin } from './site-refusals.js';
import { TICKET_BOARD_TOOLS } from './ticket-board-tools.js';

async function customersAll() {
  const directory = getOrgDirectory();
  const clients = await directory.clients();
  return Promise.all(
    clients.map(async (client) => ({
      client,
      customers: await directory.customers(client.id),
    })),
  );
}

async function orgList(): Promise<unknown> {
  const directory = getOrgDirectory();
  const tree = await customersAll();
  return {
    clients: await Promise.all(
      tree.map(async ({ client, customers }) => ({
        id: client.id,
        name: client.name,
        customers: await Promise.all(
          customers.map(async (customer) => {
            const products = await directory.products(customer.id);
            return {
              id: customer.id,
              name: customer.name,
              products: products.map((product) => ({
                id: product.id,
                name: product.name,
              })),
            };
          }),
        ),
      })),
    ),
  };
}

async function siteList(): Promise<unknown> {
  const tree = await customersAll();
  const ids = tree.flatMap(({ customers }) => customers.map((customer) => customer.id));
  const sites = ids.length === 0 ? [] : await getSiteStore().ofCustomers(ids);
  return { sites };
}

export const OPERATOR_TOOLS = {
  ...TICKET_BOARD_TOOLS,
  org_list: {
    effect: 'read',
    description:
      'Every client, its customers and their products, with ids: the ids client_create, customer_create, product_create, site_register and site_person_invite take.',
    run: orgList,
  },
  client_create: {
    effect: 'act',
    description: 'Create a client by name, or answer the one already named so (`created: false`).',
    run: (_by, args) => siteAdmin(getOrgSetup().ensureClient(args)),
  },
  customer_create: {
    effect: 'act',
    description:
      "Create a customer under a client (`clientId` from org_list), or answer the client's customer already named so (`created: false`).",
    run: (_by, args) => siteAdmin(getOrgSetup().ensureCustomer(args)),
  },
  product_create: {
    effect: 'act',
    description:
      "Create a product under a customer (`customerId` from org_list), or answer the customer's product already named so (`created: false`).",
    run: (_by, args) => siteAdmin(getOrgSetup().ensureProduct(args)),
  },
  site_list: {
    effect: 'read',
    description:
      "Every registered customer site: id, customer, name, link, Cloudflare Access team and audience, and its client certificate's fingerprint.",
    run: siteList,
  },
  site_register: {
    effect: 'act',
    description:
      "Register a customer site with Core's site API: `customerId`, `name` (the site's PRODUCT_CUSTOMER), `link` (its https origin), `accessTeam` and `accessAudience` (its Cloudflare Access application), `certificate` (the client certificate's sha256 fingerprint, colons allowed). Sets the customer's area sync depth to 0.",
    run: (by, args) => siteAdmin(registerSite(args, actorId(by))),
  },
  site_remove: {
    effect: 'act',
    description:
      'Remove a registered site (`siteId` from site_list). Its people keep their records.',
    run: (by, args) => siteAdmin(removeSite(args.siteId, actorId(by))),
  },
  site_people: {
    effect: 'read',
    description:
      "Everyone with a grant on a site's customer, its products or their projects (`siteId` from site_list): person id, name, emails, and each grant's id, role and place. The person ids site_person_remove and site_person_email take.",
    run: (_by, args) => siteAdmin(getSitePeople().list(args.siteId)),
  },
  site_person_invite: {
    effect: 'act',
    description:
      "Invite a person to a site: `siteId`, `email`, `name`, `role` (viewer, requester or product_owner) and `place` ({ kind: 'product', id }). Adds the email to the site's Access policy. Answers the person, the grant and the site link.",
    run: async (by, args) => {
      const { siteId, ...invite } = args;
      const invited = await siteAdmin(inviteSitePerson({ siteId, ...invite }, actorId(by)));
      return {
        personId: invited.person.id,
        grantId: invited.grant.id,
        given: invited.given,
        link: invited.link,
      };
    },
  },
  site_person_remove: {
    effect: 'act',
    description:
      "Remove a person's grants on a site (`siteId`, `personId`) and their email from the site's Access policy.",
    run: async (by, args) => {
      await siteAdmin(removeSitePerson(args.siteId, args.personId, actorId(by)));
      return { removed: true };
    },
  },
  site_person_email: {
    effect: 'act',
    description:
      "Change a site person's email (`siteId`, `personId`, `email`), in Core and in the site's Access policy.",
    run: async (_by, args) => {
      const person = await siteAdmin(changeSitePersonEmail(args.siteId, args.personId, args.email));
      return { id: person.id, name: person.name };
    },
  },
} satisfies Partial<EditorTools>;
