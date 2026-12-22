import type { SiteProjectComponents } from '@rogo/site-api';
import type { IOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import { shortDigest } from '../../../shared/core/domain/content-digest.js';
import type { RepositoryFunctionalAreas } from '../../../work-tracking/core/ports/RepositoryFunctionalAreas.port.js';
import { type SiteScopePlace, siteProjectsAt } from './site-scope.js';

export function componentKey(repositoryId: string, areaId: string): string {
  return shortDigest(`${repositoryId}\u0000${areaId}`, 24);
}

export const UNNAMED_COMPONENT = 'Unnamed component';

export interface ProposedArea {
  area: string;
  role?: 'primary' | 'touched' | undefined;
  name?: string | undefined;
}

export function componentLabel(
  area: ProposedArea,
  names: ReadonlyMap<string, string>,
): string | null {
  if (area.area === 'unmapped') return null;
  return names.get(area.area) ?? area.name ?? UNNAMED_COMPONENT;
}

export interface SiteFunctionalAreasDeps {
  org: Pick<IOrgDirectory, 'products' | 'repositories'>;
  areas: () => RepositoryFunctionalAreas;
  warn?: (message: string, fields: Record<string, unknown>) => void;
}

export class SiteFunctionalAreas {
  constructor(private readonly deps: SiteFunctionalAreasDeps) {}

  private async areasOf(repositoryId: string) {
    return this.deps
      .areas()
      .of(repositoryId)
      .then(
        (read) => read?.areas ?? [],
        (error: unknown) => {
          this.deps.warn?.('site_functional_areas.unreadable', { err: error, repositoryId });
          return [];
        },
      );
  }

  async projectNames(place: SiteScopePlace): Promise<Map<string, string>> {
    const [projectIds, products] = await Promise.all([
      siteProjectsAt(this.deps.org, place),
      this.deps.org.products(place.customerId),
    ]);
    const product = products.find((entry) => entry.id === place.productId);
    const projects = (product?.projects ?? []).filter((project) => projectIds.includes(project.id));
    const names = new Map(projects.map((project) => [project.id, project.name]));
    const repositories = await this.deps.org.repositories([...names.keys()]);
    return new Map(
      repositories.flatMap((repository) => {
        const name = names.get(repository.projectId);
        return name === undefined ? [] : [[repository.id, name] as const];
      }),
    );
  }

  async components(
    repositoryId: string,
    proposed: readonly ProposedArea[],
  ): Promise<{ key: string; label: string; primary: boolean }[]> {
    const areas = await this.areasOf(repositoryId);
    const names = new Map(areas.map((area) => [area.id, area.name]));
    const byKey = new Map<string, { key: string; label: string; primary: boolean }>();
    for (const area of proposed) {
      const label = componentLabel(area, names);
      if (label === null) continue;
      const key = componentKey(repositoryId, area.area);
      const primary = area.role === 'primary' || byKey.get(key)?.primary === true;
      byKey.set(key, { key, label, primary });
    }
    return [...byKey.values()];
  }

  async of(place: SiteScopePlace): Promise<SiteProjectComponents[]> {
    const [projectIds, products] = await Promise.all([
      siteProjectsAt(this.deps.org, place),
      this.deps.org.products(place.customerId),
    ]);
    const product = products.find((entry) => entry.id === place.productId);
    const projects = (product?.projects ?? []).filter((project) => projectIds.includes(project.id));
    const repositories = await this.deps.org.repositories(projects.map((project) => project.id));
    const read = await Promise.all(
      repositories.map(async (repository) => ({
        repository,
        areas: await this.areasOf(repository.id),
      })),
    );
    return projects.map((project) => {
      const byKey = new Map<string, { key: string; label: string }>();
      for (const { repository, areas } of read) {
        if (repository.projectId !== project.id) continue;
        for (const area of areas) {
          const key = componentKey(repository.id, area.id);
          if (!byKey.has(key)) byKey.set(key, { key, label: area.name });
        }
      }
      const components = [...byKey.values()].toSorted(
        (a, b) => a.label.localeCompare(b.label) || a.key.localeCompare(b.key),
      );
      return { projectId: project.id, name: project.name, components };
    });
  }
}

let implementation: SiteFunctionalAreas | undefined;

export function registerSiteFunctionalAreas(service: SiteFunctionalAreas): void {
  implementation = service;
}

export function getSiteFunctionalAreas(): SiteFunctionalAreas {
  if (!implementation) throw new Error('SiteFunctionalAreas not wired');
  return implementation;
}

export function resetSiteFunctionalAreas(): void {
  implementation = undefined;
}
