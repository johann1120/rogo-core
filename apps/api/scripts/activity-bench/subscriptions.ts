import { promises as disk } from 'node:fs';
import path from 'node:path';
import type { HarnessId } from '@rogo/api-schemas';
import { getHeadlessRunner } from '../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { subscriptionHarnesses } from '../../src/models/core/domain/subscriptions/subscription.js';
import {
  getSubscriptionStore,
  type ISubscriptionStore,
  registerSubscriptionStore,
  resetSubscriptionStore,
} from '../../src/models/core/ports/SubscriptionStore.port.js';
import { privateDir } from '../../src/run-insights/infrastructure/bench/activity-replay/private-dir.js';

function sessionEnv(trialRoot: string) {
  return {
    DATA_DIR: path.join(trialRoot, 'data'),
    HOME: path.join(trialRoot, 'home'),
    XDG_CACHE_HOME: path.join(trialRoot, 'cache'),
    TMPDIR: path.join(trialRoot, 'tmp'),
  };
}

export async function createReplaySession(
  scratch: string,
  fs: Pick<typeof disk, 'realpath' | 'mkdtemp' | 'rm'> = disk,
) {
  const base = await fs.realpath(scratch);
  await privateDir(base, false);
  const trialRoot = await fs.mkdtemp(path.join(base, 'session-'));
  const close = () => fs.rm(trialRoot, { recursive: true, force: true });
  const env = sessionEnv(trialRoot);
  try {
    for (const dir of Object.values(env)) await privateDir(dir);
    return { trialRoot, env, close };
  } catch (error) {
    await close();
    throw error;
  }
}

function developmentDatabase(value: string) {
  const url = URL.parse(value);
  if (
    !url ||
    !['postgresql:', 'postgres:'].includes(url.protocol) ||
    url.hostname !== '127.0.0.1' ||
    url.port !== '19303' ||
    url.pathname !== '/rogo_develop' ||
    url.search ||
    url.hash ||
    !url.username ||
    !url.password
  ) {
    throw new Error('Expected the Core development subscription database on loopback');
  }
  return url;
}

async function connect(url: URL) {
  const { PrismaPg } = await import('@prisma/adapter-pg');
  const { PrismaClient } = await import('@prisma/client');
  const { PrismaSubscriptionStore } = await import(
    '../../src/models/infrastructure/data/prisma/PrismaSubscriptionStore.js'
  );
  const adapter = new PrismaPg({
    host: url.hostname,
    port: Number(url.port),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    max: 2,
    connectionTimeoutMillis: 5000,
  });
  const client = new PrismaClient({ adapter });
  return { store: new PrismaSubscriptionStore(client), close: () => client.$disconnect() };
}

interface ReplaySubscriptionOptions {
  developmentUrl: string;
  trialRoot: string;
  harnesses: readonly HarnessId[];
}
type Connect = (url: URL) => Promise<{ store: ISubscriptionStore; close: () => Promise<void> }>;

async function verifySession(trialRoot: string) {
  const { env } = await import('../../src/env.js');
  const trial = URL.parse(env.DATABASE_URL);
  if (
    trial?.hostname !== '127.0.0.1' ||
    !trial.username.startsWith('rogo_replay_') ||
    trial.pathname !== `/${trial.username}`
  )
    throw new Error('Expected a disposable trial database');
  if (
    env.NODE_ENV !== 'development' ||
    env.ROGO_STACK.startsWith('rogo-core-prod') ||
    env.CLAUDE_RUN_RECORD_DIR ||
    env.CLAUDE_RUN_REPLAY_DIR ||
    env.SUBSCRIPTION_STUB ||
    !/^session-[a-zA-Z0-9]{6}$/.test(path.basename(trialRoot))
  ) {
    throw new Error('Expected a fresh development runner with live harness wiring');
  }
  await privateDir(trialRoot, false);
  const active = new Map(Object.entries(process.env));
  active.set('DATA_DIR', env.DATA_DIR);
  for (const [name, dir] of Object.entries(sessionEnv(trialRoot))) {
    if (active.get(name) !== dir) throw new Error(`Missing private trial ${name}`);
    await privateDir(dir, false);
  }
}

const refused = () =>
  Promise.reject(new Error('Cannot administer development subscriptions from replay'));

function leasedStore(shared: ISubscriptionStore, trial: ISubscriptionStore): ISubscriptionStore {
  const own = new Set<string>();
  return {
    ensure: refused,
    clearCooldown: refused,
    clearLeases: refused,
    updateSettings: refused,
    list: () => shared.list(),
    get: async (harness) => {
      const state = await shared.get(harness);
      if (!state) return null;
      const isolated = await trial.get(harness);
      return { ...state, cooldown: state.cooldown ?? isolated?.cooldown ?? null };
    },
    recordUsage: (harness, usage) => trial.recordUsage(harness, usage),
    setCooldown: (harness, cooldown) => trial.setCooldown(harness, cooldown),
    acquireLease: async (harness, params) => {
      if (params.kind !== 'headless') return refused();
      const lease = await shared.acquireLease(harness, params);
      if (lease) own.add(lease.id);
      return lease;
    },
    renewLease: (id, ttl) => (own.has(id) ? shared.renewLease(id, ttl) : refused()),
    releaseLease: async (id) => {
      if (!own.has(id)) return refused();
      await shared.releaseLease(id);
      own.delete(id);
    },
  };
}

export async function installReplaySubscriptions(
  options: ReplaySubscriptionOptions,
  open: Connect = connect,
) {
  const database = developmentDatabase(options.developmentUrl);
  if (Object.values(process.env).includes(options.developmentUrl))
    throw new Error('Shared subscription credentials must stay outside the environment');
  await verifySession(options.trialRoot);
  const harnesses = new Set(options.harnesses);
  if (harnesses.size === 0) throw new Error('Missing recorded subscription harness');
  const { SubscriptionGate } = await import(
    '../../src/models/infrastructure/agents/subscriptions/SubscriptionGate.js'
  );
  const { hasSubscriptionLogin } = await import(
    '../../src/models/core/ports/SubscriptionLogin.port.js'
  );
  for (const harness of harnesses) {
    if (
      !subscriptionHarnesses().includes(harness) ||
      !(getHeadlessRunner(harness) instanceof SubscriptionGate)
    )
      throw new Error(`Missing subscription gate for ${harness}`);
    if (!(await hasSubscriptionLogin(harness)))
      throw new Error(`Missing development login for ${harness}`);
  }
  const connection = await open(database);
  try {
    for (const harness of harnesses) {
      if (!(await connection.store.get(harness)))
        throw new Error(`Missing development subscription for ${harness}`);
    }
    const trial = getSubscriptionStore();
    await trial.ensure([...harnesses]);
    registerSubscriptionStore(leasedStore(connection.store, trial));
    return async () => {
      resetSubscriptionStore();
      await connection.close();
    };
  } catch (error) {
    await connection.close();
    throw error;
  }
}
