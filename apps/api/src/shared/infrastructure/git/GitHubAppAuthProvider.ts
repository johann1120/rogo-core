import { createAppAuth } from '@octokit/auth-app';
import { Octokit } from '@octokit/rest';
import { getLogger } from '../../../logger.js';
import { withClientSpan } from '../../../platform/infrastructure/otel/tracer.js';
import { failureEvidence } from '../../core/domain/failure-evidence.js';
import type {
  AuthenticatedGitClient,
  IGitAuthProvider,
} from '../../core/ports/GitAuthProvider.port.js';
import { errorWithout } from './git-failure.js';

// 5 min before expiry — matches the design doc's refresh window so long-
// running operations don't race against token rotation.
const REFRESH_WINDOW_MS = 5 * 60 * 1000;

interface CachedToken {
  token: string;
  expiresAt: Date;
}

// `@octokit/rest` Octokit type widens response shapes, so the wrapper isolates
// the bits we care about (number, url, sha). Keeps callers off Octokit types.
export class OctokitGitClient implements AuthenticatedGitClient {
  constructor(private readonly octokit: Octokit) {}

  async createPullRequest(params: {
    owner: string;
    repo: string;
    title: string;
    body: string;
    head: string;
    base: string;
  }): Promise<{ number: number; url: string; id: number }> {
    const res = await withClientSpan(
      'github pulls.create',
      { 'peer.service': 'github', 'github.owner': params.owner, 'github.repo': params.repo },
      () => this.octokit.pulls.create(params),
    );
    return { number: res.data.number, url: res.data.html_url, id: res.data.id };
  }

  async mergePullRequest(params: {
    owner: string;
    repo: string;
    pullNumber: number;
    mergeMethod?: 'merge' | 'squash' | 'rebase';
    commitTitle?: string;
    commitMessage?: string;
  }): Promise<{ sha: string }> {
    const res = await withClientSpan(
      'github pulls.merge',
      { 'peer.service': 'github', 'github.owner': params.owner, 'github.repo': params.repo },
      () =>
        this.octokit.pulls.merge({
          owner: params.owner,
          repo: params.repo,
          pull_number: params.pullNumber,
          ...(params.mergeMethod !== undefined && { merge_method: params.mergeMethod }),
          ...(params.commitTitle !== undefined && { commit_title: params.commitTitle }),
          ...(params.commitMessage !== undefined && { commit_message: params.commitMessage }),
        }),
    );
    return { sha: res.data.sha };
  }

  async closePullRequest(params: {
    owner: string;
    repo: string;
    pullNumber: number;
  }): Promise<void> {
    await withClientSpan(
      'github pulls.update',
      { 'peer.service': 'github', 'github.owner': params.owner, 'github.repo': params.repo },
      () =>
        this.octokit.pulls.update({
          owner: params.owner,
          repo: params.repo,
          pull_number: params.pullNumber,
          state: 'closed',
        }),
    );
  }

  // The newest pull request whose head is the branch (on this repository), with `pulls.get` for
  // what the list leaves out (mergeable) and its reviews for the decision (5.3).
  async findPullRequest(params: { owner: string; repo: string; branch: string }): Promise<{
    number: number;
    url: string;
    state: 'open' | 'closed';
    merged: boolean;
    mergeable: boolean | null;
    draft: boolean;
    reviewDecision: 'approved' | 'changes_requested' | null;
    headSha: string;
  } | null> {
    const span = {
      'peer.service': 'github',
      'github.owner': params.owner,
      'github.repo': params.repo,
    };
    const listed = await withClientSpan('github pulls.list', span, () =>
      this.octokit.pulls.list({
        owner: params.owner,
        repo: params.repo,
        head: `${params.owner}:${params.branch}`,
        state: 'all',
        sort: 'created',
        direction: 'desc',
        per_page: 1,
      }),
    );
    const newest = listed.data[0];
    if (newest === undefined) return null;
    const [full, reviews] = await Promise.all([
      withClientSpan('github pulls.get', span, () =>
        this.octokit.pulls.get({
          owner: params.owner,
          repo: params.repo,
          pull_number: newest.number,
        }),
      ),
      withClientSpan('github pulls.listReviews', span, () =>
        this.octokit.pulls.listReviews({
          owner: params.owner,
          repo: params.repo,
          pull_number: newest.number,
          per_page: 100,
        }),
      ),
    ]);
    // Each reviewer's latest deciding review; any asking for changes decides, else any approval.
    const latest = new Map<string, string>();
    for (const review of reviews.data) {
      if (review.state !== 'APPROVED' && review.state !== 'CHANGES_REQUESTED') continue;
      latest.set(review.user?.login ?? String(review.id), review.state);
    }
    const states = new Set(latest.values());
    let reviewDecision: 'approved' | 'changes_requested' | null = null;
    if (states.has('CHANGES_REQUESTED')) reviewDecision = 'changes_requested';
    else if (states.has('APPROVED')) reviewDecision = 'approved';
    return {
      number: full.data.number,
      url: full.data.html_url,
      state: full.data.state === 'open' ? 'open' : 'closed',
      merged: full.data.merged_at !== null,
      mergeable: full.data.mergeable,
      draft: full.data.draft === true,
      reviewDecision,
      headSha: full.data.head.sha,
    };
  }

  async listCheckRuns(params: {
    owner: string;
    repo: string;
    ref: string;
  }): Promise<{ name: string; status: string; conclusion: string | null; url: string | null }[]> {
    try {
      const res = await withClientSpan(
        'github checks.listForRef',
        { 'peer.service': 'github', 'github.owner': params.owner, 'github.repo': params.repo },
        () =>
          this.octokit.checks.listForRef({
            owner: params.owner,
            repo: params.repo,
            ref: params.ref,
            per_page: 100,
          }),
      );
      return res.data.check_runs.map((run) => ({
        name: run.name,
        status: run.status,
        conclusion: run.conclusion ?? null,
        url: run.html_url ?? null,
      }));
    } catch (error) {
      // A ref GitHub does not have (a branch not pushed yet) has no checks.
      if ((error as { status?: number }).status === 404) return [];
      throw error;
    }
  }

  async getFileContent(params: {
    owner: string;
    repo: string;
    path: string;
    ref: string;
  }): Promise<string | null> {
    try {
      const res = await withClientSpan(
        'github repos.getContent',
        { 'peer.service': 'github', 'github.owner': params.owner, 'github.repo': params.repo },
        () =>
          this.octokit.repos.getContent({
            owner: params.owner,
            repo: params.repo,
            path: params.path,
            ref: params.ref,
          }),
      );
      // A file response carries base64 `content`; a directory is an array.
      const data = res.data as { content?: string; encoding?: string };
      if (typeof data.content !== 'string') return null;
      const encoding: BufferEncoding = data.encoding === 'base64' ? 'base64' : 'utf8';
      return Buffer.from(data.content, encoding).toString('utf8');
    } catch (error) {
      if ((error as { status?: number }).status === 404) return null;
      throw error;
    }
  }
}

export class GitHubAppAuthProvider implements IGitAuthProvider {
  private cached: CachedToken | null = null;

  constructor(
    private readonly appId: string,
    private readonly privateKey: string,
    private readonly installationId: string,
  ) {}

  async getToken(): Promise<string> {
    if (this.cached && this.cached.expiresAt > new Date()) {
      return this.cached.token;
    }
    return this.refresh();
  }

  async getAuthenticatedUrl(repoUrl: string): Promise<string> {
    const token = await this.getToken();
    // Normalise ssh-style URLs first so URL parsing works.
    const normalised = repoUrl.replace('git@github.com:', 'https://github.com/');
    const url = new URL(normalised);
    url.username = 'x-access-token';
    url.password = token;
    return url.toString();
  }

  async getClient(): Promise<AuthenticatedGitClient> {
    const token = await this.getToken();
    return new OctokitGitClient(new Octokit({ auth: token }));
  }

  private async refresh(): Promise<string> {
    const auth = createAppAuth({
      appId: this.appId,
      privateKey: this.privateKey,
      installationId: this.installationId,
    });
    const result = await withClientSpan(
      'github app.installationToken',
      { 'peer.service': 'github' },
      () => auth({ type: 'installation' }),
    ).catch((error: unknown) => {
      // run-logging 10.4: the status and what GitHub answered, bounded and scrubbed, before the
      // caller sees the throw.
      // The raw exchange (`response`, `request`) is dropped from `err`: the body goes as `evidence`.
      const { status, body } = responseOf(error);
      getLogger().warn(
        {
          installationId: this.installationId,
          ...(status !== undefined && { status }),
          ...(body !== undefined && { evidence: body }),
          err: errorWithout(error, ['response', 'request']),
        },
        'github.token.fetch_failed',
      );
      throw error;
    });
    if (typeof result.token !== 'string' || typeof result.expiresAt !== 'string') {
      throw new TypeError('GitHub App auth returned no token / expiry');
    }
    this.cached = {
      token: result.token,
      expiresAt: new Date(new Date(result.expiresAt).getTime() - REFRESH_WINDOW_MS),
    };
    // Never the token: when it expires is all a reader needs.
    getLogger().debug(
      { installationId: this.installationId, expiresAt: result.expiresAt },
      'github.token.refreshed',
    );
    return result.token;
  }
}

// An Octokit RequestError's HTTP status and response body; the body bounded and scrubbed.
function responseOf(error: unknown): { status: number | undefined; body: string | undefined } {
  if (error === null || typeof error !== 'object') return { status: undefined, body: undefined };
  const e = error as { status?: unknown; response?: { data?: unknown } };
  const status = typeof e.status === 'number' ? e.status : undefined;
  const data = e.response?.data;
  if (data === undefined || data === null) return { status, body: undefined };
  return { status, body: failureEvidence(typeof data === 'string' ? data : JSON.stringify(data)) };
}
