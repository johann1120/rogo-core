import { covers, type GrantPlace, type Permission, type Place } from './permission.js';

interface Scope {
  placesWith(permission: Permission): readonly GrantPlace[];
}
export interface AccessView extends Scope {
  can(permission: Permission, place: Place | 'everything'): Promise<boolean>;
}
type QueryScope = Scope & Partial<Pick<AccessView, 'can'>>;
const EVERYTHING: readonly GrantPlace[] = [{ kind: 'everything' }];

export interface RogoViewerUse {
  run(): string;
  report(reason: string): void;
}
const REPORTED_CAP = 10_000;
const reported = new Set<string>();
let rogoUse: RogoViewerUse | undefined;
export function onRogoViewer(use?: RogoViewerUse): void {
  rogoUse = use;
  reported.clear();
}

export class Viewer implements AccessView {
  private constructor(
    readonly kind: 'person' | 'system' | 'rogo',
    readonly sub: string | null,
    readonly reason: string | null,
    private readonly scope: QueryScope,
    readonly personId?: string,
  ) {}

  static person(
    sub: string,
    view: QueryScope & { readonly personId?: string | undefined },
  ): Viewer {
    return new Viewer('person', sub, null, view, view.personId);
  }

  static system(customerId: string | null): Viewer {
    const places: readonly GrantPlace[] =
      customerId === null ? EVERYTHING : [{ kind: 'customer', id: customerId }];
    return new Viewer('system', null, null, { placesWith: () => places });
  }

  static rogo(reason: string): Viewer {
    return new Viewer('rogo', null, reason, { placesWith: () => EVERYTHING });
  }

  private used(): void {
    if (this.reason === null || rogoUse === undefined) return;
    const key = `${rogoUse.run()}\n${this.reason}`;
    if (reported.has(key)) return;
    if (reported.size >= REPORTED_CAP) reported.clear();
    reported.add(key);
    rogoUse.report(this.reason);
  }

  placesWith(permission: Permission): readonly GrantPlace[] {
    this.used();
    return this.scope.placesWith(permission);
  }

  restrictedTo(permission: Permission = 'work.view'): readonly GrantPlace[] | undefined {
    this.used();
    const places = this.scope.placesWith(permission);
    return places.some((place) => place.kind === 'everything') ? undefined : places;
  }

  isAdmin(): boolean {
    return this.restrictedTo('rogo.admin') === undefined;
  }

  isRestricted(permission: Permission = 'work.view'): boolean {
    return this.kind === 'person' && this.restrictedTo(permission) !== undefined;
  }

  async can(permission: Permission, place: Place | 'everything'): Promise<boolean> {
    this.used();
    if (this.scope.can) return this.scope.can(permission, place);
    return this.scope.placesWith(permission).some((held) => covers(held, place));
  }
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
