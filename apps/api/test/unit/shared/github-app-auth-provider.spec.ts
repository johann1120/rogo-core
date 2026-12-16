// run-logging 10.4: a failed GitHub App installation-token fetch is logged at warn with the HTTP
// status and what GitHub answered — bounded and secret-scrubbed — before the caller sees the
// throw; a minted token is a debug line that never carries the token. The App's auth is faked;
// the lines are read off the base logger's stream, as in git-failure.spec.ts.

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mint = vi.hoisted(() => ({ auth: vi.fn<() => Promise<unknown>>() }));
vi.mock('@octokit/auth-app', () => ({ createAppAuth: () => mint.auth }));

import { getLogger } from '../../../src/logger.js';
import { GitHubAppAuthProvider } from '../../../src/shared/infrastructure/git/GitHubAppAuthProvider.js';

type Line = Record<string, unknown>;

const base = getLogger() as unknown as Record<symbol, unknown>;
const logger = getLogger();
let original: unknown;
let level: string;
let lines: Line[];

beforeEach(() => {
  lines = [];
  original = base[pino.symbols.streamSym];
  level = logger.level;
  logger.level = 'debug';
  base[pino.symbols.streamSym] = {
    write: (chunk: string) => {
      lines.push(JSON.parse(chunk) as Line);
    },
  };
  mint.auth.mockReset();
});

afterEach(() => {
  base[pino.symbols.streamSym] = original;
  logger.level = level;
});

const provider = (): GitHubAppAuthProvider => new GitHubAppAuthProvider('1', 'key', '42');

// The shape @octokit/request-error throws: a status and the response's body.
function requestError(status: number, data: unknown): Error {
  return Object.assign(new Error(`HttpError: ${String(status)}`), {
    status,
    response: { status, data },
  });
}

describe('GitHubAppAuthProvider token fetch', () => {
  it('logs a refused fetch at warn with the status and a scrubbed, bounded body, then throws', async () => {
    const leaked = 'ghs_abcdefghijklmnopqrstuvwxyz0123456789';
    const failure = requestError(401, {
      message: `A JSON web token could not be decoded (${leaked})`,
      documentation_url: 'https://docs.github.com/rest',
      padding: 'x'.repeat(10_000),
    });
    mint.auth.mockRejectedValue(failure);

    await expect(provider().getToken()).rejects.toBe(failure);

    const failed = lines.filter((line) => line['msg'] === 'github.token.fetch_failed');
    expect(failed).toEqual([
      expect.objectContaining({
        level: 'warn',
        installationId: '42',
        status: 401,
        evidence: expect.stringContaining('A JSON web token could not be decoded'),
        err: expect.objectContaining({ message: 'HttpError: 401' }),
      }),
    ]);
    const evidence = String(failed[0]?.['evidence']);
    expect(evidence.length).toBeLessThanOrEqual(4096);
    expect(evidence).toContain('characters cut');
    expect(JSON.stringify(failed)).not.toContain(leaked);
  });

  it('logs a fetch that never got an answer with its error alone', async () => {
    const failure = Object.assign(new Error('getaddrinfo ENOTFOUND api.github.com'), {
      code: 'ENOTFOUND',
    });
    mint.auth.mockRejectedValue(failure);

    await expect(provider().getAuthenticatedUrl('https://github.com/o/r.git')).rejects.toBe(
      failure,
    );

    const failed = lines.filter((line) => line['msg'] === 'github.token.fetch_failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]).not.toHaveProperty('status');
    expect(failed[0]).not.toHaveProperty('evidence');
  });

  it('says a token was minted at debug, with its expiry and never the token', async () => {
    const token = 'ghs_minted0123456789abcdefghijklmnopqrst';
    const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
    mint.auth.mockResolvedValue({ token, expiresAt });

    await expect(provider().getToken()).resolves.toBe(token);

    expect(lines.filter((line) => line['msg'] === 'github.token.refreshed')).toEqual([
      expect.objectContaining({ level: 'debug', installationId: '42', expiresAt }),
    ]);
    expect(JSON.stringify(lines)).not.toContain(token);
    expect(lines.some((line) => line['msg'] === 'github.token.fetch_failed')).toBe(false);
  });
});
