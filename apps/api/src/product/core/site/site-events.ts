import type { SiteEvent } from '@rogo/site-api';
import type { IOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { PlaceEvent, PlaceEventFeed } from '../../../shared/core/ports/PlaceEvents.port.js';
import { type SiteScopePlace, siteProjectsAt } from './site-scope.js';

export interface SiteEventScope {
  customerId: string;
  productId: string;
  projectIds: ReadonlySet<string>;
  personId: string;
  canControl: boolean;
}

interface Deps {
  feed: () => PlaceEventFeed;
  org: () => Pick<IOrgDirectory, 'products'>;
}

export function visibleAt(scope: SiteEventScope, event: PlaceEvent): boolean {
  if (event.customerId !== scope.customerId) return false;
  if (event.personId !== undefined && event.personId !== scope.personId) return false;
  if (event.permission === 'work.control' && !scope.canControl) return false;
  if (event.productId !== null && event.productId !== scope.productId) return false;
  return event.projectIds === null || event.projectIds.some((id) => scope.projectIds.has(id));
}

export class SiteEvents {
  constructor(private readonly deps: Deps) {}

  async scope(
    place: SiteScopePlace,
    personId: string,
    canControl: boolean,
  ): Promise<SiteEventScope> {
    return {
      personId,
      canControl,
      customerId: place.customerId,
      productId: place.productId,
      projectIds: new Set(await siteProjectsAt(this.deps.org(), place)),
    };
  }

  cursor(): string {
    return this.deps.feed().cursor();
  }

  read(scope: SiteEventScope, after: string | null) {
    const found = this.deps.feed().after(after);
    return {
      events: found.events
        .filter((event) => visibleAt(scope, event))
        .map(({ event, cursor }) => ({ event, cursor })),
      cursor: found.cursor,
      reread: found.reread,
    };
  }

  listen(scope: SiteEventScope, send: (event: SiteEvent, cursor: string) => void): () => void {
    return this.deps.feed().listen((event, cursor) => {
      if (visibleAt(scope, event)) send(event.event, cursor);
    });
  }
}

let implementation: SiteEvents | undefined;

export function registerSiteEvents(service: SiteEvents): void {
  implementation = service;
}

export function getSiteEvents(): SiteEvents {
  if (!implementation) throw new Error('SiteEvents not wired');
  return implementation;
}

export function resetSiteEvents(): void {
  implementation = undefined;
}
