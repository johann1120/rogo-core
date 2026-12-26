import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as disk } from 'node:fs';
import path from 'node:path';
import { parseEnv, promisify } from 'node:util';
import { normalizeRepoPath } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import { crDocsDirRel, crKey } from '../../src/change-requests/core/deliverables/layout.js';
import { barePath, worktreePath } from '../../src/change-requests/core/domain/worktree-layout.js';
import type { AttemptStartEvidence } from '../../src/run-insights/core/activity-replay/attempt-start.js';
import { executorReport } from '../../src/run-insights/core/activity-replay/result.js';
import { spawnDetached } from '../../src/run-insights/infrastructure/bench/CliBenchRunner.js';
import { ProcBenchProcesses } from '../../src/run-insights/infrastructure/bench/processes.js';
import { canonicalJson } from '../../src/shared/core/domain/content-digest.js';
import {
  archive,
  captureWorkspace,
  restoreWorkspace,
  type WorkspaceArchive,
} from '../../src/shared/infrastructure/git/workspace.js';
import { isolatedLogin } from './codex-auth.js';
import { withReplayDatabase } from './database.js';
import { createReplaySession } from './subscriptions.js';

const docker = async (...args: string[]) => {
  const { stdout } = await promisify(execFile)('docker', args, { timeout: 30_000 });
  return stdout.trim();
};

async function localSocket() {
  const socket =
    process.env['DOCKER_HOST'] ??
    (await docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'));
  if (!socket.startsWith('unix:///')) throw new Error('Replay requires a local Docker socket');
  return socket;
}

async function isolatedServices<T>(use: (redis: string, temporal: string) => Promise<T>) {
  const { TestWorkflowEnvironment } = await import('@temporalio/testing');
  const id = await docker(
    'run',
    '--detach',
    '--rm',
    '--pull=never',
    '--publish',
    '127.0.0.1::6379',
    'redis:8-alpine',
  );
  if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('Missing private Redis container');
  try {
    const address = await docker('port', id, '6379/tcp');
    if (!/^127\.0\.0\.1:\d+$/.test(address)) throw new Error('Expected private Redis');
    const temporal = await TestWorkflowEnvironment.createLocal({
      server: { log: { format: 'text', level: 'error' }, extraArgs: ['--output', 'none'] },
    });
    try {
      return await use(`redis://${address}`, temporal.address);
    } finally {
      await temporal.teardown();
    }
  } finally {
    await docker('rm', '--force', id);
  }
}
function launch(cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal, input?: string) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const child = spawnDetached({
      cwd,
      command: process.execPath,
      argv: ['--import', 'tsx', 'scripts/activity-bench/child.ts', ...(input ? ['live'] : [])],
      ...(input && { input }),
      env,
    });
    let timer: NodeJS.Timeout | undefined;
    const stop = () => {
      if (child.pid !== undefined && input) {
        new ProcBenchProcesses().signalGroup(child.pid, 'SIGTERM');
        timer = setTimeout(() => {
          if (child.pid !== undefined) new ProcBenchProcesses().signalGroup(child.pid, 'SIGKILL');
        }, 10_000);
        return;
      }
      if (child.pid !== undefined) new ProcBenchProcesses().signalGroup(child.pid, 'SIGKILL');
    };
    signal.addEventListener('abort', stop, { once: true });
    let invalidEnvironment = false;
    let problem = '';
    child.onOutput((text) => {
      if (text.includes('Missing development subscription'))
        problem = 'Missing development subscription';
      invalidEnvironment ||= text.includes('Invalid environment configuration');
    });
    child.onExit((code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      if (code === 0) resolve();
      else if (signal.aborted) reject(new Error('Isolated executor aborted'));
      else if (problem) reject(new Error(problem));
      else if (invalidEnvironment) reject(new Error('Isolated executor configuration invalid'));
      else reject(new Error('Isolated executor failed before writing a request'));
    });
  });
}
function trialRunner(
  root: string,
  checkout: string,
  start: AttemptStartEvidence,
  signal: AbortSignal,
  fs: typeof disk = disk,
) {
  const apiDir = path.join(checkout, 'apps/api');
  const { repository, request } = z
    .object({
      repository: z.object({
        clonePath: z
          .string()
          .min(1)
          .refine((p) => normalizeRepoPath(p) === p),
      }),
      request: z.object({
        crNumber: z.int().positive(),
        slug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
      }),
    })
    .parse(start.parents);
  return async (input?: string, handoff?: (workspace: WorkspaceArchive) => void) => {
    const session = await createReplaySession(root);
    try {
      const sourceRoot = path.join(session.trialRoot, 'source');
      const worktree = worktreePath(
        sourceRoot,
        repository.clonePath,
        crKey(request.crNumber, request.slug),
      );
      await fs.mkdir(path.dirname(worktree), { recursive: true, mode: 0o700 });
      const { origin } = await restoreWorkspace(
        archive.parse(start.workspace),
        path.join(session.trialRoot, 'git'),
        worktree,
      );
      let folder = worktree;
      for (const part of crDocsDirRel(request.crNumber, request.slug).split('/')) {
        folder = path.join(folder, part);
        const stat = await fs.lstat(folder).catch((error: unknown) => {
          if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
          throw error;
        });
        if (!stat) break;
        if (!stat.isDirectory()) throw new Error('Unsafe CR folder in restored worktree');
      }
      await fs.symlink(origin, barePath(sourceRoot, repository.clonePath), 'dir');
      const { workspace, ...facts } = start;
      await fs.writeFile(
        path.join(session.env.DATA_DIR, 'start.json'),
        JSON.stringify({ start: facts, worktree }),
        { flag: 'wx', mode: 0o600 },
      );
      return await withReplayDatabase({ apiDir, start, worktree, origin, signal }, async (db) =>
        isolatedServices(async (redis, temporal) => {
          await launch(
            apiDir,
            {
              ...session.env,
              PATH: process.env['PATH'],
              ...(input && { DOCKER_HOST: await localSocket() }),
              NODE_ENV: 'development',
              SOURCE_ROOT: sourceRoot,
              PROMPT_ROOT: path.join(checkout, '_docs/prompts'),
              DATABASE_URL: db.databaseUrl,
              REDIS_URL: redis,
              TEMPORAL_ADDRESS: temporal,
              TEMPORAL_TASK_QUEUE: db.trialId,
              AUTH0_ISSUER: 'https://invalid.invalid/',
              AUTH0_AUDIENCE: 'bench',
              WEB_ORIGIN: 'http://127.0.0.1',
              HEALTH_TOKEN: randomUUID(),
              WEBHOOK_RECONCILE_INTERVAL_MS: '60000',
              OTEL_ENABLED: 'false',
            },
            signal,
            input,
          );
          const raw = await fs.readFile(path.join(session.env.DATA_DIR, 'report.json'), 'utf8');

          const report = executorReport.parse(JSON.parse(raw));
          if (input && handoff && report.status === 'success')
            handoff(await captureWorkspace(worktree));
          if (!input && (report.responses.length > 0 || report.drives.length > 0))
            throw new Error('Unexpected provider access during dry preparation');

          return {
            ...(input ? { result: report } : {}),
            requests: report.requests,
            routing: report.routing,
            documents: report.documents,
            digest: db.digest,
            tree: workspace?.['tree'],
          };
        }),
      );
    } finally {
      await session.close();
    }
  };
}
export async function dryPair(
  root: string,
  checkout: string,
  start: AttemptStartEvidence,
  signal: AbortSignal,
) {
  const one = trialRunner(root, checkout, start, signal);
  const first = await one();
  const second = await one();
  if (canonicalJson(first) !== canonicalJson(second))
    throw new Error('Independent preparations disagree');
  return first;
}

export async function liveTrial(
  root: string,
  checkout: string,
  start: AttemptStartEvidence,
  signal: AbortSignal,
  requests: Record<string, string>[],
  fs: typeof disk = disk,
  handoff?: (workspace: WorkspaceArchive) => void,
) {
  if (
    process.platform !== 'darwin' ||
    !['claude_code', 'codex'].includes(start.execution.harness) ||
    requests.length !== 1
  )
    throw new Error('Requires one macOS subscription request');
  if (requests[0]?.['isolated']) {
    const { checkImage } = await import('./checks.js');
    try {
      await docker('image', 'inspect', '--format', '{{.Id}}', checkImage);
    } catch {
      throw new Error(`Missing local developer replay image ${checkImage}`);
    }
  }
  const env = parseEnv(
    await fs.readFile(path.resolve(import.meta.dirname, '../../../../.env'), 'utf8'),
  );
  const url = URL.parse(env['DATABASE_URL'] ?? '');
  if (
    !url ||
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    url.port !== '19303' ||
    url.pathname !== '/rogo'
  )
    throw new Error('Missing Core loopback settings');
  url.hostname = '127.0.0.1';
  url.pathname = '/rogo_develop';
  let token = env['CLAUDE_CODE_OAUTH_TOKEN'];
  if (start.execution.harness === 'codex') {
    const login = await fs.readFile(
      path.resolve(
        import.meta.dirname,
        '../../../../../../_local/rogo-core/data/harness/codex/auth.json',
      ),
      'utf8',
    );
    token = isolatedLogin(login);
  }
  if (!token) throw new Error('Missing Core subscription login');
  const one = trialRunner(root, checkout, start, signal);
  const live = await one(
    JSON.stringify({ token, developmentUrl: url.href, expected: requests[0] }),
    handoff,
  );
  if (!live.result) throw new Error('Missing trial result');
  return live.result;
}
