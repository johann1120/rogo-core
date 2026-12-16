import type {
  AuthenticatedGitClient,
  IGitAuthProvider,
} from '../../core/ports/GitAuthProvider.port.js';

// 501-shaped error: the change-request flow catches this and turns it into
// HTTP 501. Wired when GITHUB_APP_* env vars are unset so local dev still
// boots cleanly.
export class NotConfiguredError extends Error {
  public readonly statusCode = 501;
  public readonly code = 'GITHUB_APP_NOT_CONFIGURED';
  constructor() {
    super(
      'GitHub App credentials are not configured. Set GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY, and GITHUB_APP_INSTALLATION_ID to enable git operations.',
    );
    this.name = 'NotConfiguredError';
  }
}

// Wired when `GITHUB_APP_*` env vars are unset. Lets the API boot; any
// route that touches git auth surfaces a 501 instead of crashing on startup.
export class StubGitAuthProvider implements IGitAuthProvider {
  getToken(): Promise<string> {
    return Promise.reject(new NotConfiguredError());
  }

  getAuthenticatedUrl(_repoUrl: string): Promise<string> {
    return Promise.reject(new NotConfiguredError());
  }

  getClient(): Promise<AuthenticatedGitClient> {
    return Promise.reject(new NotConfiguredError());
  }
}
