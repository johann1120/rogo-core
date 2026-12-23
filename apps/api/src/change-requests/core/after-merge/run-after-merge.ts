import { errorMessage } from '@rogo/api-schemas/primitives';

import { getLogger } from '../../../logger.js';
import type { IRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { previewOptionsOf } from '../domain/deploy-file.js';
import type { IPreviewDeployer } from '../ports/PreviewDeployer.port.js';
import { readDeployFileAt } from '../preview-leases/stop-preview.js';

export type AfterMergeOutcome =
  | { kind: 'no_deploy_file' }
  | { kind: 'invalid_deploy_file'; reason: string }
  | { kind: 'no_after_merge' }
  | { kind: 'no_repository' }
  | { kind: 'ran'; command: string; outputTail: string }
  | { kind: 'failed'; command: string; exitCode: number; outputTail: string }
  | { kind: 'errored'; error: string };

export interface AfterMergeDeps {
  previewDeployer: Pick<IPreviewDeployer, 'afterMerge'>;
  repositories: Pick<IRepositoryService, 'findById'>;
}

export interface AfterMergeTarget {
  worktreePath: string;
  repositoryId: string;
  crNumber: number;
  crSlug: string;
  branch: string;
}

export async function runAfterMerge(
  deps: AfterMergeDeps,
  target: AfterMergeTarget,
): Promise<AfterMergeOutcome> {
  const file = await readDeployFileAt(target.worktreePath);
  if (file.kind === 'absent') return { kind: 'no_deploy_file' };
  if (file.kind === 'invalid') return { kind: 'invalid_deploy_file', reason: file.reason };
  const afterMerge = file.settings.afterMerge;
  if (afterMerge === undefined) return { kind: 'no_after_merge' };
  try {
    const repo = await deps.repositories.findById(target.repositoryId);
    if (!repo) return { kind: 'no_repository' };
    const result = await deps.previewDeployer.afterMerge(
      target.worktreePath,
      previewOptionsOf(file.settings, afterMerge, {
        crNumber: target.crNumber,
        crSlug: target.crSlug,
        branch: target.branch,
        repoName: repo.name,
      }),
    );
    if (result.exitCode === 0) {
      return { kind: 'ran', command: result.command, outputTail: result.outputTail };
    }
    return {
      kind: 'failed',
      command: result.command,
      exitCode: result.exitCode,
      outputTail: result.outputTail,
    };
  } catch (error) {
    getLogger().warn({ err: error }, 'cr.after_merge.errored');
    return { kind: 'errored', error: errorMessage(error) };
  }
}
