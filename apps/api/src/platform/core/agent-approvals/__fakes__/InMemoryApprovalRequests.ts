// The approval requests' store in memory: the fake `pnpm check` runs the service and the contract
// on (test/port-contracts/ApprovalRequests.fake.spec.ts). Every method reads and writes without an
// await in between, so each conditional change is atomic within the process, as the Prisma
// adapter's single statements are in the database.

import type {
  ApprovalClaim,
  ApprovalReference,
  ApprovalRequest,
  ApprovalRequestFilter,
  ApprovalRequests,
  ApprovalResult,
  NewApprovalRequest,
} from '../ApprovalRequests.port.js';

const DEFAULT_LIMIT = 50;

function copy(request: ApprovalRequest): ApprovalRequest {
  return structuredClone(request);
}

export class InMemoryApprovalRequests implements ApprovalRequests {
  private readonly rows = new Map<string, ApprovalRequest>();
  private lease: { holder: string; until: number } | null = null;

  createOrFindPending(
    input: NewApprovalRequest,
  ): Promise<{ request: ApprovalRequest; created: boolean }> {
    for (const row of this.rows.values()) {
      if (row.status !== 'pending' || row.dedupeKey !== input.dedupeKey) continue;
      if (row.expiresAt.getTime() <= input.at.getTime()) {
        this.put({ ...row, status: 'expired', decidedAt: input.at, updatedAt: input.at });
        continue;
      }
      return Promise.resolve({ request: copy(row), created: false });
    }
    const request: ApprovalRequest = {
      id: input.id,
      subject: { ...input.subject },
      tool: input.tool,
      args: structuredClone(input.args),
      facts: structuredClone(input.facts),
      reason: input.reason,
      requestedBy: input.requestedBy,
      requestedBySub: input.requestedBySub,
      via: input.via === undefined || input.via === null ? null : structuredClone(input.via),
      dedupeKey: input.dedupeKey,
      status: 'pending',
      decidedBy: null,
      decidedAt: null,
      claimedAt: null,
      executionId: null,
      result: null,
      expiresAt: input.expiresAt,
      createdAt: input.at,
      updatedAt: input.at,
    };
    this.put(request);
    return Promise.resolve({ request: copy(request), created: true });
  }

  byId(id: string): Promise<ApprovalRequest | null> {
    const row = this.rows.get(id);
    return Promise.resolve(row === undefined ? null : copy(row));
  }

  private matching(filter: ApprovalRequestFilter): ApprovalRequest[] {
    return [...this.rows.values()]
      .filter((row) => filter.status === undefined || filter.status.includes(row.status))
      .filter((row) => filter.requestedBy === undefined || row.requestedBy === filter.requestedBy)
      .filter(
        (row) =>
          filter.requestedBySub === undefined || row.requestedBySub === filter.requestedBySub,
      )
      .filter(
        (row) =>
          filter.requestedByPrefix === undefined ||
          row.requestedBy.startsWith(filter.requestedByPrefix),
      )
      .filter(
        (row) =>
          filter.decidedSince === undefined ||
          (row.decidedAt !== null && row.decidedAt.getTime() > filter.decidedSince.getTime()),
      )
      .filter(
        (row) =>
          filter.subject === undefined ||
          (row.subject.kind === filter.subject.kind && row.subject.id === filter.subject.id),
      )
      .filter(
        (row) =>
          filter.before === undefined ||
          row.createdAt.getTime() < filter.before.createdAt.getTime() ||
          (row.createdAt.getTime() === filter.before.createdAt.getTime() &&
            row.id.localeCompare(filter.before.id) < 0),
      )
      .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))
      .slice(0, filter.limit ?? DEFAULT_LIMIT);
  }

  references(filter: ApprovalRequestFilter): Promise<ApprovalReference[]> {
    return Promise.resolve(
      this.matching(filter).map(({ id, subject, createdAt }) =>
        structuredClone({ id, subject, createdAt }),
      ),
    );
  }

  list(filter: ApprovalRequestFilter): Promise<ApprovalRequest[]> {
    return Promise.resolve(this.matching(filter).map((row) => copy(row)));
  }

  claim(id: string, claim: ApprovalClaim): Promise<ApprovalRequest | null> {
    const row = this.rows.get(id);
    if (row?.status !== 'pending' || row.expiresAt.getTime() <= claim.at.getTime()) {
      return Promise.resolve(null);
    }
    return Promise.resolve(
      this.put({
        ...row,
        status: 'claimed',
        decidedBy: claim.decidedBy,
        claimedAt: claim.at,
        executionId: claim.executionId,
        updatedAt: claim.at,
      }),
    );
  }

  decidePending(
    id: string,
    to: 'rejected' | 'withdrawn',
    by: string,
    at: Date,
    requesterIds: readonly string[] = [by],
  ): Promise<ApprovalRequest | null> {
    const row = this.rows.get(id);
    if (row?.status !== 'pending') return Promise.resolve(null);
    if (to === 'withdrawn' && !requesterIds.includes(row.requestedBy)) return Promise.resolve(null);
    return Promise.resolve(
      this.put({ ...row, status: to, decidedBy: by, decidedAt: at, updatedAt: at }),
    );
  }

  expireDue(at: Date, id?: string): Promise<ApprovalRequest[]> {
    const expired: ApprovalRequest[] = [];
    for (const row of this.rows.values()) {
      if (id !== undefined && row.id !== id) continue;
      if (row.status !== 'pending' || row.expiresAt.getTime() > at.getTime()) continue;
      expired.push(this.put({ ...row, status: 'expired', decidedAt: at, updatedAt: at }));
    }
    return Promise.resolve(expired);
  }

  finish(
    id: string,
    executionId: string,
    outcome: { status: 'approved' | 'failed'; result: ApprovalResult; at: Date },
  ): Promise<ApprovalRequest | null> {
    const row = this.rows.get(id);
    if (row?.status !== 'claimed' || row.executionId !== executionId) {
      return Promise.resolve(null);
    }
    return Promise.resolve(
      this.put({
        ...row,
        status: outcome.status,
        result: structuredClone(outcome.result),
        decidedAt: outcome.at,
        updatedAt: outcome.at,
      }),
    );
  }

  claimedBefore(before: Date, limit: number): Promise<ApprovalRequest[]> {
    const rows = [...this.rows.values()]
      .filter(
        (row) =>
          row.status === 'claimed' &&
          row.claimedAt !== null &&
          row.claimedAt.getTime() < before.getTime(),
      )
      .toSorted((a, b) => (a.claimedAt?.getTime() ?? 0) - (b.claimedAt?.getTime() ?? 0))
      .slice(0, limit);
    return Promise.resolve(rows.map((row) => copy(row)));
  }

  reclaim(id: string, previous: Date, at: Date): Promise<ApprovalRequest | null> {
    const row = this.rows.get(id);
    if (row?.status !== 'claimed' || row.claimedAt?.getTime() !== previous.getTime()) {
      return Promise.resolve(null);
    }
    return Promise.resolve(this.put({ ...row, claimedAt: at, updatedAt: at }));
  }

  takeLease(holder: string, ttlMs: number): Promise<boolean> {
    const now = Date.now();
    if (this.lease !== null && this.lease.until > now && this.lease.holder !== holder) {
      return Promise.resolve(false);
    }
    this.lease = { holder, until: now + ttlMs };
    return Promise.resolve(true);
  }

  releaseLease(holder: string): Promise<void> {
    if (this.lease?.holder === holder) this.lease = null;
    return Promise.resolve();
  }

  // Test hook: every row, as stored.
  all(): ApprovalRequest[] {
    return [...this.rows.values()].map((row) => copy(row));
  }

  private put(row: ApprovalRequest): ApprovalRequest {
    this.rows.set(row.id, row);
    return copy(row);
  }
}
