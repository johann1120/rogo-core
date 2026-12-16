import type { AuthenticatedGitClient, IGitAuthProvider } from '../GitAuthProvider.port.js';

// Returns a fixed token + URL with no network. The PR methods reject (not
// exercised by fakes-based tests), but `getFileContent` reads from `files` so
// the webhook ingress (which reads a pushed verdict file) is testable. Set
// entries via `files.set(\`\${owner}/\${repo}@\${ref}:\${path}\`, content)`.
export class FakeGitAuthProvider implements IGitAuthProvider {
  readonly files = new Map<string, string>();

  constructor(private readonly token = 'fake-installation-token') {}

  getToken(): Promise<string> {
    return Promise.resolve(this.token);
  }

  getAuthenticatedUrl(repoUrl: string): Promise<string> {
    return Promise.resolve(repoUrl);
  }

  getClient(): Promise<AuthenticatedGitClient> {
    const files = this.files;
    return Promise.resolve({
      createPullRequest: () =>
        Promise.reject(new Error('FakeGitAuthProvider.createPullRequest not implemented')),
      mergePullRequest: () =>
        Promise.reject(new Error('FakeGitAuthProvider.mergePullRequest not implemented')),
      closePullRequest: () =>
        Promise.reject(new Error('FakeGitAuthProvider.closePullRequest not implemented')),
      // No pull request, no checks: a host read through this fake answers none (5.3).
      findPullRequest: () => Promise.resolve(null),
      listCheckRuns: () => Promise.resolve([]),
      getFileContent: ({ owner, repo, path, ref }) =>
        Promise.resolve(files.get(`${owner}/${repo}@${ref}:${path}`) ?? null),
    });
  }
}
