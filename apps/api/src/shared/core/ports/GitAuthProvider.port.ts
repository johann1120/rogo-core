// Authentication for git hosting platforms. GitHub-only today; the port
// keeps `IGitService` and the change-request flow ignorant of the provider.
// `getClient()` ships now so Phase 8 (commit / push / merge / PR) does not
// have to widen the port.

export interface AuthenticatedGitClient {
  createPullRequest(params: {
    owner: string;
    repo: string;
    title: string;
    body: string;
    head: string;
    base: string;
  }): Promise<{ number: number; url: string; id: number }>;

  mergePullRequest(params: {
    owner: string;
    repo: string;
    pullNumber: number;
    mergeMethod?: 'merge' | 'squash' | 'rebase';
    // The merge or squash commit's subject and body (the host's default when omitted).
    commitTitle?: string;
    commitMessage?: string;
  }): Promise<{ sha: string }>;

  // Close a PR without merging. A test harness (cr:test) uses it to tidy the
  // PR its run opened once the asserts have read it; the branch stays.
  closePullRequest(params: { owner: string; repo: string; pullNumber: number }): Promise<void>;

  // A branch's newest pull request, open or not (`head` is the branch on the same repository), with
  // whether it can merge, its review decision and its head; null when it has none
  // (_plans/cr-assist-tool-limits.md, 5.3).
  findPullRequest(params: { owner: string; repo: string; branch: string }): Promise<{
    number: number;
    url: string;
    state: 'open' | 'closed';
    merged: boolean;
    mergeable: boolean | null;
    draft: boolean;
    reviewDecision: 'approved' | 'changes_requested' | null;
    headSha: string;
  } | null>;

  // The check runs on a ref (a sha, or `heads/<branch>`), as the host lists them (5.3).
  listCheckRuns(params: {
    owner: string;
    repo: string;
    ref: string;
  }): Promise<{ name: string; status: string; conclusion: string | null; url: string | null }[]>;

  // Read a file's UTF-8 content at a ref. Returns null when the file does not
  // exist (404) — used by the webhook ingress to read a pushed verdict file.
  getFileContent(params: {
    owner: string;
    repo: string;
    path: string;
    ref: string;
  }): Promise<string | null>;
}

export interface IGitAuthProvider {
  // Short-lived token suitable for `git` CLI / fetch / clone via HTTPS basic auth.
  getToken(): Promise<string>;
  // Returns the repoUrl with `x-access-token:<token>@` injected.
  getAuthenticatedUrl(repoUrl: string): Promise<string>;
  // Octokit-shaped wrapper for REST calls (Phase 8 consumer).
  getClient(): Promise<AuthenticatedGitClient>;
}

let _impl: IGitAuthProvider | undefined;

export function registerGitAuthProvider(impl: IGitAuthProvider): void {
  _impl = impl;
}

export function getGitAuthProvider(): IGitAuthProvider {
  if (!_impl) {
    throw new Error('IGitAuthProvider not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetGitAuthProvider(): void {
  _impl = undefined;
}
