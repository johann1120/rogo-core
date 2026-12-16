/* eslint-disable security/detect-non-literal-fs-filename -- Hotfix directories are derived only from validated server UUIDs beneath a resolved repository root. */
import { randomUUID } from 'node:crypto';
import { lstat, mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { IGitAuthProvider } from '../../../shared/core/ports/GitAuthProvider.port.js';
import type { IGitService } from '../../../shared/core/ports/GitService.port.js';
import {
  type GitExecutionClient,
  processGitExecution,
} from '../../../shared/infrastructure/git/GitExecution.js';
import { SAFE_BARE } from '../../../shared/infrastructure/git/safe-bare.js';
import { parseGitHubSlug } from '../../core/domain/github-slug.js';
import { barePath, worktreesRoot } from '../../core/domain/worktree-layout.js';
import type {
  AskHotfixRequest,
  AskHotfixResult,
  AskHotfixState,
  AskSandboxLease,
  IAskFormatter,
  IAskHotfix,
} from '../../core/ports/AskWorkspace.port.js';
import { contentsOfEdits } from '../../core/scope/exact-edits.js';
import { formatHotfixFiles } from '../../core/scope/hotfix-format.js';
import {
  ensureAskWorkspaceDirectory,
  readAskWorkspaceFile,
  writeAskWorkspaceFile,
} from './ask-workspace-files.js';

export interface GitAskHotfixDeps {
  readonly git: Pick<
    IGitService,
    | 'snapshotWorkingTree'
    | 'worktreeLockOwner'
    | 'ensureBareClone'
    | 'commitAll'
    | 'pushBranch'
    | 'remoteHead'
  >;
  readonly auth: IGitAuthProvider;
  readonly execution?: GitExecutionClient;
  readonly sourceRoot: string;
  readonly stack: string;
  readonly repositoryRoot: (repositoryId: string) => Promise<string>;
  readonly lease: (key: string) => Promise<AskSandboxLease>;
  // The repository's fix commands and Ask's sandbox that runs them (7.2): every edit is formatted.
  readonly fixCommands: (repositoryId: string) => Promise<readonly string[]>;
  readonly formatter: IAskFormatter;
}

interface HotfixLocation {
  branch: string;
  directory: string;
  bare: string;
  owner: string;
}

// How long the fix commands may run on one edit's files (Ask's sandbox ceiling).
const HOTFIX_FORMAT_TIMEOUT_MS = 120_000;

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export class GitAskHotfix implements IAskHotfix {
  constructor(private readonly deps: GitAskHotfixDeps) {}

  private get execution(): GitExecutionClient {
    return this.deps.execution ?? processGitExecution;
  }

  private async location(request: AskHotfixRequest): Promise<HotfixLocation> {
    if (!UUID.test(request.conversationId) || !UUID.test(request.changeRequestId))
      throw new Error('A hotfix needs a server-issued conversation and CR id.');
    const root = await this.deps.repositoryRoot(request.repositoryId);
    return {
      branch: `hotfix/ask-${request.conversationId}-${request.changeRequestId}`,
      directory: path.join(
        worktreesRoot(this.deps.sourceRoot, root),
        '.ask-hotfix',
        request.conversationId,
        request.changeRequestId,
      ),
      bare: barePath(this.deps.sourceRoot, root),
      owner: `rogo:${this.deps.stack}:ask-hotfix:${request.conversationId}:${request.changeRequestId}`,
    };
  }

  async inspect(request: AskHotfixRequest): Promise<AskHotfixState> {
    const location = await this.location(request);
    try {
      const entry = await lstat(location.directory);
      if (!entry.isDirectory() || entry.isSymbolicLink())
        throw new Error('A hotfix directory is not an owned worktree.');
    } catch (error) {
      // silent-catch-ok: an edit has not yet created this hotfix; no path is inferred from an error message
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return { branch: location.branch, head: null, tree: null };
      throw error;
    }
    if ((await this.deps.git.worktreeLockOwner(location.directory)) !== location.owner)
      throw new Error('The hotfix worktree has another owner.');
    const git = this.execution.client(location.directory, SAFE_BARE);
    const branchRef = await git.raw(['symbolic-ref', '--short', 'HEAD']);
    const actual = branchRef.trim();
    if (actual !== location.branch) throw new Error('The hotfix worktree moved to another branch.');
    const headRef = await git.raw(['rev-parse', 'HEAD']);
    return {
      branch: location.branch,
      head: headRef.trim(),
      tree: await this.deps.git.snapshotWorkingTree(location.directory),
    };
  }

  private async ensureWorktree(
    request: AskHotfixRequest,
    location: HotfixLocation,
    before: AskHotfixState,
  ): Promise<void> {
    if (before.head !== null) return;
    if (request.operation !== 'edit')
      throw new Error('Edit the hotfix before committing, pushing or opening a PR.');
    await this.deps.git.ensureBareClone(request.repositoryId, request.repositoryUrl);
    const worktrees = worktreesRoot(
      this.deps.sourceRoot,
      await this.deps.repositoryRoot(request.repositoryId),
    );
    await mkdir(worktrees, { recursive: true });
    await ensureAskWorkspaceDirectory(worktrees, `.ask-hotfix/${request.conversationId}`);
    await this.execution
      .client(location.bare, SAFE_BARE)
      .raw([
        'worktree',
        'add',
        '--lock',
        '--reason',
        location.owner,
        '-b',
        location.branch,
        location.directory,
        `refs/remotes/origin/${request.targetBranch}`,
      ]);
  }

  private async assertCommitted(
    request: AskHotfixRequest,
    location: HotfixLocation,
  ): Promise<void> {
    if (request.operation !== 'push' && request.operation !== 'open_pr') return;
    const current = await this.inspect(request);
    const committedRef = await this.execution
      .client(location.directory, SAFE_BARE)
      .raw(['rev-parse', 'HEAD^{tree}']);
    if (current.tree !== committedRef.trim())
      throw new Error('Commit the hotfix edits before pushing or opening its pull request.');
  }

  private async openPullRequest(
    request: AskHotfixRequest,
    location: HotfixLocation,
  ): Promise<string> {
    const { owner, repo } = parseGitHubSlug(request.repositoryUrl);
    const client = await this.deps.auth.getClient();
    const existing = await client.findPullRequest({ owner, repo, branch: location.branch });
    if (existing?.state === 'open') return existing.url;
    const remote = await this.deps.git.remoteHead(
      request.repositoryId,
      request.repositoryUrl,
      location.branch,
    );
    const current = await this.inspect(request);
    if (remote === null || remote !== current.head)
      throw new Error('Push this hotfix commit before opening its pull request.');
    const pr = await client.createPullRequest({
      owner,
      repo,
      title: request.title ?? '',
      body: request.body ?? request.reason,
      head: location.branch,
      base: request.targetBranch,
    });
    return pr.url;
  }

  private async perform(
    request: AskHotfixRequest,
    location: HotfixLocation,
  ): Promise<{ says: string; prUrl?: string }> {
    switch (request.operation) {
      case 'edit': {
        const contents = await contentsOfEdits(request.edits, (rel) =>
          readAskWorkspaceFile(location.directory, rel),
        );
        const formatted = await formatHotfixFiles(
          contents,
          await this.deps.fixCommands(request.repositoryId),
          (files, commands) =>
            this.deps.formatter.format({
              repositoryId: request.repositoryId,
              changeRequestId: request.changeRequestId,
              conversationId: request.conversationId,
              jobId: randomUUID(),
              commands,
              files,
              timeoutMs: HOTFIX_FORMAT_TIMEOUT_MS,
            }),
        );
        for (const edit of formatted.files)
          await writeAskWorkspaceFile(location.directory, edit.path, edit.content);
        return {
          says: `Edited ${String(formatted.files.length)} files in ${location.branch}. ${formatted.says}`,
        };
      }
      case 'commit': {
        const committed = await this.deps.git.commitAll(location.directory, request.message ?? '', {
          expectedBranch: location.branch,
          repoId: request.repositoryId,
        });
        return {
          says: committed.committed
            ? `Committed ${committed.sha ?? ''} on ${location.branch}.`
            : 'The hotfix has no uncommitted changes.',
        };
      }
      case 'push': {
        await this.deps.git.pushBranch(
          request.repositoryId,
          request.repositoryUrl,
          location.branch,
        );
        return { says: `Pushed ${location.branch}.` };
      }
      case 'open_pr': {
        const prUrl = await this.openPullRequest(request, location);
        return { says: `The hotfix pull request is open: ${prUrl}.`, prUrl };
      }
    }
  }

  async run(request: AskHotfixRequest, expected?: AskHotfixState): Promise<AskHotfixResult> {
    const location = await this.location(request);
    const lease = await this.deps.lease(
      `ask-hotfix:${request.repositoryId}:${request.conversationId}:${request.changeRequestId}`,
    );
    try {
      await lease.assertHeld();
      const before = await this.inspect(request);
      if (
        expected !== undefined &&
        (expected.head !== before.head || expected.tree !== before.tree)
      )
        throw new Error('The hotfix changed after approval; request the action again.');
      await this.ensureWorktree(request, location, before);
      await lease.assertHeld();
      await this.assertCommitted(request, location);
      const { says, prUrl } = await this.perform(request, location);
      return { ...(await this.inspect(request)), says, ...(prUrl !== undefined && { prUrl }) };
    } finally {
      await lease.release();
    }
  }
}
