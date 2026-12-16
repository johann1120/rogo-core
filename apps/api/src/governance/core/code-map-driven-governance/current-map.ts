import type { ICodeMapRevisionStore } from './CodeMapRevisionStore.port.js';
import {
  areaTreeOf,
  areaTreeVersionOf,
  type IFunctionalAreaStore,
  type RepositoryAreaMap,
} from './functional-area-store.js';

// A background process has its own compiled cache. A newer published identity must refresh
// through the map owner before that process can build or publish current evidence.
export async function currentAreaMap(
  repositoryId: string,
  store: Pick<IFunctionalAreaStore, 'get' | 'refresh'>,
  revisions: Pick<ICodeMapRevisionStore, 'current'>,
): Promise<RepositoryAreaMap | null> {
  const cached = await store.get(repositoryId);
  if (cached === null) return null;
  const published = await revisions.current(repositoryId);
  if (published?.version === areaTreeVersionOf(areaTreeOf(cached))) return cached;
  return store.refresh(repositoryId);
}
