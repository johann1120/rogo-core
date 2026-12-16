// The CR store's leases in Postgres (_plans/one-cr-store.md 6.7, 7.2): `change_requests.cr_leases`,
// a child of each change request's `cr` row (deleting the change request deletes them). The only
// writer of the table. Two kinds share it: the preview lease, one row per change request whose
// `preview_deploy` asked for a preview slot (key `preview`), and the verification leases, one row
// per managed verification run, naming the attempt that owns its port block (key
// `verification:<runId>`, `PrismaCrVerificationLeases`). A claim counts and claims
// in one interactive transaction, as `PrismaStartAdmission` does (_plans/rogo-preview-cap-and-build.md
// 1.3, the former `PrismaPreviewLeaseStore`):
//
// 1. A BLOCKING transaction-scoped advisory lock on the fixed `preview-leases` key: a second claim
//    waits here until the first commits, so two change requests can never both read a free slot.
// 2. Already held → still held, `attemptStartedAt` refreshed (a redo or a Resume runs
//    `preview_deploy` again).
// 3. Otherwise count `held` rows — every change request in this database — and promote/insert as
//    `held` when below `max`; else record (or keep) a `waiting` row and name the holders.
//
// Lowering `max` never evicts: only new claims compare against it.

import type { Prisma, PrismaClient } from '@prisma/client';

import type {
  CrLease,
  CrLeaseClaim,
  CrLeaseClaimed,
  CrLeaseState,
  CrVerificationLease,
  CrVerificationLeaseOpen,
  ICrLeases,
  ICrVerificationLeases,
} from '../../../core/ports/CrStore.port.js';

// Each holder of the lock does a handful of single-row reads and writes.
const LEASE_TX_TIMEOUT_MS = 30_000;
const LOCK_KEY = 'preview-leases';
const PREVIEW = 'preview';
const VERIFICATION = 'verification';
const previewKey = (crId: string) => ({ crId_leaseKey: { crId, leaseKey: PREVIEW } });

const LEASE_SELECT = {
  crId: true,
  repositoryId: true,
  workflowId: true,
  state: true,
  requestedAt: true,
  acquiredAt: true,
  attemptStartedAt: true,
  cr: {
    select: {
      changeRequest: { select: { crNumber: true, repository: { select: { name: true } } } },
    },
  },
} as const satisfies Prisma.CrLeaseSelect;

type LeaseRow = Prisma.CrLeaseGetPayload<{ select: typeof LEASE_SELECT }>;
type Db = PrismaClient | Prisma.TransactionClient;

function stateOf(value: string): CrLeaseState {
  if (value === 'held' || value === 'waiting') return value;
  throw new Error(`cr_leases.state holds an unknown value: ${value}`);
}

function leaseOf(row: LeaseRow): CrLease {
  return {
    crId: row.crId,
    repositoryName: row.cr.changeRequest.repository.name,
    number: row.cr.changeRequest.crNumber,
    repositoryId: row.repositoryId,
    workflowId: row.workflowId,
    state: stateOf(row.state),
    requestedAt: row.requestedAt,
    acquiredAt: row.acquiredAt,
    attemptStartedAt: row.attemptStartedAt,
  };
}

// Holders oldest by when they became held, waiters by when they asked (`index.leases`).
export async function listCrLeases(db: Db, state: CrLeaseState): Promise<CrLease[]> {
  const rows = await db.crLease.findMany({
    where: { kind: PREVIEW, state },
    select: LEASE_SELECT,
    orderBy:
      state === 'held'
        ? [{ acquiredAt: 'asc' }, { requestedAt: 'asc' }, { id: 'asc' }]
        : [{ requestedAt: 'asc' }, { id: 'asc' }],
  });
  return rows.map((row) => leaseOf(row));
}

// A stranded reset's release of the change request's lease, inside its transaction: a lease is a
// live slot, not history. True when there was one.
export async function releaseCrLeaseIn(
  tx: Prisma.TransactionClient,
  crId: string,
): Promise<boolean> {
  const { count } = await tx.crLease.deleteMany({ where: { crId, kind: PREVIEW } });
  return count > 0;
}

export class PrismaCrLeases implements ICrLeases {
  readonly verification: ICrVerificationLeases;

  constructor(private readonly prisma: PrismaClient) {
    this.verification = new PrismaCrVerificationLeases(prisma);
  }

  async claim(claim: CrLeaseClaim): Promise<CrLeaseClaimed> {
    const { crId, repositoryId, workflowId, max, at } = claim;
    return await this.prisma.$transaction(
      async (tx): Promise<CrLeaseClaimed> => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${LOCK_KEY}, 0))`;
        const existing = await tx.crLease.findUnique({
          where: previewKey(crId),
          select: { state: true },
        });
        const previous = existing === null ? null : stateOf(existing.state);

        if (previous === 'held') {
          await tx.crLease.update({
            where: previewKey(crId),
            data: { repositoryId, workflowId, attemptStartedAt: at },
          });
          return { taken: true, previous };
        }

        const held = await tx.crLease.count({ where: { kind: PREVIEW, state: 'held' } });
        if (held < max) {
          await tx.crLease.upsert({
            where: previewKey(crId),
            create: {
              crId,
              repositoryId,
              workflowId,
              state: 'held',
              requestedAt: at,
              acquiredAt: at,
              attemptStartedAt: at,
            },
            // A waiting row keeps its `requestedAt`.
            update: {
              repositoryId,
              workflowId,
              state: 'held',
              acquiredAt: at,
              attemptStartedAt: at,
            },
          });
          return { taken: true, previous };
        }

        await tx.crLease.upsert({
          where: previewKey(crId),
          create: { crId, repositoryId, workflowId, state: 'waiting', requestedAt: at },
          update: { repositoryId, workflowId },
        });
        return { taken: false, previous, holders: await listCrLeases(tx, 'held') };
      },
      { timeout: LEASE_TX_TIMEOUT_MS, maxWait: LEASE_TX_TIMEOUT_MS },
    );
  }

  async release(crId: string): Promise<boolean> {
    const { count } = await this.prisma.crLease.deleteMany({ where: { crId, kind: PREVIEW } });
    return count > 0;
  }

  async get(crId: string): Promise<CrLease | null> {
    const row = await this.prisma.crLease.findUnique({
      where: previewKey(crId),
      select: LEASE_SELECT,
    });
    return row === null ? null : leaseOf(row);
  }
}

// ── Verification leases (7.2) ──

const VERIFICATION_SELECT = {
  crId: true,
  repositoryId: true,
  ownerAttemptId: true,
  runId: true,
  project: true,
  state: true,
  requestedAt: true,
  acquiredAt: true,
  portBase: true,
  claimId: true,
} as const satisfies Prisma.CrLeaseSelect;

type VerificationRow = Prisma.CrLeaseGetPayload<{ select: typeof VERIFICATION_SELECT }>;

function verificationOf(row: VerificationRow): CrVerificationLease {
  if (row.runId === null || row.ownerAttemptId === null) {
    throw new Error('cr_leases holds a verification lease with no run or owner');
  }
  return {
    crId: row.crId,
    repositoryId: row.repositoryId,
    attemptId: row.ownerAttemptId,
    runId: row.runId,
    project: row.project ?? '',
    state: stateOf(row.state),
    requestedAt: row.requestedAt,
    acquiredAt: row.acquiredAt,
    portBase: row.portBase,
    claimId: row.claimId,
  };
}

export class PrismaCrVerificationLeases implements ICrVerificationLeases {
  constructor(private readonly prisma: PrismaClient) {}

  async open(lease: CrVerificationLeaseOpen): Promise<void> {
    const existing = await this.get(lease.runId);
    if (existing !== null) {
      if (existing.crId !== lease.crId || existing.attemptId !== lease.attemptId) {
        throw new Error(`verification run ${lease.runId} is another attempt's`);
      }
      return;
    }
    await this.prisma.crLease.create({
      data: {
        crId: lease.crId,
        kind: VERIFICATION,
        leaseKey: `${VERIFICATION}:${lease.runId}`,
        repositoryId: lease.repositoryId,
        workflowId: `cr-${lease.crId}`,
        state: 'waiting',
        requestedAt: lease.at,
        ownerAttemptId: lease.attemptId,
        runId: lease.runId,
        project: lease.project,
      },
    });
  }

  async hold(
    runId: string,
    claim: { readonly portBase: number; readonly claimId: string; readonly at: Date },
  ): Promise<void> {
    const { count } = await this.prisma.crLease.updateMany({
      where: { runId, kind: VERIFICATION },
      data: {
        state: 'held',
        portBase: claim.portBase,
        claimId: claim.claimId,
        acquiredAt: claim.at,
        attemptStartedAt: claim.at,
      },
    });
    if (count === 0) throw new Error(`verification run ${runId} has no lease`);
  }

  async get(runId: string): Promise<CrVerificationLease | null> {
    const row = await this.prisma.crLease.findFirst({
      where: { runId, kind: VERIFICATION },
      select: VERIFICATION_SELECT,
    });
    return row === null ? null : verificationOf(row);
  }

  async list(): Promise<CrVerificationLease[]> {
    const rows = await this.prisma.crLease.findMany({
      where: { kind: VERIFICATION },
      select: VERIFICATION_SELECT,
      orderBy: [{ requestedAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => verificationOf(row));
  }

  async release(runId: string): Promise<boolean> {
    const { count } = await this.prisma.crLease.deleteMany({
      where: { runId, kind: VERIFICATION },
    });
    return count > 0;
  }
}
