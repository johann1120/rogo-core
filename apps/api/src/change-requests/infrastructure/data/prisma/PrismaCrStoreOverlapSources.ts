// CR-owned metadata reads, on the caller's transaction in admission and snapshot publication.
import type { Prisma } from '@prisma/client';
import { readDoerDelivery } from '@rogo/api-schemas';
import type { OverlapSourceCapture } from '../../../../dispatch/core/ports/OverlapSources.port.js';
import { requirementsPathRel } from '../../../core/deliverables/layout.js';
import { declaredAreasOf } from '../../../core/domain/functional-area-list.js';
import { currentRunPhasesOf } from '../../../core/pipeline/cr-store-phases.js';
import { overlapIdentityOf } from '../../../core/pipeline/in-flight/overlap-identity.js';
import type { OverlapSources } from '../../../core/pipeline/in-flight/overlap-sources.js';
import { selectOverlapSources } from '../../../core/pipeline/in-flight/overlap-sources.js';
import { crReadsIn } from './PrismaCrStore.js';
import { intakeAttemptIdsIn } from './PrismaCrStoreAttempts.js';
import { revisionMetadataIn } from './PrismaProducedDocumentRepository.js';
import {
  type CapturedDesignState,
  readProjectedDesignOutputs,
  readProjectedProducerDeliveries,
} from './projected-design-outputs.js';

export async function overlapSourcesIn(
  db: Prisma.TransactionClient,
  crIds: readonly string[],
  captured?: readonly CapturedDesignState[],
  lockAccepted = false,
): Promise<Map<string, OverlapSources | null>> {
  if (crIds.length === 0) return new Map();
  const [initial, rows] = await Promise.all([
    readProjectedProducerDeliveries(db, crIds, captured, undefined, undefined, 'known'),
    db.changeRequest.findMany({
      where: { id: { in: [...crIds] } },
      select: {
        id: true,
        requirementsContentHash: true,
        title: true,
        metadata: true,
        crNumber: true,
        slug: true,
      },
    }),
  ]);
  const deliveries = lockAccepted ? await lockDeliveriesIn(db, crIds, captured, initial) : initial;
  const entries = await Promise.all(
    rows.map(async (row) => {
      const selected = deliveries.get(row.id);
      if (selected === undefined) return [row.id, null] as const;
      const [briefRevisions, producedRevisions, intakeRecordIds] = await Promise.all([
        revisionMetadataIn(db, row.id, { paths: [requirementsPathRel(row.crNumber, row.slug)] }),
        revisionMetadataIn(db, row.id, {
          recordIds: selected.map((one) => one.recordId),
          paths: selected.flatMap((one) => readDoerDelivery(one.output).delivered.documents),
        }),
        intakeAttemptIdsIn(db, row.id),
      ]);
      const revisions = [
        ...new Map([...briefRevisions, ...producedRevisions].map((one) => [one.id, one])).values(),
      ].toSorted((a, b) => a.sequence - b.sequence);
      return [
        row.id,
        selectOverlapSources({
          briefHash: row.requirementsContentHash,
          metadata: { title: row.title, declaredAreas: declaredAreasOf(row.metadata) },
          deliveries: deliveries.get(row.id) ?? [],
          revisions,
          intakeRecordIds,
        }),
      ] as const;
    }),
  );
  return new Map(entries);
}

// Full identity on the same captured canonical checkpoint; no Git or document body reads.
export async function overlapSourceCaptureIn(
  db: Prisma.TransactionClient,
  crId: string,
  lockAccepted = false,
): Promise<OverlapSourceCapture | null> {
  const cr = await db.changeRequest.findUnique({
    where: { id: crId },
    select: { id: true, baseSha: true },
  });
  if (cr === null) return null;
  const reads = await crReadsIn(db, [crId]);
  const current = reads.get(crId);
  if (current === undefined) return null;
  const view = current.view;
  const selected = await overlapSourcesIn(db, [crId], undefined, lockAccepted);
  const sources = selected.get(crId);
  if (sources == null) return null;
  const designs = await readProjectedDesignOutputs(db, [crId]);
  const design = designs.get(crId);
  if (design === undefined) return null;
  return {
    sources,
    identity: overlapIdentityOf(crId, design, currentRunPhasesOf(view), cr.baseSha, {
      ...view,
      generation: current.generation,
      sources,
    }),
  };
}

// Attempt bodies are mutable until finalization and do not take the parent's write lock. Lock
// only the exact accepted/intake rows, then re-select through the same authority. A changing
// selection is bounded and stays unavailable rather than publishing a mixed capture.
async function lockDeliveriesIn(
  db: Prisma.TransactionClient,
  crIds: readonly string[],
  captured: readonly CapturedDesignState[] | undefined,
  initial: Awaited<ReturnType<typeof readProjectedProducerDeliveries>>,
): Promise<Awaited<ReturnType<typeof readProjectedProducerDeliveries>>> {
  const locked = new Set<string>();
  let selected = initial;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const intake = await Promise.all(crIds.map((id) => intakeAttemptIdsIn(db, id)));
    const ids = [
      ...new Set([
        ...[...selected.values()].flatMap((deliveries) => deliveries.map((one) => one.recordId)),
        ...intake.flat(),
      ]),
    ]
      .filter((id) => !locked.has(id))
      .toSorted((a, b) => a.localeCompare(b));
    if (ids.length === 0) return selected;
    await db.$queryRaw`SELECT id FROM change_requests.activity_records WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR SHARE`;
    for (const id of ids) locked.add(id);
    selected = await readProjectedProducerDeliveries(
      db,
      crIds,
      captured,
      undefined,
      undefined,
      'known',
    );
  }
  return new Map(
    [...selected].filter(([, deliveries]) => deliveries.every((one) => locked.has(one.recordId))),
  );
}
