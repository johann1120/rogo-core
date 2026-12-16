import type { IGitService } from '../../../shared/core/ports/GitService.port.js';
import { GitOutputLimitError } from '../../../shared/infrastructure/git/GitExecution.js';
import type { DispatchChangeRequest } from '../../core/facts/facts.js';
import type { OverlapDetails } from '../../core/overlap-score/evidence.js';
import { plannedDatabaseKeysFrom } from '../../core/overlap-score/floor.js';
import { defaultOverlapResources } from '../../core/overlap-score/resources/index.js';
import { CHURN_WINDOW_MS } from '../../core/overlap-score/snapshot.js';
import {
  type IOverlapEvidence,
  type OverlapEvidenceOptions,
  UnsupportedOverlapEvidenceError,
} from '../../core/ports/OverlapEvidence.port.js';
import type { ISelectedEvidenceDocuments } from '../../core/ports/OverlapSources.port.js';

export class GitOverlapEvidence implements IOverlapEvidence {
  constructor(
    private readonly git: Pick<IGitService, 'treeEvidence' | 'pathChurn' | 'readFilesAtSha'>,
    private readonly documents: ISelectedEvidenceDocuments,
  ) {}

  async of(
    cr: DispatchChangeRequest,
    now: Date,
    options: OverlapEvidenceOptions = {},
  ): Promise<OverlapDetails | null> {
    try {
      return await this.load(cr, now, options);
    } catch (error) {
      if (error instanceof GitOutputLimitError) throw new UnsupportedOverlapEvidenceError();
      throw error;
    }
  }
  private async load(
    cr: DispatchChangeRequest,
    now: Date,
    options: OverlapEvidenceOptions,
  ): Promise<OverlapDetails | null> {
    options.signal?.throwIfAborted();
    const identity = cr.overlapIdentity;
    if (identity === undefined) return null;
    if (cr.overlapSources == null) return null;
    const documents = await this.documents.read(cr.ref.id, cr.overlapSources, options);
    if (documents === null) return null;
    const { headSha, baseSha, designVersion } = identity;
    const planned = cr.plannedDatabaseTargets ?? [];
    const plannedPaths = [
      ...new Set(planned.flatMap((target) => (target.kind === 'sql_table' ? [] : [target.path]))),
    ];
    const codeSources = new Map<string, string | null>();
    if (baseSha !== null && plannedPaths.length > 0) {
      for (const file of await this.git.readFilesAtSha(
        cr.ref.repositoryId,
        baseSha,
        plannedPaths,
        options,
      )) {
        codeSources.set(file.path, file.content);
      }
    }
    const code =
      headSha !== null && baseSha !== null && headSha !== baseSha
        ? await this.git.treeEvidence(cr.ref.repositoryId, baseSha, headSha, options)
        : { diff: null, changes: [] };
    const paths = [
      ...new Set([...(cr.files?.paths ?? []), ...code.changes.map((change) => change.path)]),
    ];
    const churn =
      headSha === null
        ? []
        : await this.git.pathChurn(
            cr.ref.repositoryId,
            headSha,
            paths,
            new Date(now.getTime() - CHURN_WINDOW_MS),
            options,
          );
    const resources = defaultOverlapResources.extract({
      changes: code.changes,
      plannedTargets: planned,
      sources: codeSources,
    });
    return {
      designVersion,
      headSha,
      baseSha,
      databaseKeys: plannedDatabaseKeysFrom(resources),
      resources,
      documents,
      ...code,
      churn,
    };
  }
}
