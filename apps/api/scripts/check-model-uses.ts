// The deploy's model-uses verdict (_plans/dispatcher-keeps-work-moving.md 1.6): does the api just
// started reach a model for every REQUIRED model use? Run by `_rogo/deploy.sh` `verify()` inside
// the api container, after `up`:
//
//   docker compose exec -T -u node -e NODE_OPTIONS= api pnpm --filter @rogo/api exec \
//     tsx scripts/check-model-uses.ts
//
// It reads the running api's own system-status report — `GET /health`, the same report as
// `/api/system-status` behind the machine secret this container holds (`/api/…` wants a person's
// token) — and judges its `model_uses` check with `unresolvedRequiredUses`, the words the check
// writes. No resolver here: what resolves is the api's answer. A check that failed only on history
// ("never succeeded"), or a use that is not required, passes: the deploy that brings the fix has
// no new question yet.
//
// A first report can come before a provider's probe answered (the check gives a probe 1.5 s), so
// an unresolved verdict is read again, `TRIES` times `PAUSE_MS` apart, before it fails.
//
// Prints one `model-uses: <reason>` line on stderr; exits 0 on a pass, 1 on a fail.

import { setTimeout as sleep } from 'node:timers/promises';

import { errorMessage } from '@rogo/api-schemas/primitives';

import {
  MODEL_USES_CHECK_ID,
  unresolvedRequiredUses,
} from '../src/platform/core/health/ModelUsesReadinessCheck.js';

const TRIES = 3;
const PAUSE_MS = 5000;

interface CheckLine {
  readonly id: string;
  readonly passed: boolean;
  readonly detail?: string;
}

interface Verdict {
  readonly ok: boolean;
  readonly reason: string;
}

async function readCheck(): Promise<CheckLine | string> {
  const port = process.env['PORT'] ?? '4000';
  const token = process.env['HEALTH_TOKEN'] ?? '';
  let body: unknown;
  try {
    // `/health` answers 503 on anything short of operational, with the same report.
    const response = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { 'x-health-token': token },
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 401) return '/health refused the machine secret (401)';
    body = await response.json();
  } catch (error) {
    return `the system status could not be read: ${errorMessage(error)}`;
  }
  const checks = (body as { checks?: unknown }).checks;
  if (!Array.isArray(checks)) return 'the system status has no checks';
  const line = (checks as CheckLine[]).find((check) => check.id === MODEL_USES_CHECK_ID);
  return line ?? `the system status has no '${MODEL_USES_CHECK_ID}' check`;
}

async function verdictOnce(): Promise<Verdict> {
  const check = await readCheck();
  if (typeof check === 'string') return { ok: false, reason: check };
  const unresolved = unresolvedRequiredUses(check);
  if (unresolved.length > 0) {
    return {
      ok: false,
      reason: `required model uses reach no model: ${unresolved.join(', ')} — ${check.detail ?? ''}`,
    };
  }
  return {
    ok: true,
    reason: check.passed
      ? 'every required model use reaches a model'
      : `every required model use resolves (the check fails on: ${check.detail ?? 'no detail'})`,
  };
}

async function main(): Promise<number> {
  let verdict = await verdictOnce();
  for (let tried = 1; !verdict.ok && tried < TRIES; tried += 1) {
    await sleep(PAUSE_MS);
    verdict = await verdictOnce();
  }
  process.stderr.write(`model-uses: ${verdict.reason}\n`);
  return verdict.ok ? 0 : 1;
}

process.exitCode = await main();
