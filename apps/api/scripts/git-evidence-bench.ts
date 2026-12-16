// Controlled working-tree API probe: real production Express routing and Git,
// fake application ports, generated repositories, no external models or data.
/* eslint-disable security/detect-non-literal-fs-filename, sonarjs/publicly-writable-directories -- generated fixture/report paths supplied by this local diagnostic. */
/* eslint-disable unicorn/no-await-expression-member -- baseline retains original per-path reads for measurement. */
/* eslint-disable sonarjs/cognitive-complexity -- the diagnostic keeps fixture, measurements and guaranteed cleanup together. */
import childProcess from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { Worker } from 'node:worker_threads';
import type { PlannedDatabaseTarget } from '@rogo/api-schemas';
import { NO_DESIGN } from '../src/change-requests/core/pipeline/in-flight/areas.js';
import { overlapIdentityOf } from '../src/change-requests/core/pipeline/in-flight/overlap-identity.js';
import { SelectedEvidenceDocuments } from '../src/change-requests/core/pipeline/in-flight/SelectedEvidenceDocuments.js';
import { OverlapEvidenceService } from '../src/dispatch/core/overlap-score/OverlapEvidenceService.js';
import { withSnapshotIdentity } from '../src/dispatch/core/overlap-score/snapshot.js';
import { FakeOverlapSnapshotStore } from '../src/dispatch/core/ports/__fakes__/FakeOverlapSnapshotStore.js';
import { FakeOverlapSourceReader } from '../src/dispatch/core/ports/__fakes__/FakeOverlapSourceReader.js';
import { GitOverlapEvidence } from '../src/dispatch/infrastructure/git/GitOverlapEvidence.js';
import { FakeGitAuthProvider } from '../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import type { IGitService } from '../src/shared/core/ports/GitService.port.js';
// eslint-disable-next-line rogo/git-through-execution -- controlled before/after probe requires an isolated scheduler with an explicit legacy queue.
import { GitExecution } from '../src/shared/infrastructure/git/GitExecution.js';
import { SimpleGitService } from '../src/shared/infrastructure/git/SimpleGitService.js';
import { SAFE_BARE } from '../src/shared/infrastructure/git/safe-bare.js';
import { overlapSnapshotFixture } from '../test/_helpers/overlap-snapshot.js';
import { buildTestApp, resetAllPorts } from '../test/integration/_setup.js';

const argument = (key: string): string | undefined =>
  process.argv
    .find((arg) => arg.startsWith(`--${key}=`))
    ?.split('=')
    .slice(1)
    .join('=');
const baseline = process.argv.includes('--baseline');
const durationMs = Number(argument('duration-ms') ?? 180_000);
const targetRss = Number(argument('rss-bytes') ?? 2_250_000_000);
const changedCount = Number(argument('changed') ?? 32);
const plannedCount = Number(argument('planned') ?? 256);
const output = argument('out') ?? '/tmp/git-evidence-bench.json';
const oneCycle = process.argv.includes('--one-cycle');
const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
interface SpawnSample {
  scenario: string;
  atMs: number;
  durationMs: number;
  command: string;
}
interface OperationSample {
  scenario: string;
  durationMs: number;
  loopMaxMs: number;
  starts: number;
  maxSpawnMs: number;
  rss: number;
}
const starts: SpawnSample[] = [];
const operations: OperationSample[] = [];
let scenario: string | undefined;
const originalSpawn = childProcess.spawn;
const clockStart = performance.now();

// Probe-only public Node instrumentation, restored before exit. This measures
// the synchronous call itself for both raw and public SimpleGit transports;
// production execution keeps its one runtime-diagnostics observation owner.
function tracedSpawn(...args: unknown[]): ReturnType<typeof childProcess.spawn> {
  const start = performance.now();
  try {
    return Reflect.apply(originalSpawn, childProcess, args) as ReturnType<
      typeof childProcess.spawn
    >;
  } finally {
    if (scenario !== undefined && args[0] === 'git') {
      const argv: unknown[] = Array.isArray(args[1]) ? (args[1] as unknown[]) : [];
      const verb = argv.find(
        (arg: unknown) =>
          typeof arg === 'string' && ['diff', 'show', 'log', 'rev-list', 'cat-file'].includes(arg),
      );
      starts.push({
        scenario,
        atMs: start - clockStart,
        durationMs: performance.now() - start,
        command: typeof verb === 'string' ? verb : 'git',
      });
    }
  }
}

const httpWorker = `
const {parentPort,workerData}=require('node:worker_threads');
const http=require('node:http');
const {performance}=require('node:perf_hooks');
let stopped=false; parentPort.on('message',()=>{stopped=true});
const start=performance.now(); const samples=[]; const rss=[];
const agent=new http.Agent({keepAlive:true,maxSockets:1});
const timer=setInterval(()=>rss.push({atMs:performance.now()-start,bytes:process.memoryUsage.rss()}),50);
async function run(){while(!stopped&&performance.now()-start<workerData.durationMs){
 const began=performance.now();
 const sample=await new Promise(resolve=>{const req=http.get(workerData.url,{agent},res=>{res.resume();res.on('end',()=>resolve({status:res.statusCode}))});
 req.setTimeout(5000,()=>req.destroy(new Error('timeout')));req.on('error',e=>resolve({error:e.message}));});
 samples.push({atMs:began-start,latencyMs:performance.now()-began,...sample});
 await new Promise(resolve=>setTimeout(resolve,50));
 } clearInterval(timer); agent.destroy(); parentPort.postMessage({samples,rss,durationMs:performance.now()-start});parentPort.close();}
run().catch(e=>{parentPort.postMessage({error:e.message});parentPort.close()});`;

async function main(): Promise<void> {
  if (process.platform !== 'linux' && !process.argv.includes('--allow-host'))
    throw new Error('Run the resident-set proof in Linux');
  if (
    ![durationMs, targetRss, changedCount, plannedCount].every(
      (value) => Number.isSafeInteger(value) && value > 0,
    )
  )
    throw new Error('Probe limits must be positive integers');
  const root = await mkdtemp(path.join(tmpdir(), 'rogo-evidence-bench-'));
  const work = path.join(root, 'work');
  await mkdir(work);
  // The baseline queue increase prevents test-fixture admission refusal; its
  // process concurrency stays identical to production. The after run uses all
  // unchanged production defaults.
  const execution = new GitExecution(baseline ? { queued: 4096, queuedPerRepository: 4096 } : {});
  const git = execution.client(work);
  let worker: Worker | undefined;
  let workerResult:
    | Promise<{
        samples: { latencyMs: number; status?: number; error?: string }[];
        rss: { bytes: number }[];
        durationMs: number;
      }>
    | undefined;
  const held: Buffer[] = [];
  try {
    await git.init().addConfig('user.name', 'Probe').addConfig('user.email', 'probe@example.test');
    await mkdir(path.join(work, 'src'));
    await mkdir(path.join(work, 'schemas'));
    const paths = Array.from({ length: changedCount }, (_, i) => `src/file-${String(i)}.txt`);
    const planned = Array.from(
      { length: plannedCount },
      (_, i) => `schemas/schema-${String(i)}.prisma`,
    );
    for (const file of paths)
      await writeFile(path.join(work, file), 'before source\n'.repeat(4096));
    for (const [i, file] of planned.entries())
      await writeFile(path.join(work, file), `model Model${String(i)} {\n id String @id\n}\n`);
    await git.add('.').commit('base');
    const baseResult = await git.revparse(['HEAD']);
    const base = baseResult.trim();
    for (const file of paths) await writeFile(path.join(work, file), 'after source\n'.repeat(4096));
    await git.add('.').commit('changed');
    const headResult = await git.revparse(['HEAD']);
    const head = headResult.trim();
    const service = new SimpleGitService(
      root,
      new FakeGitAuthProvider(),
      () => Promise.resolve('target'),
      () => Promise.resolve('unused'),
      undefined,
      'probe',
      undefined,
      execution,
    );
    await service.ensureBareClone('repo', work);
    const bare = path.join(root, 'target.git');
    const legacyTree: IGitService['treeEvidence'] = async (repo, from, to) => {
      const client = execution.client(bare, SAFE_BARE);
      const [diff, names] = await Promise.all([
        client.raw(['diff', '--no-ext-diff', '--no-renames', from, to, '--']),
        client.raw(['diff', '--name-only', '--no-renames', '-z', from, to, '--']),
      ]);
      const changes = await Promise.all(
        names
          .split('\0')
          .filter(Boolean)
          .map(async (file) => ({
            path: file,
            before: await service.readFileAtSha(repo, from, file),
            after: await service.readFileAtSha(repo, to, file),
          })),
      );
      return { diff, changes };
    };
    const reader: Pick<IGitService, 'treeEvidence' | 'pathChurn' | 'readFilesAtSha'> = baseline
      ? {
          treeEvidence: legacyTree,
          pathChurn: (_repo, sha, requested, since) =>
            Promise.all(
              [...new Set(requested)].map(async (file) => ({
                path: file,
                commits90d: Number(
                  (
                    await execution
                      .client(bare, SAFE_BARE)
                      .raw([
                        'rev-list',
                        '--count',
                        `--since=${since.toISOString()}`,
                        sha,
                        '--',
                        file,
                      ])
                  ).trim(),
                ),
              })),
            ),
          readFilesAtSha: (repo, sha, requested) =>
            Promise.all(
              requested.map(async (file) => ({
                path: file,
                content: await service.readFileAtSha(repo, sha, file),
              })),
            ),
        }
      : service;
    const api = buildTestApp();
    const address = api.app.address();
    if (address === null || typeof address === 'string') throw new Error('API did not bind');
    while (process.memoryUsage.rss() < targetRss) held.push(Buffer.alloc(64 * 1024 * 1024, 165));
    const now = new Date();
    const sourceFixture = overlapSnapshotFixture('probe', 'repo', 'probe brief');
    const identity = overlapIdentityOf('probe', NO_DESIGN, [{ commitSha: head }], base, {
      generation: 0,
      sources: sourceFixture.capture.sources,
    });
    const targets: PlannedDatabaseTarget[] = planned.map((file, i) => ({
      kind: 'prisma_model',
      path: file,
      model: `Model${String(i)}`,
    }));
    const cr = withSnapshotIdentity(
      {
        ...sourceFixture.cr,
        plannedDatabaseTargets: targets,
        overlapIdentity: identity,
        files: { paths, incomplete: [] },
      },
      now,
    );
    const source = new FakeOverlapSourceReader();
    await source.set('probe', { identity, sources: sourceFixture.capture.sources }, 'probe brief');
    const loader = new GitOverlapEvidence(
      reader,
      new SelectedEvidenceDocuments({ revision: () => Promise.resolve(null) }, source),
    );
    const histogram = monitorEventLoopDelay({ resolution: 5 });
    histogram.enable();
    childProcess.spawn = tracedSpawn as typeof childProcess.spawn;
    syncBuiltinESMExports();
    worker = new Worker(httpWorker, {
      eval: true,
      workerData: { url: `http://127.0.0.1:${String(address.port)}/livez`, durationMs },
    });
    workerResult = new Promise((resolve, reject) => {
      worker?.once('message', resolve);
      worker?.once('error', reject);
    });
    async function measure(label: string, action: () => Promise<unknown>): Promise<void> {
      histogram.reset();
      const before = starts.length;
      scenario = label;
      const began = performance.now();
      await action();
      const duration = performance.now() - began;
      await delay(20);
      const own = starts.slice(before);
      operations.push({
        scenario: label,
        durationMs: duration,
        loopMaxMs: histogram.max / 1e6,
        starts: own.length,
        maxSpawnMs: Math.max(0, ...own.map((x) => x.durationMs)),
        rss: process.memoryUsage.rss(),
      });
      scenario = undefined;
    }
    const deadline = performance.now() + durationMs;
    do {
      await measure('changed-files', async () => {
        const result = await reader.treeEvidence('repo', base, head);
        if (result.changes.length !== changedCount)
          throw new Error('Changed-file fixture incomplete');
      });
      await measure('cold-snapshot', async () => {
        const snapshots = new FakeOverlapSnapshotStore();
        const evidence = new OverlapEvidenceService(snapshots, source, loader);
        const result = await evidence.of(cr, now);
        if (result === null || result.databaseKeys?.length !== plannedCount * 2)
          throw new Error('Cold snapshot incomplete');
      });
      if (oneCycle) break;
      await delay(250);
    } while (performance.now() < deadline);
    worker.postMessage('stop');
    const http = await workerResult;
    histogram.disable();
    const report = {
      mode: baseline ? 'before-batching' : 'after-batching',
      platform: process.platform,
      node: process.version,
      targetRss,
      heldBytes: held.reduce((sum, b) => sum + b.byteLength, 0),
      changedCount,
      plannedCount,
      durationMs: http.durationMs,
      maximumLoopMs: Math.max(0, ...operations.map((x) => x.loopMaxMs)),
      maximumHttpMs: Math.max(0, ...http.samples.map((x) => x.latencyMs)),
      minimumRss: Math.min(process.memoryUsage.rss(), ...http.rss.map((x) => x.bytes)),
      httpFailures: http.samples.filter((x) => x.status !== 200).length,
      operations,
      spawns: starts,
      http,
    };
    await writeFile(output, JSON.stringify(report, null, 2));
    console.log(
      JSON.stringify({
        output,
        mode: report.mode,
        operations: operations.length,
        starts: starts.length,
        maximumLoopMs: report.maximumLoopMs,
        maximumHttpMs: report.maximumHttpMs,
        minimumRss: report.minimumRss,
        httpFailures: report.httpFailures,
      }),
    );
    if (
      !baseline &&
      (report.maximumLoopMs >= 200 ||
        report.maximumHttpMs > 500 ||
        report.httpFailures > 0 ||
        report.minimumRss < targetRss ||
        (!oneCycle && report.durationMs < 180_000))
    )
      throw new Error('Responsiveness proof did not meet its limits');
  } finally {
    scenario = undefined;
    childProcess.spawn = originalSpawn;
    syncBuiltinESMExports();
    await worker?.terminate();
    resetAllPorts();
    await rm(root, { recursive: true, force: true });
  }
}
await main();
