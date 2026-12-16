// Authoritative document selection. No bodies, clocks, stores or newest-output inference.
import { readDoerDelivery } from '@rogo/api-schemas';
import type {
  OverlapDocumentSource,
  OverlapSources,
} from '../../../../dispatch/core/ports/OverlapSources.port.js';
import { canonicalJson, sha256 } from '../../../../shared/core/domain/content-digest.js';
import type { ProducedDocumentRevisionMetadata } from '../../ports/ProducedDocumentRepository.port.js';
import type { ProjectedProducerDelivery } from './projected-designs.js';

export type {
  OverlapDocumentSource,
  OverlapSources,
} from '../../../../dispatch/core/ports/OverlapSources.port.js';

export function selectOverlapSources(input: {
  brief?: string | null;
  briefHash?: string | null;
  metadata?: unknown;
  deliveries: readonly ProjectedProducerDelivery[];
  revisions: readonly ProducedDocumentRevisionMetadata[];
  intakeRecordIds: readonly string[];
}): OverlapSources | null {
  const selected: OverlapDocumentSource[] = [];
  const briefRows = input.revisions.filter(
    (row) =>
      row.path.endsWith('/requirements.md') &&
      (row.activityRecordId === null || input.intakeRecordIds.includes(row.activityRecordId)),
  );
  const latestBrief = briefRows.at(-1);
  if (latestBrief !== undefined) {
    if (latestBrief.sourceContentHash == null) return null; // legacy: owner must backfill first
    const stable = briefRows.find((row) => row.sourceContentHash === latestBrief.sourceContentHash);
    if (stable?.sourceContentHash == null) return null;
    selected.push(sourceOf(stable, stable.sourceContentHash, 'brief'));
  }
  for (const delivery of input.deliveries) {
    const paths = readDoerDelivery(delivery.output).delivered.documents;
    const owned = input.revisions.filter((row) => row.activityRecordId === delivery.recordId);
    for (const path of paths) {
      const revision = owned.findLast((row) => row.path === path);
      if (revision === undefined) return null; // selected bytes missing is unknown, never apart
      selected.push(sourceOf(revision, revision.contentHash, 'delivery'));
    }
  }
  const documents = [...new Map(selected.map((row) => [row.id, row])).values()].toSorted((a, b) =>
    a.id.localeCompare(b.id),
  );
  const accepted = input.deliveries.map((one) => ({
    recordId: one.recordId,
    activityType: one.activityType,
    digest: sha256(canonicalJson(one.output)),
  }));
  const originalHash = originalBriefHash(input);
  const brief =
    latestBrief === undefined && originalHash !== null ? { contentHash: originalHash } : null;
  const version = sha256(
    canonicalJson({
      documents: documents.map(({ id, path, sourceContentHash, activityRecordId, kind }) => ({
        id,
        path,
        sourceContentHash,
        activityRecordId,
        kind,
      })),
      accepted,
      brief,
      metadata: input.metadata,
    }),
  );
  return { version, documents, accepted, brief };
}

function sourceOf(
  row: ProducedDocumentRevisionMetadata,
  sourceContentHash: string,
  kind: OverlapDocumentSource['kind'],
): OverlapDocumentSource {
  return {
    id: row.id,
    path: row.path,
    contentHash: row.contentHash,
    sourceContentHash,
    activityRecordId: row.activityRecordId,
    sequence: row.sequence,
    kind,
  };
}

function originalBriefHash(input: {
  briefHash?: string | null;
  brief?: string | null;
}): string | null {
  if (input.briefHash !== undefined) return input.briefHash;
  return input.brief == null ? null : sha256(input.brief);
}
