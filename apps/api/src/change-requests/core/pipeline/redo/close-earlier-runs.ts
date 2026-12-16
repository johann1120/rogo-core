// A restart closes the runs before it (_plans/activity-data-model.md, Phase 6): everything an
// earlier run left is kept and what is still live is closed (`IRestartCloser` says what and how).
// In order: the earlier runs' conversations still open are closed (their sessions end and any slot
// they hold is let go), the rest closed in one transaction, then every earlier run conversation's
// workspace released. The documents the new tree carries are the files the restart carried onto
// the new base — the CR's folder as the worktree holds it now (written from the store, never
// committed); a restart that carried none (a stranded one, whose start writes them again) carries
// none, and every earlier path leaves the documents index.
//
// Safe to repeat: only what was made before `before` (the restart's own moment) is touched, so a
// retry after the new run began leaves the new run's facts alone.

import { getConversations } from '../../../../agent-execution/core/ports/Conversations.port.js';
import { findConversationWorkspaces } from '../../../../agent-execution/core/ports/ConversationWorkspaces.port.js';
import { getLogger } from '../../../../logger.js';
import type { ChangeRequest } from '../../../../shared/core/domain/types.js';
import { getGitService } from '../../../../shared/core/ports/GitService.port.js';
import { crDocsDirRel } from '../../deliverables/index.js';
import { getCrChangeNotifier } from '../../ports/CrChangeNotifier.port.js';
import { getRestartCloser } from '../../ports/RestartCloser.port.js';

export async function closeEarlierRuns(
  cr: Pick<ChangeRequest, 'id' | 'crNumber' | 'slug' | 'worktreePath'>,
  before: Date,
  options: { readonly keepIntakeDocuments: boolean },
): Promise<void> {
  const closer = getRestartCloser();
  for (const id of await closer.openRunConversations(cr.id, before)) {
    await getConversations().close(id, null);
  }
  const keepPaths =
    options.keepIntakeDocuments && cr.worktreePath !== null
      ? await getGitService().listWorktreeFiles(cr.worktreePath, crDocsDirRel(cr.crNumber, cr.slug))
      : [];
  const closed = await closer.closeEarlierRuns({ changeRequestId: cr.id, before, keepPaths });
  const workspaces = findConversationWorkspaces();
  for (const id of closed.conversationIds) await workspaces?.release(id);
  getLogger().info(
    {
      before,
      kept: keepPaths.length,
      closed: closed.closed,
      conversations: closed.conversationIds.length,
    },
    'cr.restart.closed',
  );
  await getCrChangeNotifier().bump(cr.id, 'restart.closed');
}
