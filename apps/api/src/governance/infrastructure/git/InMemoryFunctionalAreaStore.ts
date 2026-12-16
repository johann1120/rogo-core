// The functional area store, in memory: each repository's code map compiled
// off its default branch in the bare clone, swapped whole when the branch moves
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 1). The port and
// why it is a cache are in `core/governance/code-map-driven-governance/functional-area-store.ts`.
//
// A git failure (a bad URL, an empty repository) is not thrown at a reader: the
// entry carries an `unreadable` index with the failure in its warnings and no
// head, so the next refresh tries again. The picker then shows the repository
// with no areas and says why, and the page stays usable — as the area-map route
// did. Unreadable is not "no map": nothing is known, so nothing is permitted
// (no id is known, and the map is invalid).

import type { CompiledAreaIndex, DocumentIndex } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { getLogger } from '../../../logger.js';
import type { IRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { noteSweepFailure, startSweep } from '../../../run-context.js';
import type { Repository } from '../../../shared/core/domain/types.js';
import type { IGitService } from '../../../shared/core/ports/GitService.port.js';
import { compileAreaIndexFromFiles } from '../../core/code-map-driven-governance/area-map.js';
import {
  type ICodeMapRevisionStore,
  StaleCodeMapRevisionError,
} from '../../core/code-map-driven-governance/CodeMapRevisionStore.port.js';
import {
  areaTreeOf,
  areaTreeVersionOf,
  type IFunctionalAreaStore,
  type RepositoryAreaMap,
} from '../../core/code-map-driven-governance/functional-area-store.js';
import { compileDocumentIndexFromFiles } from '../../core/document-driven-governance/compile.js';
import type { PublishedCodeMapRefresh } from '../../core/ports/PublishedCodeMapRefresh.port.js';

const PAGE = 100;

function unavailable(error: unknown): CompiledAreaIndex {
  const message = errorMessage(error);
  return {
    format: 'unreadable',
    areas: [],
    definitions: [],
    hubs: [],
    warnings: [`code map unavailable: ${message}`],
    errors: [],
    hierarchyErrors: [],
  };
}

export class InMemoryFunctionalAreaStore implements IFunctionalAreaStore {
  private readonly entries = new Map<string, RepositoryAreaMap>();
  // One compile per repository at a time.
  private readonly inFlight = new Map<string, Promise<RepositoryAreaMap | null>>();

  constructor(
    private readonly git: IGitService,
    private readonly repositories: IRepositoryService,
    private readonly now: () => Date = () => new Date(),
    private readonly revisions?: ICodeMapRevisionStore,
    private readonly published?: PublishedCodeMapRefresh,
  ) {}

  async get(repositoryId: string): Promise<RepositoryAreaMap | null> {
    return this.entries.get(repositoryId) ?? this.load(repositoryId, { fetch: false });
  }

  async refresh(repositoryId: string): Promise<RepositoryAreaMap | null> {
    return this.load(repositoryId, { fetch: true });
  }

  async refreshAll(): Promise<void> {
    let cursor: string | undefined;
    do {
      const page = await this.repositories.list({
        limit: PAGE,
        ...(cursor !== undefined && { cursor }),
      });
      for (const repo of page.data) {
        if (!repo.isActive) continue;
        await this.load(repo.id, { fetch: true });
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
  }

  // A read joins the compile already running. A refresh queues behind it
  // instead, so a push that lands mid-compile is still fetched and read.
  private load(repositoryId: string, opts: { fetch: boolean }): Promise<RepositoryAreaMap | null> {
    const running = this.inFlight.get(repositoryId);
    if (running !== undefined && !opts.fetch) return running;
    const next = (running ?? Promise.resolve(null))
      // silent-catch-ok: the prior compile's failure reaches its own awaiter
      .catch(() => null)
      .then(() => this.compile(repositoryId, opts))
      .finally(() => {
        if (this.inFlight.get(repositoryId) === next) this.inFlight.delete(repositoryId);
      });
    this.inFlight.set(repositoryId, next);
    return next;
  }

  private async compile(
    repositoryId: string,
    opts: { fetch: boolean },
  ): Promise<RepositoryAreaMap | null> {
    const repo = await this.repositories.findById(repositoryId);
    if (!repo) {
      await this.revisions?.remove(repositoryId);
      this.entries.delete(repositoryId);
      return null;
    }
    const previous = this.entries.get(repositoryId);
    const expected = await this.revisions?.current(repositoryId);
    let entry: RepositoryAreaMap;
    try {
      // The first read serves what the bare clone already mirrors; a refresh
      // fetches origin first.
      if (opts.fetch) await this.git.ensureBareClone(repo.id, repo.repoUrl);
      // Origin's tip as the bare clone mirrors it — what the branch reads
      // serve — not the bare's own copy of the branch.
      const tip = (): Promise<string | null> =>
        this.git.headSha(repo.id, `origin/${repo.defaultBranch}`);
      const headSha = await tip();
      if (previous !== undefined && headSha !== null && previous.headSha === headSha) {
        entry = { ...previous, refreshedAt: this.now() };
      } else {
        const { index, documents } = await this.read(repo);
        // A first read with no clone yet has no tip until the read made one.
        entry = {
          repositoryId,
          index,
          documents,
          headSha: headSha ?? (await tip()),
          refreshedAt: this.now(),
        };
        logCompiled(repositoryId, headSha, entry);
      }
    } catch (error) {
      getLogger().warn({ repositoryId, err: error }, 'functional_areas.compile_failed');
      entry = {
        repositoryId,
        index: unavailable(error),
        documents: { documents: [], warnings: [] },
        headSha: null,
        refreshedAt: this.now(),
      };
    }
    if (this.revisions !== undefined) {
      const published = await this.revisions.publish(
        repositoryId,
        areaTreeVersionOf(areaTreeOf(entry)),
        expected?.version ?? null,
      );
      if (!published) throw new StaleCodeMapRevisionError(repositoryId);
    }
    this.entries.set(repositoryId, entry);
    // Subscribers enqueue their work. The entry is visible before notification, and they do
    // not synchronously call get/refresh on the compile still completing here.
    try {
      await this.published?.published(repositoryId);
    } catch (error) {
      getLogger().warn({ repositoryId, err: error }, 'code_map.refresh.notification_failed');
    }
    return entry;
  }

  // One branch listing, two compiles: the code map and the documents.
  private async read(
    repo: Repository,
  ): Promise<{ index: CompiledAreaIndex; documents: DocumentIndex }> {
    const files = await this.git.listFilesAtBranch(repo.id, repo.repoUrl, repo.defaultBranch);
    const read = (relPath: string): Promise<string | null> =>
      this.git.readFileAtBranch(repo.id, repo.repoUrl, repo.defaultBranch, relPath);
    return {
      index: await compileAreaIndexFromFiles(files, read),
      documents: await compileDocumentIndexFromFiles(files, read),
    };
  }
}

// What compiled, once per new head (an unchanged head keeps its entry and logs nothing): the
// counts, and the compilers' warnings at warn — a `_rogo` document or policy file that does not
// parse is left out of the map or the catalog, and this is where that is said (run-logging 16.2).
const MAX_LOGGED_WARNINGS = 50;

function logCompiled(repositoryId: string, headSha: string | null, entry: RepositoryAreaMap): void {
  const { index, documents } = entry;
  getLogger().info(
    {
      repositoryId,
      headSha,
      areas: index.areas.length,
      documents: documents.documents.length,
      indexWarnings: index.warnings.length,
      indexErrors: index.errors.length + index.hierarchyErrors.length,
      documentWarnings: documents.warnings.length,
    },
    'functional_areas.compiled',
  );
  if (index.warnings.length === 0 && documents.warnings.length === 0) return;
  getLogger().warn(
    {
      repositoryId,
      headSha,
      indexWarnings: index.warnings.slice(0, MAX_LOGGED_WARNINGS),
      documentWarnings: documents.warnings.slice(0, MAX_LOGGED_WARNINGS),
    },
    'functional_areas.compile_warnings',
  );
}

// The periodic refresh, in the shape of the trace retention sweep. 0 disables
// it; a push webhook on a default branch refreshes that repository at once
// either way.
export function startFunctionalAreaRefresh(
  store: IFunctionalAreaStore,
  intervalMs: number,
): () => void {
  if (intervalMs <= 0) {
    getLogger().info({ intervalMs }, 'functional_areas.refresh.disabled');
    return () => {
      /* no-op */
    };
  }
  const sweep = startSweep({
    name: 'functional_areas_refresh',
    intervalMs,
    initial: false,
    overlap: 'allow',
    shutdown: 'drain',
    work: () =>
      store.refreshAll().catch((error: unknown) => {
        noteSweepFailure();
        getLogger().warn({ err: error }, 'functional_areas.refresh.failed');
      }),
  });
  getLogger().info({ intervalMs }, 'functional_areas.refresh.started');
  return () => {
    sweep.stop();
  };
}
