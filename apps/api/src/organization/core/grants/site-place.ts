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
    },
  };
}

async function namedProject(
  view: AccessView,
  product: Place & { productId: string },
  project: unknown,
  permission: Permission,
  directory: Directory,
): Promise<SitePlaceAnswer> {
  if (!isId(project)) return NOT_FOUND;
  const owner = await directory.placeOf('project', project);
  if (owner?.customerId !== product.customerId || owner.productId !== product.productId)
    return NOT_FOUND;
  const status = await decisionFor(view, permission, { ...product, projectId: project });
  if (status !== 200) return { status };
  return granted(view, product, [project], true);
}

async function heldProjects(
  view: AccessView,
  product: Place & { productId: string },
  permission: Permission,
  directory: Directory,
): Promise<SitePlaceAnswer> {
  const products = await directory.products(product.customerId);
  const projects = products.find((entry) => entry.id === product.productId)?.projects ?? [];
  const allowed: string[] = [];
  let visible = await view.can('work.view', product);
  for (const { id } of projects) {
    const at = { ...product, projectId: id };
    if (await view.can(permission, at)) allowed.push(id);
    else visible ||= await view.can('work.view', at);
  }
  if (allowed.length === 0) return { status: visible ? 403 : 404 };
  return granted(view, product, allowed, false);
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
  if (project !== undefined) return namedProject(view, product, project, permission, directory);
  if (await view.can(permission, product)) return granted(view, product, null, false);
  return heldProjects(view, product, permission, directory);
}
