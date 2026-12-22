import {
  getOrgDirectory,
  type OrgProduct,
  type OrgRepository,
} from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';

export interface WorkItemRepositories {
  ofProduct: OrgRepository[];
  ofOtherProducts: OrgRepository[];
}

function projectIdsOf(products: readonly OrgProduct[]): string[] {
  return products.flatMap((product) => product.projects.map((project) => project.id));
}

export async function workItemRepositories(
  item: { customerId: string; projectIds: readonly string[] },
  viewer: Viewer,
): Promise<WorkItemRepositories> {
  const org = getOrgDirectory();
  const places = viewer.restrictedTo();
  const filedIn = new Set(item.projectIds);
  const products = await org.products(item.customerId, places);
  const productProjects = new Set(
    projectIdsOf(
      products.filter((product) => product.projects.some((project) => filedIn.has(project.id))),
    ),
  );
  const filed = await org.repositories(item.projectIds, places);
  const filedIds = new Set(filed.map((repository) => repository.id));
  const every = await org.repositories(projectIdsOf(products), places);
  const rest = every.filter((repository) => !filedIds.has(repository.id));
  return {
    ofProduct: [...filed, ...rest.filter((r) => productProjects.has(r.projectId))],
    ofOtherProducts: rest.filter((r) => !productProjects.has(r.projectId)),
  };
}
