import { type AccessView, decisionFor } from '../../../shared/core/domain/access-scope.js';
import type { ActorSite } from '../../../shared/core/domain/actor.js';
import type { Permission, Place } from '../../../shared/core/domain/permission.js';
import type { IOrgDirectory } from '../ports/OrgDirectory.port.js';

export interface SitePlace {
  customerId: string;
  productId: string;
  projectIds: readonly string[] | null;
  named: boolean;
  canAnswer: (projectId: string) => Promise<boolean>;
  canControl: () => Promise<boolean>;
}

export type SitePlaceAnswer = { status: 200; place: SitePlace } | { status: 403 | 404 };

type Directory = Pick<IOrgDirectory, 'placeOf' | 'products'>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_FOUND: SitePlaceAnswer = { status: 404 };

function isId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function granted(
  view: AccessView,
  product: Place & { productId: string },
  projectIds: readonly string[] | null,
  named: boolean,
): SitePlaceAnswer {
  const { customerId, productId } = product;
  return {
    status: 200,
    place: {
      customerId,
      productId,
      projectIds,
      named,
      canAnswer: (projectId) => view.can('cr.answer', { ...product, projectId }),
      canControl: () => view.can('work.control', product),
    },
  };
}

export async function resolveSitePlace(
  view: AccessView,
  site: ActorSite,
  named: { productId: unknown; project: unknown },
  permission: Permission,
  directory: Directory,
): Promise<SitePlaceAnswer> {
  const { productId, project } = named;
  if (!isId(productId)) return NOT_FOUND;
  const owner = await directory.placeOf('product', productId);
  if (owner?.customerId !== site.customerId) return NOT_FOUND;
  const product = { ...owner, productId };
  if (project !== undefined) {
    if (!isId(project)) return NOT_FOUND;
    const parent = await directory.placeOf('project', project);
    if (parent?.customerId !== site.customerId || parent.productId !== productId) return NOT_FOUND;
  }
  const status = await decisionFor(view, permission, product);
  return status === 200 ? granted(view, product, null, false) : { status };
}
