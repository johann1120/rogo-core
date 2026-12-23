// The editor bridge's sign-in (_plans/mvp-rework/14-skills-for-my-sessions.md, `token.ts`): Auth0's
// device flow once (`rogo-mcp login`), the refresh token kept in a token store, the access token in
// memory and refreshed before it expires.
//
// Refresh is serialized across processes. Two harnesses' bridges share one credential, and
// rotation's reuse detection revokes the whole family when a rotated-out token is spent, so a
// refresh takes a lock file per credential key and, under it, re-reads the store, refreshes, writes
// the new token and releases. A refresh Auth0 refuses (`invalid_grant`: revoked, reused, expired),
// or no credential at all, is `UnauthenticatedError`, which the bridge turns into the login line.
//
// An HTTP client of Auth0 only: `fetch`, node built-ins, the token store interface.

import { createHash } from 'node:crypto';
import { mkdir, open, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import type { DeviceAuth } from './profiles.js';
import type { StoredCredential, TokenStore } from './token-store.js';

export const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const SCOPE = 'openid offline_access';
// An access token this close to its expiry is refreshed first.
const EXPIRY_MARGIN_MS = 60_000;
// A lock older than this is a dead process's, and taken over.
const STALE_LOCK_MS = 30_000;
const LOCK_POLL_MS = 50;

export class UnauthenticatedError extends Error {
  constructor(message = 'Not signed in.') {
    super(message);
    this.name = 'UnauthenticatedError';
  }
}

export class LoginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LoginError';
  }
}

type Fetch = typeof fetch;

// What the device flow and the refresh read off Auth0: its issuer URL, from the profile's domain
// (a spec's fake tenant passes its loopback URL whole).
export function issuerOf(auth: DeviceAuth): string {
  return auth.domain.startsWith('http') ? auth.domain : `https://${auth.domain}`;
}

async function postForm(
  fetchFn: Fetch,
  url: string,
  fields: Record<string, string>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    // silent-catch-ok: a body that is not JSON — the status says it
  }
  return { status: res.status, body };
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

// ── the lock ────────────────────────────────────────────────────────────────

// The lock file for one credential key: its hash, so a URL makes a plain file name.
export function lockPathOf(lockDir: string, key: string): string {
  const hash = createHash('sha256').update(key).digest('hex').slice(0, 24);
  return path.join(lockDir, `rogo-mcp-${hash}.lock`);
}

const DEFAULT_LOCK_DIR = path.join(tmpdir(), 'rogo-mcp-locks');

// Runs `work` holding the key's lock file: created exclusively, removed after. A lock left by a
// process that died is taken over once it is stale.
function locked<T>(
  store: TokenStore,
  key: string,
  work: () => Promise<T>,
  fallback = DEFAULT_LOCK_DIR,
) {
  return withCredentialLock(store.lockDir ?? fallback, key, work);
}

async function withCredentialLock<T>(
  lockDir: string,
  key: string,
  work: () => Promise<T>,
): Promise<T> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the bridge's own lock folder.
  await mkdir(lockDir, { recursive: true, mode: 0o700 });
  const lockPath = lockPathOf(lockDir, key);
  for (;;) {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a hash under the lock folder.
      const handle = await open(lockPath, 'wx');
      await handle.writeFile(String(process.pid));
      await handle.close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      // silent-catch-ok: a lock gone between EEXIST and stat is taken again on the next turn
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a hash under the lock folder.
      const held = await stat(lockPath).catch(() => null);
      if (held !== null && Date.now() - held.mtimeMs > STALE_LOCK_MS) {
        await rm(lockPath, { force: true });
        continue;
      }
      await sleep(LOCK_POLL_MS);
    }
  }
  try {
    return await work();
  } finally {
    await rm(lockPath, { force: true });
  }
}

// ── the device flow ─────────────────────────────────────────────────────────

export interface DeviceLoginOptions {
  readonly auth: DeviceAuth;
  // The credential key: the api URL.
  readonly key: string;
  readonly store: TokenStore;
  // Where the person is told to go and the code to type.
  readonly tell: (line: string) => void;
  readonly fetch?: Fetch;
  // Waits between polls; specs pass one that does not wait.
  readonly wait?: (ms: number) => Promise<void>;
  readonly now?: () => Date;
}

// Signs the person in: asks for a device code, tells them where to approve it, polls until they
// do, and keeps the refresh token. Throws `LoginError` when they deny it or the code expires.
export async function deviceLogin(options: DeviceLoginOptions): Promise<void> {
  const { auth, key, store, tell } = options;
  const fetchFn = options.fetch ?? fetch;
  const wait = options.wait ?? ((ms: number) => sleep(ms));
  if (auth.clientId === '') {
    throw new LoginError(
      'Configure ROGO_MCP_AUTH0_CLIENT_ID in the editing checkout’s .env or process environment before signing in.',
    );
  }
  const issuer = issuerOf(auth);
  const code = await postForm(fetchFn, `${issuer}/oauth/device/code`, {
    client_id: auth.clientId,
    scope: SCOPE,
    audience: auth.audience,
  });
  if (code.status !== 200) {
    throw new LoginError(`Auth0 refused the device code: ${text(code.body['error_description'])}`);
  }
  const deviceCode = text(code.body['device_code']);
  const userCode = text(code.body['user_code']);
  const where = text(code.body['verification_uri_complete']) || text(code.body['verification_uri']);
  let intervalMs = Number(code.body['interval'] ?? 5) * 1000;
  tell(`Open ${where} and confirm the code ${userCode}.`);
  for (;;) {
    const answer = await postForm(fetchFn, `${issuer}/oauth/token`, {
      grant_type: DEVICE_CODE_GRANT,
      client_id: auth.clientId,
      device_code: deviceCode,
    });
    if (answer.status === 200) {
      const refreshToken = text(answer.body['refresh_token']);
      if (refreshToken === '') {
        throw new LoginError('Auth0 answered without a refresh token (offline_access refused).');
      }
      await locked(store, key, () =>
        store.write(key, {
          refreshToken,
          savedAt: (options.now?.() ?? new Date()).toISOString(),
        }),
      );
      tell('Signed in.');
      return;
    }
    const error = text(answer.body['error']);
    if (error === 'authorization_pending') {
      await wait(intervalMs);
      continue;
    }
    if (error === 'slow_down') {
      intervalMs += 5000;
      await wait(intervalMs);
      continue;
    }
    throw new LoginError(
      error === 'access_denied'
        ? 'The sign-in was refused.'
        : `The sign-in did not finish: ${error} ${text(answer.body['error_description'])}`.trim(),
    );
  }
}

// Signs out: forgets the stored credential and revokes its family at Auth0 (best effort; the store
// is what a bridge reads, so a revoke that fails still signs out here).
export async function logout(options: {
  auth: DeviceAuth;
  key: string;
  store: TokenStore;
  fetch?: Fetch;
}): Promise<boolean> {
  const { store, key } = options;
  const { held, removed } = await locked(store, key, async () => ({
    held: await store.read(key),
    removed: await store.remove(key),
  }));
  if (held !== null && options.auth.clientId !== '') {
    const revoked = postForm(options.fetch ?? fetch, `${issuerOf(options.auth)}/oauth/revoke`, {
      client_id: options.auth.clientId,
      token: held.refreshToken,
    });
    // silent-catch-ok: a revoke that fails still signs out here (the stored token is removed)
    await revoked.catch(() => null);
  }
  return removed;
}

// ── access tokens ───────────────────────────────────────────────────────────

export interface AccessTokenOptions {
  readonly auth: DeviceAuth;
  readonly key: string;
  readonly store: TokenStore;
  readonly lockDir?: string;
  readonly fetch?: Fetch;
  readonly now?: () => number;
}

// One bridge's access token: kept in memory, refreshed under the credential's lock when it is
// about to expire (or when the api refused it: `invalidate`).
export class AccessTokens {
  private current: { token: string; expiresAt: number } | null = null;
  private lastSavedAt: string | undefined;
  private refreshing: Promise<string> | null = null;

  constructor(private readonly options: AccessTokenOptions) {}

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  // A live access token, refreshed first when it is missing or about to expire.
  async get(): Promise<string> {
    const held = this.current;
    if (held !== null && held.expiresAt - EXPIRY_MARGIN_MS > this.now()) return held.token;
    this.refreshing ??= this.refresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  // The api refused the token: the next `get` refreshes.
  invalidate(): void {
    this.current = null;
  }

  async credentialChanged(): Promise<boolean> {
    const stored = await this.options.store.read(this.options.key);
    return stored !== null && stored.savedAt !== this.lastSavedAt;
  }

  private async refresh(): Promise<string> {
    const { auth, key, store } = this.options;
    return locked(
      store,
      key,
      async () => {
        // Re-read under the lock: another process may have rotated the token since.
        const stored: StoredCredential | null = await store.read(key);
        this.lastSavedAt = stored?.savedAt;
        if (stored === null) throw new UnauthenticatedError();
        const answer = await postForm(
          this.options.fetch ?? fetch,
          `${issuerOf(auth)}/oauth/token`,
          {
            grant_type: 'refresh_token',
            client_id: auth.clientId,
            refresh_token: stored.refreshToken,
          },
        );
        if (answer.status !== 200) {
          const error = text(answer.body['error']);
          if (error === 'invalid_grant' || answer.status === 401 || answer.status === 403) {
            throw new UnauthenticatedError(
              `The sign-in is no longer valid (${error || String(answer.status)}).`,
            );
          }
          throw new Error(`Auth0 refused the refresh: ${String(answer.status)} ${error}`.trim());
        }
        const token = text(answer.body['access_token']);
        const rotated = text(answer.body['refresh_token']);
        if (rotated !== '' && rotated !== stored.refreshToken) {
          const savedAt = new Date(this.now()).toISOString();
          await store.write(key, { refreshToken: rotated, savedAt });
          this.lastSavedAt = savedAt;
        }
        const expiresIn = Number(answer.body['expires_in'] ?? 0) * 1000;
        this.current = { token, expiresAt: this.now() + expiresIn };
        return token;
      },
      this.options.lockDir,
    );
  }
}
