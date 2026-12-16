// Runs once before any spec. Polls the web for readiness; optionally resets
// the database when E2E_RESET_DB=true (always in CI, opt-in locally).
/* eslint-disable sonarjs/os-command -- container name is a controlled constant, not user input */

import { execSync } from 'node:child_process';

import { API_CONTAINER, BASE_URL } from '../_helpers/stack';

const RESET_DB = process.env['E2E_RESET_DB'] === 'true' || process.env['CI'] === 'true';
const READY_TIMEOUT_MS = 60_000;

async function waitForUrl(url: string): Promise<void> {
  const start = Date.now();
  let lastErr: unknown = null;
  while (Date.now() - start < READY_TIMEOUT_MS) {
    try {
      const res = await fetch(url, { redirect: 'manual' });
      if (res.status >= 200 && res.status < 500) return;
    } catch (error) {
      lastErr = error;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(
    `Timed out waiting for ${url} after ${String(READY_TIMEOUT_MS)}ms: ${String(lastErr)}`,
  );
}

export default async function globalSetup(): Promise<void> {
  if (RESET_DB) {
    // biome-ignore lint/suspicious/noConsole: globalSetup output is for test telemetry, not app logging
    console.log('[e2e] resetting database…');

    execSync(`docker exec ${API_CONTAINER} pnpm --filter @rogo/api db:reset`, {
      stdio: 'inherit',
    });

    execSync(`docker exec ${API_CONTAINER} pnpm --filter @rogo/api db:seed`, {
      stdio: 'inherit',
    });
  } else {
    // biome-ignore lint/suspicious/noConsole: globalSetup output is for test telemetry, not app logging
    console.log('[e2e] E2E_RESET_DB not set — assuming the existing seed is intact');
  }

  // biome-ignore lint/suspicious/noConsole: globalSetup output is for test telemetry, not app logging
  console.log(`[e2e] waiting for ${BASE_URL}…`);
  await waitForUrl(BASE_URL);
  // biome-ignore lint/suspicious/noConsole: globalSetup output is for test telemetry, not app logging
  console.log('[e2e] stack is ready');
}
