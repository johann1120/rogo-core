import { oneLine } from '@rogo/api-schemas/primitives';
import type {
  BaseMoves,
  LandedCommit,
} from '../../../change-requests/core/ports/BaseMoves.port.js';
import type { IOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { sizeOf, type WorkSize } from './size.js';

export const ROGO_PERSON = 'Rogo';
export const HIDDEN_REQUEST_WORK = 'Work on a request you cannot see';
export const WINDOW_DAYS = 31;
export const ROWS_KEPT = 500;
export const WHAT_LENGTH = 120;

const DAY = 86_400_000;
const REFRESH_MS = 5000;

export interface WorkActivityPlace {
  customerId: string;
  productId: string;
  projectIds: readonly string[] | null;
}

export interface WorkActivityRow {
  person: string;
  at: string;
  what: string;
  size: WorkSize;
  request?: string;
  requestedBy?: string;
}

export interface WorkActivityTotal {
  person: string;
  changes: number;
  S: number;
  M: number;
  L: number;
}

export interface WorkActivityWindow {
  since: string;
  until: string;
  rows: WorkActivityRow[];
  totals: WorkActivityTotal[];
  cut: number;
  unavailable: string[];
}

export interface LandedRequest {
  number: string | null;
  title: string;
  requestedBy: string;
}

export interface WorkActivityDeps {
  org: Pick<IOrgDirectory, 'products' | 'repositories'>;
  moves: () => BaseMoves;
  requests: (
    place: WorkActivityPlace,
    personId: string,
    changeRequestIds: readonly string[],
    since: Date,
    viewer: Viewer,
  ) => Promise<Map<string, LandedRequest>>;
  now?: () => Date;
  refreshMs?: number;
}

export class WorkActivityWindowError extends Error {}

interface Landed {
  commit: LandedCommit;
  repository: string;
}

export class WorkActivity {
  constructor(private readonly deps: WorkActivityDeps) {}

  async of(
    place: WorkActivityPlace,
    personId: string,
    window: { since: string; until?: string },
    viewer: Viewer,
  ): Promise<WorkActivityWindow> {
    const { since, until } = this.windowOf(window);
    const repositories = await this.repositoriesOf(place);
    const moves = this.deps.moves();
    const read = await Promise.all(
      repositories.map(async (repository) => {
        await moves.refresh(repository.id, this.deps.refreshMs ?? REFRESH_MS);
        const result = await moves.since(repository.id, {
          at: since.toISOString(),
          until: until.toISOString(),
        });
        return { repository, result };
      }),
    );
    const unavailable: string[] = [];
    const seen = new Set<string>();
    const landed: Landed[] = [];
    for (const { repository, result } of read) {
      if ('unknown' in result) {
        unavailable.push(repository.name);
        continue;
      }
      for (const commit of result.commits) {
        if (seen.has(commit.sha)) continue;
        seen.add(commit.sha);
        landed.push({ commit, repository: repository.id });
      }
    }
    landed.sort((a, b) => a.commit.at.localeCompare(b.commit.at));
    const changeRequestIds = [
      ...new Set(landed.flatMap(({ commit }) => commit.changeRequestId ?? [])),
    ];
    const requests =
      changeRequestIds.length === 0
        ? new Map<string, LandedRequest>()
        : await this.deps.requests(place, personId, changeRequestIds, since, viewer);
    const rows = landed.map(({ commit }) => rowOf(commit, requests));
    const kept = rows.slice(Math.max(0, rows.length - ROWS_KEPT));
    return {
      since: since.toISOString(),
      until: until.toISOString(),
      rows: kept,
      totals: totalsOf(rows),
      cut: rows.length - kept.length,
      unavailable,
    };
  }

  private windowOf(window: { since: string; until?: string }): { since: Date; until: Date } {
    const now = this.deps.now?.() ?? new Date();
    const until = window.until === undefined ? now : new Date(window.until);
    const asked = new Date(window.since);
    if (Number.isNaN(asked.getTime()) || Number.isNaN(until.getTime()))
      throw new WorkActivityWindowError('since and until must be times');
    if (asked.getTime() >= until.getTime())
      throw new WorkActivityWindowError('since must be before until');
    const earliest = until.getTime() - WINDOW_DAYS * DAY;
    return { since: new Date(Math.max(asked.getTime(), earliest)), until };
  }

  private async repositoriesOf(place: WorkActivityPlace) {
    const products = await this.deps.org.products(place.customerId);
    const product = products.find((entry) => entry.id === place.productId);
    const projectIds = (product?.projects ?? [])
      .map((project) => project.id)
      .filter((id) => place.projectIds === null || place.projectIds.includes(id));
    if (projectIds.length === 0) return [];
    return this.deps.org.repositories(projectIds);
  }
}

function rowOf(commit: LandedCommit, requests: Map<string, LandedRequest>): WorkActivityRow {
  const size = sizeOf(commit.paths);
  if (commit.changeRequestId === null)
    return {
      person: commit.author.name,
      at: commit.at,
      what: oneLine(commit.subject, WHAT_LENGTH),
      size,
    };
  const request = requests.get(commit.changeRequestId);
  if (request === undefined)
    return { person: ROGO_PERSON, at: commit.at, what: HIDDEN_REQUEST_WORK, size };
  return {
    person: ROGO_PERSON,
    at: commit.at,
    what: oneLine(request.title, WHAT_LENGTH),
    size,
    ...(request.number !== null && { request: request.number }),
    requestedBy: request.requestedBy,
  };
}

function totalsOf(rows: readonly WorkActivityRow[]): WorkActivityTotal[] {
  const byPerson = new Map<string, WorkActivityTotal>();
  for (const row of rows) {
    const total = byPerson.get(row.person) ?? { person: row.person, changes: 0, S: 0, M: 0, L: 0 };
    total.changes += 1;
    total[row.size] += 1;
    byPerson.set(row.person, total);
  }
  return [...byPerson.values()].toSorted(
    (a, b) => b.changes - a.changes || a.person.localeCompare(b.person),
  );
}

let implementation: WorkActivity | undefined;

export function registerWorkActivity(service: WorkActivity): void {
  implementation = service;
}

export function getWorkActivity(): WorkActivity {
  if (!implementation) throw new Error('WorkActivity not wired');
  return implementation;
}

export function resetWorkActivity(): void {
  implementation = undefined;
}
