// Repeatability loop (_plans/five-signal-design-triage.md, Phase 0; extended to review activities
// and recorded rounds by _plans/design-review-rework/verified-review-cycle.md, 0.4) — run ONE
// activity N times against the SAME input and see whether it answers the same way.
//
// Two modes.
//
// By record — re-run exactly what one recorded round saw:
//
//   pnpm repeat:test -- --record <activity_records id or its first 8+ hex> [--runs 5]
//   pnpm repeat:test -- --record <id> --dry          # rebuild and hash the input twice, no model
//   pnpm repeat:test -- --record <id> --accept-drift systemPrompt.hash,template
//
//   The record's input (`inputData`: parameters, failed list, reviewed deliveries…) is re-executed
//   through the real executor against a scratch copy of this stack's database rewound to the moment
//   the record was inserted (`repeat-record-sandbox.ts`: every row the CR wrote from then on taken
//   out, its state projection put back from the CR store's outbox as it stood at the record's end
//   (or, for a round from before the store's export, the `state.json` its own delivery committed),
//   its run and status as they were), and a git sandbox whose CR worktree sits at the record's
//   `head_at_start`, the CR branch there on its origin too. Each execution gets a fresh database
//   and a fresh sandbox, in a process of its own (`repeat-record-child.ts`). The stack's own
//   database, repositories, origin, Redis streams and Temporal runs are never written.
//
//   Before any model runs, the rebuilt input is checked against what the round recorded about its
//   own (head, inputData, caps, the system prompt's hash and template, the bytes of each section of
//   the user message). A difference refuses the measurement unless it is accepted by name with
//   `--accept-drift` (`sections` accepts every `section:*`); the report lists what was accepted.
//   The input is hashed (system prompt, user message, the rest of the context, the agent, the
//   worktree, the CR row and its state projection, the executor input): two dry passes must agree,
//   and every repetition must hash to the same value or it is refused before its model is called.
//   A Null agent, a non-headless agent, or a replayed/scripted process is refused as a measurement.
//
// By CR — the original routing loop, against the CR's CURRENT state:
//
//   pnpm repeat:test -- --activity design_triage --cr CR-42
//   pnpm repeat:test -- --activity design_triage --cr <uuid> --runs 7
//   pnpm repeat:test -- --activity design_triage --cr CR-42 --agent qwen-headless
//   pnpm repeat:test -- --activity design_triage --cr CR-42 --reset-rogo
//
// Both modes compare a review activity's verdict and EVERY `upstreamConformance` row's assessment,
// and print each obligation's agreement (agreeing runs / runs) beside the verdict's; a routing
// activity compares its declared routing fields.
//
// Verdict is the LAST LINE (JSON); exit 0 = PASS. Same contract as cr:test and assess:test. PASS
// means every run finished AND every compared field (for a review: the verdict and every
// obligation) is unanimous.
//
// Dev-only, runs inside the api container (`pnpm repeat:test` execs it there).

/* eslint-disable security/detect-non-literal-fs-filename -- operator-supplied CR + report paths, sandbox paths under DATA_DIR */

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { cp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { PrismaClient } from '@prisma/client';
import { crStateSchema } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { getActivityAssignmentService } from '../src/agent-execution/core/ports/ActivityAssignmentService.port.js';
import { getAgentService } from '../src/agent-execution/core/ports/AgentService.port.js';
import { crDocsDirRel, crKey } from '../src/change-requests/core/deliverables/layout.js';
import { crChangeSchema } from '../src/change-requests/core/domain/cr-store/changes.js';
import { progressAfter } from '../src/change-requests/core/domain/cr-store/progress-history.js';
import type { ExecuteActivityInput } from '../src/change-requests/core/domain/inputs.js';
import { barePath, worktreePath } from '../src/change-requests/core/domain/worktree-layout.js';
import { getActivityCatalog } from '../src/change-requests/core/ports/ActivityCatalog.port.js';
import { getActivityExecutor } from '../src/change-requests/core/ports/ActivityExecutor.port.js';
import { assertCrState } from '../src/change-requests/core/state/assert.js';
import { statusOf } from '../src/change-requests/core/state/status.js';
import {
  type InfrastructureHandles,
  wireInfrastructurePorts,
} from '../src/infrastructure/wiring.js';
import { canonicalJson, shortDigest } from '../src/shared/core/domain/content-digest.js';
import type { ChangeRequest } from '../src/shared/core/domain/types.js';
import {
  type FidelityCheck,
  fidelityChecks,
  figure,
  type InputFingerprint,
  movedComponents,
  type ReviewAgreement,
  type ReviewReading,
  recordedExecutionInput,
  reviewAgreementOf,
  reviewReadingOf,
  standInReason,
  unacceptedDrift,
} from './repeat-record.js';
import type { ChildResult, ChildSpec } from './repeat-record-child.js';
import {
  branchConfigOf,
  branchTipAt,
  clientFor,
  cloneDatabase,
  createCopy,
  databaseUrl,
  dropDatabase,
  freshSandbox,
  hasCommit,
  overlayDocuments,
  preparePristine,
  type RewindReport,
  readAtCommit,
  rewind,
  type SandboxLayout,
  scratchName,
} from './repeat-record-sandbox.js';

// ── what "the same answer" means, per activity ─────────────────────────────
//
// `compare` is the routing the workflow branches on — the fields whose
// instability IS the defect. `report` is everything else worth reading when
// they disagree; it never decides the verdict. A review activity (catalog role
// `reviewer`) needs no entry: its verdict and every obligation row are compared.

interface FieldSpec {
  // Top-level `outputData` keys the contract hoists for routing.
  compare: string[];
  // Extra facts pulled out of the payload, for the report only.
  report: (payload: Record<string, unknown>) => Record<string, unknown>;
}

const SPECS = new Map<string, FieldSpec>([
  [
    'design_triage',
    {
      compare: ['depth', 'rigorFloor', 'assuranceLevel'],
      report: (p) => {
        const verdict = obj(p['verdict']);
        const questions = obj(p['questions']);
        return {
          confidence: verdict['confidence'],
          reason: verdict['reason'],
          riskKinds: sorted(arr(p['risks']).map((r) => str(obj(r)['kind']))),
          readings: arr(obj(p['rigor'])['readings']).map(
            (r) => `${str(obj(r)['area'])}=${str(obj(r)['rigor'])}`,
          ),
          mustCover: arr(p['mustCover']).length,
          requiredAnalyses: arr(p['requiredAnalyses']).map((a) => str(obj(a)['kind'])),
          forRequester: arr(questions['forRequester']).length,
          scopeProposal: obj(p['scopeProposal'])['verb'] ?? null,
        };
      },
    },
  ],
]);

function obj(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}
function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function str(value: unknown): string {
  return typeof value === 'string' ? value : String(value);
}
function sorted(values: string[]): string[] {
  return values.toSorted((a, b) => a.localeCompare(b));
}

// ── cli ────────────────────────────────────────────────────────────────────

interface CommonArgs {
  runs: number;
  compare: string[] | undefined;
  out: string | undefined;
}

interface CrArgs extends CommonArgs {
  mode: 'cr';
  activity: string;
  cr: string;
  agent: string | undefined;
  resetRogo: boolean;
}

interface RecordArgs extends CommonArgs {
  mode: 'record';
  record: string;
  dry: boolean;
  acceptDrift: string[];
  // The repository whose `_rogo/` replaces the round's in each sandbox (verified-review-cycle 4.6:
  // the recorded round, judged on today's documents); null: the round's own.
  documentsFrom: string | null;
  keep: boolean;
  redisDb: number;
  temporal: string;
}

type Args = CrArgs | RecordArgs;

const USAGE =
  'Usage: repeat:test -- --record <activity_records id> [--runs 5] [--dry] [--accept-drift a,b]\n' +
  '                      [--documents-from <repo dir>]\n' +
  '                      [--keep] [--redis-db 9] [--temporal temporal:7233] [--out <file>]\n' +
  '       repeat:test -- --activity <type> --cr <uuid|CR-42> [--runs 5] [--agent <name>]\n' +
  '                      [--compare depth,rigorFloor] [--reset-rogo] [--out <file>]';

function parse(): Args {
  const { values } = parseArgs({
    // pnpm 11 forwards script arguments only after a `--`, and that `--`
    // reaches us verbatim through `docker compose exec … tsx`; parseArgs would
    // otherwise stop at it and reject `--activity` as a stray positional
    // (same reason as cr-test.ts).
    args: process.argv.slice(2).filter((arg) => arg !== '--'),
    options: {
      activity: { type: 'string' },
      cr: { type: 'string' },
      record: { type: 'string' },
      runs: { type: 'string' },
      agent: { type: 'string' },
      compare: { type: 'string' },
      'reset-rogo': { type: 'boolean' },
      dry: { type: 'boolean' },
      'accept-drift': { type: 'string' },
      'documents-from': { type: 'string' },
      keep: { type: 'boolean' },
      'redis-db': { type: 'string' },
      temporal: { type: 'string' },
      out: { type: 'string' },
    },
  });
  const runs = Number(values.runs ?? '5');
  if (!Number.isInteger(runs) || runs < 2) {
    console.error(`--runs must be an integer >= 2 (got ${String(values.runs)})`);
    process.exit(2);
  }
  const compare = values.compare?.split(',').map((field) => field.trim());
  if (values.record !== undefined) {
    if (values.activity !== undefined || values.cr !== undefined || values.agent !== undefined) {
      console.error(
        '--record runs the recorded activity, CR and agent — --activity, --cr and --agent do not apply',
      );
      process.exit(2);
    }
    const redisDb = Number(values['redis-db'] ?? '9');
    if (!Number.isInteger(redisDb) || redisDb < 2 || redisDb > 15) {
      console.error("--redis-db must be an integer from 2 to 15 (0 is the stack's, 1 develop's)");
      process.exit(2);
    }
    return {
      mode: 'record',
      record: values.record,
      runs,
      compare,
      out: values.out,
      dry: values.dry === true,
      acceptDrift:
        values['accept-drift']
          ?.split(',')
          .map((name) => name.trim())
          .filter((name) => name !== '') ?? [],
      documentsFrom: values['documents-from'] ?? null,
      keep: values.keep === true,
      redisDb,
      temporal: values.temporal ?? 'temporal:7233',
    };
  }
  if (values.activity === undefined || values.cr === undefined) {
    console.error(USAGE);
    process.exit(2);
  }
  return {
    mode: 'cr',
    activity: values.activity,
    cr: values.cr,
    runs,
    agent: values.agent,
    compare,
    resetRogo: values['reset-rogo'] === true,
    out: values.out,
  };
}

function now(): string {
  return new Date().toISOString().slice(11, 19);
}
function log(line: string): void {
  console.log(`${now()} ${line}`);
}

function verdict(code: 'PASS' | 'FAIL', detail: Record<string, unknown>): never {
  console.log(JSON.stringify({ verdict: code, ...detail }));
  process.exit(code === 'PASS' ? 0 : 1);
}

// ── comparing runs ─────────────────────────────────────────────────────────

interface Compared {
  // Routing fields, by name (a Map: the names come from the command line).
  fields: Map<string, unknown>;
  // A review run's answers; null for a routing activity or a run with no reading.
  review: ReviewReading | null;
}

function comparedOf(compare: readonly string[], review: boolean, outputData: unknown): Compared {
  const output = new Map(Object.entries(obj(outputData)));
  return {
    fields: new Map(compare.map((field) => [field, output.get(field) ?? null])),
    review: review ? reviewReadingOf(outputData) : null,
  };
}

function distributionOf(values: readonly unknown[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) {
    const key = JSON.stringify(value ?? null);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function shownDistribution(counts: Map<string, number>): string {
  return [...counts.entries()]
    .toSorted((a, b) => b[1] - a[1])
    .map(([value, count]) => `${value} ×${String(count)}`)
    .join('   ');
}

// Prints every compared field's distribution; returns the fields that were not unanimous.
function printFieldDistributions(compare: readonly string[], rows: readonly Compared[]): string[] {
  const unstable: string[] = [];
  for (const field of compare) {
    const counts = distributionOf(rows.map((row) => row.fields.get(field)));
    if (counts.size > 1) unstable.push(field);
    console.log(`${counts.size > 1 ? '✗' : '✓'} ${field.padEnd(16)} ${shownDistribution(counts)}`);
  }
  return unstable;
}

function fieldDistributionsJson(
  compare: readonly string[],
  rows: readonly Compared[],
): Record<string, unknown> {
  return Object.fromEntries(
    compare.map((field) => [
      field,
      Object.fromEntries(distributionOf(rows.map((row) => row.fields.get(field)))),
    ]),
  );
}

// The review's agreement, printed: the verdict and the gate's decision first, then every
// obligation with its figure (agreeing runs / runs), its answers and what the recorded round said.
// Returns the unstable names (`verdict`, `decision`, `obligation:<id>`).
function printReviewAgreement(agreement: ReviewAgreement): string[] {
  const unstable: string[] = [];
  const line = (
    name: string,
    a: { agreeing: number; runs: number; distribution: Record<string, number> },
    recorded: string | null,
  ): void => {
    const ok = a.agreeing === a.runs;
    const shown = Object.entries(a.distribution)
      .map(([value, count]) => `${value} ×${String(count)}`)
      .join('  ');
    console.log(
      `${ok ? '✓' : '✗'} ${name.padEnd(44)} ${figure(a).padStart(5)}  ${shown}` +
        (recorded === null ? '' : `   (recorded: ${recorded})`),
    );
  };
  line('verdict', agreement.verdict, agreement.verdict.recorded);
  if (agreement.verdict.agreeing !== agreement.verdict.runs) unstable.push('verdict');
  line('decision', agreement.decision, agreement.decision.recorded);
  if (agreement.decision.agreeing !== agreement.decision.runs) unstable.push('decision');
  console.log(
    `  obligations: ${String(agreement.unanimousObligations)}/${String(agreement.obligations.length)} unanimous`,
  );
  for (const o of agreement.obligations) {
    line(`  ${o.obligationId}`, o, o.recorded);
    if (o.agreeing !== o.runs) unstable.push(`obligation:${o.obligationId}`);
  }
  return unstable;
}

function reviewAgreementJson(agreement: ReviewAgreement): Record<string, unknown> {
  return {
    verdict: { ...agreement.verdict, figure: figure(agreement.verdict) },
    decision: { ...agreement.decision, figure: figure(agreement.decision) },
    unanimousObligations: agreement.unanimousObligations,
    obligations: agreement.obligations.map((o) => ({ ...o, figure: figure(o) })),
  };
}

function readingJson(reading: ReviewReading | null): Record<string, unknown> | null {
  return reading === null
    ? null
    : {
        verdict: reading.verdict,
        decision: reading.decision,
        obligations: Object.fromEntries(reading.obligations),
      };
}

// ══ by CR: the original loop against the CR's current state ════════════════

// ── the context digest ─────────────────────────────────────────────────────
//
// A routing activity reads the CR worktree, and it also WRITES into it
// (rendered docs, proposed decisions). So "same context" is a claim to be
// checked, not assumed: the digest covers every `_rogo` path with its size,
// which is what moves when a previous run left something behind.

interface ContextDigest {
  digest: string;
  files: number;
}

function rogoDigest(worktree: string): ContextDigest {
  const root = path.join(worktree, '_rogo');
  if (!existsSync(root)) return { digest: 'no-_rogo', files: 0 };
  const entries: string[] = [];
  const walk = (dir: string): void => {
    const listing = readdirSync(dir, { withFileTypes: true }).toSorted((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of listing) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      entries.push(`${path.relative(root, full)}:${String(statSync(full).size)}`);
    }
  };
  walk(root);
  return {
    digest: shortDigest(entries.join('\n'), 16),
    files: entries.length,
  };
}

// Restore `_rogo` byte-for-byte between runs, from a copy taken before the
// first one.
//
// NOT git: `_rogo` is gitignored in a target repo (it is Rogo's own tree, not
// the project's source), so `checkout --` restores nothing and `clean -fd`
// removes nothing — the first cut of this harness did both, swallowed their
// errors, and reported five different context digests while claiming to have
// reset. A copy has no such ambiguity, and 200-odd files is nothing to copy.
//
// Scoped to that one directory on purpose: everything else in the worktree,
// including the change under construction, is left exactly alone.
async function snapshotRogo(worktree: string): Promise<string | null> {
  const source = path.join(worktree, '_rogo');
  if (!existsSync(source)) return null;
  const snapshot = path.join(os.tmpdir(), `rogo-repeat-${randomUUID()}`);
  await cp(source, snapshot, { recursive: true });
  return snapshot;
}

async function restoreRogo(worktree: string, snapshot: string): Promise<void> {
  const target = path.join(worktree, '_rogo');
  await rm(target, { recursive: true, force: true });
  await cp(snapshot, target, { recursive: true });
}

interface RunRow {
  run: number;
  status: string;
  seconds: number;
  compared: Compared;
  reported: Record<string, unknown>;
  contextDigest: string;
  contextFiles: number;
  outputData: unknown;
  error?: string;
}

interface CrPlan {
  args: CrArgs;
  compare: string[];
  review: boolean;
  spec: FieldSpec | undefined;
}

async function runOnce(plan: CrPlan, crId: string, run: number, context: ContextDigest) {
  const started = Date.now();
  let status = 'errored';
  let outputData: unknown = null;
  let error: string | undefined;

  try {
    const { result } = await getActivityExecutor().execute({
      correlationId: `repeat_${randomUUID()}`,
      activityType: plan.args.activity,
      changeRequestId: crId,
      // Its own step folder per run, so run N never overwrites run N-1's
      // trail — the disagreeing outputs are what gets read afterwards.
      stepId: `repeat-${String(run)}`,
    });
    status = result.status;
    outputData = result.outputData;
  } catch (error_) {
    error = errorMessage(error_);
  }
  const compared = comparedOf(plan.compare, plan.review, outputData);
  const reported = plan.spec === undefined ? {} : plan.spec.report(obj(obj(outputData)['payload']));

  const row: RunRow = {
    run,
    status,
    seconds: Math.round((Date.now() - started) / 1000),
    compared,
    reported,
    contextDigest: context.digest,
    contextFiles: context.files,
    outputData,
    ...(error !== undefined && { error }),
  };
  const shown = [
    ...plan.compare.map((field) => `${field}=${str(compared.fields.get(field))}`),
    ...(compared.review === null
      ? []
      : [
          `verdict=${String(compared.review.verdict)} obligations=${String(compared.review.obligations.size)}`,
        ]),
  ].join('  ');
  log(
    `run ${String(run)}/${String(plan.args.runs)} ${status} ${String(row.seconds)}s  ${shown}` +
      (error === undefined ? '' : `  ${error}`),
  );
  return row;
}

async function resolveChangeRequest(
  prisma: InfrastructureHandles['prisma'],
  reference: string,
): Promise<ChangeRequest> {
  const crNumber = /^(?:CR-)?(\d+)$/i.exec(reference)?.[1];
  const cr =
    crNumber === undefined
      ? await prisma.changeRequest.findUnique({ where: { id: reference } })
      : await prisma.changeRequest.findFirst({ where: { crNumber: Number(crNumber) } });
  if (cr === null) verdict('FAIL', { reason: `change request ${reference} not found` });
  return cr as unknown as ChangeRequest;
}

// The context a repeat measures against has to exist before the first run:
// design triage reads the assessment as prior output, so a CR that never ran
// intake has nothing fixed to repeat against.
async function assertContextExists(
  prisma: InfrastructureHandles['prisma'],
  cr: ChangeRequest,
  activity: string,
): Promise<void> {
  if (activity !== 'design_triage') return;
  const intake = await prisma.activityRecord.findFirst({
    where: { changeRequestId: cr.id, activityType: 'request_intake', status: 'success' },
    select: { id: true },
  });
  if (intake === null) {
    verdict('FAIL', {
      reason:
        `CR-${String(cr.crNumber)} has no succeeded request_intake record — design triage reads ` +
        'the assessment as prior output, so there is no fixed context to repeat against',
    });
  }
}

// Agent names are COMPUTED from harness/mode/model/effort (`agent-name.ts`),
// never typed by hand, so a miss lists what the stack actually has rather than
// leaving the operator to guess the slug.
async function pinAgent(activity: string, crId: string, name: string): Promise<void> {
  const agent = await getAgentService().findByName(name);
  if (agent === null) {
    const { data } = await getAgentService().list({ limit: 100 });
    verdict('FAIL', {
      reason: `agent "${name}" not found`,
      available: data.filter((a) => a.isActive).map((a) => a.name),
    });
  }
  await getActivityAssignmentService().upsert({
    activityType: activity,
    agentId: agent.id,
    scopeLevel: 'change_request',
    scopeId: crId,
  });
  log(`pin ${activity} → ${agent.name} (this CR only)`);
}

async function runAll(plan: CrPlan, crId: string, worktree: string): Promise<RunRow[]> {
  // Taken before the first run, so every later run starts from what run 1 saw.
  const snapshot = plan.args.resetRogo ? await snapshotRogo(worktree) : null;
  if (plan.args.resetRogo && snapshot === null) {
    verdict('FAIL', { reason: `--reset-rogo was asked for, but ${worktree}/_rogo does not exist` });
  }
  const rows: RunRow[] = [];
  for (let run = 1; run <= plan.args.runs; run++) {
    if (snapshot !== null && run > 1) await restoreRogo(worktree, snapshot);
    rows.push(await runOnce(plan, crId, run, rogoDigest(worktree)));
  }
  if (snapshot !== null) await rm(snapshot, { recursive: true, force: true });
  return rows;
}

async function crPlanOf(args: CrArgs): Promise<CrPlan> {
  const activity = await getActivityCatalog().findByType(args.activity);
  if (activity === null) verdict('FAIL', { reason: `activity ${args.activity} not found` });
  const spec = SPECS.get(args.activity);
  const review = activity.role === 'reviewer';
  const compare = args.compare ?? spec?.compare ?? [];
  // No silent fallback: an activity with no declared routing fields that is not a review has to
  // be told which ones matter, or the run would "pass" by comparing nothing.
  if (compare.length === 0 && !review) {
    verdict('FAIL', {
      reason:
        `no compare fields are declared for activity "${args.activity}" and it is not a review — ` +
        `pass --compare <field,field> (known: ${[...SPECS.keys()].join(', ')})`,
    });
  }
  return { args, compare, review, spec };
}

async function measureByCr(args: CrArgs, handles: InfrastructureHandles): Promise<never> {
  const prisma = handles.prisma;
  const plan = await crPlanOf(args);
  const cr = await resolveChangeRequest(prisma, args.cr);
  await assertContextExists(prisma, cr, args.activity);

  const repo = await prisma.repository.findUnique({ where: { id: cr.repositoryId } });
  if (repo === null) verdict('FAIL', { reason: `repository ${cr.repositoryId} not found` });
  const repoRoot = repo.clonePath ?? path.posix.join('repos', repo.id);
  const worktree = worktreePath(
    process.env['SOURCE_ROOT'] ?? '/data/rogo/source',
    repoRoot,
    crKey(cr.crNumber, cr.slug),
  );

  log(`CR-${String(cr.crNumber)} "${cr.title}" · ${args.activity} · ${String(args.runs)} runs`);
  log(`worktree ${worktree}`);
  log(
    `comparing: ${[...plan.compare, ...(plan.review ? ['verdict', 'every upstreamConformance row'] : [])].join(', ')}`,
  );
  if (args.agent !== undefined) await pinAgent(args.activity, cr.id, args.agent);

  const rows = await runAll(plan, cr.id, worktree);

  console.log('');
  const unstable = printFieldDistributions(
    plan.compare,
    rows.map((row) => row.compared),
  );
  let agreement: ReviewAgreement | null = null;
  if (plan.review) {
    agreement = reviewAgreementOf(
      rows.map((row) => row.compared.review),
      null,
    );
    unstable.push(...printReviewAgreement(agreement));
  }
  // `success` is the AgentStatus vocabulary (agent.ts) — the same word the
  // record stores; anything else is a run that did not produce a verdict.
  const failed = rows.filter((row) => row.status !== 'success');
  const digests = [...new Set(rows.map((row) => row.contextDigest))];
  if (digests.length > 1) {
    console.log(
      `✗ context drifted across runs (${String(digests.length)} distinct _rogo digests) — ` +
        're-run with --reset-rogo',
    );
  }

  const distributions = fieldDistributionsJson(
    plan.compare,
    rows.map((row) => row.compared),
  );
  const out = args.out ?? `/tmp/rogo-repeat-${args.activity}-${String(Date.now())}.json`;
  writeFileSync(
    out,
    JSON.stringify(
      {
        activity: args.activity,
        changeRequest: `CR-${String(cr.crNumber)}`,
        runs: args.runs,
        compare: plan.compare,
        distributions,
        ...(agreement !== null && { review: reviewAgreementJson(agreement) }),
        contextDigests: digests,
        rows: rows.map((row) => ({
          ...row,
          compared: Object.fromEntries(row.compared.fields),
          review: readingJson(row.compared.review),
        })),
      },
      null,
      2,
    ),
    'utf8',
  );
  log(`report ${out}`);

  const reasons = [
    ...(failed.length > 0 ? [`${String(failed.length)} run(s) did not succeed`] : []),
    ...(unstable.length > 0 ? [`unstable: ${unstable.join(', ')}`] : []),
    ...(digests.length > 1 ? ['context drifted between runs'] : []),
  ];
  verdict(reasons.length === 0 ? 'PASS' : 'FAIL', {
    activity: args.activity,
    changeRequest: `CR-${String(cr.crNumber)}`,
    runs: args.runs,
    distributions,
    ...(agreement !== null && {
      verdictAgreement: figure(agreement.verdict),
      obligationsUnanimous: `${String(agreement.unanimousObligations)}/${String(agreement.obligations.length)}`,
    }),
    report: out,
    ...(reasons.length > 0 && { reasons }),
  });
}

// ══ by record: re-run exactly what one recorded round saw ══════════════════

const API_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHILD_SCRIPT = path.join(API_DIR, 'scripts', 'repeat-record-child.ts');

interface TargetRow {
  id: string;
  change_request_id: string;
  activity_type: string;
  phase_id: string | null;
  attempt_number: number;
  input_data: unknown;
  output_data: unknown;
  trigger: unknown;
  head_at_start: string | null;
  delivered_sha: string | null;
  caps: unknown;
  status: string;
  run_id: string | null;
  created_at: Date;
  deploy_sha: string | null;
}

interface Target {
  record: TargetRow;
  cr: {
    id: string;
    crNumber: number;
    slug: string;
    title: string;
    repositoryId: string;
    featureBranchName: string | null;
    targetBranch: string;
  };
  repo: { id: string; name: string; clonePath: string | null };
  // The progress the round ran under as the CR store held it when the record finished: folded
  // from the outbox's applied changes (one-cr-store 9.5); null for a change request whose progress
  // came in before the outbox did — its round's own commit then carries a `state.json`.
  storedProgress: RoundState | null;
  role: string;
  sessions: {
    harness: string | null;
    model: string | null;
    status: string;
    prompt_hash: string | null;
    template_sha: string | null;
    prompt_bytes: unknown;
  }[];
}

async function loadTarget(live: PrismaClient, reference: string): Promise<Target> {
  if (!/^[0-9a-f-]{8,36}$/i.test(reference))
    verdict('FAIL', { reason: `--record ${reference} is not an activity record id or its prefix` });
  const records = await live.$queryRawUnsafe<TargetRow[]>(
    `SELECT id::text, change_request_id::text, activity_type, phase_id::text, attempt_number,
            input_data, output_data, trigger, head_at_start, delivered_sha, caps, status,
            run_id::text, created_at, deploy_sha
       FROM change_requests.activity_records WHERE id::text LIKE $1 LIMIT 2`,
    `${reference.toLowerCase()}%`,
  );
  const [record, another] = records;
  if (record === undefined || another !== undefined)
    verdict('FAIL', {
      reason:
        record === undefined
          ? `no activity record ${reference} in this stack's database`
          : `${reference} names more than one activity record — give more of the id`,
    });

  const cr = await live.changeRequest.findUnique({ where: { id: record.change_request_id } });
  if (cr === null)
    verdict('FAIL', { reason: `change request ${record.change_request_id} not found` });
  const repo = await live.repository.findUnique({ where: { id: cr.repositoryId } });
  if (repo === null) verdict('FAIL', { reason: `repository ${cr.repositoryId} not found` });
  const [activity] = await live.$queryRawUnsafe<{ role: string }[]>(
    'SELECT role FROM change_requests.activities WHERE activity_type = $1',
    record.activity_type,
  );
  const sessions = await live.$queryRawUnsafe<Target['sessions']>(
    `SELECT harness, model, status, prompt_hash, template_sha, metadata->'promptBytes' AS prompt_bytes
       FROM agent_execution.agent_sessions WHERE activity_record_id = $1::uuid ORDER BY started_at`,
    record.id,
  );
  return {
    record,
    storedProgress: await storedProgressOf(live, record),
    cr: {
      id: cr.id,
      crNumber: cr.crNumber,
      slug: cr.slug,
      title: cr.title,
      repositoryId: cr.repositoryId,
      featureBranchName: cr.featureBranchName,
      targetBranch: cr.targetBranch,
    },
    repo: { id: repo.id, name: repo.name, clonePath: repo.clonePath },
    role: activity?.role ?? 'unknown',
    sessions,
  };
}

interface RecordedExecution {
  agentId: string | null;
  harness: string | null;
  mode: string | null;
  model: string | null;
  effort: string | null;
}

function recordedExecutionOf(inputData: unknown): RecordedExecution {
  const execution = new Map(Object.entries(obj(obj(inputData)['execution'])));
  const text = (key: string): string | null => {
    const value = execution.get(key);
    return typeof value === 'string' ? value : null;
  };
  return {
    agentId: text('agentId'),
    harness: text('harness'),
    mode: text('mode'),
    model: text('model'),
    effort: text('effort'),
  };
}

// The round's progress from the CR store's outbox: every change applied up to the record's end, in
// version order, folded (`progressAfter`). Null when a change no longer parses or the history holds
// no whole progress to start from.
async function storedProgressOf(live: PrismaClient, record: TargetRow): Promise<RoundState | null> {
  const rows = await live.$queryRawUnsafe<{ change: unknown }[]>(
    `SELECT o.change FROM change_requests.cr_outbox o
       JOIN change_requests.activity_records r ON r.id = $2::uuid
      WHERE o.cr_id = $1::uuid AND o.version IS NOT NULL
        AND o.at <= coalesce(r.completed_at, now())
      ORDER BY o.version`,
    record.change_request_id,
    record.id,
  );
  const changes = rows.map((row) => crChangeSchema.safeParse(row.change));
  if (changes.some((parsed) => !parsed.success)) return null;
  const state = progressAfter(changes.flatMap((parsed) => (parsed.success ? [parsed.data] : [])));
  if (state === null) return null;
  return {
    source: `the CR store's outbox up to the record's end (seq ${String(state.seq)})`,
    state,
    generation: state.generation,
    seq: state.seq,
    status: statusOf(state),
  };
}

// The progress the round ran under: the CR store's (above) when its history holds it, else the
// `state.json` a delivery from before the store's export committed (one-cr-store 9.5: no delivery
// writes one now) — its own delivery's (written from the projection while the record ran), else the
// one at its head (the projection when the step before it delivered). Refused when none parses as
// today's state.
interface RoundState {
  source: string;
  state: unknown;
  generation: number;
  seq: number;
  status: string;
}

async function roundState(
  pristine: string,
  target: Target,
): Promise<RoundState | { tried: string[] }> {
  if (target.storedProgress !== null) return target.storedProgress;
  const rel = `${crDocsDirRel(target.cr.crNumber, target.cr.slug)}/state.json`;
  const delivered = target.record.delivered_sha;
  const head = target.record.head_at_start;
  const candidates: { source: string; sha: string | null }[] = [
    { source: `delivered ${delivered ?? '-'}`, sha: delivered },
    { source: `head ${head ?? '-'}`, sha: head },
  ];
  const tried: string[] = [];
  for (const candidate of candidates) {
    if (candidate.sha === null) continue;
    const text = await readAtCommit(pristine, candidate.sha, rel);
    const found =
      text === null
        ? { why: `${candidate.source}: no ${rel}` }
        : stateFromExport(text, candidate, target);
    if (!('why' in found)) return found;
    tried.push(found.why);
  }
  return { tried };
}

// One `state.json` export as the round's state, or why it is not: the delivered commit's export
// must be this record's own (a head's belongs to the step before, and says so), and its state must
// parse as today's.
function stateFromExport(
  text: string,
  candidate: { source: string; sha: string | null },
  target: Target,
): RoundState | { why: string } {
  const exported = obj(JSON.parse(text) as unknown);
  const delivery = obj(exported['delivery']);
  const exporter = str(delivery['activityRecordId']);
  if (candidate.sha === target.record.delivered_sha && exporter !== target.record.id)
    return { why: `${candidate.source}: exported by ${exporter}, not this record` };
  const parsed = crStateSchema.safeParse(exported['state']);
  if (!parsed.success) {
    const why = parsed.error.message.slice(0, 300);
    return { why: `${candidate.source}: the state does not parse as today's (${why})` };
  }
  assertCrState(parsed.data);
  return {
    source: `${candidate.source} (exported by ${exporter}, seq ${str(exported['seq'])})`,
    state: parsed.data,
    generation: Number(exported['generation']),
    seq: Number(exported['seq']),
    status: statusOf(parsed.data),
  };
}

interface Sandbox {
  dir: string;
  layout: SandboxLayout;
  clonePath: string;
  repoUrl: string;
}

function sandboxOf(target: Target, runId: string): Sandbox {
  const sourceRoot = process.env['SOURCE_ROOT'] ?? '/data/rogo/source';
  const dataDir = process.env['DATA_DIR'] ?? '/data/rogo';
  if (path.relative(sourceRoot, dataDir).startsWith('..'))
    verdict('FAIL', {
      reason: `DATA_DIR ${dataDir} is not under SOURCE_ROOT ${sourceRoot} — the sandbox clone must be both`,
    });
  if (target.repo.clonePath === null)
    verdict('FAIL', { reason: `repository ${target.repo.name} has no clone path` });
  if (target.cr.featureBranchName === null)
    verdict('FAIL', { reason: `CR-${String(target.cr.crNumber)} has no feature branch` });
  const dir = path.join(dataDir, 'repeat', runId);
  const clonePath = path.relative(sourceRoot, path.join(dir, 'src', target.repo.clonePath));
  const origin = path.join(dir, 'origin.git');
  const pristine = path.join(dir, 'pristine.git');
  return {
    dir,
    clonePath,
    repoUrl: `file://${origin}`,
    layout: {
      pristine,
      origin,
      bare: barePath(sourceRoot, clonePath),
      worktree: worktreePath(sourceRoot, clonePath, crKey(target.cr.crNumber, target.cr.slug)),
      branch: target.cr.featureBranchName,
      head: target.record.head_at_start ?? '',
      targetBranch: target.cr.targetBranch,
      // Filled once the pristine copy exists.
      targetTip: null,
      branchConfig: {},
    },
  };
}

function childEnv(args: RecordArgs, database: string): NodeJS.ProcessEnv {
  const live = process.env['DATABASE_URL'] ?? '';
  const redis = new URL(process.env['REDIS_URL'] ?? 'redis://redis:6379');
  redis.pathname = `/${String(args.redisDb)}`;
  return {
    ...process.env,
    DATABASE_URL: databaseUrl(live, database),
    // Its own Redis streams: an event the run publishes reaches no consumer of the stack's.
    REDIS_URL: redis.toString(),
    // Never the Temporal that carries a copied production's runs (`temporal-copy`).
    TEMPORAL_ADDRESS: args.temporal,
    NODE_OPTIONS: '',
  };
}

async function runChild(
  args: RecordArgs,
  sandbox: Sandbox,
  name: string,
  spec: Omit<ChildSpec, 'resultPath'>,
): Promise<{ result: ChildResult; logPath: string }> {
  const specPath = path.join(sandbox.dir, `${name}.spec.json`);
  const resultPath = path.join(sandbox.dir, `${name}.result.json`);
  const logPath = path.join(sandbox.dir, `${name}.log`);
  writeFileSync(specPath, JSON.stringify({ ...spec, resultPath }, null, 2), 'utf8');
  const fd = openSync(logPath, 'w');
  try {
    const child = spawn(process.execPath, [...process.execArgv, CHILD_SCRIPT, specPath], {
      cwd: API_DIR,
      env: childEnv(args, scratchName(runIdOf(sandbox), name)),
      stdio: ['ignore', fd, fd],
    });
    const code = await new Promise<number | null>((resolve, reject) => {
      child.on('error', reject);
      child.on('exit', (exitCode) => {
        resolve(exitCode);
      });
    });
    if (!existsSync(resultPath)) {
      return {
        result: {
          outcome: 'failed',
          seconds: 0,
          error: `the run process exited ${String(code)} without a result — see ${logPath}`,
        },
        logPath,
      };
    }
    return { result: JSON.parse(readFileSync(resultPath, 'utf8')) as ChildResult, logPath };
  } finally {
    closeSync(fd);
  }
}

function runIdOf(sandbox: Sandbox): string {
  return path.basename(sandbox.dir);
}

function logTail(logPath: string, lines = 15): string {
  try {
    return readFileSync(logPath, 'utf8').trimEnd().split('\n').slice(-lines).join('\n');
  } catch {
    return '';
  }
}

// What a real run's sessions say about the model that answered, against the round's: a run that
// failed over to another harness or model, ran on a stand-in, or was sent another prompt than the
// one hashed is no repetition of the round.
function sessionProblems(result: ChildResult, recorded: RecordedExecution): string[] {
  const problems: string[] = [];
  const sessions = result.sessions ?? [];
  if (sessions.length === 0) return ['the run recorded no agent session'];
  for (const session of sessions) {
    const standIn = standInReason(
      { harness: session.harness, mode: 'headless', model: session.model },
      {},
    );
    if (standIn !== null) problems.push(`a session ran on a stand-in: ${standIn}`);
    if (session.harness !== recorded.harness || session.model !== recorded.model)
      problems.push(
        `a session ran ${String(session.harness)}/${String(session.model)}, the round ran ` +
          `${String(recorded.harness)}/${String(recorded.model)}`,
      );
    if (
      result.rebuilt !== undefined &&
      session.promptHash !== null &&
      session.promptHash !== result.rebuilt.promptHash
    )
      problems.push(
        `a session was sent system prompt ${session.promptHash}, not the hashed ${result.rebuilt.promptHash}`,
      );
    const sent = session.promptBytes;
    if (result.rebuilt !== undefined && sent !== null) {
      const hashed = result.rebuilt.promptBytes;
      if (
        sent.userMessage !== hashed.userMessage ||
        canonicalJson(sent.sections ?? {}) !== canonicalJson(hashed.sections ?? {})
      )
        problems.push('a session was sent a user message of other sizes than the hashed one');
    }
  }
  return problems;
}

interface RecordRunRow {
  run: number;
  outcome: ChildResult['outcome'];
  seconds: number;
  inputHash: string | null;
  status: string | null;
  measured: boolean;
  problems: string[];
  compared: Compared;
  sessions: ChildResult['sessions'];
  outputData: unknown;
  log: string;
}

function recordedRoundOf(target: Target): Parameters<typeof fidelityChecks>[0] {
  const session = target.sessions.toReversed().find((s) => s.prompt_hash !== null) ?? null;
  return {
    headAtStart: target.record.head_at_start,
    inputData: target.record.input_data,
    caps: target.record.caps,
    session:
      session === null
        ? null
        : {
            promptHash: session.prompt_hash,
            templateSha: session.template_sha,
            promptBytes: session.prompt_bytes ?? null,
          },
  };
}

function executionCheck(recorded: RecordedExecution, agent: ChildResult['agent']): FidelityCheck {
  const rebuilt =
    agent === undefined
      ? null
      : {
          agentId: agent.id,
          harness: agent.harness,
          mode: agent.mode,
          model: agent.model,
          effort: agent.effort,
        };
  return {
    name: 'execution',
    ok: canonicalJson(recorded) === canonicalJson(rebuilt),
    recorded,
    rebuilt,
  };
}

function isAccepted(check: FidelityCheck, accepted: readonly string[]): boolean {
  if (check.ok) return false;
  return (
    accepted.includes(check.name) ||
    (check.name.startsWith('section:') && accepted.includes('sections'))
  );
}

function fidelityDetail(check: FidelityCheck, accepted: boolean): string {
  if (check.ok)
    return typeof check.recorded === 'object' && check.recorded !== null
      ? ''
      : `  ${str(check.recorded)}`;
  const recorded = JSON.stringify(check.recorded).slice(0, 300);
  const rebuilt = JSON.stringify(check.rebuilt).slice(0, 300);
  const shown =
    check.differs === undefined
      ? `  recorded ${recorded}  rebuilt ${rebuilt}`
      : `  differs at ${check.differs.join(', ')}`;
  return accepted ? `${shown}  (accepted)` : shown;
}

function fidelityMark(check: FidelityCheck, accepted: boolean): string {
  if (check.ok) return '✓';
  return accepted ? '~' : '✗';
}

function printFidelity(checks: readonly FidelityCheck[], accepted: readonly string[]): void {
  console.log('');
  console.log('the rebuilt input against what the round recorded:');
  for (const check of checks) {
    const acceptedHere = isAccepted(check, accepted);
    console.log(
      `${fidelityMark(check, acceptedHere)} ${check.name.padEnd(28)}${fidelityDetail(check, acceptedHere)}`,
    );
  }
}

interface Conclusion {
  code: 'PASS' | 'FAIL';
  detail: Record<string, unknown>;
}

function fail(detail: Record<string, unknown>): Conclusion {
  return { code: 'FAIL', detail };
}

// Everything decided before anything is created: the record, its input, its agent.
interface RecordPlan {
  target: Target;
  review: boolean;
  compare: string[];
  input: ExecuteActivityInput;
  recordedExecution: RecordedExecution & { agentId: string };
  at: Date;
}

async function recordPlanOf(args: RecordArgs): Promise<RecordPlan> {
  const liveUrl = process.env['DATABASE_URL'];
  if (liveUrl === undefined) verdict('FAIL', { reason: 'DATABASE_URL is not set' });
  const live = clientFor(liveUrl);
  let target: Target;
  try {
    target = await loadTarget(live, args.record);
  } finally {
    await live.$disconnect();
  }
  const record = target.record;
  const review = target.role === 'reviewer';
  const compare = args.compare ?? SPECS.get(record.activity_type)?.compare ?? [];
  if (compare.length === 0 && !review)
    verdict('FAIL', {
      reason: `${record.activity_type} is not a review and declares no compare fields — pass --compare`,
    });
  const rebuilt = recordedExecutionInput(
    {
      id: record.id,
      changeRequestId: record.change_request_id,
      activityType: record.activity_type,
      phaseId: record.phase_id,
      attemptNumber: record.attempt_number,
      inputData: record.input_data,
      trigger: record.trigger,
      headAtStart: record.head_at_start,
    },
    `repeat_${randomUUID()}`,
  );
  if (!rebuilt.ok)
    verdict('FAIL', {
      reason: 'the record cannot be re-run as recorded',
      reasons: rebuilt.reasons,
    });
  const recordedExecution = recordedExecutionOf(record.input_data);
  const agentId = recordedExecution.agentId;
  if (agentId === null)
    verdict('FAIL', { reason: 'the record names no agent (inputData.execution.agentId)' });
  // A round that ran on a stand-in has no model answer to repeat; a dry pass may still check
  // that its input rebuilds.
  const standIn = standInReason(recordedExecution, process.env);
  if (standIn !== null && !args.dry)
    verdict('FAIL', { reason: `refused as a measurement: ${standIn}` });
  return {
    target,
    review,
    compare,
    input: rebuilt.value,
    recordedExecution: { ...recordedExecution, agentId },
    at: new Date(record.created_at),
  };
}

async function measureByRecord(args: RecordArgs): Promise<never> {
  const plan = await recordPlanOf(args);
  const liveUrl = process.env['DATABASE_URL'] ?? '';
  const runId = randomUUID().replaceAll('-', '').slice(0, 10);
  const sandbox = sandboxOf(plan.target, runId);
  mkdirSync(sandbox.dir, { recursive: true });
  const admin = clientFor(databaseUrl(liveUrl, 'postgres'));
  const created: string[] = [];
  let conclusion: Conclusion;
  try {
    conclusion = await measureInSandbox(args, plan, { runId, sandbox, admin, created, liveUrl });
  } catch (error) {
    conclusion = fail({ reason: errorMessage(error), sandbox: sandbox.dir });
  } finally {
    // Every scratch database this run made, and the sandbox's clones, go — the logs, specs,
    // results and report stay in the sandbox folder. `--keep` keeps everything.
    if (!args.keep) {
      for (const database of created) {
        try {
          await dropDatabase(admin, database);
        } catch {
          // best effort — a crash leaves `rogo_repeat_*` databases to drop by hand
        }
      }
      for (const leftover of ['pristine.git', 'origin.git', 'src']) {
        await rm(path.join(sandbox.dir, leftover), { recursive: true, force: true });
      }
    }
    await admin.$disconnect();
  }
  verdict(conclusion.code, conclusion.detail);
}

interface SandboxRun {
  runId: string;
  sandbox: Sandbox;
  admin: PrismaClient;
  created: string[];
  liveUrl: string;
}

type Execute = (
  name: string,
  mode: ChildSpec['mode'],
  expected: InputFingerprint | null,
) => Promise<{ result: ChildResult; logPath: string }>;

function byCodeUnit(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function logPlan(plan: RecordPlan, sandbox: Sandbox): void {
  const { target, at, recordedExecution: execution } = plan;
  const record = target.record;
  const crName = `CR-${String(target.cr.crNumber)}`;
  log(`record ${record.id} · ${record.activity_type} · ${crName} "${target.cr.title}"`);
  const step = str(obj(record.input_data)['stepKey']);
  log(
    `step ${step} · head ${str(record.head_at_start)} · inserted ${at.toISOString()} · deploy ${str(record.deploy_sha)}`,
  );
  const ran = `${str(execution.harness)}/${str(execution.model)}`;
  log(`agent ${execution.agentId} ${ran} effort ${str(execution.effort)}`);
  log(`sandbox ${sandbox.dir}`);
  if (target.sessions.length !== 1) {
    const count = String(target.sessions.length);
    log(`the round recorded ${count} sessions; its prompt facts are the last one's`);
  }
}

// The repository as the stack has it, copied once; the round's commits checked present; its
// state projection; and where its target branch stood.
async function prepareRepository(
  plan: RecordPlan,
  sandbox: Sandbox,
): Promise<RoundState | Conclusion> {
  const { target, at } = plan;
  const record = target.record;
  const sourceRoot = process.env['SOURCE_ROOT'] ?? '/data/rogo/source';
  const realBare = barePath(sourceRoot, target.repo.clonePath ?? '');
  await preparePristine(realBare, sandbox.layout.pristine);
  const commits: [string, string | null][] = [
    ['head_at_start', record.head_at_start],
    ['delivered_sha', record.delivered_sha],
  ];
  for (const [what, sha] of commits) {
    if (sha !== null && !(await hasCommit(sandbox.layout.pristine, sha)))
      return fail({ reason: `the record's ${what} ${sha} is not in ${realBare}` });
  }
  const state = await roundState(sandbox.layout.pristine, target);
  if ('tried' in state)
    return fail({
      reason: "the round's state projection could not be rebuilt from its commits",
      tried: state.tried,
    });
  log(`state projection from ${state.source} → status ${state.status}`);
  const targetRef = `refs/remotes/origin/${target.cr.targetBranch}`;
  sandbox.layout.targetTip = await branchTipAt(sandbox.layout.pristine, targetRef, at);
  sandbox.layout.branchConfig = await branchConfigOf(realBare, sandbox.layout.branch);
  log(
    `origin/${target.cr.targetBranch} set to ${str(sandbox.layout.targetTip)} (its first-parent tip at the round's start)`,
  );
  return state;
}

// The scratch database: a copy of this stack's, rewound to the record's insert.
async function prepareBase(
  run: SandboxRun,
  plan: RecordPlan,
  state: RoundState,
): Promise<{ base: string; rewound: RewindReport }> {
  const { admin, liveUrl, runId, sandbox, created } = run;
  const base = scratchName(runId, 'base');
  created.push(base);
  const copy = await createCopy({ admin, liveUrl, name: base, apiDir: API_DIR, log });
  if (copy.onlyLive.length > 0 || copy.onlyScratch.length > 0) {
    const live = copy.onlyLive.join(', ') || 'none';
    const scratch = copy.onlyScratch.join(', ') || 'none';
    log(`tables on one side only — live: ${live}; scratch: ${scratch}`);
  }
  const baseClient = clientFor(databaseUrl(liveUrl, base));
  try {
    const execution = plan.recordedExecution;
    const rewound = await rewind(baseClient, {
      changeRequestId: plan.target.cr.id,
      repositoryId: plan.target.repo.id,
      at: plan.at,
      runId: plan.target.record.run_id,
      state,
      status: state.status,
      clonePath: sandbox.clonePath,
      repoUrl: sandbox.repoUrl,
      worktreePath: sandbox.layout.worktree,
      agent: {
        id: execution.agentId,
        harness: execution.harness,
        mode: execution.mode,
        model: execution.model,
        effort: execution.effort,
      },
    });
    printRewind(rewound);
    return { base, rewound };
  } finally {
    await baseClient.$disconnect();
  }
}

// One execution in a fresh database cloned from the base and a fresh sandbox.
function executorOf(args: RecordArgs, plan: RecordPlan, run: SandboxRun, base: string): Execute {
  return async (name, mode, expected) => {
    const database = scratchName(run.runId, name);
    run.created.push(database);
    await cloneDatabase(run.admin, base, database);
    await freshSandbox(run.sandbox.layout);
    if (args.documentsFrom !== null)
      await overlayDocuments(run.sandbox.layout.worktree, args.documentsFrom);
    const done = await runChild(args, run.sandbox, name, {
      mode,
      input: { ...plan.input, correlationId: `repeat_${randomUUID()}` },
      repositoryId: plan.target.repo.id,
      agentId: plan.recordedExecution.agentId,
      worktree: run.sandbox.layout.worktree,
      sandboxRoot: run.sandbox.dir,
      expected,
    });
    if (!args.keep) await dropDatabase(run.admin, database);
    return done;
  };
}

// Rebuild the input, hash it, stop before the model — twice for `--dry`, once before real runs.
async function dryPasses(args: RecordArgs, execute: Execute): Promise<ChildResult[] | Conclusion> {
  const dry: ChildResult[] = [];
  const passes = args.dry ? 2 : 1;
  for (let pass = 1; pass <= passes; pass++) {
    const { result, logPath } = await execute(`dry${String(pass)}`, 'dry', null);
    if (result.outcome !== 'stopped' || result.fingerprint === undefined) {
      console.log(logTail(logPath));
      return fail({
        reason: `dry pass ${String(pass)} did not reach the agent`,
        outcome: result.outcome,
        error: result.error ?? null,
        log: logPath,
      });
    }
    const hash = result.fingerprint.hash.slice(0, 16);
    log(`dry pass ${String(pass)}: input hash ${hash} (${String(result.seconds)}s)`);
    dry.push(result);
  }
  return dry;
}

interface Rebuilt {
  first: ChildResult;
  expected: InputFingerprint;
  nondeterministic: string[];
  checks: FidelityCheck[];
  drift: FidelityCheck[];
  standIn: string | null;
}

// The dry passes against each other and against what the round recorded, printed.
function rebuiltOf(args: RecordArgs, plan: RecordPlan, dry: ChildResult[]): Rebuilt | Conclusion {
  const [first] = dry;
  if (first?.fingerprint === undefined) return fail({ reason: 'no dry pass hashed the input' });
  const expected = first.fingerprint;
  const nondeterministic = dry
    .slice(1)
    .flatMap((d) =>
      d.fingerprint === undefined ? ['no fingerprint'] : movedComponents(expected, d.fingerprint),
    );
  if (nondeterministic.length > 0)
    console.log(`✗ two dry passes hashed differently (moved: ${nondeterministic.join(', ')})`);
  const checks = [
    ...fidelityChecks(recordedRoundOf(plan.target), {
      headAtStart: first.worktreeHead ?? null,
      inputData: first.record?.inputData ?? null,
      caps: first.record?.caps ?? null,
      promptHash: first.rebuilt?.promptHash ?? '',
      templateSha: first.rebuilt?.templateSha ?? '',
      promptBytes: first.rebuilt?.promptBytes ?? {},
    }),
    executionCheck(plan.recordedExecution, first.agent),
  ];
  printFidelity(checks, args.acceptDrift);
  const standIn = first.standIn ?? null;
  if (standIn !== null)
    console.log(`✗ the agent is a stand-in — a real run is refused: ${standIn}`);
  console.log('');
  console.log(`input hash ${expected.hash}`);
  const components = Object.entries(expected.components).toSorted(([a], [b]) => byCodeUnit(a, b));
  for (const [name, digest] of components)
    console.log(`  ${name.padEnd(14)} ${digest.slice(0, 16)}`);
  const drift = unacceptedDrift(checks, args.acceptDrift);
  return { first, expected, nondeterministic, checks, drift, standIn };
}

function reportBaseOf(
  args: RecordArgs,
  plan: RecordPlan,
  run: SandboxRun,
  state: RoundState,
  rewound: RewindReport,
  rebuilt: Rebuilt,
  dry: ChildResult[],
): Record<string, unknown> {
  const record = plan.target.record;
  return {
    record: record.id,
    activity: record.activity_type,
    changeRequest: `CR-${String(plan.target.cr.crNumber)}`,
    stepKey: obj(record.input_data)['stepKey'] ?? null,
    headAtStart: record.head_at_start,
    insertedAt: plan.at.toISOString(),
    recordedDeploySha: record.deploy_sha,
    recordedExecution: plan.recordedExecution,
    stateSource: state.source,
    targetTip: run.sandbox.layout.targetTip,
    rewound,
    fidelity: rebuilt.checks,
    acceptedDrift: args.acceptDrift,
    unacceptedDrift: rebuilt.drift.map((c) => c.name),
    inputHash: rebuilt.expected,
    dryPasses: dry.map((d) => d.fingerprint?.hash ?? null),
    standIn: rebuilt.standIn,
  };
}

function dryConclusion(
  rebuilt: Rebuilt,
  record: string,
  out: string,
  reportBase: Record<string, unknown>,
): Conclusion {
  writeFileSync(out, JSON.stringify({ ...reportBase, mode: 'dry' }, null, 2), 'utf8');
  log(`report ${out}`);
  const reasons: string[] = [];
  if (rebuilt.nondeterministic.length > 0)
    reasons.push(`the input does not hash the same twice: ${rebuilt.nondeterministic.join(', ')}`);
  if (rebuilt.drift.length > 0) {
    const names = rebuilt.drift.map((c) => c.name).join(', ');
    reasons.push(`the rebuilt input differs from the recorded round: ${names}`);
  }
  return {
    code: reasons.length === 0 ? 'PASS' : 'FAIL',
    detail: {
      mode: 'dry',
      record,
      inputHash: rebuilt.expected.hash,
      report: out,
      ...(rebuilt.standIn !== null && { standIn: rebuilt.standIn }),
      ...(reasons.length > 0 && { reasons }),
    },
  };
}

// Why no repetition may run on this input, or null.
function measurementRefusal(rebuilt: Rebuilt): Conclusion | null {
  if (rebuilt.nondeterministic.length > 0)
    return fail({
      reason: 'the input does not hash the same twice',
      moved: rebuilt.nondeterministic,
    });
  if (rebuilt.drift.length > 0)
    return fail({
      reason: 'refused as a measurement: the rebuilt input differs from the recorded round',
      drift: rebuilt.drift.map((c) => c.name),
      hint: 'accept a difference by name with --accept-drift <name,…> once it is understood',
    });
  if (rebuilt.standIn !== null)
    return fail({ reason: `refused as a measurement: ${rebuilt.standIn}` });
  return null;
}

function shownCompared(compare: readonly string[], compared: Compared): string {
  const fields = compare.map((field) => `${field}=${str(compared.fields.get(field))}`);
  const review = compared.review;
  if (review !== null) {
    const verdictShown = String(review.verdict);
    fields.push(`verdict=${verdictShown} obligations=${String(review.obligations.size)}`);
  }
  return fields.join('  ');
}

function repetitionRow(
  n: number,
  plan: RecordPlan,
  done: { result: ChildResult; logPath: string },
): RecordRunRow {
  const { result, logPath } = done;
  const ran = result.outcome === 'ran';
  const problems = [
    ...(result.refusal === undefined ? [] : [`refused: ${result.refusal}`]),
    ...(result.error === undefined ? [] : [result.error]),
    ...(ran ? sessionProblems(result, plan.recordedExecution) : []),
    ...(ran && result.resultStatus !== 'success'
      ? [`the run ended ${String(result.resultStatus)}`]
      : []),
  ];
  const measured = ran && problems.length === 0;
  return {
    run: n,
    outcome: result.outcome,
    seconds: result.seconds,
    inputHash: result.fingerprint?.hash ?? null,
    status: result.resultStatus ?? null,
    measured,
    problems,
    compared: comparedOf(plan.compare, plan.review, measured ? result.outputData : null),
    sessions: result.sessions,
    outputData: result.outputData ?? null,
    log: logPath,
  };
}

async function repetitions(
  args: RecordArgs,
  plan: RecordPlan,
  execute: Execute,
  expected: InputFingerprint,
  sandbox: Sandbox,
): Promise<RecordRunRow[]> {
  const rows: RecordRunRow[] = [];
  for (let n = 1; n <= args.runs; n++) {
    const name = `run${String(n)}`;
    const of = `${String(n)}/${String(args.runs)}`;
    const fileName = `${name}.log`;
    const logFile = path.join(sandbox.dir, fileName);
    log(`run ${of} started — log ${logFile}`);
    const done = await execute(name, 'run', expected);
    const row = repetitionRow(n, plan, done);
    rows.push(row);
    const notMeasured = row.measured ? '' : ' (not measured)';
    const problems = row.problems.length === 0 ? '' : `  ${row.problems.join(' · ')}`;
    log(
      `run ${of} ${row.outcome}${notMeasured} ${String(row.seconds)}s  ${shownCompared(plan.compare, row.compared)}${problems}`,
    );
    if (!row.measured && row.outcome === 'failed') console.log(logTail(done.logPath));
  }
  return rows;
}

function runConclusion(
  args: RecordArgs,
  plan: RecordPlan,
  rows: RecordRunRow[],
  expected: InputFingerprint,
  out: string,
  reportBase: Record<string, unknown>,
): Conclusion {
  console.log('');
  const record = plan.target.record;
  const measuredRows = rows.filter((row) => row.measured);
  const compared = measuredRows.map((row) => row.compared);
  const unstable = printFieldDistributions(plan.compare, compared);
  const recordedReading = plan.review ? reviewReadingOf(record.output_data) : null;
  let agreement: ReviewAgreement | null = null;
  if (plan.review) {
    agreement = reviewAgreementOf(
      compared.map((c) => c.review),
      recordedReading,
    );
    unstable.push(...printReviewAgreement(agreement));
  }
  const report = {
    ...reportBase,
    mode: 'run',
    runs: args.runs,
    measured: measuredRows.length,
    compare: plan.compare,
    distributions: fieldDistributionsJson(plan.compare, compared),
    ...(agreement !== null && { review: reviewAgreementJson(agreement) }),
    recordedReading: readingJson(recordedReading),
    rows: rows.map((row) => ({
      ...row,
      compared: Object.fromEntries(row.compared.fields),
      review: readingJson(row.compared.review),
    })),
  };
  writeFileSync(out, JSON.stringify(report, null, 2), 'utf8');
  log(`report ${out}`);
  const notMeasured = rows.length - measuredRows.length;
  const reasons = [
    ...(notMeasured > 0 ? [`${String(notMeasured)} run(s) were not measured`] : []),
    ...(unstable.length > 0 ? [`unstable: ${unstable.join(', ')}`] : []),
  ];
  return {
    code: reasons.length === 0 ? 'PASS' : 'FAIL',
    detail: {
      mode: 'run',
      record: record.id,
      activity: record.activity_type,
      changeRequest: `CR-${String(plan.target.cr.crNumber)}`,
      runs: args.runs,
      measured: measuredRows.length,
      inputHash: expected.hash,
      ...(agreement !== null && agreementSummary(agreement)),
      report: out,
      ...(reasons.length > 0 && { reasons }),
    },
  };
}

function agreementSummary(agreement: ReviewAgreement): Record<string, unknown> {
  const unanimous = String(agreement.unanimousObligations);
  return {
    verdictAgreement: figure(agreement.verdict),
    obligationsUnanimous: `${unanimous}/${String(agreement.obligations.length)}`,
    obligations: Object.fromEntries(agreement.obligations.map((o) => [o.obligationId, figure(o)])),
  };
}

function isConclusion(value: unknown): value is Conclusion {
  return typeof value === 'object' && value !== null && 'code' in value && 'detail' in value;
}

async function measureInSandbox(
  args: RecordArgs,
  plan: RecordPlan,
  run: SandboxRun,
): Promise<Conclusion> {
  logPlan(plan, run.sandbox);
  const state = await prepareRepository(plan, run.sandbox);
  if (isConclusion(state)) return state;
  const { base, rewound } = await prepareBase(run, plan, state);
  const execute = executorOf(args, plan, run, base);
  const dry = await dryPasses(args, execute);
  if (isConclusion(dry)) return dry;
  const rebuilt = rebuiltOf(args, plan, dry);
  if (isConclusion(rebuilt)) return rebuilt;
  const reportBase = reportBaseOf(args, plan, run, state, rewound, rebuilt, dry);
  const out = args.out ?? path.join(run.sandbox.dir, 'report.json');
  if (args.dry) return dryConclusion(rebuilt, plan.target.record.id, out, reportBase);
  const refused = measurementRefusal(rebuilt);
  if (refused !== null) return refused;
  const rows = await repetitions(args, plan, execute, rebuilt.expected, run.sandbox);
  return runConclusion(args, plan, rows, rebuilt.expected, out, reportBase);
}

function joinedCounts(counts: Record<string, number>): string {
  return Object.entries(counts)
    .map(([table, n]) => `${table} ${String(n)}`)
    .join(', ');
}

function printRewind(report: RewindReport): void {
  const deleted = Object.entries(report.deleted)
    .filter(([, n]) => n > 0)
    .map(([table, n]) => `${table} −${String(n)}`)
    .join(', ');
  const reopened = report.runEndUndone ? '; its run reopened' : '';
  log(`rewound: ${deleted || 'nothing written after the round'}${reopened}`);
  if (report.runningAtStart.length > 0) {
    const running = report.runningAtStart.map((r) => `${r.activityType} ${r.id.slice(0, 8)}`);
    log(`still running at the round's start, put back to running: ${running.join(', ')}`);
  }
  if (Object.keys(report.changedAfter).length > 0)
    log(
      `CR rows changed after the round started, kept as they are now: ${joinedCounts(report.changedAfter)}`,
    );
  if (report.agentRestored.length > 0)
    log(
      `the round's agent row put back to its recorded execution: ${report.agentRestored.join(', ')}`,
    );
  if (Object.keys(report.globalChangedAfter).length > 0)
    log(
      `rows outside the CR changed after the round started (settings, agents…): ${joinedCounts(report.globalChangedAfter)}`,
    );
}

// ── main ───────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const args = parse();
  if (args.mode === 'record') {
    await measureByRecord(args);
    return;
  }
  let handles: InfrastructureHandles | undefined;
  try {
    handles = await wireInfrastructurePorts();
    await measureByCr(args, handles);
  } finally {
    if (handles) {
      try {
        await handles.stopEventDelivery();
      } catch {
        // ignore shutdown errors — surface the original failure
      }
      try {
        await handles.database.close();
      } catch {
        // ignore shutdown errors — surface the original failure
      }
      try {
        handles.redisClient.disconnect();
      } catch {
        // ignore
      }
      try {
        await handles.temporalConnection.close();
      } catch {
        // ignore
      }
    }
  }
}

try {
  await main();
} catch (error) {
  verdict('FAIL', { reason: errorMessage(error) });
}
