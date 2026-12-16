// The workflow's progress as the state projection's readers took it, read from the CR store's
// documents (one-cr-store 8.6: `doc.progress`, where `cr_state` folded): one change request's, many
// by id, or every one — on the client or inside a caller's transaction. The progress alone, without
// the record ids a snapshot derives (8.4): for a reader of position, park, budgets and status.

import type { Prisma, PrismaClient } from '@prisma/client';
import type { CrViewProgress } from '@rogo/api-schemas';

import type { DefinitionSnapshot } from '../../../core/domain/definition-snapshot.js';
import { progressProjectionOf } from '../../../core/pipeline/read-cr-state-view.js';
import type {
  CrProgressProjection,
  CrStateProjection,
} from '../../../core/ports/CrStateReader.port.js';
import { assertCrState } from '../../../core/state/assert.js';
import { deriveCrState } from '../../../core/state/progress-records.js';
import { definitionsIn, everyProgressIn, progressOfIn, runHistoriesIn } from './PrismaCrStore.js';

type Client = Pick<Prisma.TransactionClient, '$queryRaw'> | PrismaClient;

// One stored progress (`read-cr-state-view.ts`), its state checked.
export function projectionOfProgress(progress: CrViewProgress): CrProgressProjection {
  assertCrState(progress.state);
  return progressProjectionOf(progress);
}

// One change request's progress; null when it has none.
export async function storedCrProjection(
  client: Client,
  crId: string,
): Promise<CrProgressProjection | null> {
  const found = await progressOfIn(client, [crId]);
  const progress = found.get(crId)?.progress;
  return progress === undefined ? null : projectionOfProgress(progress);
}

// Each change request's that has one, by id.
export async function storedCrProjectionsOf(
  client: Client,
  crIds: readonly string[],
): Promise<Map<string, CrProgressProjection>> {
  const found = await progressOfIn(client, crIds);
  return new Map([...found].map(([id, read]) => [id, projectionOfProgress(read.progress)]));
}

// Every one (or every one of `crIds`), oldest written first.
export async function storedCrProjections(
  client: Client,
  crIds?: readonly string[],
): Promise<CrProgressProjection[]> {
  const every = await everyProgressIn(client, crIds);
  return every.map(({ progress }) => projectionOfProgress(progress));
}

// ── The snapshot (one-cr-store 8.5) ─────────────────────────────────────────────────────────────
// What a reader of the record ids reads: each progress with its steps', gates' and park's record
// ids derived from the attempts' placement (`core/state/progress-records.ts`), the run history and
// the attempts read on the same client as the progress — in a transaction, its own.

export interface ProgressOfCr {
  readonly crId: string;
  readonly progress: CrProgressProjection;
  // The frozen definition (`change_requests.definition_snapshot`); null: none recorded.
  readonly definition: unknown;
}

function definitionOf(value: unknown): DefinitionSnapshot | null {
  if (typeof value !== 'object' || value === null) return null;
  const { cr, phase } = value as { cr?: { steps?: unknown }; phase?: { steps?: unknown } };
  return Array.isArray(cr?.steps) && Array.isArray(phase?.steps)
    ? (value as DefinitionSnapshot)
    : null;
}

export async function snapshotsIn(
  client: Client,
  items: readonly ProgressOfCr[],
): Promise<Map<string, CrStateProjection>> {
  const ids = [...new Set(items.map((item) => item.crId))];
  if (ids.length === 0) return new Map();
  const { runsOf, attemptsOf } = await runHistoriesIn(client, ids);
  return new Map(
    items.map((item) => [
      item.crId,
      {
        ...item.progress,
        state: deriveCrState({
          progress: item.progress.state,
          runs: runsOf.get(item.crId) ?? [],
          attempts: attemptsOf.get(item.crId) ?? [],
          definition: definitionOf(item.definition),
        }),
      },
    ]),
  );
}

// Each change request's snapshot that has a progress, by id.
export async function storedCrSnapshotsOf(
  client: Client,
  crIds: readonly string[],
): Promise<Map<string, CrStateProjection>> {
  const ids = [...new Set(crIds)];
  if (ids.length === 0) return new Map();
  const [progress, definitionById] = await Promise.all([
    storedCrProjectionsOf(client, ids),
    definitionsIn(client, ids),
  ]);
  return snapshotsIn(
    client,
    [...progress].map(([crId, projection]) => ({
      crId,
      progress: projection,
      definition: definitionById.get(crId) ?? null,
    })),
  );
}

// One change request's snapshot; null when it has no progress.
export async function storedCrSnapshot(
  client: Client,
  crId: string,
): Promise<CrStateProjection | null> {
  const found = await storedCrSnapshotsOf(client, [crId]);
  return found.get(crId) ?? null;
}
