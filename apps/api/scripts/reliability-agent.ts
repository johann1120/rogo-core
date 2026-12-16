// K4 — the continuous background reliability agent. Proactively exercises the
// ISOLATED e2e stack's shard 1, `rogo-core-e2e-1` (never the dev DB or rogo-mvp-test). For each
// scenario it: stages the fault → DRIVES a real change-request through the LIVE
// fault (create + start against the seeded repo, cancelling mid-flight where the
// scenario calls for it) → asserts that CR reached the expected terminal with no
// invariant violation → resets. A scenario that drives nothing is
// reported INCONCLUSIVE, never a pass (the old bug: "checked 0 CRs → healed").
// On a break it prints the repro and, with --file-issues, opens a GitHub issue
// (enriched with K1 triage). Blast radius is structurally zero: assertE2eTarget
// refuses any non-e2e URL.
//
//   RELIABILITY_API_URL=http://localhost:4600 pnpm --filter @rogo/api reliability [--scenario <name>] [--no-stage] [--file-issues]
//
// Reads ONLY its own args + env + a fixed compose invocation — no app env import.
// A scheduled cron / cloud agent drives it on a loop; this is one pass.

/* eslint-disable sonarjs/os-command -- compose args are fixed constants, not raw user input */
import { execFileSync, execSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { InvariantViolation } from '../src/platform/core/domain/invariants.js';
import {
  assertE2eTarget,
  evaluateProbe,
  type ReliabilityProbeResult,
  type ReliabilityVerdict,
  summarizeRun,
} from '../src/platform/features/reliability/reliabilityPlan.js';
import {
  RELIABILITY_SCENARIOS,
  type ReliabilityScenario,
} from '../src/platform/features/reliability/reliabilityScenarios.js';

// Shard 1 of the e2e stacks (`scripts/e2e-stack.sh`), or the one `scripts/e2e-stack.sh exec <n>`
// runs it on.
const COMPOSE = [
  `docker compose -p ${process.env['ROGO_E2E_PROJECT'] ?? 'rogo-core-e2e-1'}`,
  ...(process.env['ROGO_E2E_ENV_FILE'] ? [`--env-file ${process.env['ROGO_E2E_ENV_FILE']}`] : []),
  '-f docker-compose.yml -f docker-compose.e2e.yml',
].join(' ');
const ROOT_DIR = fileURLToPath(new URL('../../../', import.meta.url));

const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
const DRIVE_TIMEOUT_MS = 120_000;

function sh(cmd: string, extraEnv?: Record<string, string>): void {
  execSync(cmd, { stdio: 'inherit', cwd: ROOT_DIR, env: { ...process.env, ...extraEnv } });
}

// Run a dev tool (gh) with fixed args. Passed as a variable so it's resolved off
// PATH by design — the same convention the other scripts use.
function runTool(cmd: string, cmdArgs: string[]): void {
  execFileSync(cmd, cmdArgs, { stdio: 'inherit', cwd: ROOT_DIR });
}

function recreateApi(policy: string): void {
  sh(`${COMPOSE} up -d --force-recreate --no-deps api`, { PORT_FAULT_INJECTION: policy });
}

async function waitHealthy(apiUrl: URL, timeoutMs = 90_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(new URL('/api/clients', apiUrl));
      if (res.status === 200) return;
    } catch {
      // still booting
    }
    await sleep(1000);
  }
  throw new Error(`e2e api did not become healthy at ${apiUrl.href} within ${String(timeoutMs)}ms`);
}

async function apiGet<T>(apiUrl: URL, path: string): Promise<T> {
  const res = await fetch(new URL(path, apiUrl));
  if (!res.ok) throw new Error(`GET ${path} → ${String(res.status)} ${res.statusText}`);
  return (await res.json()) as T;
}

async function apiPost<T>(apiUrl: URL, path: string, body?: unknown): Promise<T> {
  const res = await fetch(new URL(path, apiUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error(`POST ${path} → ${String(res.status)} ${res.statusText}`);
  return (await res.json()) as T;
}

// The first active seeded repository to create CRs against (the e2e stack is
// seeded with the sample repo). No repo → we can't drive a workload.
async function resolveRepositoryId(apiUrl: URL): Promise<string> {
  const repos = await apiGet<{ data: { id: string; isActive: boolean }[] }>(
    apiUrl,
    '/api/repositories?limit=50',
  );
  const repo = repos.data.find((r) => r.isActive) ?? repos.data[0];
  if (!repo) throw new Error('no seeded repository on the e2e stack to drive a CR against');
  return repo.id;
}

async function crStatus(apiUrl: URL, crId: string): Promise<string> {
  const snap = await apiGet<{ data: { changeRequest: { status: string } } }>(
    apiUrl,
    `/api/change-requests/${crId}/snapshot`,
  );
  return snap.data.changeRequest.status;
}

async function pollUntil(
  apiUrl: URL,
  crId: string,
  done: (status: string) => boolean,
  timeoutMs: number,
): Promise<string> {
  const start = Date.now();
  let last = 'draft';
  while (Date.now() - start < timeoutMs) {
    last = await crStatus(apiUrl, crId);
    if (done(last)) return last;
    await sleep(1000);
  }
  return last;
}

// Drive one change-request THROUGH the live fault: create + start, cancel
// mid-flight if the scenario is a cancel workload, and poll to a terminal status.
// Returns the CR id + where it landed — the subject the probe then judges.
async function driveCr(
  apiUrl: URL,
  scenario: ReliabilityScenario,
): Promise<{ crId: string; observedStatus: string }> {
  const repositoryId = await resolveRepositoryId(apiUrl);
  // Made with its intake result (`/dev/change-requests`): from stage 2's chunk
  // 4c that is the only CR that starts.
  const created = await apiPost<{ data: { id: string } }>(apiUrl, '/api/dev/change-requests', {
    repositoryId,
    title: `reliability ${scenario.name} ${String(Date.now())}`,
    requirements: `# reliability probe\n\nDriven under fault: ${scenario.name}\n`,
  });
  const crId = created.data.id;
  // The dev start: exempt from the overlap hold (functional-area-hierarchy 1.8, 5.3) — a probe
  // starts whatever else is open on the stack.
  await apiPost(apiUrl, `/api/dev/change-requests/${crId}/start`);

  if (scenario.workload === 'cancel') {
    // Wait until it's actually in flight (left draft), then cancel and settle.
    await pollUntil(apiUrl, crId, (s) => s !== 'draft', DRIVE_TIMEOUT_MS);
    await apiPost(apiUrl, `/api/change-requests/${crId}/cancel`);
  }

  const observedStatus = await pollUntil(apiUrl, crId, (s) => TERMINAL.has(s), DRIVE_TIMEOUT_MS);
  return { crId, observedStatus };
}

// Drive the workload, then judge the driven CR by its invariants. Any error is
// fail-safe (a failed verdict), never a silent pass.
async function probe(apiUrl: URL, scenario: ReliabilityScenario): Promise<ReliabilityProbeResult> {
  const base = {
    scenario: scenario.name,
    faultPolicy: scenario.faultPolicy,
    runbook: scenario.runbook,
    expectedStatus: scenario.expect,
  };
  try {
    const { crId, observedStatus } = await driveCr(apiUrl, scenario);

    const inv = await apiGet<{ data: { violations: InvariantViolation[] } }>(
      apiUrl,
      `/api/debug/invariants/${crId}`,
    );

    return {
      ...base,
      drivenCrId: crId,
      observedStatus,
      invariantsByCr: [{ crId, violations: inv.data.violations }],
    };
  } catch (error) {
    return {
      ...base,
      invariantsByCr: [],
      error: errorMessage(error),
    };
  }
}

// K4 → K1 composition: enrich the failure report with the read-only triage
// verdict for the driven CR. Best-effort — never blocks the issue.
async function triageBody(apiUrl: URL, verdict: ReliabilityVerdict): Promise<string> {
  const crId = verdict.violations.find((v) => v.changeRequestId)?.changeRequestId;
  if (!crId) return '';
  try {
    const r = await apiGet<{
      data: { verdict: { severity: string; summary: string; suspectedComponent: string } };
    }>(apiUrl, `/api/debug/triage/${crId}`);
    const v = r.data.verdict;
    return `\n\n**K1 triage (CR ${crId}):** [${v.severity}] ${v.summary} (component: ${v.suspectedComponent})`;
  } catch {
    return '';
  }
}

async function fileIssue(apiUrl: URL, verdict: ReliabilityVerdict): Promise<void> {
  const triage = await triageBody(apiUrl, verdict);
  const body = [
    `The reliability agent drove a workload through scenario **${verdict.scenario}** on the disposable e2e stack and it did NOT survive cleanly (${verdict.outcome}).`,
    '',
    `- fault policy: \`${verdict.faultPolicy}\``,
    `- ${verdict.note}`,
    '',
    ...(verdict.violations.length > 0
      ? [
          '**Violations:**',
          ...verdict.violations.map((v) => {
            const crSuffix = v.changeRequestId === null ? '' : ` (CR ${v.changeRequestId})`;
            return `- [${v.invariant}] ${v.message}${crSuffix}`;
          }),
        ]
      : []),
    triage,
  ].join('\n');
  runTool('gh', [
    'issue',
    'create',
    '--title',
    `reliability: ${verdict.scenario} did not survive the fault (${verdict.outcome})`,
    '--body',
    body,
    '--label',
    'reliability',
  ]);
}

interface Args {
  scenario?: string;
  stage: boolean;
  fileIssues: boolean;
}

function parseArgs(argv: string[]): Args {
  const rest = argv.slice(2);
  const sIdx = rest.indexOf('--scenario');
  const scenario = sIdx === -1 ? undefined : rest[sIdx + 1];
  return {
    ...(scenario ? { scenario } : {}),
    stage: !rest.includes('--no-stage'),
    fileIssues: rest.includes('--file-issues'),
  };
}

function icon(outcome: ReliabilityVerdict['outcome']): string {
  if (outcome === 'healed') return '✓ healed';
  if (outcome === 'failed') return '✗ FAILED';
  return '~ inconclusive';
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv);
  // The one line that makes this safe to run autonomously.
  const apiUrl = assertE2eTarget(process.env['RELIABILITY_API_URL'] ?? 'http://localhost:4600');

  const scenarios = args.scenario
    ? RELIABILITY_SCENARIOS.filter((s) => s.name === args.scenario)
    : RELIABILITY_SCENARIOS;
  if (scenarios.length === 0) {
    console.error(
      `unknown scenario "${args.scenario ?? ''}". Known: ${RELIABILITY_SCENARIOS.map((s) => s.name).join(', ')}`,
    );
    process.exit(1);
  }

  console.log(
    `Reliability agent → ${apiUrl.href} (${String(scenarios.length)} scenario(s), stage=${String(args.stage)})\n`,
  );
  const verdicts: ReliabilityVerdict[] = [];
  try {
    for (const scenario of scenarios) {
      console.log(`▶ ${scenario.name}: ${scenario.description}`);
      if (args.stage) {
        recreateApi(scenario.faultPolicy);
        await waitHealthy(apiUrl);
      }
      const verdict = evaluateProbe(await probe(apiUrl, scenario));
      verdicts.push(verdict);
      console.log(`  ${icon(verdict.outcome)} — ${verdict.note}`);
      if (verdict.outcome !== 'healed' && args.fileIssues) await fileIssue(apiUrl, verdict);
    }
  } finally {
    // Always return the stack to a clean state, even on a mid-run throw.
    if (args.stage) {
      console.log('\nResetting fault injection…');
      recreateApi('');
      await waitHealthy(apiUrl);
    }
  }

  const summary = summarizeRun(verdicts);
  console.log(
    `\n━━ reliability run: ${String(summary.healed)} healed / ${String(summary.failed)} failed / ${String(summary.inconclusive)} inconclusive (of ${String(summary.total)}) ━━`,
  );
  if (!summary.allHealed) {
    console.log('Not a clean pass:');
    for (const f of summary.notHealed) console.log(`  • ${f.scenario} [${f.outcome}] — ${f.note}`);
  }
  process.exit(summary.allHealed ? 0 : 1);
}

await main();
