import {
  documentRevisionIdentity,
  documentSourceHash,
} from '../../../../change-requests/core/deliverables/document-revision.js';
import type {
  DocumentIndexCarried,
  DocumentIndexRebuilt,
  DocumentRevisionFilter,
  IProducedDocumentRepository,
  ProducedDocument,
  ProducedDocumentRevision,
  ProducedDocumentRevisionMetadata,
} from '../../../../change-requests/core/ports/ProducedDocumentRepository.port.js';

import { enqueueFakeExport } from './FakeCrStore.js';
import type { InMemoryStore } from './store.js';

function key(crId: string, path: string): string {
  return `${crId}:${path}`;
}

export class FakeProducedDocumentRepository implements IProducedDocumentRepository {
  constructor(private readonly store: InMemoryStore) {}

  save(
    crId: string,
    recordId: string | null,
    path: string,
    content: string,
    writeIntentId: string | null = null,
  ): Promise<string> {
    const identity = documentRevisionIdentity(crId, recordId, path, content, writeIntentId);
    if (!this.store.producedDocumentRevisions.has(identity.id))
      this.store.producedDocumentRevisions.set(identity.id, {
        ...identity,
        sourceContentHash: documentSourceHash(path, content),
        sequence: this.store.producedDocumentRevisions.size + 1,
        changeRequestId: crId,
        activityRecordId: recordId,
        writeIntentId,
        path,
        content,
        createdAt: new Date(),
      });
    // As the adapter's transaction: the revision's export entry on the outbox (one-cr-store 9.1).
    enqueueFakeExport(this.store, crId, {
      kind: 'documentWritten',
      path,
      revisionId: identity.id,
      digest: identity.contentHash,
      activityRecordId: recordId,
    });
    const latest = this.revisions().findLast(
      (row) => row.changeRequestId === crId && row.path === path,
    );
    if (latest === undefined) throw new Error('Saved document has no immutable revision');
    this.store.producedDocuments.set(key(crId, path), {
      recordId: latest.activityRecordId,
      content: latest.content,
      createdAt: latest.createdAt,
    });
    return Promise.resolve(identity.id);
  }

  history(crId: string, path: string): Promise<ProducedDocumentRevision[]> {
    return Promise.resolve(
      this.revisions().filter((row) => row.changeRequestId === crId && row.path === path),
    );
  }

  revision(crId: string, revisionId: string): Promise<ProducedDocumentRevision | null> {
    const row = this.store.producedDocumentRevisions.get(revisionId);
    return Promise.resolve(row?.changeRequestId === crId ? { ...row } : null);
  }

  byRecord(crId: string, recordId: string, prefix = ''): Promise<ProducedDocumentRevision[]> {
    return Promise.resolve(
      this.revisions().filter(
        (row) =>
          row.changeRequestId === crId &&
          row.activityRecordId === recordId &&
          row.path.startsWith(prefix),
      ),
    );
  }

  revisionMetadata(
    crId: string,
    filter: DocumentRevisionFilter = {},
  ): Promise<ProducedDocumentRevisionMetadata[]> {
    return Promise.resolve(
      this.revisions()
        .filter(
          (row) =>
            row.changeRequestId === crId &&
            (filter.paths === undefined || filter.paths.includes(row.path)) &&
            (filter.recordIds === undefined ||
              (row.activityRecordId !== null && filter.recordIds.includes(row.activityRecordId))),
        )
        .map(({ content: _content, ...metadata }) => metadata),
    );
  }

  private revisions(): ProducedDocumentRevision[] {
    return [...this.store.producedDocumentRevisions.values()]
      .toSorted((a, b) => a.sequence - b.sequence)
      .map((row) => ({ ...row }));
  }

  underPath(crId: string, prefix: string): Promise<ProducedDocument[]> {
    const out: ProducedDocument[] = [];
    for (const [k, row] of this.store.producedDocuments) {
      const path = k.slice(crId.length + 1);
      if (!k.startsWith(`${crId}:`) || !path.startsWith(prefix)) continue;
      out.push({
        changeRequestId: crId,
        activityRecordId: row.recordId,
        path,
        content: row.content,
        createdAt: row.createdAt,
      });
    }
    return Promise.resolve(out.toSorted((a, b) => a.path.localeCompare(b.path)));
  }

  latest(crId: string, path: string): Promise<ProducedDocument | null> {
    const row = this.store.producedDocuments.get(key(crId, path));
    if (row === undefined) return Promise.resolve(null);
    return Promise.resolve({
      changeRequestId: crId,
      activityRecordId: row.recordId,
      path,
      content: row.content,
      createdAt: row.createdAt,
    });
  }

  // As `rebuildDocumentIndexIn`: a carried path points at the intake's latest revision of it, an
  // earlier path not carried leaves, the intake's rows stay, every revision is kept.
  rebuildIndex(crId: string, carried: DocumentIndexCarried): Promise<DocumentIndexRebuilt> {
    const intake = new Set(
      [...this.store.activityRecords.values()]
        .filter((r) => r.changeRequestId === crId && r.activityType === 'request_intake')
        .map((r) => r.id),
    );
    const keep = new Set(carried.keepPaths);
    let removed = 0;
    let repointed = 0;
    for (const [k, row] of this.store.producedDocuments) {
      if (!k.startsWith(`${crId}:`) || row.createdAt >= carried.before) continue;
      const path = k.slice(crId.length + 1);
      if (keep.has(path)) {
        const atIntake = this.revisions().findLast(
          (r) =>
            r.changeRequestId === crId &&
            r.path === path &&
            r.activityRecordId !== null &&
            intake.has(r.activityRecordId),
        );
        if (atIntake === undefined || atIntake.content === row.content) continue;
        this.store.producedDocuments.set(k, {
          recordId: atIntake.activityRecordId,
          content: atIntake.content,
          createdAt: atIntake.createdAt,
        });
        repointed += 1;
      } else if (row.recordId === null || !intake.has(row.recordId)) {
        this.store.producedDocuments.delete(k);
        removed += 1;
      }
    }
    return Promise.resolve({ removed, repointed });
  }
}
