// H2 / H3 — CR Capsule export + import.
//   export <crId> [--out <dir>]   bundle the CR's whole cross-store state into a
//                                 diffable, content-addressed tree.
//   import <dir>   [--remap-client <id>]   hydrate a capsule into THIS stack (H3)
//                                 — DB subtree AND the worktree, so the restored
//                                 CR's FileArtifact git paths actually resolve.
//
// Reads connection env directly (DATABASE_URL / REDIS_URL / TEMPORAL_ADDRESS) so
// it doesn't trip full-server boot validation, like the other standalone
// scripts. Each store is best-effort: a store that can't be reached is noted in
// the manifest rather than failing the whole capsule.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { type Prisma, PrismaClient } from '@prisma/client';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { Client, Connection } from '@temporalio/client';
import { Redis } from 'ioredis';
import { crKey } from '../src/change-requests/core/deliverables/layout.js';
import { workflowIdFor } from '../src/change-requests/core/domain/workflow-id.js';
import {
  barePath,
  worktreeOwnerReason,
  worktreePath,
  worktreesRoot,
} from '../src/change-requests/core/domain/worktree-layout.js';
import {
  decodeHistoryFixtureWithMetadata,
  encodeHistoryFixture,
} from '../src/change-requests/infrastructure/temporal/history-fixture.js';
import {
  type CapsuleEntry,
  type CapsuleManifest,
  canonicalize,
  capsuleEventDraft,
  capsuleEventOrder,
  manifestEntry,
  remapClientId,
  verifyCapsuleIntegrity,
} from '../src/platform/infrastructure/observability/crCapsule.js';
import { streamForEvent } from '../src/shared/core/ports/EventLog.port.js';
import { PrismaEventLog } from '../src/shared/infrastructure/data/prisma/PrismaEventLog.js';
import { processGitExecution } from '../src/shared/infrastructure/git/GitExecution.js';
import { SAFE_BARE } from '../src/shared/infrastructure/git/SimpleGitService.js';

/* eslint-disable security/detect-non-literal-fs-filename -- operator-supplied capsule dir */

const EVENTS_STREAM = 'rogo:events';

function flag(name: string): string | undefined {
  return process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
}

function writeEntry(dir: string, rel: string, content: string, entries: CapsuleEntry[]): void {
  writeFileSync(path.join(dir, rel), content, 'utf8');
  entries.push(manifestEntry(rel, content));
}

async function exportCapsule(crId: string): Promise<void> {
  const outDir = flag('out') ?? path.join('.capsules', crId);
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
  const entries: CapsuleEntry[] = [];
  const notes: string[] = [];

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env['DATABASE_URL'] ?? '' }),
  });
  let crNumber: number | null = null;
  let workflowId: string | null = null;
  let worktreePath: string | null = null;
  let featureBranch: string | null = null;
  try {
    const cr = await prisma.changeRequest.findUnique({
      where: { id: crId },
      include: {
        activityRecords: { include: { agentSessions: { include: { turns: true } } } },
        // The CR store document (one-cr-store): its asks, every run with its steps and rounds, its
        // implementation phases (each record's `runId`, `roundId` and `phaseId` name one of these),
        // redos, step-ins, the comments filed on its attempts, merge conflicts, decision actions
        // and functional area list.
        crDocument: true,
        eventLogs: true,
      },
    });
    if (!cr) throw new Error(`change request ${crId} not found`);
    crNumber = cr.crNumber;
    workflowId = cr.status === 'draft' ? null : workflowIdFor(cr.id);
    worktreePath = cr.worktreePath;
    featureBranch = cr.featureBranchName;
    writeEntry(outDir, 'db.json', `${canonicalize(cr)}\n`, entries);

    // Redis: filter the global event stream down to this CR's entries.
    const redis = new Redis(process.env['REDIS_URL'] ?? '', { lazyConnect: true });
    try {
      await redis.connect();
      const raw = (await redis.xrange(EVENTS_STREAM, '-', '+')) as [string, string[]][];
      const events = raw
        .map(([id, kv]) => ({ id, fields: kvToObject(kv) }))
        .filter((e) => e.fields['changeRequestId'] === crId);
      writeEntry(outDir, 'redis-events.json', `${canonicalize(events)}\n`, entries);
    } catch (error) {
      notes.push(`redis: ${errorMessage(error)}`);
    } finally {
      redis.disconnect();
    }

    // Temporal history (best-effort: the proto3-JSON serializer rejects some
    // payload encodings — same limitation repro-cr's --save documents).
    if (workflowId) {
      try {
        const content = await fetchHistoryJson(workflowId);
        writeEntry(outDir, 'temporal-history.json', content, entries);
      } catch (error) {
        notes.push(`temporal: ${errorMessage(error)}`);
      }
    } else {
      notes.push('temporal: CR is a draft, no workflow was started');
    }

    // Worktree git bundle (the branch's full history + base).
    if (worktreePath && existsSync(worktreePath)) {
      try {
        const bundle = path.join(outDir, 'worktree.bundle');
        await processGitExecution.client(worktreePath).raw(['bundle', 'create', bundle, 'HEAD']);
        const bytes = readFileSync(bundle).length;
        entries.push({ path: 'worktree.bundle', hash: 'binary', bytes });
      } catch (error) {
        notes.push(`git-bundle: ${errorMessage(error)}`);
      }
    } else {
      notes.push('git-bundle: worktree path missing or absent on disk');
    }
  } finally {
    await prisma.$disconnect();
  }

  const manifest: CapsuleManifest = {
    version: 1,
    changeRequestId: crId,
    crNumber,
    workflowId,
    exportedAt: new Date().toISOString(),
    entries: entries.toSorted((a, b) => a.path.localeCompare(b.path)),
  };
  writeFileSync(
    path.join(outDir, 'capsule.json'),
    `${canonicalize({ ...manifest, notes })}\n`,
    'utf8',
  );
  console.log(`✓ capsule written to ${outDir} (${String(entries.length)} entries)`);
  if (notes.length > 0) console.log(`  notes:\n    ${notes.join('\n    ')}`);
  console.log(`  branch: ${featureBranch ?? '(none)'}`);
}

// H3 — hydrate a capsule into THIS (isolated) stack so a prod CR can be
// debugged locally. Explicitly gated: requires --from-prod-capsule (no
// env-sniffing) and --repository=<sandboxRepoId> to retarget the CR subtree
// onto an existing sandbox repo (avoids recreating the whole org tree). The CR
// subtree is upserted by id; the worktree is unbundled from worktree.bundle back
// onto the sandbox repo's bare clone (and the CR's worktreePath rewritten to the
// local path); the workflow history is replay-verified against current code.
async function importCapsule(dir: string): Promise<void> {
  if (!process.argv.includes('--from-prod-capsule')) {
    console.error('import requires the explicit --from-prod-capsule flag (no env-sniffing).');
    process.exit(2);
  }
  const sandboxRepoId = flag('repository');
  if (sandboxRepoId === undefined) {
    console.error(
      'import requires --repository=<existing sandbox repository id> to retarget the CR.',
    );
    process.exit(2);
  }

  const manifest = JSON.parse(
    readFileSync(path.join(dir, 'capsule.json'), 'utf8'),
  ) as CapsuleManifest;
  const integrity = verifyCapsuleIntegrity(manifest, (rel) => {
    const full = path.join(dir, rel);
    return existsSync(full) ? readFileSync(full, 'utf8') : null;
  });
  const broken = integrity.filter((r) => !r.ok);
  if (broken.length > 0) {
    const detail = broken.map((b) => `${b.path}: ${b.reason ?? 'invalid'}`).join('\n  ');
    console.error(`capsule integrity check failed:\n  ${detail}`);
    process.exit(1);
  }
  console.log(`✓ capsule integrity verified (${String(integrity.length)} entries)`);

  let captured = JSON.parse(readFileSync(path.join(dir, 'db.json'), 'utf8')) as Record<
    string,
    unknown
  >;
  const remap = flag('remap-client');
  if (remap !== undefined) captured = remapClientId(captured, remap) as Record<string, unknown>;
  captured['repositoryId'] = sandboxRepoId;

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env['DATABASE_URL'] ?? '' }),
  });
  try {
    await hydrateDb(prisma, captured);
    console.log(
      `✓ hydrated CR ${manifest.changeRequestId} subtree onto repository ${sandboxRepoId}`,
    );

    // Git side of the same restore point: unbundle the branch and re-attach a
    // worktree, so the hydrated FileArtifact gitPath/gitSha rows point at files
    // that exist. Best-effort — a capsule with no bundle, or a stack with no
    // bare clone for the sandbox repo, still leaves a usable DB-only hydrate.
    const restored = await restoreWorktree(
      prisma,
      dir,
      manifest.changeRequestId,
      sandboxRepoId,
      strOrNull(captured['featureBranchName']),
    );
    if (restored !== null) {
      await prisma.changeRequest.update({
        where: { id: manifest.changeRequestId },
        data: { worktreePath: restored },
      });
      console.log(`✓ worktree restored at ${restored}`);
    }
  } finally {
    await prisma.$disconnect();
  }

  // Replay-verify the captured workflow history against current code.
  const historyFile = path.join(dir, 'temporal-history.json');
  if (existsSync(historyFile)) {
    try {
      const { Worker } = await import('@temporalio/worker');
      const workflowsPath = path.join(
        path.dirname(new URL(import.meta.url).pathname),
        '../src/change-requests/infrastructure/temporal/workflows/index.ts',
      );
      const decoded = decodeHistoryFixtureWithMetadata(readFileSync(historyFile, 'utf8'));
      const history = decoded.history;
      await Worker.runReplayHistory(
        {
          workflowsPath,
          interceptors: {
            workflowModules: [
              path.resolve(path.dirname(workflowsPath), '../workflow-generation-interceptor.ts'),
            ],
          },
        },
        history,
        decoded.workflowId,
      );
      console.log('✓ workflow history replays cleanly against current code');
    } catch (error) {
      console.log(`! workflow replay reported: ${errorMessage(error)}`);
    }
  }
  console.log('Hydrated. Replay Redis events as needed.');
}

// Unbundles `worktree.bundle` onto the sandbox repo's bare clone as the CR's
// feature branch, then attaches a worktree at the canonical SOURCE_ROOT path the
// running service would have used. Returns the worktree path, or null when the
// capsule/stack can't support the restore (reason logged). SOURCE_ROOT must be
// set explicitly — this tool writes to disk and must not guess where.
async function restoreWorktree(
  prisma: PrismaClient,
  dir: string,
  crId: string,
  repositoryId: string,
  branch: string | null,
): Promise<string | null> {
  const bundle = path.join(dir, 'worktree.bundle');
  if (!existsSync(bundle)) {
    console.log('! no worktree.bundle in capsule — DB hydrated without a worktree');
    return null;
  }
  if (branch === null) {
    console.log('! capsule CR has no featureBranchName — skipping worktree restore');
    return null;
  }
  const sourceRoot = process.env['SOURCE_ROOT'];
  if (sourceRoot === undefined || sourceRoot === '') {
    console.error('worktree restore requires SOURCE_ROOT to be set explicitly.');
    process.exit(2);
  }

  // The CR subtree is hydrated by now, so the directory name comes from the
  // row exactly as the running service would compose it.
  const cr = await prisma.changeRequest.findUnique({
    where: { id: crId },
    select: { crNumber: true, slug: true },
  });
  if (cr === null) {
    console.log(`! no change request ${crId} in this stack — skipping worktree restore`);
    return null;
  }
  const key = crKey(cr.crNumber, cr.slug);

  const repo = await prisma.repository.findUnique({
    where: { id: repositoryId },
    select: { clonePath: true },
  });
  if (repo === null) {
    console.error(`repository ${repositoryId} not found — cannot place the worktree.`);
    process.exit(2);
  }

  // Mirror wiring.ts's resolveRepoRoot exactly, fallback included: a repo
  // predating clonePath still resolves to `repos/<id>` in the running service,
  // and the restore has to land where that service will look.
  const repoRoot = repo.clonePath ?? path.posix.join('repos', repositoryId);

  const bare = barePath(sourceRoot, repoRoot);
  if (!existsSync(bare)) {
    console.log(`! no bare clone at ${bare} — skipping worktree restore`);
    return null;
  }
  const wt = worktreePath(sourceRoot, repoRoot, key);
  const bareGit = processGitExecution.client(bare, SAFE_BARE);

  // Free the ref first: git refuses to move a branch that a worktree has
  // checked out, so a re-import of the same capsule would otherwise fail.
  // `--force` twice: Rogo locks every worktree it creates with its owner
  // (box-disk-maintenance 5.6), and a locked one needs the second.
  try {
    await bareGit.raw(['worktree', 'remove', '--force', '--force', wt]);
  } catch {
    // No such worktree — nothing to detach.
  }
  await bareGit.raw(['worktree', 'prune']);

  // The bundle was created from HEAD; force it onto the CR's feature branch so
  // re-importing an updated capsule of the same CR overwrites cleanly.
  await bareGit.raw(['fetch', bundle, `+HEAD:refs/heads/${branch}`]);
  mkdirSync(worktreesRoot(sourceRoot, repoRoot), { recursive: true });
  // Locked for this stack and CR, as the running service locks the trees it
  // makes, so the leftover reaper treats the restored tree as this CR's.
  // `--force` twice also gets past a missing-but-locked registration.
  const stack = process.env['ROGO_STACK'] ?? 'unknown';
  await bareGit.raw([
    'worktree',
    'add',
    '--force',
    '--force',
    '--lock',
    '--reason',
    worktreeOwnerReason(stack, crId),
    wt,
    branch,
  ]);
  return wt;
}

// Upserts the CR subtree (CR → phases → activity records → agent sessions →
// agent turns → event log) by id, so a re-import is idempotent. Assumes the
// target repository already exists in the sandbox. Best-effort per row: a row
// whose FK target is absent (e.g. a prod agentId that doesn't exist locally) is
// skipped + counted rather than aborting the whole hydrate.
async function hydrateDb(prisma: PrismaClient, cr: Record<string, unknown>): Promise<void> {
  let ok = 0;
  const skipped: string[] = [];
  const attempt = async (label: string, fn: () => Promise<unknown>): Promise<void> => {
    try {
      await fn();
      ok += 1;
    } catch (error) {
      skipped.push(`${label}: ${errorMessage(error)}`);
    }
  };

  await attempt('changeRequest', () =>
    prisma.changeRequest.upsert({
      where: { id: str(cr['id']) },
      create: changeRequestData(cr),
      update: changeRequestData(cr),
    }),
  );
  // The CR store document as it was captured: its runs, phases and asks come back with it.
  const doc = cr['crDocument'];
  if (doc !== null && typeof doc === 'object' && !Array.isArray(doc)) {
    const row = doc as Record<string, unknown>;
    await attempt('crDocument', () =>
      prisma.crDocument.upsert({
        where: { crId: str(cr['id']) },
        create: crDocumentData(row, str(cr['id'])),
        update: crDocumentData(row, str(cr['id'])),
      }),
    );
  }
  for (const a of asArray(cr['activityRecords'])) {
    await attempt(`activity ${str(a['id'])}`, () =>
      prisma.activityRecord.upsert({
        where: { id: str(a['id']) },
        create: activityData(a),
        update: activityData(a),
      }),
    );
    for (const s of asArray(a['agentSessions'])) {
      await attempt(`session ${str(s['id'])}`, () =>
        prisma.agentSession.upsert({
          where: { id: str(s['id']) },
          create: sessionData(s, str(a['id'])),
          update: sessionData(s, str(a['id'])),
        }),
      );
      for (const t of asArray(s['turns'])) {
        await attempt(`turn ${str(t['id'])}`, () =>
          prisma.agentTurn.upsert({
            where: { id: str(t['id']) },
            create: turnData(t, str(s['id']), str(cr['id'])),
            update: turnData(t, str(s['id']), str(cr['id'])),
          }),
        );
      }
    }
  }
  const events = new PrismaEventLog(prisma);
  for (const captured of asArray(cr['eventLogs']).toSorted(capsuleEventOrder)) {
    await attempt(`event ${str(captured['id'])}`, () => {
      const event = capsuleEventDraft(captured);
      return events.append(streamForEvent(event), event);
    });
  }

  console.log(`  hydrated ${String(ok)} rows; skipped ${String(skipped.length)}`);
  if (skipped.length > 0) console.log(`    ${skipped.slice(0, 10).join('\n    ')}`);
}

// ── captured-JSON → Prisma input mappers (explicit scalar fields) ───────────
function asArray(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) ? (v as Record<string, unknown>[]) : [];
}
function str(v: unknown): string {
  return typeof v === 'string' ? v : String(v);
}
function strOrNull(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}
function numOr(v: unknown, fallback: number): number {
  return typeof v === 'number' ? v : fallback;
}
function dateOrNull(v: unknown): Date | null {
  return typeof v === 'string' ? new Date(v) : null;
}
// Timestamps a capsule captured, as a spreadable partial: a column the capsule
// didn't record is omitted so Prisma's own default (now()) still applies,
// instead of being forced to null. Keeping the real timeline is the point —
// a restored fixture that claims to have been created "just now" is not the
// state you snapshotted.
function dates(row: Record<string, unknown>, keys: string[]): Record<string, Date> {
  const out: Record<string, Date> = {};
  for (const key of keys) {
    // eslint-disable-next-line security/detect-object-injection -- keys are literals above
    const value = dateOrNull(row[key]);
    // eslint-disable-next-line security/detect-object-injection -- keys are literals above
    if (value !== null) out[key] = value;
  }
  return out;
}
function json(v: unknown): Prisma.InputJsonValue {
  return v ?? {};
}

function changeRequestData(cr: Record<string, unknown>): Prisma.ChangeRequestUncheckedCreateInput {
  return {
    id: str(cr['id']),
    repositoryId: str(cr['repositoryId']),
    title: str(cr['title']),
    description: strOrNull(cr['description']),
    status: str(cr['status']),
    featureBranchName: strOrNull(cr['featureBranchName']),
    targetBranch: str(cr['targetBranch']),
    prUrl: strOrNull(cr['prUrl']),
    worktreePath: strOrNull(cr['worktreePath']),
    crNumber: numOr(cr['crNumber'], 0),
    slug: str(cr['slug']),
    createdBy: strOrNull(cr['createdBy']),
    metadata: json(cr['metadata']),
    isArchived: cr['isArchived'] === true,
    ...dates(cr, ['createdAt', 'updatedAt', 'startedAt', 'completedAt', 'pausedAt']),
  };
}

function crDocumentData(
  d: Record<string, unknown>,
  crId: string,
): Prisma.CrDocumentUncheckedCreateInput {
  return {
    crId,
    doc: json(d['doc']),
    generation: numOr(d['generation'], 0),
    version: numOr(d['version'], 0),
    status: str(d['status']),
    waitingOn: strOrNull(d['waitingOn']),
    customerId: strOrNull(d['customerId']),
    ...dates(d, ['updatedAt']),
  };
}

function activityData(a: Record<string, unknown>): Prisma.ActivityRecordUncheckedCreateInput {
  return {
    id: str(a['id']),
    changeRequestId: str(a['changeRequestId']),
    phaseId: strOrNull(a['phaseId']),
    activityType: str(a['activityType']),
    agentId: strOrNull(a['agentId']),
    status: str(a['status']),
    attemptNumber: numOr(a['attemptNumber'], 1),
    maxAttempts: numOr(a['maxAttempts'], 3),
    inputData: json(a['inputData']),
    outputData: json(a['outputData']),
    errorMessage: strOrNull(a['errorMessage']),
    correlationId: strOrNull(a['correlationId']),
    ...dates(a, ['createdAt', 'updatedAt', 'startedAt', 'completedAt']),
  };
}

function sessionData(
  s: Record<string, unknown>,
  activityRecordId: string,
): Prisma.AgentSessionUncheckedCreateInput {
  return {
    id: str(s['id']),
    activityRecordId,
    agentId: str(s['agentId']),
    status: str(s['status']),
    tokensInput: numOr(s['tokensInput'], 0),
    tokensOutput: numOr(s['tokensOutput'], 0),
    apiCostUsd: strOrNull(s['apiCostUsd']) ?? '0',
    model: strOrNull(s['model']),
    promptHash: strOrNull(s['promptHash']),
    configHash: strOrNull(s['configHash']),
    templateSha: strOrNull(s['templateSha']),
    errorMessage: strOrNull(s['errorMessage']),
    metadata: json(s['metadata']),
    ...dates(s, ['startedAt', 'endedAt']),
  };
}

function turnData(
  t: Record<string, unknown>,
  agentSessionId: string,
  changeRequestId: string,
): Prisma.AgentTurnUncheckedCreateInput {
  return {
    id: str(t['id']),
    agentSessionId,
    activityRecordId: str(t['activityRecordId']),
    changeRequestId,
    correlationId: strOrNull(t['correlationId']),
    turnIndex: numOr(t['turnIndex'], 0),
    role: str(t['role']),
    text: strOrNull(t['text']),
    textBytes: numOr(t['textBytes'], 0),
    toolCalls: json(t['toolCalls']),
    tokensInput: numOr(t['tokensInput'], 0),
    tokensOutput: numOr(t['tokensOutput'], 0),
    flags: json(t['flags']),
    startedAt: dateOrNull(t['startedAt']) ?? new Date(),
    endedAt: dateOrNull(t['endedAt']) ?? new Date(),
  };
}

function kvToObject(kv: string[]): Record<string, string> {
  const pairs: [string, string][] = [];
  for (let i = 0; i + 1 < kv.length; i += 2) {
    // eslint-disable-next-line security/detect-object-injection -- i is a numeric loop counter
    const key = kv[i];
    const value = kv[i + 1];
    if (key !== undefined && value !== undefined) pairs.push([key, value]);
  }
  return Object.fromEntries(pairs);
}

async function fetchHistoryJson(workflowId: string): Promise<string> {
  const connection = await Connection.connect({
    address: process.env['TEMPORAL_ADDRESS'] ?? 'localhost:7233',
  });
  try {
    const client = new Client({
      connection,
      namespace: process.env['TEMPORAL_NAMESPACE'] ?? 'default',
    });
    const history = await client.workflow.getHandle(workflowId).fetchHistory();
    return encodeHistoryFixture(history, { workflowId }).text;
  } finally {
    await connection.close();
  }
}

const [subcommand, positional] = process.argv.slice(2);
try {
  if (subcommand === 'export' && positional) {
    await exportCapsule(positional);
  } else if (subcommand === 'import' && positional) {
    await importCapsule(positional);
  } else {
    console.error('usage: tsx scripts/cr-capsule.ts export <crId> [--out=<dir>] | import <dir>');
    process.exit(1);
  }
} catch (error) {
  console.error(errorMessage(error));
  process.exit(1);
}
