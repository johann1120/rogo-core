// Why the delivered result was REFUSED, written back into the step folder
// (vscode-producer-steps Phase 3, gap #4).
//
// A rejected payload already records its reasons on the activity record, for
// the web UI. But a human producer step's person may work in their OWN editor:
// they never open that UI, so the reasons go where the brief went — a
// `rejected.md` in the step folder, in Rogo's store and written into the
// worktree. Never a commit (_plans/cr-lands-as-one-commit.md 1.1): the step
// folder is Rogo's bookkeeping. The step is still open for the fix.
//
// It is NOT a deliverable. `evaluateDeliverable` reads the spec's result file
// and the end markers and ignores everything else, so this file can never
// change what a step's outcome is.

import type { InteractiveTicketRow } from '../../../agent-execution/core/domain/interactive-ticket.js';
import { getLogger } from '../../../logger.js';
import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import { crDocsDirRel, REJECTION_MD, stepFileRel } from '../deliverables/index.js';
import { getCrDocumentRetention } from '../ports/CrDocumentRetention.port.js';
import { getWorkspace } from '../ports/Workspace.port.js';

// Best-effort, the same as every other projection the reconciler makes: a failure is a line.
export async function writeRejectionNotice(
  ticket: InteractiveTicketRow,
  reasons: string[],
): Promise<void> {
  if (ticket.stepKey === null) return;
  const relPath = stepFileRel(ticket.crNumber, ticket.crSlug, ticket.stepKey, REJECTION_MD);
  try {
    const content = renderRejection(ticket, reasons);
    await getCrDocumentRetention().write({
      changeRequestId: ticket.changeRequestId,
      activityRecordId: null,
      worktreePath: ticket.worktreePath,
      path: relPath,
      content,
    });
    // A person in their own editor reads it where they wrote the result: their dev worktree.
    if (ticket.kind === 'user_session') await intoDevWorktrees(ticket, relPath, content);
  } catch (error) {
    getLogger().warn(
      { ticketId: ticket.id, activityType: ticket.activityType, err: error },
      'reconcile.rejection_notice_failed',
    );
  }
}

async function intoDevWorktrees(
  ticket: InteractiveTicketRow,
  relPath: string,
  content: string,
): Promise<void> {
  const git = getGitService();
  const crDocsDir = crDocsDirRel(ticket.crNumber, ticket.crSlug);
  for (const devUser of await git.listDevWorktrees(ticket.repositoryId, ticket.changeRequestId)) {
    const worktreePath = await git.resolveDevWorktreePath(
      ticket.repositoryId,
      ticket.changeRequestId,
      devUser,
    );
    await getWorkspace()
      .open({ worktreePath, crDocsDir })
      .write(relPath.slice(crDocsDir.length + 1), content);
  }
}

// Addressed to the person who has to fix it, and what to do next.
function renderRejection(ticket: InteractiveTicketRow, reasons: string[]): string {
  const resultFile = ticket.stepKey === null ? 'the result file' : 'the result file for this step';
  return [
    `# Result refused — ${ticket.activityType}`,
    '',
    `Rogo read ${resultFile} and would not accept it. The step is still open: fix`,
    'the points below and deliver it again. Nothing else is needed.',
    '',
    '## Reasons',
    '',
    ...reasons.map((r) => `- ${r}`),
    '',
    '## Notes',
    '',
    '- Validation is not schema-only. Rogo re-runs the whole contract on your',
    '  result, so a rule can refuse a file that is perfectly well-formed JSON.',
    '- The brief in `instructions.md` is unchanged and still authoritative.',
    '',
  ].join('\n');
}
