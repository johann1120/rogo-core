import type { IOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';

export interface SiteScopePlace {
  customerId: string;
  productId: string;
  projectIds: readonly string[] | null;
}

export async function siteProjectsAt(
  org: Pick<IOrgDirectory, 'products'>,
  place: SiteScopePlace,
): Promise<string[]> {
  const products = await org.products(place.customerId);
  const product = products.find((entry) => entry.id === place.productId);
  const all = product?.projects.map((project) => project.id) ?? [];
  return place.projectIds === null ? all : all.filter((id) => place.projectIds?.includes(id));
}
