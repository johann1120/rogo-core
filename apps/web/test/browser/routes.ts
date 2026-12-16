// What the api answers the server pages a browser spec renders (an RSC page is awaited with
// `serverFetch` answered by `stubApi`'s twin, then its element rendered in the shell): the
// Organisation tree and the Capabilities page, from fixtures.

import {
  capabilitiesPage,
  codeMaps,
} from '../../app/(authed)/(dispatch)/capabilities/__fixtures__/capabilities';
import { body, type StubApi } from '../test-kit/stub-api';

const STAMP = '2026-10-01T12:00:00.000Z';

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function listOf(data: readonly unknown[]) {
  return body({ data, nextCursor: null });
}

function named(n: number, name: string) {
  return {
    id: uuid(n),
    name,
    description: null,
    isActive: true,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

/** Three clients, each with two customers, a product, a project and two repositories. */
export function answerOrg(api: StubApi): StubApi {
  return api
    .on('GET /api/clients', listOf([1, 2, 3].map((n) => named(n, `Client ${String(n)}`))))
    .on('GET /api/clients/:id/delete-preview', {
      customers: 2,
      products: 2,
      projects: 2,
      repositories: 4,
    })
    .on('GET /api/clients/:id/customers', ({ params }) =>
      listOf(
        [1, 2].map((n) => named(Number(params['id']?.slice(-3)) * 10 + n, `Customer ${String(n)}`)),
      ),
    )
    .on('GET /api/customers/:id/products', ({ params }) =>
      listOf([named(Number(params['id']?.slice(-4)) * 10, 'Product')]),
    )
    .on('GET /api/products/:id/projects', ({ params }) =>
      listOf([named(Number(params['id']?.slice(-5)) * 10, 'Project')]),
    )
    .on('GET /api/projects/:id/repositories', ({ params }) =>
      listOf(
        [1, 2].map((n) => ({
          ...named(Number(params['id']?.slice(-6)) * 10 + n, `repo-${String(n)}`),
          defaultBranch: 'develop',
          repoUrl: `file:///fixtures/repo-${String(n)}.git`,
        })),
      ),
    );
}

/** The Capabilities page's reads, from its fixtures. */
export function answerCapabilities(api: StubApi): StubApi {
  return api
    .on('GET /api/capabilities', capabilitiesPage())
    .on('GET /api/work-items/choices', { products: [], initiatives: [] })
    .on('GET /api/functional-areas', { repositories: codeMaps(), unknownRepositoryIds: [] })
    .on('GET /api/in-flight/areas', { capabilities: [], repositories: [] });
}
