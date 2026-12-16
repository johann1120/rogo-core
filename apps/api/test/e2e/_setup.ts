// API E2E setup. Live HTTP against the isolated e2e stack (default :19401) with
// real Postgres. Assumes the e2e stack is up and AUTH_BYPASS=true is set (the
// bypass middleware accepts any request with no token).
/* eslint-disable sonarjs/os-command -- container name is a controlled constant, not user input */

import { execSync } from 'node:child_process';

import { afterAll, beforeAll } from 'vitest';

export const API_URL = process.env['API_E2E_URL'] ?? 'http://localhost:19401';

// Container names for the stack the e2e suite drives. Defaults target the
// ISOLATED e2e stack (compose project rogo-core-e2e-1) so `pnpm check` never touches
// the dev stack or its database (where the manual rogo-mvp-test rig lives).
// Override via env to point at another stack (e.g. the dev stack) for ad-hoc runs.
// The api container's DATA_DIR — where clone roots and worktrees live INSIDE
// the container. ASKED, never assumed: compose sets it from `ROGO_DATA_DIR`
// (default `/data/rogo`, but a macOS read-only-root box points it at a host
// path), and that variable reaches compose through `.env`, which the test
// process never loads. Hardcoding the default made these assertions pass only
// on a stack configured the default way; reading our own `process.env` would
// have failed the same way, for the same reason. The container is the one
// place that knows.
let dataDirCache: string | null = null;

export function dataDir(): string {
  dataDirCache ??= execSync(`docker exec ${API_CONTAINER} printenv DATA_DIR`, {
    encoding: 'utf8',
  }).trim();
  return dataDirCache;
}

// SOURCE_ROOT as the api container sees it — where clones and CR worktrees
// live (`core/domain/worktree-layout.ts`), NOT under DATA_DIR. Asked of the
// container for the same reason as `dataDir`.
let sourceRootCache: string | null = null;

export function sourceRoot(): string {
  sourceRootCache ??= execSync(`docker exec ${API_CONTAINER} printenv SOURCE_ROOT`, {
    encoding: 'utf8',
  }).trim();
  return sourceRootCache;
}

// `scripts/e2e-stack.sh` exports the stack's project, compose env file, URLs and containers;
// run outside it, the defaults are rogo-core-e2e-1's.
export const E2E_PROJECT = process.env['ROGO_E2E_PROJECT'] ?? 'rogo-core-e2e-1';
export const API_CONTAINER = process.env['E2E_API_CONTAINER'] ?? `${E2E_PROJECT}-api-1`;
export const PG_CONTAINER = process.env['E2E_PG_CONTAINER'] ?? `${E2E_PROJECT}-postgres-1`;
export const REDIS_CONTAINER = process.env['E2E_REDIS_CONTAINER'] ?? `${E2E_PROJECT}-redis-1`;

export interface HttpResponse<T> {
  status: number;
  body: T;
  headers: Headers;
}

export async function http<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
): Promise<HttpResponse<T>> {
  const init: RequestInit = {
    method,
    headers: { 'content-type': 'application/json', 'x-correlation-id': `e2e_${Date.now()}` },
  };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await fetch(`${API_URL}${path}`, init);
  const text = await res.text();
  const parsed = text ? (JSON.parse(text) as T) : (undefined as T);
  return { status: res.status, body: parsed, headers: res.headers };
}

export function expectOk<T>(res: HttpResponse<T>): T {
  if (res.status >= 400) {
    throw new Error(`Expected 2xx, got ${String(res.status)}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
}

// Polls /health for readiness up to 60s. Used in globalSetup.
async function waitForApi(): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < 60_000) {
    try {
      // /health requires the shared-secret header — easier to just probe an
      // /api/* endpoint, which 200s under AUTH_BYPASS.
      const res = await fetch(`${API_URL}/api/clients`);
      if (res.status === 200) return;
    } catch {
      // ignore
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`API did not become ready at ${API_URL} within 60s`);
}

function resetAndSeed(): void {
  execSync(`docker exec ${API_CONTAINER} pnpm --filter @rogo/api db:reset`, { stdio: 'inherit' });
  execSync(`docker exec ${API_CONTAINER} pnpm --filter @rogo/api db:seed`, { stdio: 'inherit' });
}

// Per-test-file lifecycle. `pnpm e2e:stack:seed` resets the database once before the run; each
// file reads only the change requests it made (every query is by its own CR id), so nothing is
// wiped between files — the web specs after them make their own too. E2E_RESET_DB=true (or CI)
// resets and re-seeds before each file instead.
export function setupApiE2eSuite(): void {
  beforeAll(async () => {
    await waitForApi();
    if (process.env['E2E_RESET_DB'] === 'true' || process.env['CI'] === 'true') resetAndSeed();
  });

  afterAll(() => {
    // Nothing to tear down — leave the stack in a sane state for the next file.
  });
}
