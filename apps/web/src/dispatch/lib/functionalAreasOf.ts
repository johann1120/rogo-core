// The code maps of an in-flight view's repositories that have one, read on the server for a page
// that names functional areas (Delivery, the CR monitor). The route takes at most 50 at a time; a
// failure leaves the areas unnamed, never the page.

import type {
  FunctionalAreasResponse,
  InFlightView,
  RepositoryFunctionalAreas,
} from '@rogo/api-schemas';
import { serverFetch } from '@/shared/lib/serverFetch';

export async function functionalAreasOf(
  view: Pick<InFlightView, 'repositories'>,
): Promise<RepositoryFunctionalAreas[]> {
  const ids = Object.values(view.repositories)
    .filter((repository) => repository.hasCodeMap)
    .map((repository) => repository.id)
    .slice(0, 50);
  if (ids.length === 0) return [];
  try {
    const response = await serverFetch<{ data: FunctionalAreasResponse }>(
      `/api/functional-areas?repositoryIds=${ids.join(',')}`,
    );
    return response.data.repositories;
  } catch {
    return [];
  }
}
