// Runs one web browser-mode spec through the real verification runner, the way a change request's
// check does, inside a container made from the api image (scripts/browser-image-check.sh). Proves
// on mac02, before any deploy, that a fresh worker finds a browser for `pnpm run test` (prod CR-23).
// Prints one `browser-check: PASS|FAIL …` line; exits 0 on a pass. The runner is built the way
// `wiring.ts` builds it — the provisioner on `browserRoot(env)` — so the proof covers the wired path.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import {
  ChildProcessVerificationRunner,
  type ManagedVerificationOptions,
} from '../src/change-requests/infrastructure/git/ChildProcessVerificationRunner.js';
import { registerRunTemps } from '../src/shared/core/ports/RunTemps.port.js';
import { openRunTemp } from '../src/shared/infrastructure/process/run-temp.js';

const worktree = process.argv[2];
const spec = process.argv[3];
if (worktree === undefined || spec === undefined) {
  console.error('usage: browser-check.ts <worktree> <web spec path>');
  process.exit(2);
}
const command = `pnpm --filter @rogo/web exec vitest run --project browser ${spec}`;
// A container's own scratch (scripts/browser-image-check.sh sets DATA_DIR); never a shared host dir.
const dataDir = process.env['DATA_DIR'] ?? path.join(process.cwd(), '.browser-check-data');
// An image from before the provisioner (`--image-ref develop`, Phase 0.3) has no such module: its
// runner takes the old browser-smoke-only root, and the proof shows what that runner does.
const provisioner = await import(
  '../src/change-requests/infrastructure/git/PlaywrightBrowserProvisioner.js'
).catch(() => null);
const root = (env: { PLAYWRIGHT_BROWSERS_PATH?: string | undefined; DATA_DIR: string }) =>
  provisioner?.browserRoot(env) ??
  env.PLAYWRIGHT_BROWSERS_PATH ??
  path.join(env.DATA_DIR, 'verification-browsers');
const at = root({
  PLAYWRIGHT_BROWSERS_PATH: process.env['PLAYWRIGHT_BROWSERS_PATH'],
  DATA_DIR: dataDir,
});
const browsers =
  provisioner === null
    ? { browserCacheRoot: at }
    : { browsers: new provisioner.PlaywrightBrowserProvisioner(at) };
console.log(
  `browser-check: runner ${provisioner === null ? 'before' : 'with'} the provisioner, root ${at}`,
);
registerRunTemps(openRunTemp);
const runner = new ChildProcessVerificationRunner(undefined, {
  leases: {} as never,
  ...browsers,
  requiredKeyGaps: () => Promise.resolve({ missing: [], empty: [] }),
  stateRoot: path.join(dataDir, 'verification-runs'),
  stack: 'browser-check',
} as ManagedVerificationOptions);
if (provisioner !== null)
  console.log(
    `browser-check: readiness ${JSON.stringify(await new provisioner.PlaywrightBrowserProvisioner(at).readiness(worktree))}`,
  );
const result = await runner.verify(worktree, {
  install: false,
  // The root `pretest` first, as the repository's own `pnpm run test` runs it: the web suite
  // imports the built workspace packages.
  commands: [
    'pnpm --filter @rogo/api-schemas build',
    'pnpm --filter @rogo/audit-events build',
    command,
  ],
});
const failed = result.checks.filter((check) => !check.ok);
for (const check of result.checks)
  console.log(`  ${check.ok ? 'ok  ' : 'FAIL'} ${check.name}: ${check.command}`);
if (failed.length === 0 && result.checks.length > 0) {
  console.log('browser-check: PASS');
  process.exit(0);
}
for (const check of failed) console.log(check.outputTail.slice(-600));
// The runner keeps only an output tail, which a stack trace fills; the cause is at the head. The
// same command again, outside the runner, for its first error lines only (diagnosis, not the verdict).
const again = spawnSync('/bin/sh', ['-c', `${command} 2>&1`], { cwd: worktree, encoding: 'utf8' });
const head = again.stdout
  .split('\n')
  .filter((line) => /error|executable|playwright install|browserType/i.test(line))
  .slice(0, 12);
console.log(`browser-check: first error lines (re-run outside the runner):\n${head.join('\n')}`);
console.log('browser-check: FAIL');
process.exit(1);
