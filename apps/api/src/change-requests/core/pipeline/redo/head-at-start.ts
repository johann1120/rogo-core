// The head an activity starts from (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a
// "The head each step starts from"): `git rev-parse HEAD` in the change request's worktree, read
// by the executor as it starts each activity, before anything runs or is provisioned. Null when
// there is no worktree to read, or git cannot answer: the record then says nothing, and a redo
// of that step runs on top of what it replaces, as before 9a.

import { getLogger } from '../../../../logger.js';
import type { IGitService } from '../../../../shared/core/ports/GitService.port.js';

export async function headAtStartOf(
  git: Pick<IGitService, 'worktreeHead'>,
  repositoryId: string,
  changeRequestId: string,
): Promise<string | null> {
  try {
    return await git.worktreeHead(repositoryId, changeRequestId);
  } catch (error) {
    // `worktreeHead` answers null for no worktree: a throw is git failing. Same answer, said.
    getLogger().warn({ err: error }, 'redo.head_at_start_unread');
    return null;
  }
}
