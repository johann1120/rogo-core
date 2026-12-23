import { getLogger } from '../../../../logger.js';
import { ChangeRequestNotFoundError } from '../../../../shared/core/domain/errors.js';
import { failureEvidence } from '../../../../shared/core/domain/failure-evidence.js';
import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';
import {
  type AfterMergeOutcome,
  runAfterMerge,
} from '../../../core/after-merge/run-after-merge.js';

import { withActivity } from './_correlation.js';

export interface AfterMergeInput {
  correlationId: string;
  changeRequestId: string;
}

export interface AfterMergeActivityResult {
  afterMerge: AfterMergeOutcome | { kind: 'no_branch' };
}

export function makeAfterMergeFn(
  ports: Pick<WorkerPorts, 'changeRequests' | 'git' | 'repositories' | 'previewDeployer'>,
) {
  return function afterMergeFn(input: AfterMergeInput): Promise<AfterMergeActivityResult> {
    return withActivity(input.correlationId, async () => {
      const log = getLogger();
      const cr = await ports.changeRequests.findById(input.changeRequestId);
      if (!cr) throw new ChangeRequestNotFoundError(input.changeRequestId);
      if (cr.featureBranchName === null) return { afterMerge: { kind: 'no_branch' } };
      const worktreePath = await ports.git.resolveWorktreePath(cr.repositoryId, cr.id);
      const outcome = await runAfterMerge(ports, {
        worktreePath,
        repositoryId: cr.repositoryId,
        crNumber: cr.crNumber,
        crSlug: cr.slug,
        branch: cr.featureBranchName,
      });
      switch (outcome.kind) {
        case 'ran': {
          log.info({ changeRequestId: cr.id, command: outcome.command }, 'cr.after_merge.ran');
          break;
        }
        case 'failed': {
          log.warn(
            {
              changeRequestId: cr.id,
              command: outcome.command,
              exitCode: outcome.exitCode,
              evidence: failureEvidence(outcome.outputTail),
            },
            'cr.after_merge.failed',
          );
          break;
        }
        case 'invalid_deploy_file':
        case 'no_repository':
        case 'errored': {
          log.warn({ changeRequestId: cr.id, ...outcome }, 'cr.after_merge.not_run');
          break;
        }
        case 'no_deploy_file':
        case 'no_after_merge': {
          break;
        }
      }
      return { afterMerge: outcome };
    });
  };
}
