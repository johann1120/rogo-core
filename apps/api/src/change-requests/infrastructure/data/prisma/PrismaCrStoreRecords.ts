// The CR store's writes of the CR's own records inside a caller's transaction, and its
// checkpoint-fenced writes (_plans/one-cr-store.md, 6.3 and 6.4) — part of the store's adapter,
// beside `PrismaCrStore.ts`, whose `applyCrChangeIn` each of them applies its change through:
//
//   - `PrismaCrCheckpointWrites` (`ICrCheckpointWrites`): a write that holds only at the state
//     projection's checkpoint, decided under the change request's lock with the checkpoint read in
//     the same transaction (a step-in's retirement, a settled-only merge-conflict claim);
//   - the change request's creation writes revision 1 of its functional area list into the
//     document it is born with (`seedAreaListIn`), and a draft's restatement revises it
//     (`reviseAreaListIn`), each in the creation's or restatement's own transaction;
//   - a restart's close ends the earlier runs' step-ins and merge conflicts and puts the list back
//     to what intake left (`closeRunRecordsIn`, in `PrismaRestartCloser`'s transaction);
//   - a redo's phase effects read and stamp the redo in the phase service's transaction
//     (`readRedoIn`, `stampRedoIn`).

import type { Prisma, PrismaClient } from '@prisma/client';
import type { CrView } from '@rogo/api-schemas';

import { nextAreaListRevision } from '../../../core/cr-store-facts/area-list.js';
import { redoRequestOf } from '../../../core/cr-store-facts/redos.js';
import { CrProjectionConflictError } from '../../../core/domain/cr-projection-error.js';
import type { CrChange } from '../../../core/domain/cr-store/changes.js';
import { parseCrView } from '../../../core/domain/cr-store/view.js';
import type {
  CrCheckpoint,
  ICrCheckpointWrites,
} from '../../../core/ports/CrCheckpointWrites.port.js';
import type { CrApplied, CrRead } from '../../../core/ports/CrStore.port.js';
import type { ReviseFunctionalAreaListInput } from '../../../core/ports/FunctionalAreaListStore.port.js';
import type { RedoRequest } from '../../../core/ports/RedoRequests.port.js';
import { statusOf } from '../../../core/state/status.js';
import { applyCrChangeIn, projectCrChangeIn } from './PrismaCrStore.js';

type Tx = Prisma.TransactionClient;

interface LockedDoc extends CrRead {
  readonly status: string;
}

// The change request's row first, then its `cr` row — the order every writer of a change request
// takes. Null for a change request with no CR store row.
async function lockedDocIn(tx: Tx, crId: string): Promise<LockedDoc | null> {
  await tx.$queryRaw`SELECT id FROM change_requests.change_requests WHERE id = ${crId}::uuid FOR UPDATE`;
  const rows = await tx.$queryRaw<
    { doc: Prisma.JsonValue; generation: number; version: number; status: string }[]
  >`
    SELECT doc, generation, version, status
      FROM change_requests.cr WHERE cr_id = ${crId}::uuid FOR UPDATE`;
  const row = rows[0];
  return row === undefined
    ? null
    : {
        view: parseCrView(row.doc),
        generation: row.generation,
        version: row.version,
        status: row.status,
      };
}

// One change at the locked document's own generation and version.
function applyAtIn(
  tx: Tx,
  crId: string,
  doc: CrRead,
  opId: string,
  change: CrChange,
): Promise<CrApplied> {
  return applyCrChangeIn(
    tx,
    crId,
    { generation: doc.generation, version: doc.version, opId },
    change,
  );
}

export class PrismaCrCheckpointWrites implements ICrCheckpointWrites {
  constructor(private readonly prisma: PrismaClient) {}

  apply(
    crId: string,
    opId: string,
    decide: (read: CrRead, checkpoint: CrCheckpoint) => CrChange | null,
  ): Promise<CrApplied | null> {
    return this.prisma.$transaction(async (tx) => {
      const doc = await lockedDocIn(tx, crId);
      if (doc === null) return null;
      // The progress of the locked document itself (8.6: `doc.progress`); one naming another
      // change request is refused before the document is touched.
      const progress = doc.view.progress?.state ?? null;
      if (progress !== null && progress.crId !== crId)
        throw new CrProjectionConflictError('stored projection identity does not match its state');
      const change = decide(doc, {
        projection:
          progress === null
            ? null
            : {
                generation: progress.generation,
                seq: progress.seq,
                status: statusOf(progress),
              },
      });
      return change === null ? null : await applyAtIn(tx, crId, doc, opId, change);
    });
  }
}

// ── The functional area list ──

// Revision 1, in the creation's transaction: the change request is born with it in its document
// (no change was ever applied to it — it has no facts before it exists), and the projection is
// written beside it.
export async function seedAreaListIn(
  tx: Tx,
  input: ReviseFunctionalAreaListInput,
  at: Date = new Date(),
): Promise<void> {
  const doc = await lockedDocIn(tx, input.changeRequestId);
  if (doc === null) throw new Error(`ChangeRequest ${input.changeRequestId} not found`);
  const revision = nextAreaListRevision(doc.view.areaListRevisions, input, at);
  const view: CrView = parseCrView({
    ...doc.view,
    areaListRevisions: [...(doc.view.areaListRevisions ?? []), revision],
  });
  await tx.crDocument.update({
    where: { crId: input.changeRequestId },
    data: { doc: view as Prisma.InputJsonObject, updatedAt: at },
  });
  await projectCrChangeIn(tx, input.changeRequestId, { kind: 'areaListRevised', revision });
}

// The next revision, in the caller's transaction, through the store.
export async function reviseAreaListIn(
  tx: Tx,
  input: ReviseFunctionalAreaListInput,
  at: Date = new Date(),
): Promise<void> {
  const doc = await lockedDocIn(tx, input.changeRequestId);
  if (doc === null) throw new Error(`ChangeRequest ${input.changeRequestId} not found`);
  const revision = nextAreaListRevision(doc.view.areaListRevisions, input, at);
  await applyAtIn(
    tx,
    input.changeRequestId,
    doc,
    `areas:${input.changeRequestId}:r${String(revision.revision)}`,
    { kind: 'areaListRevised', revision },
  );
}

// ── A restart's close ──

// A step-in not over yet.
const LIVE_STEP_INS = new Set(['pending', 'stopped', 'carried_on', 'open']);

export interface ClosedRecords {
  readonly stepIns: number;
  readonly baseConflicts: number;
  readonly areaListReset: boolean;
}

// What the earlier runs left, created before `before`: the live step-ins ended (`superseded`, an
// end already written kept), the open merge conflicts superseded, and the functional area list
// back to what intake left as its next revision — only when the latest revision was the earlier
// run's (a retry after the new run revised it leaves it).
export async function closeRunRecordsIn(
  tx: Tx,
  crId: string,
  before: Date,
  now: Date,
): Promise<ClosedRecords> {
  const stamp = before.toISOString();
  let doc: CrRead | null = await lockedDocIn(tx, crId);
  if (doc === null) return { stepIns: 0, baseConflicts: 0, areaListReset: false };

  const stepInIds = (doc.view.stepIns ?? [])
    .filter((stepIn) => Date.parse(stepIn.requestedAt) < before.getTime())
    .filter((stepIn) => LIVE_STEP_INS.has(stepIn.outcome))
    .map((stepIn) => stepIn.id);
  if (stepInIds.length > 0) {
    doc = await applyAtIn(tx, crId, doc, `step-ins:restart-closed:${stamp}`, {
      kind: 'stepInsSuperseded',
      stepInIds,
      endedAt: now.toISOString(),
    });
  }

  const conflictIds = (doc.view.baseConflicts ?? [])
    .filter((conflict) => Date.parse(conflict.createdAt) < before.getTime())
    .filter((conflict) => conflict.status === 'open')
    .map((conflict) => conflict.id);
  if (conflictIds.length > 0) {
    doc = await applyAtIn(tx, crId, doc, `base-conflicts:restart-closed:${stamp}`, {
      kind: 'baseConflictsSuperseded',
      conflictIds,
      at: now.toISOString(),
    });
  }

  const revisions = doc.view.areaListRevisions ?? [];
  const latest = revisions.at(-1);
  const atIntake = revisions.findLast((revision) => revision.revisedBy === 'cr_intake');
  let areaListReset = false;
  if (
    latest !== undefined &&
    latest.revisedBy !== 'cr_intake' &&
    Date.parse(latest.createdAt) < before.getTime() &&
    atIntake !== undefined
  ) {
    const revision = nextAreaListRevision(
      revisions,
      {
        changeRequestId: crId,
        entries: atIntake.entries as unknown as ReviseFunctionalAreaListInput['entries'],
        revisedBy: 'cr_intake',
      },
      now,
    );
    await applyAtIn(tx, crId, doc, `areas:restart-closed:${stamp}`, {
      kind: 'areaListRevised',
      revision,
    });
    areaListReset = true;
  }
  return { stepIns: stepInIds.length, baseConflicts: conflictIds.length, areaListReset };
}

// ── A redo's phase effects ──

// The redo as the locked document holds it; null when the change request holds none of that id.
export async function readRedoIn(
  tx: Tx,
  crId: string,
  redoId: string,
): Promise<RedoRequest | null> {
  const doc = await lockedDocIn(tx, crId);
  const redo = doc?.view.redos?.find((one) => one.id === redoId);
  return redo === undefined ? null : redoRequestOf(crId, redo);
}

// The phases superseded, stamped on the redo, in the caller's transaction.
export async function stampRedoIn(
  tx: Tx,
  crId: string,
  redoId: string,
  phasesSupersededAt: Date,
): Promise<RedoRequest> {
  const doc = await lockedDocIn(tx, crId);
  if (doc === null) throw new Error(`ChangeRequest ${crId} not found`);
  const applied = await applyAtIn(
    tx,
    crId,
    doc,
    `redo:${redoId}:phases-superseded:${phasesSupersededAt.toISOString()}`,
    {
      kind: 'redoStamped',
      redoId,
      stamp: { phasesSupersededAt: phasesSupersededAt.toISOString() },
    },
  );
  const redo = applied.view.redos?.find((one) => one.id === redoId);
  if (redo === undefined) throw new Error(`redo request ${redoId} not found`);
  return redoRequestOf(crId, redo);
}
