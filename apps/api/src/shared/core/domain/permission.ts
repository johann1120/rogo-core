export const PERMISSIONS = [
  'work.view',
  'work.edit',
  'work.manage',
  'work.control',
  'cr.answer',
  'cr.view',
  'cr.process',
  'cr.approve',
  'customer.admin',
  'rogo.view',
  'rogo.admin',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLES = [
  'viewer',
  'requester',
  'product_owner',
  'engineer',
  'admin',
  'super_admin',
] as const;
export type Role = (typeof ROLES)[number];

const VIEWER: readonly Permission[] = ['work.view', 'cr.view'];
const REQUESTER: readonly Permission[] = [...VIEWER, 'work.edit', 'cr.answer'];
const ENGINEER: readonly Permission[] = [...REQUESTER, 'work.control', 'cr.process', 'cr.approve'];
const ADMIN: readonly Permission[] = [...ENGINEER, 'customer.admin'];

const HOLDS: ReadonlyMap<Role, ReadonlySet<Permission>> = new Map<Role, ReadonlySet<Permission>>([
  ['viewer', new Set(VIEWER)],
  ['requester', new Set(REQUESTER)],
  ['product_owner', new Set<Permission>([...REQUESTER, 'work.manage', 'work.control'])],
  ['engineer', new Set(ENGINEER)],
  ['admin', new Set(ADMIN)],
  ['super_admin', new Set(PERMISSIONS)],
]);

export function roleHolds(role: Role, permission: Permission): boolean {
  return HOLDS.get(role)?.has(permission) === true;
}

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export function isPermission(value: unknown): value is Permission {
  return typeof value === 'string' && (PERMISSIONS as readonly string[]).includes(value);
}

export type GrantPlace =
  | { kind: 'everything' }
  | { kind: 'client' | 'customer' | 'product' | 'project'; id: string };

export interface Place {
  customerId: string;
  clientId?: string;
  productId?: string;
  projectId?: string;
}

export interface RoleGrant {
  readonly role: Role;
  readonly place: GrantPlace;
}

export function covers(place: GrantPlace, target: Place | 'everything'): boolean {
  if (place.kind === 'everything') return true;
  if (target === 'everything') return false;
  if (place.kind === 'client') return place.id === target.clientId;
  if (place.kind === 'customer') return place.id === target.customerId;
  if (place.kind === 'product') return place.id === target.productId;
  return place.id === target.projectId;
}
