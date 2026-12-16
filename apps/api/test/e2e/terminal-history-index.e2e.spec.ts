// The history index's PostgreSQL ordering/scope contract. Deliberately outside the kept smoke set.
import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaCrStore } from '../../src/change-requests/infrastructure/data/prisma/PrismaCrStore.js';
import { PrismaActivityRecordRepository } from '../../src/change-requests/infrastructure/data/prisma/PrismaCrStoreAttemptRows.js';
import { PrismaBlobStore } from '../../src/shared/infrastructure/data/prisma/PrismaBlobStore.js';
import { dataDir, expectOk, http } from './_setup.js';

const prisma = new PrismaClient({
  adapter: new PrismaPg({
    connectionString:
      process.env['E2E_DATABASE_URL'] ??
      'postgresql://rogo:rogo@localhost:19403/rogo?schema=public',
  }),
});
const store = new PrismaCrStore(prisma, {
  records: () => new PrismaActivityRecordRepository(prisma),
  blobs: new PrismaBlobStore(prisma),
});
let clientId: string | undefined;
let repositoryA: string;
let repositoryB: string;
let foreign: string;
let active: string;
type Outcome = 'completed' | 'failed' | 'cancelled';
const rows: { id: string; at: string; outcome: Outcome }[] = [];
async function postId(path: string, body: Record<string, unknown>): Promise<string> {
  return expectOk(await http<{ data: { id: string } }>('POST', path, body)).data.id;
}
async function create(repositoryId: string): Promise<string> {
  return postId('/api/dev/change-requests', {
    repositoryId,
    title: `terminal history ${randomUUID()}`,
    requirements: 'Terminal index contract',
  });
}
async function terminal(repositoryId: string, outcome: Outcome, at: string): Promise<string> {
  const id = await create(repositoryId);
  const read = await store.read(id);
  const state = read?.view.progress?.state;
  if (read === null || state === undefined)
    throw new Error('Creation did not initialize the canonical progress document');
  const next = {
    ...read.view,
    progress: {
      state: {
        ...state,
        lifecycle: {
          kind: 'terminal' as const,
          outcome,
          at,
          evidenceRefs: [],
          retiredParkRef: null,
        },
      },
      updatedAt: at,
    },
  };
  await prisma.$executeRaw`UPDATE change_requests.cr SET status=${outcome},doc=${JSON.stringify(next)}::jsonb WHERE cr_id=${id}::uuid`;
  await prisma.changeRequest.update({
    where: { id },
    data: { status: outcome, completedAt: new Date(at) },
  });
  return id;
}
beforeAll(async () => {
  const suffix = randomUUID();
  clientId = await postId('/api/clients', { name: `terminal history ${suffix}` });
  const customerId = await postId('/api/customers', {
    clientId,
    name: `terminal history ${suffix}`,
  });
  const productId = await postId('/api/products', {
    customerId,
    name: `terminal history ${suffix}`,
  });
  const projectId = await postId('/api/projects', {
    productId,
    name: `terminal history ${suffix}`,
  });
  const repository = () => ({
    projectId,
    name: `terminal history ${randomUUID()}`,
    repoUrl: `${dataDir()}/fixtures/rogo-e2e-fixture.git`,
    defaultBranch: 'develop',
  });
  repositoryA = await postId('/api/repositories', repository());
  repositoryB = await postId('/api/repositories', repository());
  for (const [outcome, at] of [
    ['completed', '2026-11-11T12:00:00.000Z'],
    ['failed', '2026-11-11T11:00:00.000Z'],
    ['cancelled', '2026-11-11T11:00:00.000Z'],
    ['completed', '2026-11-10T10:00:00.000Z'],
  ] as const) {
    rows.push({ id: await terminal(repositoryA, outcome, at), outcome, at });
  }
  foreign = await terminal(repositoryB, 'completed', '2026-11-12T12:00:00.000Z');
  active = await create(repositoryA);
});
afterAll(async () => {
  try {
    if (clientId !== undefined) expectOk(await http('DELETE', `/api/clients/${clientId}`));
  } finally {
    await prisma.$disconnect();
  }
});
const expected = () =>
  rows
    .toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.id.localeCompare(a.id))
    .map((row) => row.id);
describe('terminal history index — PostgreSQL', () => {
  it('returns completed, failed and cancelled outcomes newest first and excludes drafts and other repositories', async () => {
    const page = await store.index.terminal({ repositoryIds: [repositoryA], limit: 50 });
    expect(page).toEqual({ ids: expected(), nextCursor: null });
    const progress = await store.progressOf(page.ids);
    for (const row of rows)
      expect(progress.get(row.id)?.progress.state.lifecycle).toMatchObject({
        kind: 'terminal',
        outcome: row.outcome,
        at: row.at,
      });
    expect(page.ids).not.toContain(active);
    expect(page.ids).not.toContain(foreign);
  });
  it('pages through tied terminal times without repetition or gaps, with the last returned id as cursor', async () => {
    const first = await store.index.terminal({ repositoryIds: [repositoryA], limit: 2 });
    expect(first.ids).toEqual(expected().slice(0, 2));
    expect(first.nextCursor).toBe(first.ids.at(-1));
    if (first.nextCursor === null) throw new Error('Missing page cursor');
    const second = await store.index.terminal({
      repositoryIds: [repositoryA],
      limit: 2,
      cursor: first.nextCursor,
    });
    expect(second).toEqual({ ids: expected().slice(2), nextCursor: null });
    expect(new Set([...first.ids, ...second.ids]).size).toBe(rows.length);
  });
  it('holds repository scope for individual, combined and empty repository sets', async () => {
    expect(await store.index.terminal({ repositoryIds: [], limit: 2 })).toEqual({
      ids: [],
      nextCursor: null,
    });
    expect(await store.index.terminal({ repositoryIds: [repositoryB], limit: 50 })).toEqual({
      ids: [foreign],
      nextCursor: null,
    });
    const combined = await store.index.terminal({
      repositoryIds: [repositoryA, repositoryB],
      limit: 50,
    });
    expect(combined.ids).toEqual([foreign, ...expected()]);
  });
  it('returns an empty page for a cursor from another repository or a missing cursor', async () => {
    for (const cursor of [foreign, randomUUID()])
      expect(
        await store.index.terminal({ repositoryIds: [repositoryA], cursor, limit: 50 }),
      ).toEqual({ ids: [], nextCursor: null });
  });
  it('refuses a cursor that exists in the repository but is not terminal', async () => {
    expect(
      await store.index.terminal({ repositoryIds: [repositoryA], cursor: active, limit: 50 }),
    ).toEqual({ ids: [], nextCursor: null });
  });
  it('clears a prior host-merge observation when recovery begins a new generation', async () => {
    const id = await terminal(repositoryB, 'completed', '2026-11-13T12:00:00.000Z');
    const before = await store.read(id);
    if (before === null) throw new Error('Missing terminal CR');
    await store.apply(
      id,
      { generation: before.generation, version: before.version, opId: 'merge-observed' },
      { kind: 'hostMergeObserved', sha: 'merged-sha', at: '2026-11-13T12:01:00.000Z' },
    );
    const merged = await store.read(id);
    expect(merged?.view.hostMerge).toMatchObject({ sha: 'merged-sha' });
    if (merged === null) throw new Error('Missing merged CR');
    await store.apply(
      id,
      { generation: merged.generation, version: merged.version, opId: 'recover-new-generation' },
      { kind: 'recoveryStarted', generation: merged.generation + 1, reason: 'restart' },
    );
    expect((await store.read(id))?.view.hostMerge).toBeUndefined();
  });
});
