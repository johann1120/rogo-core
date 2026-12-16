import type { Me, SiteRole, SiteSwitches } from '@rogo/site-api';
import type { AccessView } from '../../../shared/core/domain/access-scope.js';
import type { GrantPlace, Place } from '../../../shared/core/domain/permission.js';
import type { IOrgDirectory } from '../ports/OrgDirectory.port.js';
import type { PeopleStore } from '../ports/PeopleStore.port.js';
import type { SiteCaller } from '../ports/SiteCallers.port.js';
import type { SiteStore } from '../ports/SiteStore.port.js';

type SitePlaces = Me['places'];

interface Deps {
  directory: Pick<IOrgDirectory, 'products' | 'placeOf' | 'customers' | 'clients'>;
  people: Pick<PeopleStore, 'grantsFor'>;
  sites: Pick<SiteStore, 'ofCustomers'>;
}

interface Held {
  role: SiteRole | null;
  can: SiteSwitches;
}

export async function siteHolds(view: AccessView, place: Place): Promise<Held> {
  const [view_, edit, manage, answer] = await Promise.all([
    view.can('work.view', place),
    view.can('work.edit', place),
    view.can('work.manage', place),
    view.can('cr.answer', place),
  ]);
  let role: SiteRole | null = null;
  if (manage) role = 'product_owner';
  else if (edit) role = 'requester';
  else if (view_) role = 'viewer';
  return {
    role,
    can: {
      canCreate: edit,
      canAddNotes: edit,
      canAddFiles: edit,
      canAnswerQuestions: answer,
      canTalkToAgent: edit,
      canManageAreas: manage,
      canOrderWork: manage,
    },
  };
}

export async function sitePlaces(
  view: AccessView,
  customerId: string,
  directory: Pick<IOrgDirectory, 'products'>,
): Promise<SitePlaces> {
  const places: SitePlaces = [];
  for (const product of await directory.products(customerId)) {
    const at = { customerId, productId: product.id };
    const held = await siteHolds(view, at);
    const projects: SitePlaces[number]['projects'] = [];
    for (const project of product.projects) {
      const inside = await siteHolds(view, { ...at, projectId: project.id });
      if (inside.role)
        projects.push({
          projectId: project.id,
          name: project.name,
          role: inside.role,
          can: inside.can,
        });
    }
    if (held.role || projects.length > 0)
      places.push({ productId: product.id, name: product.name, ...held, projects });
  }
  return places;
}

async function customersOf(place: GrantPlace, directory: Deps['directory']): Promise<string[]> {
  switch (place.kind) {
    case 'everything': {
      const clients = await directory.clients();
      const lists = await Promise.all(clients.map(({ id }) => directory.customers(id)));
      return lists.flat().map(({ id }) => id);
    }
    case 'client': {
      const customers = await directory.customers(place.id);
      return customers.map(({ id }) => id);
    }
    case 'customer': {
      return [place.id];
    }
    default: {
      const owner = await directory.placeOf(place.kind, place.id);
      return owner ? [owner.customerId] : [];
    }
  }
}

export async function otherSites(caller: SiteCaller, deps: Deps): Promise<Me['otherSites']> {
  const grants = await deps.people.grantsFor(caller.person.id);
  const lists = await Promise.all(grants.map(({ place }) => customersOf(place, deps.directory)));
  const customers = new Set(lists.flat());
  customers.delete(caller.site.customerId);
  if (customers.size === 0) return [];
  const sites = await deps.sites.ofCustomers([...customers]);
  return sites.map(({ name, link }) => ({ name, link }));
}

export async function siteMe(
  caller: SiteCaller,
  view: AccessView,
  deps: Deps,
): Promise<Omit<Me, 'lastPlace'>> {
  const [places, others] = await Promise.all([
    sitePlaces(view, caller.site.customerId, deps.directory),
    otherSites(caller, deps),
  ]);
  return {
    person: { id: caller.person.id, name: caller.person.name },
    site: { name: caller.site.name, link: caller.site.link },
    places,
    otherSites: others,
  };
}
