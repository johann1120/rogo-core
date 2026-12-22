// What the Work Items screens offer to pick from
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 2): the
// tenants for the switcher in the app header, at `/api/tenants`, and a
// customer's products, projects, repositories and Initiatives for the pane's
// pickers, at `/api/work-items/choices`.
//
// Functional areas are not here: the picker reads `GET /api/functional-areas`
// for the repositories these name.

import {
  type ChoicesResponse,
  type TenantProduct,
  type TenantsResponse,
  workItemCustomerQuerySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import { allowsSystems } from '../../../platform/features/middleware/systems.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { getWorkItemStore } from '../../core/work-items/ports/WorkItemStore.port.js';
import { serialiseWorkItemRef } from './serialise.js';

export const tenantsRouter: ExpressRouter = Router();
export const choicesRouter: ExpressRouter = Router();

// A customer's products for the switcher: each with its projects' ids.
async function productsOf(customerId: string, viewer: Viewer): Promise<TenantProduct[]> {
  const products = await getOrgDirectory().products(customerId, viewer.restrictedTo());
  return products.map((product) => ({
    id: product.id,
    name: product.name,
    projectIds: product.projects.map((project) => project.id),
  }));
}

tenantsRouter.get('/', async (_req, res) => {
  const org = getOrgDirectory();
  const places = viewerOf(res).restrictedTo();
  const clients = await org.clients(places);
  const withCustomers = await Promise.all(
    clients.map(async (client) => {
      const customers = await org.customers(client.id, places);
      return {
        id: client.id,
        name: client.name,
        customers: await Promise.all(
          customers.map(async ({ id, name }) => ({
            id,
            name,
            products: await productsOf(id, viewerOf(res)),
          })),
        ),
      };
    }),
  );
  const [only] = places ?? [];
  let access: TenantsResponse['access'] = 'all';
  if (places && withCustomers.length === 1)
    access = withCustomers[0]?.customers.length === 1 ? 'customer' : 'client';
  const scope =
    places?.length === 1 && only && only.kind !== 'everything' ? only.kind : 'restricted';
  const data: TenantsResponse = { access, ...(places && { scope }), clients: withCustomers };
  res.json({ data });
});

// The customer's products with their projects and each project's
// repositories, and its Initiatives (for an Epic's Initiative picker). A
// system may read its own customer's (stage 4, 11): what its form needs.
choicesRouter.get(
  '/',
  allowsSystems(),
  validate({ query: workItemCustomerQuerySchema }),
  async (req, res) => {
    const { customerId } = req.query as unknown as { customerId: string };
    const org = getOrgDirectory();
    const products = await org.products(customerId, viewerOf(res).restrictedTo());
    const repositories = await org.repositories(
      products.flatMap((product) => product.projects.map((project) => project.id)),
      viewerOf(res).restrictedTo(),
    );
    const initiatives = await getWorkItemStore().list(
      { customerId, kinds: ['initiative'] },
      viewerOf(res),
    );
    const data: ChoicesResponse = {
      products: products.map((product) => ({
        id: product.id,
        name: product.name,
        projects: product.projects.map((project) => ({
          id: project.id,
          name: project.name,
          repositories: repositories
            .filter((repository) => repository.projectId === project.id)
            .map(({ id, name }) => ({ id, name })),
        })),
      })),
      initiatives: initiatives.rows.map((row) => serialiseWorkItemRef(row)),
    };
    res.json({ data });
  },
);
