// Vitest globalSetup for the e2e project. Runs ONCE before any test file
// loads — a throw here aborts the entire run with one clear error, instead
// of letting per-file `beforeAll` hooks time out and report tests as
// "skipped" (which masks the fact that nothing ran).

import { errorMessage } from '@rogo/api-schemas/primitives';
import { API_URL } from './_setup.js';

// Poll rather than single-shot: e2e:stack:seed restarts the api (to re-init the
// Redis consumer groups against a flushed stream), so the preflight must tolerate
// a still-booting dev server, not just a fully-warm one.
const READY_TIMEOUT_MS = 90_000;

export default async function globalSetup(): Promise<void> {
  const start = Date.now();
  let lastErr = '';
  while (Date.now() - start < READY_TIMEOUT_MS) {
    try {
      const res = await fetch(`${API_URL}/api/clients`);
      if (res.status === 200) return;
      lastErr = `unexpected status ${String(res.status)}`;
    } catch (error) {
      lastErr = errorMessage(error);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(
    `E2E preflight failed: API not reachable at ${API_URL} (${lastErr}) after ` +
      `${String(READY_TIMEOUT_MS / 1000)}s. Run \`pnpm e2e:stack:up\` and wait for the stack to be healthy.`,
  );
}
