// The Run Record Store CONTRACT (_plans/cr-retro/run-analysis-service.md, 3.4;
// std.solid-in-run-services): parts stored once by digest, captures kept once final, one final
// record per change request with its outbox row, snapshots beside it, purges that keep the
// digest. Run against the in-memory store in `pnpm check` (RunRecordStore.fake.spec.ts) and
// against Prisma on the e2e database (test/e2e/run-insights/run-record-store.contract.e2e.spec.ts).

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  MANIFEST_SCHEMA_VERSION,
  type Manifest,
  manifestDigest,
  type PartRef,
  type RecordKind,
} from '../../src/run-insights/core/run-record/domain/manifest.js';
import {
  blobPart,
  contentOf,
  jsonPart,
  type NewPart,
} from '../../src/run-insights/core/run-record/domain/part.js';
import type { NewRecord } from '../../src/run-insights/core/run-record/domain/records.js';
import type { CaptureLedger } from '../../src/run-insights/core/run-record/ports/CaptureLedger.port.js';
import type {
  RunRecordCatalog,
  SealOrderFrom,
} from '../../src/run-insights/core/run-record/ports/RunRecordCatalog.port.js';
import type { RunRecordPurge } from '../../src/run-insights/core/run-record/ports/RunRecordPurge.port.js';
import type { RunRecordReader } from '../../src/run-insights/core/run-record/ports/RunRecordReader.port.js';
import type { RunRecordWriter } from '../../src/run-insights/core/run-record/ports/RunRecordWriter.port.js';
import type { SealedOutbox } from '../../src/run-insights/core/run-record/ports/SealedOutbox.port.js';

export interface RunRecordStoreHarness {
  writer: RunRecordWriter;
  reader: RunRecordReader;
  catalog: RunRecordCatalog;
  ledger: CaptureLedger;
  outbox: SealedOutbox;
  purge: RunRecordPurge;
  teardown?(): Promise<void>;
}

// Unique content per run, so a store that outlives the run (Postgres) never dedups a part
// another run of this spec stored.
function unique(label: string): string {
  return `${label}:${randomUUID()}`;
}

function manifestFor(changeRequestId: string, kind: RecordKind, parts: PartRef[]): Manifest {
  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    changeRequestId,
    crNumber: 7,
    customerId: null,
    repositoryId: null,
    kind,
    asOf: new Date().toISOString(),
    crStatus: kind === 'final' ? 'completed' : 'implementation',
    parts,
    codeRefs: { base: null, attempts: [], finalHead: null, redoHeads: [], prUrl: null },
    rogoShas: [],
    gaps: [],
  };
}

function recordFor(
  changeRequestId: string,
  kind: RecordKind,
  parts: PartRef[],
  over: Partial<NewRecord> = {},
): NewRecord {
  const manifest = manifestFor(changeRequestId, kind, parts);
  return {
    id: randomUUID(),
    changeRequestId,
    crNumber: 7,
    customerId: null,
    repositoryId: null,
    kind,
    asOf: new Date(),
    crStatus: manifest.crStatus,
    manifest,
    manifestDigest: manifestDigest(manifest),
    gaps: [],
    ...over,
  };
}

function refOf(role: string, part: NewPart): PartRef {
  return { role, kind: part.kind, digest: part.digest };
}

export function describeRunRecordStoreContract(
  name: string,
  factory: () => Promise<RunRecordStoreHarness>,
): void {
  describe(`Run Record Store contract — ${name}`, () => {
    let h: RunRecordStoreHarness;

    beforeAll(async () => {
      h = await factory();
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    it('stores a json part once by digest and reads it back', async () => {
      const title = unique('json');
      const part = jsonPart('cr', { title, n: 1 });
      await h.writer.putParts([part]);
      // The same value with its keys in another order is the same part.
      const again = jsonPart('cr', { n: 1, title });
      expect(again.digest).toBe(part.digest);
      await h.writer.putParts([part, again]);
      const read = await h.reader.part(part.digest);
      expect(read).toMatchObject({
        digest: part.digest,
        kind: 'cr',
        encoding: 'json',
        bytes: part.bytes,
        json: part.json,
        purged: null,
      });
      expect((await h.ledger.storedDigests([part.digest, 'f'.repeat(64)])).has(part.digest)).toBe(
        true,
      );
    });

    it('stores a gzip part and gives its content back', async () => {
      const text = `{"line":1}\n${unique('transcript')}\n`;
      const part = blobPart('transcript', Buffer.from(text));
      await h.writer.putParts([part]);
      const read = await h.reader.part(part.digest);
      expect(read?.encoding).toBe('gzip');
      expect(read?.bytes).toBe(Buffer.byteLength(text));
      expect(read === null ? null : contentOf(read)?.toString('utf8')).toBe(text);
    });

    it('replaces an incomplete capture and keeps a final one', async () => {
      const cr = randomUUID();
      const attempt = randomUUID();
      const base = {
        activityRecordId: attempt,
        attemptNumber: 1,
        changeRequestId: cr,
        tries: 1,
        capturedAt: new Date(),
        parts: [],
      };
      expect(
        await h.writer.putAttemptCapture({
          ...base,
          state: 'incomplete',
          gaps: [
            { role: 'transcripts', kind: 'transcript', reason: 'unreadable', expected: false },
          ],
        }),
      ).toBe('written');
      expect(await h.writer.putAttemptCapture({ ...base, state: 'final', gaps: [] })).toBe(
        'written',
      );
      expect(await h.writer.putAttemptCapture({ ...base, state: 'incomplete', gaps: [] })).toBe(
        'kept',
      );
      const kept = await h.ledger.captureOf(attempt, 1);
      expect(kept).toMatchObject({ state: 'final', tries: 2, gaps: [] });
      expect(await h.ledger.captureOf(attempt, 2)).toBeNull();
      expect((await h.ledger.capturesOf(cr)).map((c) => c.activityRecordId)).toEqual([attempt]);
    });

    it('writes one final record per change request, with its outbox row', async () => {
      const cr = randomUUID();
      const part = jsonPart('cr', { id: cr });
      await h.writer.putParts([part]);
      const first = recordFor(cr, 'final', [refOf('cr', part)]);
      expect(await h.writer.putRecord(first, [refOf('cr', part)])).toEqual({
        recordId: first.id,
        created: true,
      });
      const second = recordFor(cr, 'final', [refOf('cr', part)]);
      expect(await h.writer.putRecord(second, [refOf('cr', part)])).toEqual({
        recordId: first.id,
        created: false,
      });
      expect(await h.ledger.finalRecordOf(cr)).toBe(first.id);
      expect((await h.catalog.finalOf(cr))?.id).toBe(first.id);
      const stored = await h.reader.record(first.id);
      expect(stored?.manifest).toEqual(first.manifest);
      expect(stored?.manifestDigest).toBe(first.manifestDigest);

      const pending = await h.outbox.undelivered(1000);
      expect(pending.filter((n) => n.changeRequestId === cr).map((n) => n.recordId)).toEqual([
        first.id,
      ]);
      await h.outbox.markDelivered(first.id);
      expect((await h.outbox.undelivered(1000)).some((n) => n.recordId === first.id)).toBe(false);
    });

    // _plans/one-redo-always-available.md 1.8: a redone CR has a final record per run it ended.
    it('writes one final record per change request and generation; the latest is the highest', async () => {
      const cr = randomUUID();
      const part = jsonPart('cr', { id: cr, per: 'generation' });
      await h.writer.putParts([part]);
      const refs = [refOf('cr', part)];
      const gen0 = recordFor(cr, 'final', refs, { generation: 0 });
      const gen1 = recordFor(cr, 'final', refs, { generation: 1 });
      expect(await h.writer.putRecord(gen0, refs)).toEqual({ recordId: gen0.id, created: true });
      expect(await h.writer.putRecord(gen1, refs)).toEqual({ recordId: gen1.id, created: true });
      // A second final of generation 1 is refused in favour of the first.
      const again = recordFor(cr, 'final', refs, { generation: 1 });
      expect(await h.writer.putRecord(again, refs)).toEqual({ recordId: gen1.id, created: false });

      expect(await h.ledger.finalRecordOf(cr, 0)).toBe(gen0.id);
      expect(await h.ledger.finalRecordOf(cr, 1)).toBe(gen1.id);
      expect(await h.ledger.finalRecordOf(cr)).toBe(gen1.id);
      expect((await h.catalog.finalOf(cr))?.id).toBe(gen1.id);
    });

    it('keeps snapshots beside the final record, newest found first', async () => {
      const cr = randomUUID();
      const part = jsonPart('cr', { id: cr, snap: true });
      await h.writer.putParts([part]);
      const older = recordFor(cr, 'snapshot', [refOf('cr', part)], {
        asOf: new Date(Date.now() - 60_000),
      });
      const newer = recordFor(cr, 'snapshot', [refOf('cr', part)]);
      await h.writer.putRecord(older, [refOf('cr', part)]);
      await h.writer.putRecord(newer, [refOf('cr', part)]);
      expect((await h.catalog.latestSnapshotOf(cr))?.id).toBe(newer.id);
      expect(await h.catalog.finalOf(cr)).toBeNull();
      expect((await h.outbox.undelivered(1000)).some((n) => n.changeRequestId === cr)).toBe(false);
      const listed = await h.catalog.find({ changeRequestId: cr });
      expect(listed.map((r) => r.id).toSorted((a, b) => a.localeCompare(b))).toEqual(
        [older.id, newer.id].toSorted((a, b) => a.localeCompare(b)),
      );
    });

    it('lists records by customer, newest first', async () => {
      const customer = randomUUID();
      const part = jsonPart('cr', { customer });
      await h.writer.putParts([part]);
      const a = recordFor(randomUUID(), 'final', [refOf('cr', part)], { customerId: customer });
      const b = recordFor(randomUUID(), 'final', [refOf('cr', part)], { customerId: customer });
      await h.writer.putRecord(a, [refOf('cr', part)]);
      await h.writer.putRecord(b, [refOf('cr', part)]);
      const found = await h.catalog.find({ customerId: customer, kind: 'final' });
      expect(found.map((r) => r.id).toSorted((a, b) => a.localeCompare(b))).toEqual(
        [a.id, b.id].toSorted((a, b) => a.localeCompare(b)),
      );
      expect(await h.catalog.find({ customerId: customer, limit: 1 })).toHaveLength(1);
    });

    // run-audit-service 2.0: a walk over final records in seal order covers more than one page,
    // reads none twice and leaves snapshots out. Records other runs stored meanwhile may sit
    // between ours, so only ours are compared.
    it('walks final records in seal order, page by page', async () => {
      const part = jsonPart('cr', { walk: unique('walk') });
      await h.writer.putParts([part]);
      const refs = [refOf('cr', part)];
      const finals = [];
      for (let n = 0; n < 4; n += 1) {
        const record = recordFor(randomUUID(), 'final', refs);
        await h.writer.putRecord(record, refs);
        if (n === 1) {
          await h.writer.putRecord(recordFor(randomUUID(), 'snapshot', refs), refs);
        }
        finals.push(record.id);
      }
      const ours = new Set(finals);
      const first = await h.catalog.finalOf(
        (await h.reader.record(finals[0] ?? ''))?.changeRequestId ?? '',
      );
      const walk = async (from: SealOrderFrom): Promise<{ ids: string[]; pages: number }> => {
        const ids: string[] = [];
        let cursor = from;
        let pages = 0;
        for (;;) {
          const page = await h.catalog.finalsInSealOrder(cursor, 2);
          pages += 1;
          ids.push(...page.map((r) => r.id).filter((id) => ours.has(id)));
          const last = page.at(-1);
          if (page.length < 2 || last === undefined || ids.length >= ours.size) break;
          cursor = { after: last.id };
        }
        return { ids, pages };
      };
      const fromSince = await walk({ since: first?.createdAt ?? new Date(0) });
      expect(fromSince.ids).toEqual(finals);
      expect(fromSince.pages).toBeGreaterThan(1);
      expect((await walk({ after: finals[0] ?? '' })).ids).toEqual(finals.slice(1));
      expect(
        await h.catalog.finalsInSealOrder({ since: new Date(Date.now() + 3_600_000) }, 10),
      ).toEqual([]);
      expect(await h.catalog.finalsInSealOrder({ after: randomUUID() }, 10)).toEqual([]);
      expect(await h.catalog.finalsInSealOrder({ after: 'not-a-record' }, 10)).toEqual([]);
    });

    it('refuses a record naming a part that is not stored', async () => {
      const missing = jsonPart('cr', { never: unique('stored') });
      await expect(
        h.writer.putRecord(recordFor(randomUUID(), 'snapshot', [refOf('cr', missing)]), [
          refOf('cr', missing),
        ]),
      ).rejects.toThrow();
    });

    it('keeps an identity once, as it was first noted', async () => {
      const cr = randomUUID();
      const identity = {
        changeRequestId: cr,
        crNumber: 12,
        customerId: null,
        repositoryId: randomUUID(),
        baseSha: 'a'.repeat(40),
        startedAt: new Date(),
      };
      await h.writer.noteCrIdentity(identity);
      await h.writer.noteCrIdentity({ ...identity, crNumber: 99 });
      expect(await h.ledger.identityOf(cr)).toMatchObject({
        crNumber: 12,
        baseSha: 'a'.repeat(40),
        deletedAt: null,
        row: null,
      });
    });

    it('purges a body and keeps the digest, shared by every record holding it', async () => {
      const part = blobPart('transcript', Buffer.from(unique('secret')));
      await h.writer.putParts([part]);
      expect(await h.purge.purge(part.digest, 'operator', 'a leaked key')).toBe(true);
      const read = await h.reader.part(part.digest);
      expect(read).toMatchObject({ digest: part.digest, kind: 'transcript', bytes: part.bytes });
      expect(read?.blob).toBeNull();
      expect(read?.purged?.reason).toBe('a leaked key');
      // Purged again: logged, nothing else changes.
      expect(await h.purge.purge(part.digest, 'operator', 'again')).toBe(true);
      expect((await h.reader.part(part.digest))?.purged?.reason).toBe('a leaked key');
      expect(await h.purge.purge('0'.repeat(64), 'operator', 'unknown')).toBe(false);
    });
  });
}
