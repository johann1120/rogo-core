import { execFile, spawnSync } from 'node:child_process';
import { promises as disk } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { expect, it } from 'vitest';
import { withReplayDatabase } from '../../scripts/activity-bench/database.js';
import { createReplaySession } from '../../scripts/activity-bench/subscriptions.js';
import { trialDatabase } from '../../src/change-requests/infrastructure/data/prisma/PrismaCrStoreReplay.js';
import {
  registerSubscriptionLogin,
  resetSubscriptionLogins,
} from '../../src/models/core/ports/SubscriptionLogin.port.js';
import { SubscriptionGate } from '../../src/models/infrastructure/agents/subscriptions/SubscriptionGate.js';
import { PrismaSubscriptionStore } from '../../src/models/infrastructure/data/prisma/PrismaSubscriptionStore.js';
import { withTimeout } from '../../src/shared/core/domain/timeout.js';
import { FakeClaudeCodeRunner } from '../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';
import { deferred } from '../_helpers/transaction-disposal-pg.js';
import { replayFixture } from '../unit/run-insights/activity-replay/database-fixture.js';

type Session = Awaited<ReturnType<typeof createReplaySession>>;

async function confinedRead(own: Session, sibling: Session) {
  const source = `
    const fs=require('node:fs');
    const read=dir=>fs.readFileSync(dir+'/session.json','utf8');
    if(process.env.DATABASE_URL || process.env.CLAUDE_CODE_OAUTH_TOKEN)process.exit(1);
    try{read(process.argv[1]);process.exit(2)}catch(e){if(e.code!=='ERR_ACCESS_DENIED')throw e}
    process.stdout.write(read(process.env.DATA_DIR));
  `;
  const result = await promisify(execFile)(
    process.execPath,
    ['--permission', `--allow-fs-read=${own.trialRoot}`, '-e', source, sibling.env.DATA_DIR],
    { env: own.env, cwd: own.trialRoot },
  );
  return result.stdout;
}

async function fixture(fs: typeof disk) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'replay-private-'));
  try {
    const first = await createReplaySession(root);
    const next = await createReplaySession(root);
    await fs.writeFile(path.join(first.env.DATA_DIR, 'session.json'), 'first');
    await fs.writeFile(path.join(next.env.DATA_DIR, 'session.json'), 'second');
    expect(await Promise.all([confinedRead(first, next), confinedRead(next, first)])).toEqual([
      'first',
      'second',
    ]);
    await first.close();
    await expect(fs.access(first.trialRoot)).rejects.toMatchObject({ code: 'ENOENT' });
    await next.close();
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

it('keeps sessions private across two permission-confined fixture processes', () => fixture(disk));

const ignore = (): undefined => undefined;

async function raceSlots(a: PrismaSubscriptionStore, b: PrismaSubscriptionStore) {
  const harnesses = ['claude_code', 'codex'] as const;
  await a.ensure(harnesses);
  for (const harness of harnesses) {
    await a.updateSettings(harness, { maxConcurrent: 1, enabled: true });
    registerSubscriptionLogin(harness, { hasLogin: () => Promise.resolve(true) });
  }
  const main = await a.acquireLease('claude_code', {
    holder: 'existing',
    kind: 'headless',
    ttlMs: 90_000,
  });
  if (!main) throw new Error('Expected a free main slot');
  const entered = deferred<string>();
  const waiting = deferred<boolean>();
  const release = deferred<boolean>();
  const retry = deferred<boolean>();
  const abort = new AbortController();
  const primary = new FakeClaudeCodeRunner();
  const fallback = new FakeClaudeCodeRunner(async ({ cwd }) => {
    entered.resolve(cwd);
    await release.promise;
    return { finalText: cwd };
  });
  const run = (store: PrismaSubscriptionStore, cwd: string) => {
    const gate = new SubscriptionGate({
      harness: 'claude_code',
      runner: primary,
      runners: () => new Map([['codex', fallback]]),
      store: () => store,
      logger: { info: ignore, warn: ignore },
      beat: ignore,
      clock: {
        now: Date.now,
        sleep: async () => {
          waiting.resolve(true);
          await retry.promise;
        },
      },
      slotWaitMs: 15_000,
    });
    return gate.run({
      cwd,
      correlationId: cwd,
      authMode: 'subscription',
      model: 'claude-opus-5-5',
      prompt: 'fixture',
      signal: abort.signal,
      subscription: {
        holder: cwd,
        links: [
          {
            index: 1,
            harness: 'codex',
            profile: 'headless-codex-gpt-6-1-sol',
            model: 'gpt-6.1-sol',
            effort: 'medium',
            maxTurns: 300,
            family: 'openai',
          },
        ],
      },
    });
  };
  const jobs = [run(a, '/a'), run(b, '/b')];
  try {
    const first = Promise.race(jobs);
    const ready = Promise.all([entered.promise, waiting.promise]);
    const [winner] = await withTimeout(
      Promise.race([
        ready,
        first.then(() => {
          throw new Error('Trial finished without waiting for release');
        }),
      ]),
      10_000,
    );
    for (const store of [a, b]) {
      const busy = await store.get('codex');
      expect(busy?.leases.map((lease) => lease.holder)).toEqual([winner]);
    }
    expect(fallback.calls).toHaveLength(1);
    release.resolve(true);
    await first;
    const beforeRetry = await b.get('codex');
    expect(beforeRetry?.leases).toEqual([]);
    retry.resolve(true);
    const results = await Promise.all(jobs);
    expect(results.map((result) => result.finalText)).toEqual(['/a', '/b']);
    expect(results.map((result) => result.subscription?.link)).toEqual([1, 1]);
    expect(primary.calls).toHaveLength(0);
    expect(fallback.calls).toHaveLength(2);
    const states = await b.list();
    expect(states.flatMap((state) => state.leases.map((lease) => lease.id))).toEqual([main.id]);
  } finally {
    abort.abort();
    release.resolve(true);
    retry.resolve(true);
    await Promise.allSettled(jobs);
    await a.releaseLease(main.id);
  }
  const remaining = await b.list();
  expect(remaining.flatMap((item) => item.leases)).toEqual([]);
}

it('serializes two independent fallback gates through one PostgreSQL slot and releases every lease', async ({
  skip,
}) => {
  if (
    spawnSync('docker', ['image', 'inspect', 'pgvector/pgvector:pg18'], { timeout: 10_000 })
      .status !== 0
  )
    skip('Needs local pgvector:pg18 image and Docker');
  const { start, paths } = replayFixture();
  let container = '';
  await withReplayDatabase(
    { start, ...paths, apiDir: path.resolve(import.meta.dirname, '../..') },
    async ({ trialId, databaseUrl }) => {
      container = trialDatabase(trialId);
      const client = () =>
        new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
      const left = client();
      const right = client();
      try {
        await raceSlots(new PrismaSubscriptionStore(left), new PrismaSubscriptionStore(right));
      } finally {
        resetSubscriptionLogins();
        await Promise.all([left.$disconnect(), right.$disconnect()]);
      }
    },
  );
  expect(container).not.toEqual('');
  expect(spawnSync('docker', ['container', 'inspect', container]).status).not.toBe(0);
}, 240_000);

it.skipIf(process.platform !== 'darwin')(
  'enforces the trial filesystem and network boundary with the actual live launcher profile',
  async () => {
    const { providerTunnel, profile } = await import('../../scripts/activity-bench/confinement.js');
    const tunnel = await providerTunnel();
    const root = await disk.mkdtemp(path.join(await disk.realpath(tmpdir()), 'bench-boundary-'));
    try {
      const worktree = path.join(root, 'work');
      const scratch = path.join(root, 'scratch');
      await disk.mkdir(worktree);
      await disk.mkdir(scratch);
      const hidden = path.join(root, 'sibling');
      const visible = path.join(worktree, 'visible');
      await disk.writeFile(hidden, 'private');
      await disk.writeFile(visible, 'trial');
      await disk.symlink(hidden, path.join(worktree, 'link'));
      const launch = (command: string, args: string[], input?: string, editing = false) =>
        spawnSync(
          '/usr/bin/sandbox-exec',
          ['-p', profile(command, worktree, [scratch], tunnel.port, editing), command, ...args],
          { env: { HOME: scratch }, cwd: worktree, encoding: 'utf8', input, timeout: 3000 },
        );
      expect(launch('/bin/cat', [visible]).stdout).toBe('trial');
      expect(launch('/bin/cat', [hidden]).stderr).toContain('Operation not permitted');
      expect(launch('/bin/cat', [path.join(worktree, 'link')]).status).not.toBe(0);
      expect(launch('/usr/bin/touch', [visible]).status).not.toBe(0);
      const touch = (file: string) => launch('/usr/bin/touch', [file], undefined, true).status;
      expect(touch(visible)).toBe(0);
      expect(touch(path.join(worktree, 'new'))).toBe(0);
      expect(touch(path.join(worktree, 'link'))).not.toBe(0);
      expect(touch(hidden)).not.toBe(0);
      for (const folder of ['.git', '.claude', '_rogo/change-requests']) {
        await disk.mkdir(path.join(worktree, folder), { recursive: true });
        expect(touch(path.join(worktree, folder, 'config'))).not.toBe(0);
      }
      expect(launch('/usr/bin/touch', [path.join(scratch, 'ok')]).status).toBe(0);
      expect(launch('/bin/sh', ['-c', 'exec /bin/cat visible']).status).not.toBe(0);
      expect(launch('/usr/bin/nc', ['-z', '127.0.0.1', String(tunnel.port)]).status).toBe(0);
      expect(
        launch('/usr/bin/nc', [
          '-zv',
          '127.0.0.1',
          String(tunnel.port === 33_333 ? 33_334 : 33_333),
        ]).stderr,
      ).toContain('Operation not permitted');
      const { connect } = await import('node:net');
      const refusal = await new Promise<string>((resolve, reject) => {
        const client = connect(tunnel.port, '127.0.0.1', () =>
          client.write('CONNECT example.invalid:443 HTTP/1.1\r\nHost: example.invalid\r\n\r\n'),
        );
        client.on('error', reject);
        client.once('data', (chunk: Buffer) => {
          client.destroy();
          resolve(chunk.toString());
        });
      });
      expect(refusal).toContain('403');
    } finally {
      tunnel.close();
      await disk.rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);
