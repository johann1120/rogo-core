import { AsyncLocalStorage } from 'node:async_hooks';
import type { GrantPlace, Permission, Place } from './permission.js';

interface Scope {
  placesWith(permission: Permission): readonly GrantPlace[];
}
export interface AccessView extends Scope {
  can(permission: Permission, place: Place | 'everything'): Promise<boolean>;
}
type QueryScope = Scope & Partial<Pick<AccessView, 'can'>>;
const current = new AsyncLocalStorage<{ scope: QueryScope; active: boolean }>();
export function withPlaces<T>(scope: QueryScope, run: () => Promise<T>): Promise<T> {
  const frame = { scope, active: true };
  return current.run(frame, async () => {
    try {
      return await run();
    } finally {
      frame.active = false;
    }
  });
}

export async function customerVisible(customerId: string): Promise<boolean> {
  const frame = current.getStore();
  if (!frame) return true;
  if (!frame.active || !frame.scope.can) return false;
  return frame.scope.can('work.view', { customerId });
}

export function currentPlaces(
  permission: Permission = 'work.view',
): readonly GrantPlace[] | undefined {
  const frame = current.getStore();
  if (!frame) return undefined;
  if (!frame.active) return [];
  const places = frame.scope.placesWith(permission);
  return places.some((place) => place.kind === 'everything') ? undefined : places;
}

export type AccessTarget = Place | 'everything' | 'anywhere' | null;
export async function decisionFor(
  view: AccessView,
  permission: Permission,
  place: AccessTarget,
): Promise<200 | 403 | 404> {
  if (place === null) return 404;
  if (place === 'anywhere') return view.placesWith(permission).length > 0 ? 200 : 403;
  if (await view.can(permission, place)) return 200;
  if (place === 'everything' || (await view.can('work.view', place))) return 403;
  return 404;
}
