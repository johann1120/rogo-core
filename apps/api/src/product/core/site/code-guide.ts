import type { IOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { RepositoryFunctionalAreas } from '../../../work-tracking/core/ports/RepositoryFunctionalAreas.port.js';

export async function productCode(
  org: Pick<IOrgDirectory, 'products' | 'repositories'>,
  maps: RepositoryFunctionalAreas,
  customerId: string,
  productId: string,
  viewer: Viewer,
) {
  const places = viewer.restrictedTo('work.edit');
  const products = await org.products(customerId, places);
  const product = products.find((row) => row.id === productId);
  if (!product) return [];
  const repositories = await org.repositories(
    product.projects.map((project) => project.id),
    places,
  );
  return Promise.all(
    repositories.map(async (repo) => {
      const map = await maps.of(repo.id);
      const roots = map?.status === 'ok' ? map.areas.filter((area) => area.parent === null) : [];
      const guide = [
        `Repository ${JSON.stringify(repo.name)} (repositoryId ${repo.id}, projectId ${repo.projectId})`,
        roots.length > 0
          ? `Covers ${roots.map((area) => JSON.stringify(area.name)).join(', ')}`
          : 'No published purpose. Inspect the code before deciding.',
        ...roots.map(({ id, name, purpose }) =>
          JSON.stringify({ functionalAreaId: id, name, purpose }),
        ),
      ].join('\n');
      return { repositoryId: repo.id, branch: repo.defaultBranch, guide };
    }),
  );
}
