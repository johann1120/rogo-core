// The evidence read on a caller's own transaction (`readCrEvidenceIn`, one-cr-store 6.6): the
// entries from the change requests' CR documents, their contents from `shared.blobs` in one
// batch, each checked against its digest unless it was written before evidence was digested.

import { gunzipSync, gzipSync } from 'node:zlib';

import type { CrViewEvidence } from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';

import { readCrEvidenceIn } from '../../../src/change-requests/infrastructure/data/prisma/PrismaCrStoreEvidence.js';
import { canonicalJson, sha256 } from '../../../src/shared/core/domain/content-digest.js';

type EvidenceDb = Parameters<typeof readCrEvidenceIn>[0];

function entry(id: string, digest: string, checked = true): CrViewEvidence {
  return {
    id,
    generation: 0,
    key: id,
    kind: 'record_bundle',
    digest,
    checked,
    createdAt: '2026-10-29T12:00:00.000Z',
  };
}

function fixture(
  payload: Record<string, unknown>,
  encoding: 'json' | 'gzip' | 'identity' = 'json',
) {
  const content = canonicalJson(payload);
  const digest = sha256(content);
  const evidence = [entry('evidence', digest)];
  const body = Buffer.from(content);
  const bodyBlob = encoding === 'gzip' ? new Uint8Array(gzipSync(body)) : new Uint8Array(body);
  const blob = {
    scope: 'change-requests',
    digest,
    kind: 'evidence',
    encoding,
    bytes: body.byteLength,
    createdAt: new Date(0),
    bodyJson: encoding === 'json' ? payload : null,
    bodyBlob: encoding === 'json' ? null : bodyBlob,
  };
  const db = {
    crDocument: { findMany: vi.fn(() => Promise.resolve([{ crId: 'cr', doc: { evidence } }])) },
    blob: { findMany: vi.fn(() => Promise.resolve([blob])) },
  };
  return { db, digest, blob, evidence, reader: db as unknown as EvidenceDb };
}

describe('transaction-local CR evidence hydration', () => {
  for (const encoding of ['json', 'gzip', 'identity'] as const) {
    it(`hydrates canonical object content from ${encoding} storage in one batch`, async () => {
      const payload = { z: ['Ω', false], a: 2 };
      const f = fixture(payload, encoding);
      expect(await readCrEvidenceIn(f.reader, ['cr', 'cr'], ['evidence', 'evidence'])).toEqual([
        { id: 'evidence', changeRequestId: 'cr', contentHash: f.digest, payload },
      ]);
      expect(f.db.crDocument.findMany).toHaveBeenCalledWith({
        where: { crId: { in: ['cr'] } },
        select: { crId: true, doc: true },
      });
      expect(f.db.blob.findMany).toHaveBeenCalledWith({
        where: { scope: 'change-requests', digest: { in: [f.digest] } },
      });
      expect(f.db.blob.findMany).toHaveBeenCalledTimes(1);
      if (encoding === 'gzip')
        expect(gunzipSync(f.blob.bodyBlob ?? new Uint8Array())).toEqual(
          Buffer.from(canonicalJson(payload)),
        );
    });
  }

  it('reads evidence from before digests as stored, never checking it', async () => {
    const f = fixture({ retained: true });
    f.evidence[0] = entry('legacy', 'f'.repeat(64), false);
    f.blob.digest = 'f'.repeat(64);
    expect(await readCrEvidenceIn(f.reader, ['cr'], ['legacy'])).toEqual([
      {
        id: 'legacy',
        changeRequestId: 'cr',
        payload: { retained: true },
        contentHash: 'f'.repeat(64),
      },
    ]);
  });

  it('refuses missing referenced blobs and inconsistent content digests', async () => {
    const f = fixture({ value: 'original' });
    f.db.blob.findMany.mockResolvedValueOnce([]);
    await expect(readCrEvidenceIn(f.reader, ['cr'], ['evidence'])).rejects.toThrow(
      'content is missing',
    );
    f.blob.bodyJson = { value: 'changed' };
    await expect(readCrEvidenceIn(f.reader, ['cr'], ['evidence'])).rejects.toThrow(
      'digest does not match',
    );
  });

  it('refuses a nonobject blob payload', async () => {
    const f = fixture({ value: 'object' }, 'identity');
    f.blob.bodyBlob = Buffer.from('[1,2,3]');
    await expect(readCrEvidenceIn(f.reader, ['cr'], ['evidence'])).rejects.toThrow(
      'payload is not an object',
    );
  });

  it('deduplicates blob hydration for many evidence entries referencing the same digest', async () => {
    const f = fixture({ shared: true });
    f.evidence.push(entry('another', f.digest));
    expect(await readCrEvidenceIn(f.reader, ['cr'], ['evidence', 'another'])).toHaveLength(2);
    expect(f.db.blob.findMany).toHaveBeenCalledTimes(1);
  });

  it('reads only the evidence the named change requests hold, and nothing for no ids', async () => {
    const f = fixture({ value: 'mine' });
    expect(await readCrEvidenceIn(f.reader, ['cr'], ['someone-else'])).toEqual([]);
    expect(await readCrEvidenceIn(f.reader, ['cr'], [])).toEqual([]);
    expect(f.db.crDocument.findMany).toHaveBeenCalledTimes(1);
  });
});
