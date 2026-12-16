import {
  documentRevisionIdentity,
  documentSourceHash,
} from '../../../core/deliverables/document-revision.js';
// `produced_documents` over Prisma — one row per (change request, path),
// retained as a convenience view; every full revision is inserted atomically with that view.

import type { Prisma, PrismaClient } from '@prisma/client';

import { canonicalJson } from '../../../../shared/core/domain/content-digest.js';
import { PrismaBlobStore } from '../../../../shared/infrastructure/data/prisma/PrismaBlobStore.js';
import type {
  DocumentIndexCarried,
  DocumentIndexRebuilt,
  DocumentRevisionFilter,
  IProducedDocumentRepository,
  ProducedDocument,
  ProducedDocumentRevision,
  ProducedDocumentRevisionMetadata,
} from '../../../core/ports/ProducedDocumentRepository.port.js';
import { intakeAttemptIdsIn } from './PrismaCrStoreAttempts.js';
import { enqueueExportIn } from './PrismaCrStoreOutbox.js';

export class PrismaProducedDocumentRepository implements IProducedDocumentRepository {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly blobs: Pick<PrismaBlobStore, 'get' | 'putIn' | 'refIn'> = new PrismaBlobStore(
      prisma,
    ),
  ) {}

  async save(
    crId: string,
    recordId: string | null,
    path: string,
    content: string,
    writeIntentId: string | null = null,
  ): Promise<string> {
    const now = new Date();
    const identity = documentRevisionIdentity(crId, recordId, path, content, writeIntentId);
    await this.prisma.$transaction(async (tx) => {
      // Serialize one CR's convenience view with revision insertion. An old write retried after
      // a newer revision must not replace that newer latest document.
      await tx.$queryRaw`SELECT id FROM change_requests.change_requests WHERE id = ${crId}::uuid FOR UPDATE`;
      // Content and its owner indexes/ref commit together; a failed owner write leaves no
      // unreferenced document body behind (CR content has no orphan-retention sweep).
      await this.blobs.putIn(
        tx,
        'change-requests',
        identity.contentHash,
        Buffer.from(content),
        'document',
      );
      await tx.producedDocumentRevision.upsert({
        where: { id: identity.id },
        create: {
          ...identity,
          sourceContentHash: documentSourceHash(path, content),
          changeRequestId: crId,
          activityRecordId: recordId,
          writeIntentId,
          path,
          createdAt: now,
        },
        update: {},
      });
      await this.blobs.refIn(
        tx,
        'change-requests',
        { kind: 'change_request', id: crId },
        'document',
        identity.contentHash,
      );
      // one-cr-store 9.1: the revision's export entry on the change request's outbox, in the same
      // transaction — what the exporter writes into the worktree (once per revision).
      await enqueueExportIn(
        tx,
        crId,
        {
          kind: 'documentWritten',
          path,
          revisionId: identity.id,
          digest: identity.contentHash,
          activityRecordId: recordId,
        },
        now,
      );
      const latest = await tx.producedDocumentRevision.findFirstOrThrow({
        where: { changeRequestId: crId, path },
        orderBy: { sequence: 'desc' },
      });
      const data = {
        activityRecordId: latest.activityRecordId,
        contentHash: latest.contentHash,
        createdAt: latest.createdAt,
      };
      await tx.producedDocument.upsert({
        where: { changeRequestId_path: { changeRequestId: crId, path } },
        create: { changeRequestId: crId, path, ...data },
        update: data,
      });
    });
    return identity.id;
  }

  async history(crId: string, path: string): Promise<ProducedDocumentRevision[]> {
    const rows = await this.prisma.producedDocumentRevision.findMany({
      where: { changeRequestId: crId, path },
      orderBy: { sequence: 'asc' },
    });
    return Promise.all(rows.map((row) => this.hydrate(row)));
  }

  async revision(crId: string, revisionId: string): Promise<ProducedDocumentRevision | null> {
    const row = await this.prisma.producedDocumentRevision.findFirst({
      where: { changeRequestId: crId, id: revisionId },
    });
    return row === null ? null : this.hydrate(row);
  }

  async byRecord(crId: string, recordId: string, prefix = ''): Promise<ProducedDocumentRevision[]> {
    const rows = await this.prisma.producedDocumentRevision.findMany({
      where: { changeRequestId: crId, activityRecordId: recordId, path: { startsWith: prefix } },
      orderBy: { sequence: 'asc' },
    });
    return Promise.all(rows.map((row) => this.hydrate(row)));
  }

  revisionMetadata(
    crId: string,
    filter: DocumentRevisionFilter = {},
  ): Promise<ProducedDocumentRevisionMetadata[]> {
    return revisionMetadataIn(this.prisma, crId, filter);
  }

  // Additive migration of legacy brief metadata. A bounded batch, only during construction;
  // metadata-only readers and locked admission never call this. Original bytes stay immutable.
  async prepareSourceHashes(crId: string): Promise<void> {
    const rows = await this.prisma.producedDocumentRevision.findMany({
      where: { changeRequestId: crId, sourceContentHash: null },
      orderBy: { sequence: 'asc' },
      take: 100,
    });
    for (const row of rows) {
      const full = await this.hydrate(row);
      await this.prisma.producedDocumentRevision.updateMany({
        where: { id: row.id, sourceContentHash: null },
        data: { sourceContentHash: documentSourceHash(row.path, full.content) },
      });
    }
  }

  async underPath(crId: string, prefix: string): Promise<ProducedDocument[]> {
    const rows = await this.prisma.producedDocument.findMany({
      where: { changeRequestId: crId, path: { startsWith: prefix } },
      orderBy: { path: 'asc' },
    });
    return Promise.all(rows.map((row) => this.hydrate(row)));
  }

  async latest(crId: string, path: string): Promise<ProducedDocument | null> {
    const row = await this.prisma.producedDocument.findUnique({
      where: { changeRequestId_path: { changeRequestId: crId, path } },
    });
    return row === null ? null : this.hydrate(row);
  }

  rebuildIndex(crId: string, carried: DocumentIndexCarried): Promise<DocumentIndexRebuilt> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM change_requests.change_requests WHERE id = ${crId}::uuid FOR UPDATE`;
      return rebuildDocumentIndexIn(tx, crId, carried);
    });
  }

  private async hydrate<T extends { contentHash: string }>(
    row: T,
  ): Promise<T & { content: string }> {
    const blob = await this.blobs.get('change-requests', row.contentHash);
    if (blob === null) throw new Error(`Retained document blob ${row.contentHash} is missing`);
    const content =
      blob.value instanceof Uint8Array
        ? Buffer.from(blob.value).toString('utf8')
        : canonicalJson(blob.value);
    return { ...row, content };
  }
}

// The same metadata read on a caller's captured transaction. Never hydrate blobs or read the
// mutable latest-by-path index: acceptance selects exact immutable record-owned revisions.
export function revisionMetadataIn(
  db: Pick<Prisma.TransactionClient, 'producedDocumentRevision'>,
  crId: string,
  filter: DocumentRevisionFilter = {},
): Promise<ProducedDocumentRevisionMetadata[]> {
  return db.producedDocumentRevision.findMany({
    where: {
      changeRequestId: crId,
      ...(filter.paths === undefined ? {} : { path: { in: [...filter.paths] } }),
      ...(filter.recordIds === undefined
        ? {}
        : { activityRecordId: { in: [...filter.recordIds] } }),
    },
    select: {
      id: true,
      changeRequestId: true,
      activityRecordId: true,
      path: true,
      contentHash: true,
      sourceContentHash: true,
      writeIntentId: true,
      sequence: true,
      createdAt: true,
    },
    orderBy: { sequence: 'asc' },
  });
}

// The index rebuilt at a restart (`IProducedDocumentRepository.rebuildIndex`), inside a transaction
// that holds the change request's row lock (the restart's close takes it). Revisions are never
// touched: only index rows move or leave.
export async function rebuildDocumentIndexIn(
  tx: Prisma.TransactionClient,
  crId: string,
  carried: DocumentIndexCarried,
): Promise<DocumentIndexRebuilt> {
  const { before } = carried;
  const keepPaths = [...carried.keepPaths];
  // The intake's records, through the CR store's adapter (one-cr-store 10.1).
  const intake = await intakeAttemptIdsIn(tx, crId);
  // A carried path reads the intake's version of it, which is what the new tree holds.
  const repointed = await tx.$executeRaw`
    UPDATE change_requests.produced_documents AS d
    SET activity_record_id = r.activity_record_id, content_hash = r.content_hash,
      created_at = r.created_at
    FROM (
      SELECT DISTINCT ON (path) path, activity_record_id, content_hash, created_at
      FROM change_requests.produced_document_revisions
      WHERE change_request_id = ${crId}::uuid AND path = ANY(${keepPaths}::text[])
        AND activity_record_id = ANY(${intake}::uuid[])
      ORDER BY path, sequence DESC
    ) AS r
    WHERE d.change_request_id = ${crId}::uuid AND d.path = r.path AND d.created_at < ${before}
      AND (d.content_hash <> r.content_hash
        OR d.activity_record_id IS DISTINCT FROM r.activity_record_id)`;
  // An earlier run's path the new tree does not carry leaves the index.
  const removed = await tx.$executeRaw`
    DELETE FROM change_requests.produced_documents
    WHERE change_request_id = ${crId}::uuid AND created_at < ${before}
      AND NOT (path = ANY(${keepPaths}::text[]))
      AND (activity_record_id IS NULL OR NOT (activity_record_id = ANY(${intake}::uuid[])))`;
  return { removed, repointed };
}
