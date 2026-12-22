import {
  SITE_DONE_PAGE_MAX,
  type SiteRelated,
  type SiteRequest,
  type SiteRequestSummary,
  type SiteSimilarRequest,
} from '@rogo/site-api';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import type { SimilarRequestJudge } from '../ports/SimilarRequestJudge.port.js';
import type { SiteRequests, SiteWorkPlace } from './site-requests.js';

export const SIMILAR_CALLS = 60;
export const SIMILAR_WINDOW_MS = 3_600_000;
export const SIMILAR_CACHE_MS = 600_000;
const MAX_CANDIDATES = 150;
const MAX_IN_FLIGHT = 20;
const MAX_TEXT = 2000;
const CACHE_ENTRIES = 1000;
const AT_ONCE = 4;

export class SiteLimitReached extends Error {
  constructor(readonly retryAt: Date) {
    super('limit reached');
  }
}

export interface SiteSimilarDeps {
  requests: () => Pick<SiteRequests, 'list' | 'olderDone' | 'one'>;
  judge: () => SimilarRequestJudge;
  now?: () => Date;
  calls?: number;
  windowMs?: number;
  cacheMs?: number;
}

interface Subject {
  id: string | null;
  text: string;
}

type Match = Pick<SiteSimilarRequest, 'id' | 'reason'>;

interface Kept {
  at: number;
  similar: Match[];
}

function summaryOf(request: SiteRequest): SiteRequestSummary {
  return {
    id: request.id,
    number: request.number,
    kind: request.kind,
    title: request.title,
    doneAt: request.doneAt,
    status: request.status,
  };
}

function recency(request: SiteRequest): string {
  return request.doneAt ?? request.updatedAt;
}

function newestFirst(requests: readonly SiteRequest[]): SiteRequest[] {
  const open = requests.filter((request) => request.doneAt === null);
  const done = requests.filter((request) => request.doneAt !== null);
  const byRecency = (a: SiteRequest, b: SiteRequest) => recency(b).localeCompare(recency(a));
  return [...open.toSorted(byRecency), ...done.toSorted(byRecency)];
}

function textOf(request: SiteRequest): string {
  return `${request.title}\n\n${request.text}`.trim();
}

function keyOf(place: SiteWorkPlace, subject: Subject): string {
  const projects =
    place.projectIds === null
      ? 'all'
      : place.projectIds.toSorted((a, b) => a.localeCompare(b)).join(',');
  return sha256(
    [place.customerId, place.productId, projects, subject.id ?? '', subject.text].join('\n'),
  );
}

function sharesArea(a: SiteRequest, b: SiteRequest): boolean {
  return a.areaIds.some((id) => b.areaIds.includes(id));
}

export class SiteSimilar {
  private readonly taken = new Map<string, number[]>();
  private readonly kept = new Map<string, Kept>();

  constructor(private readonly deps: SiteSimilarDeps) {}

  private now(): number {
    return (this.deps.now?.() ?? new Date()).getTime();
  }

  private take(person: string, calls: number): void {
    if (calls === 0) return;
    const max = this.deps.calls ?? SIMILAR_CALLS;
    const windowMs = this.deps.windowMs ?? SIMILAR_WINDOW_MS;
    const now = this.now();
    const recent = (this.taken.get(person) ?? []).filter((at) => at > now - windowMs);
    const over = recent.length + calls - max;
    if (over > 0) {
      this.taken.set(person, recent);
      const frees = recent.at(Math.min(over, recent.length) - 1) ?? now;
      throw new SiteLimitReached(new Date(frees + windowMs));
    }
    this.taken.set(person, [...recent, ...Array.from({ length: calls }, () => now)]);
  }

  private cached(key: string): Match[] | null {
    const found = this.kept.get(key);
    if (!found) return null;
    if (found.at > this.now() - (this.deps.cacheMs ?? SIMILAR_CACHE_MS)) return found.similar;
    this.kept.delete(key);
    return null;
  }

  private keep(key: string, similar: Match[]): void {
    if (this.kept.size >= CACHE_ENTRIES) {
      const oldest = this.kept.keys().next();
      if (!oldest.done) this.kept.delete(oldest.value);
    }
    this.kept.set(key, { at: this.now(), similar });
  }

  private async listing(place: SiteWorkPlace, me: string, viewer: Viewer): Promise<SiteRequest[]> {
    const first = await this.deps.requests().list(place, me, viewer);
    if (first.olderDone === null || first.requests.length >= MAX_CANDIDATES)
      return newestFirst(first.requests);
    const older = await this.deps
      .requests()
      .olderDone(place, me, first.olderDone, SITE_DONE_PAGE_MAX, viewer);
    return newestFirst([...first.requests, ...older.requests]);
  }

  private async judged(
    place: SiteWorkPlace,
    subject: Subject,
    listing: readonly SiteRequest[],
  ): Promise<Match[] | null> {
    const candidates = listing
      .filter((request) => request.id !== subject.id)
      .slice(0, MAX_CANDIDATES);
    const byKey = new Map(candidates.map((request, index) => [String(index + 1), request]));
    const picks = await this.deps.judge().pick({
      customerId: place.customerId,
      text: subject.text.slice(0, MAX_TEXT),
      candidates: [...byKey].map(([key, request]) => ({
        key,
        kind: request.kind,
        title: request.title,
        doneAt: request.doneAt,
      })),
    });
    if (picks === null) return null;
    const similar = new Map<string, Match>();
    for (const pick of picks) {
      const request = byKey.get(pick.key);
      if (request && !similar.has(request.id))
        similar.set(request.id, { id: request.id, reason: pick.reason });
    }
    return [...similar.values()];
  }

  private async similarOf(
    place: SiteWorkPlace,
    me: string,
    subjects: readonly Subject[],
    listing: readonly SiteRequest[],
  ): Promise<SiteSimilarRequest[][]> {
    const found = new Map<string, Match[]>();
    const asked = new Map<string, Subject>();
    for (const subject of subjects) {
      const key = keyOf(place, subject);
      const others = listing.some((request) => request.id !== subject.id);
      const cached = subject.text === '' || !others ? [] : this.cached(key);
      if (cached === null) asked.set(key, subject);
      else found.set(key, cached);
    }
    this.take(me, asked.size);
    const pending = [...asked];
    for (let start = 0; start < pending.length; start += AT_ONCE) {
      await Promise.all(
        pending.slice(start, start + AT_ONCE).map(async ([key, subject]) => {
          const similar = await this.judged(place, subject, listing);
          if (similar !== null) this.keep(key, similar);
          found.set(key, similar ?? []);
        }),
      );
    }
    const current = new Map(listing.map((row) => [row.id, row]));
    return subjects.map((subject) => {
      const matches = found.get(keyOf(place, subject)) ?? [];
      return matches.flatMap(({ id, reason }) => {
        const row = current.get(id);
        return row ? [{ ...summaryOf(row), reason }] : [];
      });
    });
  }

  async similar(
    place: SiteWorkPlace,
    me: string,
    text: string,
    viewer: Viewer,
  ): Promise<SiteSimilarRequest[]> {
    const listing = await this.listing(place, me, viewer);
    const [similar] = await this.similarOf(place, me, [{ id: null, text: text.trim() }], listing);
    return similar ?? [];
  }

  async related(
    place: SiteWorkPlace,
    me: string,
    ids: readonly string[],
    viewer: Viewer,
  ): Promise<SiteRelated[]> {
    const listing = await this.listing(place, me, viewer);
    const listed = new Map(listing.map((request) => [request.id, request]));
    const seen = await Promise.all(
      [...new Set(ids)].map(
        async (id) => listed.get(id) ?? (await this.deps.requests().one(place, me, id, viewer)),
      ),
    );
    const subjects = seen.flatMap((request) => request ?? []);
    const similar = await this.similarOf(
      place,
      me,
      subjects.map((request) => ({ id: request.id, text: textOf(request) })),
      listing,
    );
    return subjects.map((request, index) => ({
      id: request.id,
      similar: similar.at(index) ?? [],
      inFlight: listing
        .filter(
          (other) =>
            other.id !== request.id &&
            other.status.bucket === 'in_flight' &&
            sharesArea(other, request),
        )
        .slice(0, MAX_IN_FLIGHT)
        .map((other) => summaryOf(other)),
    }));
  }
}

let implementation: SiteSimilar | undefined;

export function registerSiteSimilar(service: SiteSimilar): void {
  implementation = service;
}

export function getSiteSimilar(): SiteSimilar {
  if (!implementation) throw new Error('SiteSimilar not wired');
  return implementation;
}

export function resetSiteSimilar(): void {
  implementation = undefined;
}
