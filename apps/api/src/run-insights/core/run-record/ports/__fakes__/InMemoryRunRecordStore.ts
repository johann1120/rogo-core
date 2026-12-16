// The Run Record Store in memory: every port of it over one set of maps, held to the same
// contract as the Prisma adapters (test/port-contracts/RunRecordStore.contract.ts). Immutable as
// the database is: nothing here updates a part, a record or a final capture.

import type { PartRef } from '../../domain/manifest.js';
import type { NewPart, StoredPart } from '../../domain/part.js';
import type {
  AttemptCapture,
  CrIdentity,
  NewRecord,
  RecordSummary,
  StoredRecord,
} from '../../domain/records.js';
import type { CaptureLedger } from '../CaptureLedger.port.js';
import {
  CATALOG_PAGE_MAX,
  type RecordFilter,
  type RunRecordCatalog,
  type SealOrderFrom,
} from '../RunRecordCatalog.port.js';
import type { RunRecordPurge } from '../RunRecordPurge.port.js';
import type { RunRecordReader } from '../RunRecordReader.port.js';
import type { RunRecordWriter } from '../RunRecordWriter.port.js';
import type { SealedNotice, SealedOutbox } from '../SealedOutbox.port.js';

export class InMemoryRunRecordStore
  implements
    RunRecordWriter,
    RunRecordReader,
    RunRecordCatalog,
    CaptureLedger,
    SealedOutbox,
    RunRecordPurge
{
  readonly storedParts = new Map<string, StoredPart>();
  readonly captures = new Map<string, AttemptCapture>();
  readonly records = new Map<string, StoredRecord & { refs: PartRef[] }>();
  readonly outbox = new Map<string, SealedNotice & { deliveredAt: Date | null }>();
  readonly identities = new Map<string, CrIdentity>();
  readonly purgeLog: { digest: string; purgedAt: Date; purgedBy: string; reason: string }[] = [];

  constructor(
    private since: Date = new Date(0),
    private readonly now: () => Date = () => new Date(),
  ) {}

  setRecordingSince(since: Date): void {
    this.since = since;
  }

  // A CR row deleted after the cutoff, as the database trigger keeps it.
  noteDeleted(identity: Omit<CrIdentity, 'deletedAt'>): void {
    const kept = this.identities.get(identity.changeRequestId);
    this.identities.set(identity.changeRequestId, {
      ...identity,
      baseSha: identity.baseSha ?? kept?.baseSha ?? null,
      deletedAt: this.now(),
    });
  }

  // ── writer ──

  putParts(parts: readonly NewPart[]): Promise<void> {
    for (const part of parts) {
      if (this.storedParts.has(part.digest)) continue;
      this.storedParts.set(part.digest, {
        digest: part.digest,
        kind: part.kind,
        encoding: part.encoding,
        bytes: part.bytes,
        createdAt: this.now(),
        json: part.encoding === 'json' ? structuredClone(part.json ?? null) : null,
        blob: part.encoding === 'gzip' ? (part.blob ?? null) : null,
        purged: null,
      });
    }
    return Promise.resolve();
  }

  putAttemptCapture(capture: AttemptCapture): Promise<'written' | 'kept'> {
    const key = captureKey(capture.activityRecordId, capture.attemptNumber);
    const existing = this.captures.get(key);
    if (existing?.state === 'final') return Promise.resolve('kept');
    // A try replacing an incomplete capture counts as one more try, as the database counts it.
    const tries = existing === undefined ? capture.tries : existing.tries + 1;
    this.captures.set(key, { ...structuredClone(capture), tries });
    return Promise.resolve('written');
  }

  putRecord(
    record: NewRecord,
    refs: readonly PartRef[],
  ): Promise<{ recordId: string; created: boolean }> {
    for (const ref of refs) {
      if (!this.storedParts.has(ref.digest)) {
        return Promise.reject(new Error(`part ${ref.digest} (${ref.role}) is not stored`));
      }
    }
    const generation = record.generation ?? 0;
    if (record.kind === 'final') {
      const existing = this.finalId(record.changeRequestId, generation);
      if (existing !== null) return Promise.resolve({ recordId: existing, created: false });
    }
    const createdAt = this.now();
    this.records.set(record.id, {
      ...structuredClone(record),
      generation,
      createdAt,
      refs: [...refs],
    });
    if (record.kind === 'final') {
      this.outbox.set(record.id, {
        recordId: record.id,
        changeRequestId: record.changeRequestId,
        createdAt,
        deliveredAt: null,
      });
    }
    return Promise.resolve({ recordId: record.id, created: true });
  }

  noteCrIdentity(identity: Omit<CrIdentity, 'deletedAt' | 'row'>): Promise<void> {
    if (!this.identities.has(identity.changeRequestId)) {
      this.identities.set(identity.changeRequestId, { ...identity, deletedAt: null, row: null });
    }
    return Promise.resolve();
  }

  // ── reader ──

  record(recordId: string): Promise<StoredRecord | null> {
    const found = this.records.get(recordId);
    if (found === undefined) return Promise.resolve(null);
    return Promise.resolve({
      ...this.summaryOf(recordId),
      manifest: structuredClone(found.manifest),
    });
  }

  part(digest: string): Promise<StoredPart | null> {
    const found = this.storedParts.get(digest);
    return Promise.resolve(found === undefined ? null : structuredClone(found));
  }

  parts(digests: readonly string[]): Promise<StoredPart[]> {
    return Promise.resolve(
      [...new Set(digests)].flatMap((digest) => {
        const found = this.storedParts.get(digest);
        return found === undefined ? [] : [structuredClone(found)];
      }),
    );
  }

  // ── catalog ──

  finalOf(changeRequestId: string): Promise<RecordSummary | null> {
    const id = this.finalId(changeRequestId);
    return Promise.resolve(id === null ? null : this.summaryOf(id));
  }

  latestSnapshotOf(changeRequestId: string): Promise<RecordSummary | null> {
    const latest = [...this.records.values()]
      .filter((r) => r.changeRequestId === changeRequestId && r.kind === 'snapshot')
      .toSorted((a, b) => b.generation - a.generation || b.asOf.getTime() - a.asOf.getTime())
      .at(0);
    return Promise.resolve(latest === undefined ? null : this.summaryOf(latest.id));
  }

  find(filter: RecordFilter): Promise<RecordSummary[]> {
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 500);
    const found = [...this.records.values()]
      .filter(
        (r) =>
          (filter.customerId === undefined || r.customerId === filter.customerId) &&
          (filter.repositoryId === undefined || r.repositoryId === filter.repositoryId) &&
          (filter.changeRequestId === undefined || r.changeRequestId === filter.changeRequestId) &&
          (filter.kind === undefined || r.kind === filter.kind) &&
          (filter.since === undefined || r.createdAt.getTime() >= filter.since.getTime()),
      )
      .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit);
    return Promise.resolve(found.map((r) => this.summaryOf(r.id)));
  }

  // Seal order: by when each was stored, ties in the order they were stored (a Map keeps it).
  finalsInSealOrder(from: SealOrderFrom, limit: number): Promise<RecordSummary[]> {
    const take = Math.min(Math.max(limit, 1), CATALOG_PAGE_MAX);
    const finals = [...this.records.values()]
      .filter((r) => r.kind === 'final')
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    let start: number;
    if ('after' in from) {
      const at = finals.findIndex((r) => r.id === from.after);
      start = at === -1 ? finals.length : at + 1;
    } else {
      start = finals.findIndex((r) => r.createdAt.getTime() >= from.since.getTime());
      if (start === -1) start = finals.length;
    }
    return Promise.resolve(finals.slice(start, start + take).map((r) => this.summaryOf(r.id)));
  }

  // ── capture ledger ──

  captureOf(activityRecordId: string, attemptNumber: number): Promise<AttemptCapture | null> {
    const found = this.captures.get(captureKey(activityRecordId, attemptNumber));
    return Promise.resolve(found === undefined ? null : structuredClone(found));
  }

  capturesOf(changeRequestId: string): Promise<AttemptCapture[]> {
    return Promise.resolve(
      [...this.captures.values()]
        .filter((c) => c.changeRequestId === changeRequestId)
        .map((c) => structuredClone(c)),
    );
  }

  finalRecordOf(changeRequestId: string, generation?: number): Promise<string | null> {
    return Promise.resolve(this.finalId(changeRequestId, generation));
  }

  recordingSince(): Promise<Date> {
    return Promise.resolve(this.since);
  }

  identityOf(changeRequestId: string): Promise<CrIdentity | null> {
    const found = this.identities.get(changeRequestId);
    return Promise.resolve(found === undefined ? null : structuredClone(found));
  }

  storedDigests(digests: readonly string[]): Promise<Set<string>> {
    return Promise.resolve(new Set(digests.filter((d) => this.storedParts.has(d))));
  }

  // ── outbox ──

  undelivered(limit: number): Promise<SealedNotice[]> {
    return Promise.resolve(
      [...this.outbox.values()]
        .filter((n) => n.deliveredAt === null)
        .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .slice(0, limit)
        .map((n) => ({
          recordId: n.recordId,
          changeRequestId: n.changeRequestId,
          createdAt: n.createdAt,
        })),
    );
  }

  markDelivered(recordId: string): Promise<void> {
    const notice = this.outbox.get(recordId);
    if (notice?.deliveredAt === null) notice.deliveredAt = this.now();
    return Promise.resolve();
  }

  // ── purge ──

  purge(digest: string, purgedBy: string, reason: string): Promise<boolean> {
    const part = this.storedParts.get(digest);
    if (part === undefined) return Promise.resolve(false);
    const purgedAt = this.now();
    this.purgeLog.push({ digest, purgedAt, purgedBy, reason });
    if (part.purged === null) {
      this.storedParts.set(digest, {
        ...part,
        json: null,
        blob: null,
        purged: { at: purgedAt, reason },
      });
    }
    return Promise.resolve(true);
  }

  // Of that generation; without one, the highest generation's.
  private finalId(changeRequestId: string, generation?: number): string | null {
    let found: (StoredRecord & { refs: PartRef[] }) | null = null;
    for (const record of this.records.values()) {
      if (record.changeRequestId !== changeRequestId || record.kind !== 'final') continue;
      if (generation !== undefined && record.generation !== generation) continue;
      if (found === null || record.generation > found.generation) found = record;
    }
    return found?.id ?? null;
  }

  private summaryOf(recordId: string): RecordSummary {
    const found = this.records.get(recordId);
    if (found === undefined) throw new Error(`no record ${recordId}`);
    return {
      id: found.id,
      changeRequestId: found.changeRequestId,
      crNumber: found.crNumber,
      customerId: found.customerId,
      repositoryId: found.repositoryId,
      kind: found.kind,
      generation: found.generation,
      asOf: found.asOf,
      crStatus: found.crStatus,
      manifestDigest: found.manifestDigest,
      gaps: structuredClone(found.gaps),
      createdAt: found.createdAt,
    };
  }
}

function captureKey(activityRecordId: string, attemptNumber: number): string {
  return `${activityRecordId}#${String(attemptNumber)}`;
}
