import { promises as disk } from 'node:fs';
import path from 'node:path';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import { registerHeadlessRunnerOverride } from '../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { crDocsDirRel } from '../../src/change-requests/core/deliverables/layout.js';
import { getActivityExecutor } from '../../src/change-requests/core/ports/ActivityExecutor.port.js';
import { getCrFolderExport } from '../../src/change-requests/core/ports/CrFolderExport.port.js';
import { attemptStartSchema } from '../../src/run-insights/core/activity-replay/attempt-start.js';
import { sessionKind } from '../../src/run-insights/core/activity-replay/preparation.js';
import { resolvedAssignment } from '../../src/run-insights/core/activity-replay/result.js';
import { sha256 } from '../../src/shared/core/domain/content-digest.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import { replayFingerprint } from './developer-tools.js';
import { invoke } from './invoke.js';
import { connectLive } from './live.js';

async function run(fs: typeof disk) {
  const dir = z.string().parse(process.env['DATA_DIR']);
  const database = new URL(z.string().parse(process.env['DATABASE_URL']));
  if (
    database.hostname !== '127.0.0.1' ||
    !/^rogo_replay_[a-f0-9]{32}$/.test(database.username) ||
    database.pathname !== `/${database.username}`
  )
    throw new Error('Not a trial database');
  const { start, worktree } = z
    .object({ start: attemptStartSchema, worktree: z.string() })
    .parse(JSON.parse(await fs.readFile(`${dir}/start.json`, 'utf8')));
  if (start.execution['mode'] !== 'headless')
    throw new Error('No isolated headless model boundary');
  const request = z
    .object({ crNumber: z.int(), slug: z.string() })
    .parse(start.parents?.['request']);
  const { wireSharedPorts, wireWorkerPorts } = await import('../../src/infrastructure/wiring.js');
  const handles = await wireSharedPorts('worker');
  let live: Awaited<ReturnType<typeof connectLive>> | undefined;
  const cancel = new AbortController();
  process.once('SIGTERM', () => {
    cancel.abort();
  });
  try {
    await handles.redisClient.ping();
    wireWorkerPorts(handles);
    if ((await getGitService().resolveWorktreePath(start.repository, start.cr)) !== worktree)
      throw new Error('Executor worktree mismatch');
    if (!(await getGitService().worktreeExists(start.repository, start.cr)))
      throw new Error('Replay worktree is not registered in the trial repository');
    const exported = await getCrFolderExport().materialize({
      changeRequestId: start.cr,
      worktreePath: worktree,
      crDocsDir: crDocsDirRel(request.crNumber, request.slug),
    });
    const documents = await Promise.all(
      exported.map(async (file) => sha256(await fs.readFile(path.join(worktree, file)))),
    );
    if (process.argv[2] === 'live')
      live = await connectLive(
        worktree,
        path.dirname(dir),
        resolvedAssignment(start),
        handles.sessionToolHost,
      );
    const routing: unknown[] = [];
    const result = await invoke(
      getActivityExecutor(),
      z
        .looseObject({
          activityType: z.string().min(1),
          changeRequestId: z.uuid(),
          correlationId: z.string().min(1),
        })
        .parse(start.input),
      cancel.signal,
      (wrap) => {
        registerHeadlessRunnerOverride(
          wrap(
            live?.runner ?? { run: () => Promise.reject(new Error('Dry runner has no provider')) },
          ),
        );
      },
      !live,
      (p) => {
        routing.push({
          model: p.model,
          effort: p.effort,
          auth: p.authMode,
          worktree: p.cwd === worktree,
          continuation: sessionKind(p) === 'continuation',
        });
        return replayFingerprint(p, start.execution.harness);
      },
    );
    await fs.writeFile(
      `${dir}/report.json`,
      JSON.stringify({
        ...result,
        routing,
        documents,
        changes: await live?.changes(),
        network: live?.network,
        commands: live?.commands,
        checks: live?.checks,
        drives: live?.drives ?? [],
      }),
      {
        mode: 0o600,
        flag: 'wx',
      },
    );
  } finally {
    await live?.close();
    handles.redisClient.disconnect();
    await Promise.allSettled([
      handles.sessionToolHost.close(),
      handles.temporalConnection.close(),
      handles.database.close(),
    ]);
  }
}
try {
  await run(disk);
} catch (error) {
  const reason = errorMessage(error);
  if (
    reason === 'Missing development subscription for claude_code' ||
    reason === 'Missing development login for claude_code'
  )
    process.stderr.write(reason);
  process.exit(1);
}
process.exit(0);
