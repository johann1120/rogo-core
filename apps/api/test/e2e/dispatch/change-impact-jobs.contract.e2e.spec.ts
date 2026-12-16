import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { ImpactJobInput } from '../../../src/dispatch/core/ports/ImpactJobs.port.js';
import { PrismaDispatchStore } from '../../../src/dispatch/infrastructure/data/prisma/PrismaDispatchStore.js';
import { PrismaImpactJobs } from '../../../src/dispatch/infrastructure/data/prisma/PrismaImpactJobs.js';
import { DatabaseRuntime } from '../../../src/shared/infrastructure/data/prisma/DatabaseRuntime.js';
import { PrismaSweepLeases } from '../../../src/shared/infrastructure/data/prisma/PrismaSweepLeases.js';
import { impactClockProbe } from '../../_helpers/impact-job-clock.js';
import {
  IMPACT_CONTRACT_NOW,
  impactJobInput,
  impactJobsContract,
} from '../../port-contracts/ImpactJobs.contract.js';

const connectionString =
  process.env['E2E_DATABASE_URL'] ?? 'postgresql://rogo:rogo@localhost:19403/rogo';
// The live e2e worker remains running; its published polling lease isolates generated jobs.
const pollHolder = `impact-contract:${randomUUID()}`;
let pollRuntime: DatabaseRuntime | undefined;
let pollTimer: ReturnType<typeof setInterval> | undefined;
let renewal = Promise.resolve();
let pollLeaseLost = false;
beforeAll(async () => {
  pollRuntime = new DatabaseRuntime({
    connectionString,
    processName: 'impact-contract-poll-lease',
  });
  await pollRuntime.start();
  const leases = new PrismaSweepLeases(pollRuntime.prisma);
  await vi.waitFor(
    async () => {
      expect(await leases.acquire('dispatch.change_impact.poll', pollHolder, 30_000)).toBe(true);
    },
    { timeout: 10_000, interval: 50 },
  );
  pollTimer = setInterval(() => {
    renewal = leases.acquire('dispatch.change_impact.poll', pollHolder, 30_000).then(
      (held) => {
        if (!held) pollLeaseLost = true;
      },
      () => {
        pollLeaseLost = true;
      },
    );
  }, 10_000);
  pollTimer.unref();
});
afterAll(async () => {
  if (pollTimer !== undefined) clearInterval(pollTimer);
  await renewal;
  if (pollRuntime === undefined) return;
  try {
    await new PrismaSweepLeases(pollRuntime.prisma).release(
      'dispatch.change_impact.poll',
      pollHolder,
    );
  } finally {
    await pollRuntime.close();
  }
  expect(pollLeaseLost).toBe(false);
});
impactJobsContract('PostgreSQL', async () => {
  const runtime = new DatabaseRuntime({ connectionString, processName: 'impact-jobs-contract' });
  await runtime.start();
  let now = IMPACT_CONTRACT_NOW;
  const customers = new Set<string>();
  const probe = impactClockProbe(new PrismaDispatchStore(runtime.prisma), (at) => {
    now = at;
  });
  class ContractJobs extends PrismaImpactJobs {
    override enqueue(input: ImpactJobInput, at: Date, tx?: unknown) {
      customers.add(input.customerId);
      return super.enqueue(input, at, tx);
    }
  }
  return {
    ...probe,
    jobs: new ContractJobs(runtime.prisma, () => now, probe.store),
    transaction: <T>(work: (tx: unknown) => Promise<T>) => runtime.prisma.$transaction(work),
    setClock: (value: Date) => {
      now = value;
    },
    teardown: async () => {
      try {
        const where = { customerId: { in: [...customers] } };
        await runtime.prisma.dispatchImpactJob.deleteMany({ where });
        await runtime.prisma.dispatchImpactBudget.deleteMany({ where });
        await runtime.prisma.dispatchJudgement.deleteMany({ where });
      } finally {
        await runtime.close();
      }
    },
  };
});
it('an old binary UPDATE cannot mutate source-fenced advice, including rows predating the nonce', async () => {
  const runtime = new DatabaseRuntime({
    connectionString,
    processName: 'impact-legacy-write-fence',
  });
  await runtime.start();
  const db = runtime.prisma;
  const customerId = randomUUID();
  const changeRequestId = randomUUID();
  const store = new PrismaDispatchStore(db);
  const write = {
    customerId,
    changeRequestId,
    sinceKey: 'legacy-basis',
    headSha: 'legacy-landed',
    verdict: 'affects' as const,
    reason: 'Accepted current assessment.',
    redo: null,
    note: null,
    askId: randomUUID(),
  };
  try {
    const legacy = await store.saveJudgement(write);
    // This is the SQL shape of an old Prisma upsert update: neither new column is named.
    const oldUpdate = () => db.$executeRaw`UPDATE dispatch.judgements
      SET verdict='unaffected', reason='Old inline assessment.', redo=NULL, note='Old answer',
          ask_id=NULL, attempts=99, created_at=now() WHERE id=${legacy.id}::uuid`;
    await oldUpdate();
    expect(await store.judgementsOf([changeRequestId])).toEqual([
      expect.objectContaining({ verdict: 'unaffected', attempts: 99 }),
    ]);
    // Existing source-aware rows are migrated with a null nonce; they are protected too.
    await db.$executeRaw`UPDATE dispatch.judgements SET source_version=${'a'.repeat(64)},
      verdict='affects' WHERE id=${legacy.id}::uuid`;
    const migrated = await db.dispatchJudgement.findUniqueOrThrow({ where: { id: legacy.id } });
    expect(migrated.sourceWriteNonce).toBeNull();
    await oldUpdate();
    expect(await db.dispatchJudgement.findUniqueOrThrow({ where: { id: legacy.id } })).toEqual(
      migrated,
    );
    const accepted = await store.saveJudgement(
      { ...write, sourceVersion: 'b'.repeat(64) },
      { attempts: 1 },
    );
    expect(accepted).toMatchObject({
      sourceVersion: 'b'.repeat(64),
      verdict: 'affects',
      attempts: 1,
    });
    expect(accepted).not.toHaveProperty('sourceWriteNonce');
    const current = await db.dispatchJudgement.findUniqueOrThrow({ where: { id: legacy.id } });
    expect(current.sourceWriteNonce).not.toBeNull();
    await oldUpdate();
    expect(await db.dispatchJudgement.findUniqueOrThrow({ where: { id: legacy.id } })).toEqual(
      current,
    );
    await store.saveJudgement({ ...write, sourceVersion: 'c'.repeat(64), verdict: 'unsure' });
    const next = await db.dispatchJudgement.findUniqueOrThrow({ where: { id: legacy.id } });
    expect(next).toMatchObject({ sourceVersion: 'c'.repeat(64), verdict: 'unsure', attempts: 2 });
    expect(next.sourceWriteNonce).not.toBe(current.sourceWriteNonce);
  } finally {
    await db.dispatchJudgement.deleteMany({ where: { customerId } });
    await runtime.close();
  }
});
it('actual CR and repository deletion remove plain-ID impact jobs and receipts atomically', async () => {
  const runtime = new DatabaseRuntime({ connectionString, processName: 'impact-job-deletion' });
  await runtime.start();
  const db = runtime.prisma;
  const client = await db.client.create({
    data: { name: 'impact-delete-' + randomUUID(), isActive: false },
  });
  const customer = await db.customer.create({
    data: { name: 'impact', clientId: client.id, isActive: false },
  });
  try {
    const product = await db.product.create({
      data: { name: 'impact', customerId: customer.id, isActive: false },
    });
    const project = await db.project.create({
      data: { name: 'impact', productId: product.id, isActive: false },
    });
    const repository = await db.repository.create({
      data: {
        name: 'impact',
        projectId: project.id,
        repoUrl: 'file:///e2e/impact-job-contract.git',
        isActive: false,
      },
    });
    const cr = await db.changeRequest.create({
      data: {
        repositoryId: repository.id,
        title: 'impact owner',
        crNumber: 1,
        slug: 'impact-owner',
      },
    });
    const jobs = new PrismaImpactJobs(db, () => IMPACT_CONTRACT_NOW);
    const job = await jobs.enqueue(
      impactJobInput({
        customerId: customer.id,
        repositoryId: repository.id,
        changeRequestId: cr.id,
      }),
      IMPACT_CONTRACT_NOW,
    );
    await jobs.claim({
      id: job.id,
      owner: 'delete',
      attemptId: randomUUID(),
      now: IMPACT_CONTRACT_NOW,
      leaseMs: 1000,
      maxPerDay: 2,
      maxAttempts: 2,
      hasModel: true,
    });
    await db.changeRequest.delete({ where: { id: cr.id } });
    expect(await jobs.get(job.id)).toBeNull();
    expect(await jobs.attemptsOf(job.id)).toEqual([]);
    const next = await jobs.enqueue(
      impactJobInput({ customerId: customer.id, repositoryId: repository.id }),
      IMPACT_CONTRACT_NOW,
    );
    await db.repository.delete({ where: { id: repository.id } });
    expect(await jobs.get(next.id)).toBeNull();
  } finally {
    await db.client.delete({ where: { id: client.id } });
    await db.dispatchImpactBudget.deleteMany({ where: { customerId: customer.id } });
    await runtime.close();
  }
});
it('a lease expiring while a heartbeat waits for its row lock cannot be revived', async () => {
  const runtime = new DatabaseRuntime({ connectionString, processName: 'impact-job-row-wait' });
  await runtime.start();
  const db = runtime.prisma;
  let now = IMPACT_CONTRACT_NOW;
  const jobs = new PrismaImpactJobs(db, () => now);
  const input = impactJobInput();
  let release: (() => void) | undefined;
  try {
    const job = await jobs.enqueue(input, now);
    const claimed = await jobs.claim({
      id: job.id,
      owner: 'waiting',
      attemptId: randomUUID(),
      now,
      leaseMs: 1000,
      maxPerDay: 2,
      maxAttempts: 2,
      hasModel: true,
    });
    if (claimed?.owner == null || claimed.attemptId === null) throw new Error('Expected claim');
    let entered!: () => void;
    const began = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const locked = db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM dispatch.change_impact_jobs WHERE id=${job.id}::uuid FOR UPDATE`;
      entered();
      await hold;
    });
    await began;
    const heartbeat = jobs.heartbeat(
      { id: job.id, epoch: claimed.epoch, owner: claimed.owner, attemptId: claimed.attemptId },
      now,
      5000,
    );
    now = new Date(now.getTime() + 1001);
    if (release === undefined) throw new Error('Missing lock release');
    release();
    await locked;
    expect(await heartbeat).toBe(false);
    expect(await jobs.get(job.id)).toMatchObject({ leaseUntil: claimed.leaseUntil });
  } finally {
    if (release !== undefined) release();
    await db.dispatchImpactJob.deleteMany({ where: { customerId: input.customerId } });
    await db.dispatchImpactBudget.deleteMany({ where: { customerId: input.customerId } });
    await runtime.close();
  }
});
