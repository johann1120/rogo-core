import { gunzipSync, gzipSync } from 'node:zlib';

import { Prisma, type PrismaClient } from '@prisma/client';

import { canonicalJson, sha256 } from '../../../core/domain/content-digest.js';
import type {
  BlobJson,
  BlobOwner,
  BlobStat,
  BlobValue,
  IBlobStore,
  StoredBlob,
} from '../../../core/ports/BlobStore.port.js';

export class PrismaBlobStore implements IBlobStore<Prisma.TransactionClient> {
  constructor(private readonly prisma: PrismaClient) {}

  put(scope: string, digest: string, value: BlobValue, kind: string): Promise<void> {
    return this.putIn(this.prisma, scope, digest, value, kind);
  }

  async putIn(
    tx: Pick<Prisma.TransactionClient, 'blob'>,
    scope: string,
    digest: string,
    value: BlobValue,
    kind: string,
  ): Promise<void> {
    const binary = value instanceof Uint8Array;
    const content = binary ? value : canonicalJson(value);
    if (sha256(content) !== digest) throw new Error('Blob digest does not match its content');
    const json = binary ? null : (JSON.parse(content as string) as Prisma.InputJsonValue | null);
    await tx.blob.createMany({
      data: [
        {
          scope,
          digest,
          kind,
          encoding: binary ? 'gzip' : 'json',
          bytes: binary ? value.byteLength : Buffer.byteLength(content),
          ...(binary
            ? { bodyBlob: new Uint8Array(gzipSync(value)) }
            : {
                bodyJson: json ?? Prisma.JsonNull,
              }),
        },
      ],
      skipDuplicates: true,
    });
  }

  get(scope: string, digest: string): Promise<StoredBlob | null> {
    return this.getIn(this.prisma, scope, digest);
  }

  async getIn(
    tx: Pick<Prisma.TransactionClient, 'blob'>,
    scope: string,
    digest: string,
  ): Promise<StoredBlob | null> {
    const blobs = await readBlobsIn(tx, scope, [digest]);
    return blobs.get(digest) ?? null;
  }

  async stat(scope: string, digest: string): Promise<BlobStat | null> {
    const row = await this.prisma.blob.findUnique({
      where: { scope_digest: { scope, digest } },
      select: {
        scope: true,
        digest: true,
        kind: true,
        encoding: true,
        bytes: true,
        createdAt: true,
      },
    });
    return row === null ? null : { ...row, encoding: decodeEncoding(row.encoding) };
  }

  async refIn(
    tx: Prisma.TransactionClient,
    scope: string,
    owner: BlobOwner,
    role: string,
    digest: string,
  ): Promise<void> {
    await tx.blobRef.createMany({
      data: [{ scope, ownerKind: owner.kind, ownerId: owner.id, role, digest }],
      skipDuplicates: true,
    });
  }

  unref(scope: string, owner: BlobOwner, role?: string, digest?: string): Promise<void> {
    return this.unrefIn(this.prisma, scope, owner, role, digest);
  }

  async unrefIn(
    tx: Prisma.TransactionClient,
    scope: string,
    owner: BlobOwner,
    role?: string,
    digest?: string,
  ): Promise<void> {
    await tx.blobRef.deleteMany({
      where: {
        scope,
        ownerKind: owner.kind,
        ownerId: owner.id,
        ...(role === undefined ? {} : { role }),
        ...(digest === undefined ? {} : { digest }),
      },
    });
  }

  delete(scope: string, digest: string): Promise<boolean> {
    return this.prisma.$transaction(
      async (tx) => {
        // FK insertion holds KEY SHARE on this row. Wait for an in-flight reference before
        // checking refs in the next READ COMMITTED statement; a concurrent ref then waits on
        // this lock. The check and delete cannot lose a reference between them.
        await tx.$queryRaw`SELECT digest FROM shared.blobs
        WHERE scope = ${scope} AND digest = ${digest} FOR UPDATE`;
        const result = await tx.blob.deleteMany({ where: { scope, digest, refs: { none: {} } } });
        return result.count > 0;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }
}

function decodeEncoding(value: string): BlobStat['encoding'] {
  if (value === 'json' || value === 'gzip' || value === 'identity') return value;
  throw new Error(`Unknown blob encoding: ${value}`);
}

// Batched reads remain on the caller's captured transaction, including admission snapshots.
export async function readBlobsIn(
  tx: Pick<Prisma.TransactionClient, 'blob'>,
  scope: string,
  digests: readonly string[],
): Promise<Map<string, StoredBlob>> {
  if (digests.length === 0) return new Map();
  const rows = await tx.blob.findMany({
    where: { scope, digest: { in: [...new Set(digests)] } },
  });
  return new Map(
    rows.map((row) => {
      const encoding = decodeEncoding(row.encoding);
      if (encoding !== 'json' && row.bodyBlob === null) throw new Error('Blob body is missing');
      const body = row.bodyBlob ?? new Uint8Array();
      const bytes = encoding === 'gzip' ? new Uint8Array(gunzipSync(body)) : new Uint8Array(body);
      const blob: StoredBlob = {
        scope: row.scope,
        digest: row.digest,
        kind: row.kind,
        encoding,
        bytes: row.bytes,
        createdAt: row.createdAt,
        value: encoding === 'json' ? (row.bodyJson as BlobJson) : bytes,
      };
      return [row.digest, blob];
    }),
  );
}
