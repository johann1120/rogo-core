// The run audit store in memory, held to the same contract as the Prisma adapter
// (test/port-contracts/RunAuditStore.contract.ts).

import {
  type AuditClaim,
  inCanonicalOrder,
  type NewRunAudit,
  type RunAudit,
} from '../../domain.js';
import { emptyAuditTrends, type RunAuditTrends } from '../../trends.js';
import {
  type AnnounceCandidate,
  type AnnouncePosition,
  comparePositions,
  type RunAuditStore,
} from '../RunAuditStore.port.js';

export interface InMemoryRunAuditStoreOptions {
  now?: () => Date;
}

const claimKey = (recordId: string, setVersion: number): string =>
  `${recordId}@${String(setVersion)}`;

// `audited_at` as Postgres renders it with six fractional digits: the clock's milliseconds and
// three zeros.
const microText = (at: Date): string => at.toISOString().replace(/Z$/, '000Z');

// Microseconds since the epoch of a six-digit UTC text, for comparing it with a millisecond bound.
function microsOf(text: string): number {
  const match = /^(.*)\.(\d{6})Z$/.exec(text);
  if (match === null) throw new Error(`not a six-digit UTC time: ${text}`);
  const [, seconds = '', fraction = '0'] = match;
  return Date.parse(`${seconds}Z`) * 1000 + Number(fraction);
}

export class InMemoryRunAuditStore implements RunAuditStore {
  readonly trendRows = new Map<string, RunAuditTrends>();
  trends(customerId: string, limit: number): Promise<RunAuditTrends> {
    const rows = this.trendRows.get(customerId) ?? emptyAuditTrends();
    return Promise.resolve(
      structuredClone({
        ...rows,
        refusals: rows.refusals.slice(0, limit),
        parks: rows.parks.slice(0, limit),
        costs: rows.costs.slice(0, limit),
      }),
    );
  }
  readonly claims = new Map<string, AuditClaim>();
  readonly audits = new Map<string, RunAudit>();
  // Each audit's `audited_at` as the column's exact text (the Date on the audit keeps its ms).
  private readonly auditedText = new Map<string, string>();
  private announced: AnnouncePosition | null = null;
  private readonly swept = new Map<number, Date>();
  private lease: { holder: string; until: number } | null = null;
  private readonly now: () => Date;

  constructor(options: InMemoryRunAuditStoreOptions = {}) {
    this.now = options.now ?? (() => new Date());
  }

  // ── claims ──

  claim(input: {
    recordId: string;
    checkSet: string;
    setVersion: number;
    claimedBy: string;
    staleBefore: Date;
  }): Promise<AuditClaim | null> {
    const key = claimKey(input.recordId, input.setVersion);
    const at = this.now();
    const existing = this.claims.get(key);
    if (existing === undefined) {
      const created: AuditClaim = {
        recordId: input.recordId,
        checkSet: input.checkSet,
        setVersion: input.setVersion,
        state: 'pending',
        analysisId: null,
        claimedAt: at,
        claimedBy: input.claimedBy,
        createdAt: at,
      };
      this.claims.set(key, created);
      return Promise.resolve({ ...created });
    }
    if (existing.state !== 'pending' || existing.claimedAt >= input.staleBefore) {
      return Promise.resolve(null);
    }
    const taken: AuditClaim = { ...existing, claimedAt: at, claimedBy: input.claimedBy };
    this.claims.set(key, taken);
    return Promise.resolve({ ...taken });
  }

  noteAnalysis(
    recordId: string,
    setVersion: number,
    claimedBy: string,
    analysisId: string,
  ): Promise<boolean> {
    const key = claimKey(recordId, setVersion);
    const claim = this.claims.get(key);
    if (claim?.state !== 'pending' || claim.claimedBy !== claimedBy) return Promise.resolve(false);
    this.claims.set(key, { ...claim, analysisId });
    return Promise.resolve(true);
  }

  complete(audit: NewRunAudit, claimedBy: string): Promise<RunAudit | null> {
    const key = claimKey(audit.recordId, audit.setVersion);
    const claim = this.claims.get(key);
    if (claim?.state !== 'pending' || claim.claimedBy !== claimedBy) return Promise.resolve(null);
    const taken = [...this.audits.values()].some(
      (a) => a.recordId === audit.recordId && a.setVersion === audit.setVersion,
    );
    if (taken) return Promise.resolve(null);
    const written: RunAudit = { ...structuredClone(audit), auditedAt: this.now() };
    this.audits.set(written.id, written);
    this.auditedText.set(written.id, microText(written.auditedAt));
    this.claims.set(key, { ...claim, state: 'done', analysisId: audit.analysisId });
    return Promise.resolve(inCanonicalOrder(structuredClone(written)));
  }

  stalePending(before: Date, limit: number, setVersions: readonly number[]): Promise<AuditClaim[]> {
    return Promise.resolve(
      [...this.claims.values()]
        .filter(
          (c) =>
            c.state === 'pending' && c.claimedAt < before && setVersions.includes(c.setVersion),
        )
        .toSorted((a, b) => a.claimedAt.getTime() - b.claimedAt.getTime())
        .slice(0, limit)
        .map((c) => ({ ...c })),
    );
  }

  staleUnknownSets(
    before: Date,
    setVersions: readonly number[],
  ): Promise<{ count: number; setVersions: number[] }> {
    const unknown = [...this.claims.values()].filter(
      (c) => c.state === 'pending' && c.claimedAt < before && !setVersions.includes(c.setVersion),
    );
    return Promise.resolve({
      count: unknown.length,
      setVersions: [...new Set(unknown.map((c) => c.setVersion))].toSorted((a, b) => a - b),
    });
  }

  doneOf(recordIds: readonly string[], setVersion: number): Promise<Set<string>> {
    return Promise.resolve(
      new Set(
        recordIds.filter((id) => this.claims.get(claimKey(id, setVersion))?.state === 'done'),
      ),
    );
  }

  // ── audits ──

  latestOf(recordId: string): Promise<RunAudit | null> {
    return Promise.resolve(this.latestWhere((a) => a.recordId === recordId));
  }

  // Its newest audited record's: sealed last (none last), then the highest set version.
  latestOfChangeRequest(changeRequestId: string): Promise<RunAudit | null> {
    return Promise.resolve(
      this.latestWhere(
        (a) => a.changeRequestId === changeRequestId,
        (a, b) => (b.sealedAt?.getTime() ?? -Infinity) - (a.sealedAt?.getTime() ?? -Infinity) || 0,
      ),
    );
  }

  private latestWhere(
    match: (audit: RunAudit) => boolean,
    first: (a: RunAudit, b: RunAudit) => number = () => 0,
  ): RunAudit | null {
    const [latest] = [...this.audits.values()]
      .filter((audit) => match(audit))
      .toSorted(
        (a, b) =>
          first(a, b) ||
          b.setVersion - a.setVersion ||
          b.auditedAt.getTime() - a.auditedAt.getTime(),
      );
    return latest === undefined ? null : inCanonicalOrder(structuredClone(latest));
  }

  // ── the sweeper ──

  takeLease(holder: string, ttlMs: number): Promise<boolean> {
    const at = this.now().getTime();
    if (this.lease !== null && this.lease.holder !== holder && this.lease.until > at) {
      return Promise.resolve(false);
    }
    this.lease = { holder, until: at + ttlMs };
    return Promise.resolve(true);
  }

  releaseLease(holder: string): Promise<void> {
    if (this.lease?.holder === holder) this.lease = null;
    return Promise.resolve();
  }

  sweptUntil(setVersion: number): Promise<Date | null> {
    return Promise.resolve(this.swept.get(setVersion) ?? null);
  }

  setSweptUntil(setVersion: number, until: Date): Promise<void> {
    this.swept.set(setVersion, until);
    return Promise.resolve();
  }

  // ── the re-announcement walk ──

  announceCandidates(input: {
    after: AnnouncePosition | null;
    settledBefore: Date;
    fromSetVersion: number;
    limit: number;
  }): Promise<AnnounceCandidate[]> {
    const settled = input.settledBefore.getTime() * 1000;
    const { after } = input;
    return Promise.resolve(
      [...this.audits.values()]
        .flatMap((audit): AnnounceCandidate[] => {
          const auditedAt = this.auditedText.get(audit.id) ?? microText(audit.auditedAt);
          if (audit.rebuild || audit.setVersion < input.fromSetVersion) return [];
          if (microsOf(auditedAt) >= settled) return [];
          const position = { auditedAt, id: audit.id };
          if (after !== null && comparePositions(position, after) <= 0) return [];
          return [
            {
              id: audit.id,
              recordId: audit.recordId,
              changeRequestId: audit.changeRequestId,
              checkSet: audit.checkSet,
              setVersion: audit.setVersion,
              complete: audit.complete,
              blockingFailed: audit.blockingFailed,
              advisoryFailed: audit.advisoryFailed,
              position,
            },
          ];
        })
        .toSorted((a, b) => comparePositions(a.position, b.position))
        .slice(0, input.limit),
    );
  }

  announcedThrough(): Promise<AnnouncePosition | null> {
    return Promise.resolve(this.announced === null ? null : { ...this.announced });
  }

  setAnnouncedThrough(position: AnnouncePosition): Promise<void> {
    if (this.announced === null || comparePositions(position, this.announced) > 0) {
      this.announced = { ...position };
    }
    return Promise.resolve();
  }

  // Test seam: stamps these audits' `audited_at` with an exact six-digit UTC text, as an UPDATE
  // of the column does on Postgres.
  stampAudits(ids: readonly string[], utcText: string): Promise<void> {
    for (const id of ids) {
      const audit = this.audits.get(id);
      if (audit === undefined) continue;
      this.audits.set(id, { ...audit, auditedAt: new Date(microsOf(utcText) / 1000) });
      this.auditedText.set(id, utcText);
    }
    return Promise.resolve();
  }
}
