import { gitDiffHunkRanges, gitDiffSections } from '@rogo/api-schemas/primitives';
import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import type { IGitService } from '../../../shared/core/ports/GitService.port.js';
import type { DispatchChangeRequest } from '../../core/facts/facts.js';
import { defaultOverlapResources } from '../../core/overlap-score/resources/index.js';
import type {
  ConflictEvidence,
  IConflictResources,
} from '../../core/ports/ConflictResources.port.js';

const CACHE_MAX = 500;

// A change request's resources from git: its committed changes (base..head) and the base's copy
// of every file its planned database targets name. Kept per (repository, base, head, plan): a head
// that does not move is never read twice.
export class GitConflictResources implements IConflictResources {
  private readonly cache = new Map<string, ConflictEvidence>();

  constructor(private readonly git: Pick<IGitService, 'treeEvidence' | 'readFilesAtSha'>) {}

  async of(cr: DispatchChangeRequest): Promise<ConflictEvidence | null> {
    const identity = cr.overlapIdentity;
    const baseSha = identity?.baseSha ?? null;
    if (identity === undefined || baseSha === null) return null;
    const { headSha } = identity;
    const planned = cr.plannedDatabaseTargets ?? [];
    const key = sha256(canonicalJson({ repo: cr.ref.repositoryId, baseSha, headSha, planned }));
    const kept = this.cache.get(key);
    if (kept !== undefined) return kept;
    const plannedPaths = [
      ...new Set(planned.flatMap((target) => (target.kind === 'sql_table' ? [] : [target.path]))),
    ];
    const sources = new Map<string, string | null>();
    if (plannedPaths.length > 0)
      for (const file of await this.git.readFilesAtSha(cr.ref.repositoryId, baseSha, plannedPaths))
        sources.set(file.path, file.content);
    let changes: Awaited<ReturnType<IGitService['treeEvidence']>>['changes'] = [];
    const changedLines: Record<string, [number, number][]> = {};
    if (headSha !== null && headSha !== baseSha) {
      const tree = await this.git.treeEvidence(cr.ref.repositoryId, baseSha, headSha);
      changes = tree.changes;
      for (const section of gitDiffSections(
        tree.diff,
        changes.map((change) => change.path),
      ))
        if (section.path !== null) changedLines[section.path] = gitDiffHunkRanges(section.content);
    }
    const resources = defaultOverlapResources.extract({
      changes,
      plannedTargets: planned,
      sources,
    });
    if (this.cache.size >= CACHE_MAX) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    const evidence = { resources, changedLines };
    this.cache.set(key, evidence);
    return evidence;
  }
}
