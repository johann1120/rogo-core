// Builds the claude.ai/code deep link for an interactive ticket, derived at read
// time (nothing stored). claude.ai/code has no branch param, so the PROMPT drives
// the checkout: the session opens the default branch, then this prompt has Claude
// fetch + checkout the CR branch and follow the instructions file Rogo pushed there
// (the activity prompt + context + how to submit the verdict). The branch must be
// on GitHub — runHumanLoop pushes it when the interactive ticket is created.

import { resolveAssignmentForChangeRequest } from '../../../agent-execution/core/assignments/resolve-for-change-request.js';
import type { ExecutionProfile } from '../../../agent-execution/core/domain/execution-profile.js';
import {
  type InteractiveTicketRow,
  isSessionKind,
} from '../../../agent-execution/core/domain/interactive-ticket.js';
import {
  agentConfigForAssignment,
  agentConfigToExecutionProfile,
} from '../../../agent-execution/core/domain/mapAgentToConfig.js';
import { getAgentService } from '../../../agent-execution/core/ports/AgentService.port.js';
import { getDevUnixAccountService } from '../../../agent-execution/core/ports/DevUnixAccountService.port.js';
import {
  getUserSessionLauncher,
  hasUserSessionLauncher,
  type IUserSessionLauncher,
} from '../../../agent-execution/core/ports/UserSessionLauncher.port.js';
import { env } from '../../../env.js';
import { getLogger } from '../../../logger.js';
import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { withRunContext } from '../../../run-context.js';
import type { LinkViewer } from '../../../shared/core/domain/link-viewer.js';
import { reviewsWorkingTree } from '../activities/activity-types.js';
import { INSTRUCTIONS_MD, stepFileRel } from '../deliverables/index.js';
import { crKey } from '../deliverables/layout.js';
import { parseGitHubSlug } from '../domain/github-slug.js';
import { devWorktreePath, worktreePath } from '../domain/worktree-layout.js';

export function claudeWebDeepLink(repoUrl: string, ticket: InteractiveTicketRow): string | null {
  let slug: { owner: string; repo: string };
  try {
    slug = parseGitHubSlug(repoUrl);
  } catch {
    // silent-catch-ok: probe — not a GitHub repo, so no web session is possible
    return null;
  }
  // A ticket without a step folder predates git-derived done-ness — no
  // instructions file was ever pushed for it, so there is nothing to open.
  if (ticket.stepKey === null) return null;
  const branch = ticket.branch;
  // Per-step instructions file, in the step folder the session delivers into.
  const instructionsPath = stepFileRel(
    ticket.crNumber,
    ticket.crSlug,
    ticket.stepKey,
    INSTRUCTIONS_MD,
  );
  // A clickable GitHub link to that file on the CR branch — the operator can open
  // it to read the brief without leaving the session.
  const instructionsUrl = `https://github.com/${slug.owner}/${slug.repo}/blob/${branch}/${instructionsPath}`;
  const prompt = [
    `Rogo activity "${ticket.activityType}" for change request ${ticket.changeRequestId}.`,
    `Instructions (open to read): ${instructionsUrl}`,
    `In this session: git fetch origin && git checkout ${branch}, then follow ${instructionsPath} — do the activity with the operator, and submit the verdict only at the end.`,
  ].join('\n');
  const params = new URLSearchParams({
    repositories: `${slug.owner}/${slug.repo}`,
    prompt,
  });
  return `https://claude.ai/code?${params.toString()}`;
}

// Opens a folder on a remote host in the developer's OWN desktop VS Code:
//
//   vscode://vscode-remote/ssh-remote+<ssh host>/<absolute-path>
//
// Both halves were read out of the shipped builds, not documentation
// (_plans/vscode-remote-sessions.md, "Phase 0 findings"):
//
//   - VS Code's `getWindowOpenableFromProtocolUrl` splits everything after
//     `vscode://vscode-remote/` at the FIRST `/`: segment one is the remote
//     authority, the rest is the path, and it opens as a folder.
//   - Remote-SSH's `HostInfo.parse` tries hex-encoded JSON first and falls
//     back to `fromString`, which accepts a bare host or `user@host`. The hex
//     form is what VS Code emits; the readable form is what it accepts. We
//     write the readable one.
//
// The authority is `ROGO_SSH_HOST` VERBATIM, so it is whatever the developer's
// own `~/.ssh/config` calls the box — `ssh-remote+mac01`, the same string their
// working `code --remote ssh-remote+mac01` uses. Their config then supplies
// HostName, User, Port and IdentityFile.
//
// It deliberately does NOT prepend the unix account. `user@alias` overrides
// the config's own `User`, so a box where the Rogo account and the login name
// differ would authenticate as the wrong one — and the point of naming their
// host is that their settings win. The account is still what builds the PATH.
//
// Returns null rather than a broken link on anything it cannot compose — a
// dead deep link is worse than no link.
export function vscodeRemoteDeepLink(sshHost: string, absoluteWorktreePath: string): string | null {
  // A `/` would be eaten as the authority/path split point and silently open
  // the wrong folder on a truncated host.
  if (sshHost === '' || sshHost.includes('/')) return null;
  if (!absoluteWorktreePath.startsWith('/')) return null;
  // VS Code routes a path ending in `:<digits>` to "open a FILE at that line"
  // instead of "open a folder". Rogo's worktree names never end that way, but
  // the failure is silent, so refuse rather than emit one.
  if (/:\d+$/.test(absoluteWorktreePath)) return null;
  return `vscode://vscode-remote/ssh-remote+${sshHost}${absoluteWorktreePath}`;
}

export interface TicketDeepLinks {
  // claude.ai/code — GitHub repos only.
  web: string | null;
  // The viewer's own VS Code, over Remote-SSH. Non-null only when the viewer
  // has a unix account on the box AND the box has a hostname configured.
  vscodeRemote: string | null;
}

// Session tickets get links; `human` kind tickets (plain UI approve) get none.
// The claude.ai/code link is for a `user_session` only — an `auto_session` is
// already hosted by Rogo, and a second way to run the same step is a way to
// run it twice (harness-session-modes review, Critical 3). Non-GitHub repos
// get no web link either.
//
// The VS Code link's null rules are its OWN, not a copy of the web one's. The
// difference that matters is the GitHub rule: claude.ai/code needs the repo to
// be on GitHub, Remote-SSH does not — a path is a path. Copying that rule would
// null the link for the `file://` sample-repo fixture, which is exactly the
// environment the e2e runs in; the test would then assert null forever and pass
// for the wrong reason.
export async function deepLinksForTicket(
  ticket: InteractiveTicketRow,
  viewer: LinkViewer,
): Promise<TicketDeepLinks> {
  const none: TicketDeepLinks = { web: null, vscodeRemote: null };
  if (!isSessionKind(ticket.kind)) return none;
  const repo = await getRepositoryService().findById(ticket.repositoryId);
  if (!repo) return none;
  // A ticket with no step folder has nothing to open, in either editor.
  if (ticket.stepKey === null) return none;

  // execution-profiles Phase 8 — the web link is HARNESS-specific and was
  // emitted unconditionally for every interactive ticket, because the agent
  // type could not say which harness would run it. claude.ai/code only drives
  // Claude Code; handing it to a developer whose activity resolved to another
  // harness is a link that opens the wrong agent.
  //
  // The VS Code link is NOT gated: it opens a folder, and a folder is a folder
  // whatever the developer starts in it (D3). Which harness to start reaches
  // them through `instructions.md`, which is the only channel that can carry a
  // command.
  const web =
    ticket.kind === 'user_session' && (await hostedWebSessionAllowed(ticket))
      ? claudeWebDeepLink(repo.repoUrl, ticket)
      : null;

  const sshHost = env.ROGO_SSH_HOST;
  if (sshHost === undefined) return { web, vscodeRemote: null };
  const unixAccount = await resolveUnixAccount(viewer);
  if (unixAccount === null) return { web, vscodeRemote: null };
  // A repo with no clone root has no worktrees on disk yet — nothing to open.
  if (repo.clonePath === null) return { web, vscodeRemote: null };

  return {
    web,
    vscodeRemote: vscodeRemoteDeepLink(
      sshHost,
      worktreeForTicket(ticket, repo.clonePath, unixAccount),
    ),
  };
}

// The viewer's VS Code link on each of these tickets, batched for a list (the
// Dashboard's Your turn, through `PipelineView.editorLinks`): one repository
// read per repository and one account lookup for the viewer, not one of each
// per ticket. The same rules as `deepLinksForTicket`'s VS Code half; null
// where it would be null there.
export async function vscodeDeepLinksForTickets(
  tickets: readonly InteractiveTicketRow[],
  viewer: LinkViewer,
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>(tickets.map((t) => [t.id, null]));
  const sshHost = env.ROGO_SSH_HOST;
  const linkable = tickets.filter((t) => isSessionKind(t.kind) && t.stepKey !== null);
  if (sshHost === undefined || linkable.length === 0) return out;
  const unixAccount = await resolveUnixAccount(viewer);
  if (unixAccount === null) return out;
  const repositoryIds = [...new Set(linkable.map((t) => t.repositoryId))];
  const clonePaths = new Map(
    await Promise.all(
      repositoryIds.map(async (id) => {
        const repo = await getRepositoryService().findById(id);
        return [id, repo?.clonePath ?? null] as const;
      }),
    ),
  );
  for (const t of linkable) {
    const clonePath = clonePaths.get(t.repositoryId) ?? null;
    if (clonePath === null) continue;
    out.set(t.id, vscodeRemoteDeepLink(sshHost, worktreeForTicket(t, clonePath, unixAccount)));
  }
  return out;
}

/**
 * WHICH folder this ticket's VS Code window opens.
 *
 * Normally the reviewer's own worktree — a clean checkout of the CR branch
 * tip, isolated from Rogo moving HEAD underneath an open editor.
 *
 * A code review is the exception. Its subject is the developer's source
 * edits, and those are not a commit yet: `phase_committer` is what commits
 * them and it runs AFTER the gate this review sits in. A private worktree
 * therefore opens a checkout that, by design, contains none of the code under
 * review — which is exactly what happened on CR-8, where the L3 reviewer
 * reported "no changes" while 441 lines sat uncommitted in the CR worktree.
 * For those, the folder to open is the CR worktree itself.
 */
export function worktreeForTicket(
  ticket: Pick<InteractiveTicketRow, 'activityType' | 'crNumber' | 'crSlug'>,
  repoClonePath: string,
  unixAccount: string,
): string {
  // The ticket row carries the CR's number and slug, so the directory name is
  // composed here from the same fields the service composes it from — not
  // recovered from the id, and never parsed back out of a path.
  const key = crKey(ticket.crNumber, ticket.crSlug);
  return reviewsWorkingTree(ticket.activityType)
    ? worktreePath(env.SOURCE_ROOT, repoClonePath, key)
    : devWorktreePath(env.SOURCE_ROOT, repoClonePath, key, unixAccount);
}

// The execution profile the ticket's activity resolves to right now — the
// assignment's override or the agent's own.
//
// Fails CLOSED on anything it cannot answer — no assignment, a missing agent, a
// configuration that will not parse: `null`, never a guess. Shared by the link
// builder and the VS Code provisioning route, so the harness a developer is
// told to start and the tooling written into their worktree come from one
// resolution.
export async function resolveTicketProfile(
  ticket: Pick<InteractiveTicketRow, 'activityType' | 'repositoryId' | 'changeRequestId'>,
): Promise<ExecutionProfile | null> {
  try {
    const resolved = await resolveAssignmentForChangeRequest({
      activityType: ticket.activityType,
      repositoryId: ticket.repositoryId,
      changeRequestId: ticket.changeRequestId,
    });
    const agentId = resolved?.assignment.agentId ?? null;
    if (agentId === null) return null;
    const agent = await getAgentService().findById(agentId);
    if (!agent) return null;
    const config = agentConfigForAssignment(agent);
    return agentConfigToExecutionProfile(config, {
      id: agent.id,
      description: agent.description ?? '',
    });
  } catch (error) {
    // Still closed (no link), but why is on the log (run-logging 9.2).
    withRunContext({ changeRequestId: ticket.changeRequestId }, () => {
      getLogger().warn(
        { activityType: ticket.activityType, err: error },
        'ticket_deep_link.profile_unresolved',
      );
    });
    return null;
  }
}

// The user-session launcher for the harness this ticket resolves to, or null
// when the profile cannot be resolved or no launcher is registered for it.
export async function launcherForTicket(
  ticket: Pick<InteractiveTicketRow, 'activityType' | 'repositoryId' | 'changeRequestId'>,
): Promise<{ profile: ExecutionProfile; launcher: IUserSessionLauncher } | null> {
  const profile = await resolveTicketProfile(ticket);
  if (profile === null || !hasUserSessionLauncher(profile.harness)) return null;
  return { profile, launcher: getUserSessionLauncher(profile.harness) };
}

// Whether the harness this ticket's activity resolves to has a hosted web
// surface at all. Fails closed — a dead link is worse than no link, and "we
// could not tell" must not read as "yes".
async function hostedWebSessionAllowed(ticket: InteractiveTicketRow): Promise<boolean> {
  const found = await launcherForTicket(ticket);
  if (found === null) return false;
  try {
    return found.launcher.launch(found.profile).hostedWebSession;
  } catch (error) {
    const ids = {
      changeRequestId: ticket.changeRequestId,
      ticketId: ticket.id,
      harness: found.profile.harness,
    };
    withRunContext(ids, () => {
      getLogger().warn({ err: error }, 'ticket_deep_link.launcher_failed');
    });
    return false;
  }
}

// Which unix account this viewer's link SSHes as. Two modes, in priority order:
//
//   1. ROGO_SSH_USER set — a SINGLE-USER box. Everyone gets that account,
//      because everyone IS that account. No viewer needed, no table read.
//   2. otherwise — the per-viewer DevUnixAccount mapping. No row means no link:
//      never a guessed account, which would point the developer at somebody
//      else's home directory.
//
// Exported so the provisioning route resolves it exactly the same way; two
// copies of this precedence would drift and hand out a link that provisions a
// different worktree than it opens.
export async function resolveUnixAccount(viewer: LinkViewer): Promise<string | null> {
  if (env.ROGO_SSH_USER !== undefined) return env.ROGO_SSH_USER;
  if (viewer === null) return null;
  const account = await getDevUnixAccountService().findByUserId(viewer.userId);
  return account?.unixAccount ?? null;
}

// Back-compat shim for callers that only want the web link.
export async function deepLinkForTicket(ticket: InteractiveTicketRow): Promise<string | null> {
  const links = await deepLinksForTicket(ticket, null);
  return links.web;
}

export type { LinkViewer } from '../../../shared/core/domain/link-viewer.js';
