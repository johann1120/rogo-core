import type { PrismaClient } from '@prisma/client';
import { type CrStatus, progressOfState } from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';

import { eligibility } from '../../../src/change-requests/core/cleanup/eligibility.js';
import {
  type DescribeWorkflow,
  PrismaCrCleanupReader,
} from '../../../src/change-requests/infrastructure/data/prisma/PrismaCrCleanupReader.js';
import { PrismaCrEndings } from '../../../src/change-requests/infrastructure/data/prisma/PrismaCrEndings.js';
import { PrismaParkFacts } from '../../../src/change-requests/infrastructure/data/prisma/PrismaParkFacts.js';
import { materializeCrFixture } from '../../_helpers/projected-cr-fixture.js';

const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
const C = '00000000-0000-4000-8000-000000000003';
const D = '00000000-0000-4000-8000-000000000004';
const E = '00000000-0000-4000-8000-000000000005';
const T0 = new Date('2026-10-23T10:00:00.000Z');
const T1 = new Date('2026-10-23T11:00:00.000Z');
const T2 = new Date('2026-10-23T12:00:00.000Z');

function checkpoint(crId: string, status: CrStatus, at = T1) {
  const { projection } = materializeCrFixture({
    crId,
    status: status === 'blocked' ? 'implementation' : status,
    completedAt: at,
  });
  if (status === 'blocked') {
    const stepKey = projection.state.position.crStepKey;
    if (stepKey === null) throw new Error('fixture has no current step');
    projection.state.position.cycle = 1;
    projection.state.park = {
      id: `park:${crId}`,
      kind: 'error',
      cause: { kind: 'work', code: 'failed' },
      reasonRef: null,
      stepKey,
      cycle: 1,
      recordIds: [],
      since: at.toISOString(),
      allowedInputs: ['resume', 'redo'],
      sourceRef: null,
    };
  }
  return {
    crId,
    generation: projection.generation,
    seq: projection.seq,
    schemaVersion: projection.state.schemaVersion,
    // The progress as the document holds it: no record ids (one-cr-store 8.4).
    state: progressOfState(projection.state),
    updatedAt: T2,
  };
}

function legacy(id: string, status: CrStatus = 'completed', worktreePath: string | null = '/wt') {
  return {
    id,
    repositoryId: 'repo',
    repository: { name: 'app' },
    crNumber: 1,
    slug: 'reader',
    status,
    worktreePath,
    featureBranchName: 'feature/reader',
    prUrl: 'https://example.test/stale/pull/99',
    updatedAt: T0,
    completedAt: T0,
  };
}

function selected(id: string, filter: unknown): boolean {
  if (filter === undefined) return true;
  if (typeof filter === 'string') return id === filter;
  if (typeof filter !== 'object' || filter === null) return false;
  const values: unknown = Object.getOwnPropertyDescriptor(filter, 'in')?.value;
  return Array.isArray(values) && values.includes(id);
}

function database(rows: ReturnType<typeof legacy>[], projections: ReturnType<typeof checkpoint>[]) {
  const prisma = {
    changeRequest: {
      findMany: vi.fn(
        (query: { where?: { id?: unknown; status?: unknown; worktreePath?: unknown } } = {}) =>
          Promise.resolve(
            rows.filter(
              (row) =>
                selected(row.id, query.where?.id) &&
                selected(row.status, query.where?.status) &&
                (query.where?.worktreePath === undefined || row.worktreePath !== null),
            ),
          ),
      ),
      findUnique: vi.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve(rows.find((row) => row.id === where.id) ?? null),
      ),
    },
    // The CR store's progress reads (`doc->'progress'`, one-cr-store 8.6) answer from the
    // fixture's checkpoints, the ids filter taken from the query's parameters; any other read is the
    // cleanup reader's own.
    $queryRaw: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => {
      if (!strings.join('?').includes("doc->'progress'"))
        return Promise.resolve([{ id: A, at: T0 }]);
      const ids = values.find((value): value is string[] => Array.isArray(value));
      return Promise.resolve(
        projections
          .filter((row) => ids === undefined || ids.includes(row.crId))
          .toSorted(
            (a, b) => a.updatedAt.getTime() - b.updatedAt.getTime() || a.crId.localeCompare(b.crId),
          )
          .map((row) => ({
            crId: row.crId,
            progress: { state: row.state, updatedAt: row.updatedAt.toISOString() },
            generation: row.generation,
            version: 0,
          })),
      );
    }),
  };
  return prisma as unknown as PrismaClient;
}

const cleanup = (prisma: PrismaClient) =>
  new PrismaCrCleanupReader(prisma, {
    describe: () => Promise.resolve({ status: { name: 'RUNNING' } }),
  });

describe('canonical candidate selection in Prisma background readers', () => {
  it('triages a canonical blocked CR even when its legacy status is planning', async () => {
    const prisma = database(
      [legacy(A, 'planning'), legacy(B, 'blocked'), legacy(C, 'blocked')],
      [checkpoint(A, 'blocked'), checkpoint(B, 'implementation')],
    );
    expect(await new PrismaParkFacts(prisma).blocked()).toEqual([A]);
  });

  it('lists terminal checkpoints by their actual ending time before applying the limit', async () => {
    const latest = checkpoint(A, 'completed', T2);
    latest.state.delivery.pr = { url: 'https://example.test/current/pull/7', number: 7 };
    const earliest = checkpoint(B, 'failed', T1);
    const old = checkpoint(C, 'cancelled', T0);
    const prisma = database(
      [legacy(A, 'implementation'), legacy(B, 'planning'), legacy(C), legacy(D), legacy(E)],
      [latest, checkpoint(D, 'implementation'), old, earliest],
    );
    const endings = new PrismaCrEndings(prisma);
    expect(await endings.since(T1, 1)).toEqual([
      { changeRequestId: B, status: 'failed', prUrl: null, updatedAt: T1 },
    ]);
    expect(await endings.since(T1, 10)).toEqual([
      { changeRequestId: B, status: 'failed', prUrl: null, updatedAt: T1 },
      {
        changeRequestId: A,
        status: 'completed',
        prUrl: 'https://example.test/current/pull/7',
        updatedAt: T2,
      },
    ]);
  });

  it('reads the current lifecycle and PR instead of a legacy ending or URL', async () => {
    const prisma = database([legacy(A)], [checkpoint(A, 'implementation')]);
    expect(await new PrismaCrEndings(prisma).of(A)).toEqual({
      changeRequestId: A,
      status: 'implementation',
      prUrl: null,
      updatedAt: T2,
    });
  });

  it('never authorizes terminal cleanup from a conflicting legacy status', async () => {
    const reader = cleanup(database([legacy(A)], [checkpoint(A, 'implementation')]));
    const [current] = await reader.byIds([A]);
    expect(current).toMatchObject({ status: 'implementation', failedAt: null });
    if (current === undefined) throw new Error('canonical fixture missing');
    expect(
      eligibility(current, { now: T2, failedGraceDays: 1, reconcileForceKilled: false }, null),
    ).toEqual({ eligible: false, reason: 'active' });
    expect(await reader.withWorktreeByStatus(['completed'])).toEqual([]);
  });

  it('selects cleanup resources by canonical status and uses terminal.at without a failure event', async () => {
    const reader = cleanup(
      database(
        [legacy(A, 'implementation'), legacy(B, 'failed'), legacy(C, 'failed', null)],
        [checkpoint(A, 'failed', T1), checkpoint(B, 'implementation'), checkpoint(C, 'failed')],
      ),
    );
    const rows = await reader.withWorktreeByStatus(['failed']);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: A,
      status: 'failed',
      failedAt: T1,
      repositoryId: 'repo',
      worktreePath: '/wt',
      featureBranchName: 'feature/reader',
    });
    expect((await reader.byIds([B]))[0]).toMatchObject({
      status: 'implementation',
      failedAt: null,
    });
  });

  it("reads a cancelled CR's terminal.at as its cancel time, never as a failure time", async () => {
    const reader = cleanup(
      database([legacy(A, 'implementation')], [checkpoint(A, 'cancelled', T1)]),
    );
    const rows = await reader.withWorktreeByStatus(['cancelled']);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: A, status: 'cancelled', failedAt: null, cancelledAt: T1 });
  });

  it('does not invent progress or destructive eligibility when the projection is missing', async () => {
    const prisma = database([legacy(A)], []);
    expect(await cleanup(prisma).byIds([A])).toEqual([]);
    expect(await cleanup(prisma).withWorktreeByStatus(['completed'])).toEqual([]);
    expect(await new PrismaCrEndings(prisma).of(A)).toBeNull();
    expect(await new PrismaCrEndings(prisma).since(T0, 10)).toEqual([]);
    expect(await new PrismaParkFacts(prisma).blocked()).toEqual([]);
  });

  it('rejects malformed projected state instead of using the legacy row', async () => {
    const invalid = checkpoint(A, 'failed');
    Object.assign(invalid.state.lifecycle, { at: 'not-a-date' });
    const prisma = database([legacy(A)], [invalid]);
    await expect(cleanup(prisma).byIds([A])).rejects.toThrow();
    await expect(new PrismaCrEndings(prisma).of(A)).rejects.toThrow();
    await expect(new PrismaParkFacts(prisma).blocked()).rejects.toThrow();
  });

  // The progress's identity is its state's own (one-cr-store 8.6): only a state naming another
  // change request than the document holding it can disagree.
  it('rejects a progress whose state names another change request', async () => {
    const invalid = checkpoint(A, 'failed');
    invalid.state.crId = B;
    const prisma = database([legacy(A)], [invalid]);
    await expect(cleanup(prisma).byIds([A])).rejects.toThrow('stored projection identity');
    await expect(new PrismaCrEndings(prisma).of(A)).rejects.toThrow('stored projection identity');
  });
});

// The adapter's own mapping of Temporal's describe (formerly the e2e half of the CrCleanupReader
// contract spec): `workflowState` reads only the injected `describe`, never Prisma.
const reader = (describeWorkflow: DescribeWorkflow, describeTimeoutMs = 2000) =>
  new PrismaCrCleanupReader(database([], []), {
    describe: describeWorkflow,
    describeTimeoutMs,
  });
// Answers only long after any deadline.
const hangs: DescribeWorkflow = () =>
  new Promise((_resolve, reject) => {
    setTimeout(() => {
      reject(new Error('answered far too late'));
    }, 60_000).unref();
  });

describe("PrismaCrCleanupReader — Temporal's describe, mapped", () => {
  it('asks for the workflow id `cr-<id>`, and maps each status', async () => {
    const asked: string[] = [];
    const says =
      (name: string): DescribeWorkflow =>
      (workflowId) => {
        asked.push(workflowId);
        return Promise.resolve({ status: { name } });
      };
    expect(await reader(says('RUNNING')).workflowState(A)).toBe('open');
    for (const name of ['COMPLETED', 'FAILED', 'CANCELLED', 'TERMINATED', 'TIMED_OUT']) {
      expect(await reader(says(name)).workflowState(A)).toBe('closed');
    }
    expect(await reader(says('UNSPECIFIED')).workflowState(A)).toBe('unknown');
    expect(await reader(says('CONTINUED_AS_NEW')).workflowState(A)).toBe('unknown');
    expect(asked[0]).toBe(`cr-${A}`);
    expect(new Set(asked)).toEqual(new Set([`cr-${A}`]));
  });

  it('no answer in time is unknown, never closed', async () => {
    const notAsked = vi.fn<DescribeWorkflow>(() => Promise.reject(new Error('not asked')));
    expect(await reader(hangs, 50).workflowState(B)).toBe('unknown');

    const findMany = vi.fn(() => Promise.resolve([]));
    const prisma = { changeRequest: { findMany } } as unknown as PrismaClient;
    const empty = new PrismaCrCleanupReader(prisma, { describe: notAsked, describeTimeoutMs: 50 });
    expect(await empty.byIds([])).toEqual([]);
    expect(notAsked).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();
  });
});
