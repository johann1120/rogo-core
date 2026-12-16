import type { Prisma } from '@prisma/client';
import type { CrState } from '@rogo/api-schemas';
import type { DesignOutputs } from '../../../core/pipeline/in-flight/areas.js';
import {
  designEvidenceRefs,
  designRecordIds,
  type ProjectedProducer,
  type ProjectedProducerDelivery,
  projectedAuthorityOrNull,
  projectedProducerDeliveries,
} from '../../../core/pipeline/in-flight/projected-designs.js';
import { designAttemptsIn } from './PrismaCrStoreAttempts.js';
import { readCrEvidenceIn } from './PrismaCrStoreEvidence.js';
import { type InItsCrCurrentRun, inItsCrCurrentRun } from './PrismaCrStoreRunScope.js';
import { storedCrSnapshotsOf } from './stored-cr-projections.js';

// A change request's snapshot (its record ids derived, `snapshotsIn`) and its frozen definition.
export interface CapturedDesignState {
  id: string;
  state: CrState;
  definition: unknown;
}

type DesignReader = Pick<
  Prisma.TransactionClient,
  'changeRequest' | 'crDocument' | 'activityRecord' | 'blob' | '$queryRaw'
>;

// The caller's captured checkpoint is the authority for every immutable read below. In
// admission the same transaction/client is passed throughout; no global port or reader.
export async function readProjectedProducerDeliveries(
  db: DesignReader,
  crIds: readonly string[],
  captured?: readonly CapturedDesignState[],
  // Each CR's current run, when the caller has already read it for the same CRs (the pipeline
  // facts' batch); else read here, on `db`.
  currentRun?: InItsCrCurrentRun,
  producers: readonly ProjectedProducer[] = [
    'solution_architect',
    'detailed_design',
    'release_planner',
  ],
  availability: 'strict' | 'known' = 'strict',
): Promise<Map<string, ProjectedProducerDelivery[]>> {
  const ids = [...new Set(crIds)];
  if (ids.length === 0) return new Map();
  let rows = captured;
  if (rows === undefined) {
    const stored = await db.changeRequest.findMany({
      where: { id: { in: ids } },
      select: { id: true, definitionSnapshot: true },
    });
    const progress = await storedCrSnapshotsOf(db, ids);
    rows = stored.map((row) => {
      const projection = progress.get(row.id);
      if (projection === undefined) throw new Error(`Missing canonical design state for ${row.id}`);
      return { id: row.id, state: projection.state, definition: row.definitionSnapshot };
    });
  }
  const byId = new Map(rows.map((row) => [row.id, row]));
  const selected = ids.map((id) => {
    const row = byId.get(id);
    if (row?.state.crId !== id) throw new Error(`Missing owned design state for ${id}`);
    return row;
  });
  const unavailable = new Set<string>();
  const read = <T>(id: string, capture: () => T): T | null => {
    if (unavailable.has(id)) return null;
    const result = availability === 'strict' ? capture() : projectedAuthorityOrNull(capture);
    if (result === null) unavailable.add(id);
    return result;
  };
  const evidenceIds = [
    ...new Set(
      selected.flatMap(
        ({ id, state, definition }) =>
          read(id, () => designEvidenceRefs(state, definition, producers).map((ref) => ref.id)) ??
          [],
      ),
    ),
  ];
  const evidence = await readCrEvidenceIn(db, ids, evidenceIds);
  const evidenceById = new Map(evidence.map((row) => [row.id, row]));
  const recordIds = [
    ...new Set(
      selected.flatMap(
        ({ id, state, definition }) =>
          read(id, () => designRecordIds(state, definition, evidenceById, producers)) ?? [],
      ),
    ),
  ];
  // The captured ids pick; run history only constrains them to each CR's current run
  // (activity-data-model 5.1), read on the same client — in admission, its transaction.
  const records = await designAttemptsIn(
    db,
    recordIds,
    currentRun ?? (await inItsCrCurrentRun(db, ids)),
  );
  const recordsById = new Map(
    records.map((row) => {
      const outputData = row.outputData;
      if (outputData !== null && (typeof outputData !== 'object' || Array.isArray(outputData)))
        throw new Error(`Malformed exact design output for ${row.id}`);
      return [row.id, { ...row, outputData }] as const;
    }),
  );
  return new Map(
    selected.flatMap(({ id, state, definition }) => {
      const deliveries = read(id, () =>
        projectedProducerDeliveries({ state, definition, recordsById, evidenceById }, producers),
      );
      return deliveries === null ? [] : [[id, deliveries] as const];
    }),
  );
}

// Compatibility facade: the designed-area consumers still read exactly the two design levels.
export async function readProjectedDesignOutputs(
  db: DesignReader,
  crIds: readonly string[],
  captured?: readonly CapturedDesignState[],
  currentRun?: InItsCrCurrentRun,
): Promise<Map<string, DesignOutputs>> {
  const selected = await readProjectedProducerDeliveries(db, crIds, captured, currentRun, [
    'solution_architect',
    'detailed_design',
  ]);
  return new Map(
    [...selected].map(([id, deliveries]) => [
      id,
      {
        architect:
          deliveries.find((one) => one.activityType === 'solution_architect')?.output ?? null,
        detailed: deliveries.find((one) => one.activityType === 'detailed_design')?.output ?? null,
      },
    ]),
  );
}
