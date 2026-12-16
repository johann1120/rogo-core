import { emitAudit } from '../../../platform/core/ports/AuditEmitter.port.js';
import { commitAncestry, holdsCommit } from '../../../shared/core/domain/commit-ancestry.js';
import type { IGitService } from '../../../shared/core/ports/GitService.port.js';
import type { ChangeMerge, ChangeMerges } from '../ports/ChangeMerges.port.js';
import type {
  CustomerReleaseAnswer,
  CustomerReleaseAnswers,
} from '../ports/CustomerReleaseAnswers.port.js';
import type {
  CustomerRelease,
  CustomerReleaseRecorded,
  ICustomerReleaseStore,
} from '../ports/CustomerReleaseStore.port.js';

export interface CustomerReleaseSource {
  id: string;
  label: string;
}

export type CustomerReleaseRefusal = 'unknown_source' | 'unknown_commit';

export class CustomerReleaseRefused extends Error {
  constructor(readonly reason: CustomerReleaseRefusal) {
    super(reason);
  }
}

export interface CustomerReleaseMark {
  repositoryId: string;
  commit: string;
  source: string;
  by: string;
}

export interface CustomerReleasesDeps {
  store: () => ICustomerReleaseStore;
  git: () => Pick<IGitService, 'mergeBase' | 'commitParents'>;
  merges: () => ChangeMerges;
  marked?: (release: CustomerRelease) => void;
  now?: () => Date;
}

type Contained = 'ancestor' | 'not_ancestor';
const KEPT = 5000;

export class CustomerReleases implements CustomerReleaseAnswers {
  private readonly sources = new Map<string, CustomerReleaseSource>();
  private readonly known = new Map<string, Contained>();

  constructor(private readonly deps: CustomerReleasesDeps) {}

  registerSource(source: CustomerReleaseSource): void {
    this.sources.set(source.id, source);
  }

  sourcesKnown(): CustomerReleaseSource[] {
    return [...this.sources.values()];
  }

  async mark(input: CustomerReleaseMark): Promise<CustomerReleaseRecorded> {
    if (!this.sources.has(input.source)) throw new CustomerReleaseRefused('unknown_source');
    if (!(await holdsCommit(this.deps.git(), input.repositoryId, input.commit)))
      throw new CustomerReleaseRefused('unknown_commit');
    const recorded = await this.deps.store().record({
      ...input,
      at: this.deps.now?.() ?? new Date(),
    });
    if (!recorded.repeated) this.deps.marked?.(recorded.release);
    if (!recorded.repeated)
      emitAudit({
        type: 'customer_release.marked',
        subject: { ownerFeature: 'customer-releases', ownerId: recorded.release.id },
        payload: {
          by: input.by,
          repositoryId: input.repositoryId,
          commit: input.commit,
          source: input.source,
        },
      });
    return recorded;
  }

  ofRepository(repositoryId: string): Promise<CustomerRelease[]> {
    return this.deps.store().ofRepositories([repositoryId]);
  }

  private async contains(
    release: CustomerRelease,
    mergeSha: string,
  ): Promise<Contained | 'unavailable'> {
    const key = `${release.repositoryId}:${mergeSha}:${release.commit}`;
    const kept = this.known.get(key);
    if (kept !== undefined) return kept;
    const answer = await commitAncestry(
      this.deps.git(),
      release.repositoryId,
      mergeSha,
      release.commit,
    );
    if (answer === 'unavailable') return answer;
    if (this.known.size >= KEPT) this.known.clear();
    this.known.set(key, answer);
    return answer;
  }

  private async answerOf(
    merge: ChangeMerge,
    releases: readonly CustomerRelease[],
  ): Promise<CustomerReleaseAnswer> {
    if (merge.mergeSha === null) return { state: 'not_released' };
    let unavailable = false;
    for (const release of releases) {
      if (release.repositoryId !== merge.repositoryId) continue;
      const answer = await this.contains(release, merge.mergeSha);
      if (answer === 'ancestor') return { state: 'released', at: release.at.toISOString() };
      if (answer === 'unavailable') unavailable = true;
    }
    return unavailable ? { state: 'unavailable' } : { state: 'not_released' };
  }

  async releasedOf(
    changeRequestIds: readonly string[],
  ): Promise<Map<string, CustomerReleaseAnswer>> {
    const ids = [...new Set(changeRequestIds)];
    const found = new Map<string, CustomerReleaseAnswer>();
    if (ids.length === 0) return found;
    let merges: Map<string, ChangeMerge>;
    let releases: CustomerRelease[];
    try {
      merges = await this.deps.merges().mergesOf(ids);
      const repositories = new Set([...merges.values()].map((merge) => merge.repositoryId));
      releases = await this.deps.store().ofRepositories([...repositories]);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      for (const id of ids) found.set(id, { state: 'unavailable' });
      return found;
    }
    for (const [id, merge] of merges) found.set(id, await this.answerOf(merge, releases));
    return found;
  }
}

let implementation: CustomerReleases | undefined;

export function registerCustomerReleases(service: CustomerReleases): void {
  implementation = service;
}

export function getCustomerReleases(): CustomerReleases {
  if (!implementation) throw new Error('CustomerReleases not wired');
  return implementation;
}

export function resetCustomerReleases(): void {
  implementation = undefined;
}
