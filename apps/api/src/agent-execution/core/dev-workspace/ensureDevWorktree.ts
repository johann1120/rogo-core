// The developer's own workspace for a change request — what "Open in VS Code"
// lands in. Creating it is three steps that must always happen together, so
// they live here rather than at the call site:
//
//   1. a worktree on the dev's own branch off the CR branch tip (Phase 2)
//   2. that worktree brought UP TO the CR branch tip if it already existed
//      (vscode-producer-steps Phase 3) — a dev worktree is created once and
//      reused for the whole CR, so on round 2 of a gate cycle this cycle's
//      `instructions.md` and the reviewer's findings are on the CR branch and
//      not in the tree the developer has open. Nothing said so, and they
//      designed against last cycle's brief.
//   2b. the CR folder written into it from Rogo's store — it is never in git
//      (_plans/cr-lands-as-one-commit.md D4), so a checkout of the CR branch
//      holds none of the brief, the documents or the step trail
//   3. the harness's delivery tooling rewritten for that branch — Claude Code's
//      `/rogo-verdict` skill (Phase 2, harness-session-modes Phase 4). The
//      stock body says `git push origin HEAD`, which from a dev branch pushes
//      the WRONG ref and leaves Rogo waiting on a commit that never arrives
//
// _plans/vscode-remote-sessions.md Phase 2, _plans/vscode-producer-steps.md
// Phase 3.

import { crDocsDirRel } from '../../../change-requests/core/deliverables/layout.js';
import { getChangeRequestService } from '../../../change-requests/core/ports/ChangeRequestService.port.js';
import { getCrFolderExport } from '../../../change-requests/core/ports/CrFolderExport.port.js';
import { getRequestFiles } from '../../../change-requests/core/ports/RequestFiles.port.js';
import { env } from '../../../env.js';
import { getLogger } from '../../../logger.js';
import type { DevWorktreeRefresh, WorktreeInfo } from '../../../shared/core/domain/types.js';
import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import type { StepBriefFacts } from '../domain/slash-commands.js';
import type { IUserSessionLauncher } from '../ports/UserSessionLauncher.port.js';

// `WorktreeInfo` plus what the refresh did, because a refresh that could NOT
// happen is the one thing the developer has to be told: their tree is behind
// and nothing else will say so.
export interface DevWorkspace extends WorktreeInfo {
  refresh: DevWorktreeRefresh;
}

// `crBranch` is the CR's recorded branch — the ticket carries it, so the
// route hands it over rather than re-reading the CR row. `launcher` is the
// harness the activity resolved to, or null when none is registered for it:
// the tooling written into the worktree is the HARNESS's, not Rogo's guess.
export async function ensureDevWorktree(
  repoId: string,
  crId: string,
  crBranch: string,
  devUser: string,
  launcher: IUserSessionLauncher | null,
  step: StepBriefFacts | null = null,
  // True when the step under review is the phase's UNCOMMITTED working tree —
  // a code review. Passed in, never derived here: the caller holds the ticket
  // and `reviewsWorkingTree` is the one place that answer is declared.
  workingTreeReview = false,
): Promise<DevWorkspace> {
  const git = getGitService();
  // A code review opens Rogo's OWN worktree for the CR.
  //
  // Everywhere else a private worktree is right: Rogo moves its worktree's
  // HEAD (`syncFromOrigin`) and deletes it on completion, either of which
  // would yank the floor from under an open editor. But those reviews read a
  // COMMITTED `_rogo/` document, and any checkout of the CR branch tip has it.
  //
  // A code review's subject is the developer's source edits, which are not a
  // commit yet — `phase_committer` is what commits them and it runs AFTER the
  // gate this review sits in (`step-tables.ts`: developer 1, gate 2, remote_ci
  // 3, phase_committer 4). So a private checkout contains, by design, none of
  // the code under review. CR-8: the L3 reviewer reported "no changes" while
  // 441 lines sat uncommitted in the CR worktree.
  //
  // The tooling written below is safe here: `<bare>/info/exclude` lists every
  // provisioned path and is shared by all worktrees of the bare, so
  // `phase_committer`'s whole-tree commit cannot sweep it onto the CR branch.
  if (workingTreeReview) {
    const path = await git.resolveWorktreePath(repoId, crId);
    const info: WorktreeInfo = { path, branch: crBranch, baseBranch: crBranch };
    await writeTooling(info, launcher, crId, step);
    return { ...info, refresh: { state: 'cr-worktree' } };
  }
  const info = await git.createDevWorktree(repoId, crId, crBranch, devUser);
  // Before the command file is written, so Rogo's own tooling can never be
  // what makes the tree look dirty.
  const refresh = await git.refreshDevWorktree(repoId, crId, crBranch, devUser);
  if (refresh.state === 'dirty' || refresh.state === 'diverged') {
    getLogger().warn(
      { repoId, changeRequestId: crId, devUser, refresh: refresh.state },
      'dev_worktree.stale_not_refreshed',
    );
  }
  await writeCrFolder(info, crId);
  await writeTooling(info, launcher, crId, step);
  return { ...info, refresh };
}

// The CR folder as the store holds it now, written into the person's worktree on every open: the
// brief and the findings of this round are there, never last round's. Written over, never cleared:
// a result the person wrote and Rogo has not read yet stays.
async function writeCrFolder(info: WorktreeInfo, crId: string): Promise<void> {
  const cr = await getChangeRequestService().findById(crId);
  if (cr === null) return;
  await getRequestFiles().place({ ...cr, worktreePath: info.path });
  const written = await getCrFolderExport().materialize({
    changeRequestId: crId,
    worktreePath: info.path,
    crDocsDir: crDocsDirRel(cr.crNumber, cr.slug),
    clear: false,
  });
  getLogger().info(
    { changeRequestId: crId, files: written.length },
    'dev_worktree.cr_folder_written',
  );
}

async function writeTooling(
  info: WorktreeInfo,
  launcher: IUserSessionLauncher | null,
  crId: string,
  step: StepBriefFacts | null,
): Promise<void> {
  const git = getGitService();
  // A push from the box does not reach a webhook the way a GitHub push does, so
  // without a nudge the step sits until the reconcile timer comes round —
  // 5 minutes by default, which reads as "nothing happened". The endpoint runs
  // the same sweep the timer runs; the push is still the delivery.
  const reconcileUrl =
    env.ROGO_API_URL === undefined
      ? undefined
      : `${env.ROGO_API_URL}/api/change-requests/${crId}/reconcile`;
  // Rewritten every time, not just on create: the tooling is generated, never
  // hand-edited, and a worktree carried over from an older Rogo would
  // otherwise keep a stale push line forever.
  // The step written into the worktree is a SNAPSHOT of what was live at this
  // open and is never rewritten afterwards, so the moment the developer
  // delivers it names finished work. `/rogo-start` checks it against this list
  // instead of trusting it — without it the skill reads a resolved ticket and
  // says "already delivered", which is true of the step it read and useless
  // about the one actually owed.
  const openTicketsUrl =
    env.ROGO_API_URL === undefined
      ? undefined
      : `${env.ROGO_API_URL}/api/change-requests/${crId}/tickets/open`;
  const tooling =
    launcher?.toolingFiles({ crBranch: info.baseBranch, reconcileUrl, step, openTicketsUrl }) ?? [];
  for (const f of tooling) {
    await git.writeFile(info.path, f.relPath, f.content);
  }
}
