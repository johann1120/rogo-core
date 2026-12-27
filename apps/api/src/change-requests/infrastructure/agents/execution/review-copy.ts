import { randomUUID } from 'node:crypto';
import type { LookOnlyCopyAccess } from '../../../../models/core/domain/subscriptions/look-only-copy.js';
import { getGitService } from '../../../../shared/core/ports/GitService.port.js';

export function reviewCopy(
  repositoryId: string,
  changeRequestId: string,
  keptId?: string,
): LookOnlyCopyAccess {
  return {
    open: () =>
      getGitService().openLookOnlyCopy(repositoryId, changeRequestId, keptId ?? randomUUID()),
    changes: (copy) => getGitService().lookOnlyCopyChanges(copy),
    remove: (copy) => getGitService().removeLookOnlyCopy(copy),
    ...(keptId !== undefined && { kept: true }),
  };
}
