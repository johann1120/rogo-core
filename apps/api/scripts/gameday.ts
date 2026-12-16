// J5 — the standing game-day DRIVER. Stages an INFRA chaos scenario against the
// ISOLATED e2e stack — shard 1, `rogo-core-e2e-1`, unless ROGO_E2E_PROJECT names another
// shard (never dev/prod): sets the scenario's
// PORT_FAULT_INJECTION policy, force-recreates the e2e api + worker (the policy
// must reach BOTH: activities run in the worker), waits for the api to come
// back healthy with the fault active, and prints the runbook to assert. `reset`
// clears the policy. Composes J5's scenario library + J3's port faults against
// the disposable stack — chaos as a repeatable habit.
//
//   pnpm gameday list
//   pnpm gameday stage <scenario>
//   pnpm gameday reset
//
// Reads ONLY its own args + a fixed compose invocation — no app env import.

/* eslint-disable sonarjs/os-command -- compose invocation is a fixed constant, not user input */
import { execSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { INFRA_GAME_DAY_SCENARIOS } from '../src/platform/features/invariants/gameDayScenarios.js';

const API_URL = process.env['GAMEDAY_API_URL'] ?? 'http://localhost:4600';
// Shard 1 of the e2e stacks (`scripts/e2e-stack.sh`), or the one `scripts/e2e-stack.sh exec <n>`
// runs it on.
const COMPOSE = [
  `docker compose -p ${process.env['ROGO_E2E_PROJECT'] ?? 'rogo-core-e2e-1'}`,
  ...(process.env['ROGO_E2E_ENV_FILE'] ? [`--env-file ${process.env['ROGO_E2E_ENV_FILE']}`] : []),
  '-f docker-compose.yml -f docker-compose.e2e.yml',
].join(' ');
// The compose files live at the repo root; this script runs with CWD=apps/api
// (pnpm --filter), so compose calls must run from the root.
const ROOT_DIR = fileURLToPath(new URL('../../../', import.meta.url));

function sh(cmd: string, env?: Record<string, string>): void {
  execSync(cmd, { stdio: 'inherit', cwd: ROOT_DIR, env: { ...process.env, ...env } });
}

async function waitHealthy(timeoutMs = 90_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${API_URL}/api/clients`);
      if (res.status === 200) return;
    } catch {
      // still booting
    }
    await sleep(1000);
  }
  throw new Error(`e2e api did not become healthy at ${API_URL} within ${String(timeoutMs)}ms`);
}

function recreateApi(policy: string): void {
  // Force-recreate ONLY the api + worker containers with the policy in their
  // boot env (the shared compose env block forwards ${PORT_FAULT_INJECTION}).
  // The worker is where activities — and so the faulted ports — actually run;
  // recreating the api alone would stage nothing the pipeline can hit.
  sh(`${COMPOSE} up -d --force-recreate --no-deps api worker`, { PORT_FAULT_INJECTION: policy });
}

function list(): void {
  console.log(
    'Game-day infra scenarios (staged against an e2e shard, rogo-core-e2e-1 by default):\n',
  );
  for (const s of INFRA_GAME_DAY_SCENARIOS) {
    console.log(`• ${s.name}`);
    console.log(`    ${s.description}`);
    console.log(`    policy:  ${s.faultPolicy}`);
    console.log(`    runbook: ${s.runbook}\n`);
  }
}

async function stage(name: string): Promise<void> {
  const scenario = INFRA_GAME_DAY_SCENARIOS.find((s) => s.name === name);
  if (!scenario) {
    console.error(
      `Unknown scenario "${name}". Known: ${INFRA_GAME_DAY_SCENARIOS.map((s) => s.name).join(', ')}`,
    );
    process.exit(1);
  }
  console.log(`Staging "${scenario.name}" on the e2e stack…`);
  console.log(`  policy: ${scenario.faultPolicy}`);
  recreateApi(scenario.faultPolicy);
  await waitHealthy();
  console.log(`\n✓ Fault active. Now run the assertion:\n  ${scenario.runbook}`);
  console.log(`\nWhen done: pnpm gameday reset`);
}

async function reset(): Promise<void> {
  console.log('Clearing fault injection (recreating e2e api + worker clean)…');
  recreateApi('');
  await waitHealthy();
  console.log('✓ Clean.');
}

async function main(): Promise<void> {
  const [cmd, arg] = process.argv.slice(2);
  switch (cmd) {
    case 'list': {
      list();
      return;
    }
    case 'stage': {
      if (!arg) {
        console.error('usage: pnpm gameday stage <scenario>');
        process.exit(1);
      }
      await stage(arg);
      return;
    }
    case 'reset': {
      await reset();
      return;
    }
    default: {
      console.error('usage: pnpm gameday <list|stage <scenario>|reset>');
      process.exit(1);
    }
  }
}

await main();
