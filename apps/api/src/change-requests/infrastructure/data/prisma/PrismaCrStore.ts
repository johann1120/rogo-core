// The CR store in Postgres (_plans/one-cr-store.md, 3.4): `change_requests.cr` (the document, its
// generation, version and index columns) and `change_requests.cr_outbox` (one row per applied
// change, the receipt of its operation id). The only writer of both. `apply` runs in one
// Serializable transaction:
//
//   1. the change request's row is locked, then its `cr` row (the projector's order: the CR lock
//      before the event stream's counter); the generation is checked, then the receipt, then the
//      version;
//   2. the change's rule (`core/domain/cr-store/apply.ts`, shared with the fake);
//   3. the document, the outbox row and the durable event (`crStoreEvent`) are written.
//
// The `…In(tx, …)` functions are the same writes inside a caller's transaction: the change
// request's creation makes its row, a recovery restart and a stranded reset move its generation,
// and the state projection keeps its index columns, each in its own transaction.

import { Prisma, type PrismaClient } from '@prisma/client';
import {
  type CrProgressState,
  type CrView,
  type CrViewDispute,
  type CrViewProgress,
  type CrViewRun,
  crProgressStateSchema,
  crViewDisputeSchema,
  crViewProgressSchema,
  crViewRunSchema,
} from '@rogo/api-schemas';
import { z } from 'zod';
import { canonicalJson, sha256 } from '../../../../shared/core/domain/content-digest.js';
import { encodeEventEnvelope } from '../../../../shared/core/domain/workflow-event-log.js';
import type { BlobJson, IBlobStore } from '../../../../shared/core/ports/BlobStore.port.js';
import {
  appendEventIn,
  findByEventIdIn,
  retryEventLogTransaction,
} from '../../../../shared/infrastructure/data/prisma/PrismaEventLog.js';
import type { ActivityRecordRow } from '../../../core/domain/activity-record.js';
import { CrProjectionConflictError } from '../../../core/domain/cr-projection-error.js';
import {
  applyCrChange,
  askWithdrawable,
  changeOpId,
  crFenceDecision,
  inputIsOpen,
  pendingInputsOf,
  sameCrChange,
} from '../../../core/domain/cr-store/apply.js';
import {
  type AttemptPatch,
  type AttemptPlacement,
  type AttemptQuery,
  type AttemptStart,
  assertAttemptStart,
  seatColumnOf,
} from '../../../core/domain/cr-store/attempt.js';
import { type CrChange, crChangeSchema } from '../../../core/domain/cr-store/changes.js';
import { crChangeEvent, movesProgressIndex } from '../../../core/domain/cr-store/event.js';
import { type RedoClear, redoClearedAttemptIds } from '../../../core/domain/cr-store/redo-clear.js';
import { emptyCrView, parseCrView } from '../../../core/domain/cr-store/view.js';
import { projectionPatch } from '../../../core/domain/functional-area-list.js';
import type { PlacedRecord, SeatKind } from '../../../core/domain/run-history.js';
import { NO_STOP_RELEASE } from '../../../core/domain/stop-point.js';
import type { WorkflowEvent } from '../../../core/domain/workflow.js';
import type { IActivityRecordRepository } from '../../../core/ports/ActivityRecordRepository.port.js';
import {
  type CrApplied,
  type CrAttemptFence,
  CrAttemptWriteConflictError,
  type CrFence,
  CrGenerationMismatchError,
  type CrIndexedSection,
  type CrLease,
  type CrLeaseState,
  type CrPendingInput,
  type CrProgressRead,
  type CrRead,
  CrReceiptConflictError,
  CrStaleVersionError,
  CrStoreMissingError,
  type CrUntranscribed,
  type CrWaiting,
  type ICrAttempts,
  type ICrDecisions,
  type ICrDocuments,
  type ICrEvidenceStore,
  type ICrIndex,
  type ICrLeases,
  type ICrOutbox,
  type ICrStore,
  type ICrTranscripts,
} from '../../../core/ports/CrStore.port.js';
import { assertCrState } from '../../../core/state/assert.js';
import { type ProgressAttempt, parkRecordIdsOf } from '../../../core/state/progress-records.js';
import { projectionEventId } from '../../../core/state/projection.js';
import { statusOf } from '../../../core/state/status.js';
import {
  findAttemptsIn,
  getAttemptIn,
  jsonColumn,
  patchData,
  updateAttemptIn,
  updateAttemptsWhileIn,
} from './PrismaCrStoreAttempts.js';
import { PrismaCrDecisions } from './PrismaCrStoreDecisions.js';
import { PrismaCrEvidenceStore } from './PrismaCrStoreEvidence.js';
import { listCrLeases, PrismaCrLeases } from './PrismaCrStoreLeases.js';
import { PrismaCrOutbox } from './PrismaCrStoreOutbox.js';
import { listUntranscribed, PrismaCrTranscripts } from './PrismaCrStoreTranscripts.js';

const BLOB_SCOPE = 'change-requests';
const BLOB_OWNER_KIND = 'change_request';

const sameChange = (a: CrChange, b: CrChange): boolean => sameCrChange(a, b, canonicalJson);

type Tx = Prisma.TransactionClient;

interface CrRow {
  readonly crId: string;
  readonly doc: Prisma.JsonValue;
  readonly generation: number;
  readonly version: number;
}

function readOf(row: CrRow): CrRead {
  return { view: parseCrView(row.doc), generation: row.generation, version: row.version };
}

// Canonical reads on another owner's transaction, without escaping the CR store boundary.
export async function crReadsIn(
  db: Pick<Tx, 'crDocument'>,
  crIds: readonly string[],
): Promise<Map<string, CrRead>> {
  const rows = await db.crDocument.findMany({
    where: { crId: { in: [...crIds] } },
    select: { crId: true, doc: true, generation: true, version: true },
  });
  return new Map(rows.map((row) => [row.crId, readOf(row)]));
}

// The change request's `cr` row, made in its creation's transaction: an empty document at the
// generation it starts at, its status and its customer (through its repository) as the index.
export async function createCrDocumentIn(
  tx: Tx,
  crId: string,
  initial: {
    readonly generation: number;
    readonly status: string;
    // Phase 8: the draft's progress, written with the document (a generation-zero draft).
    readonly draft?: CrProgressState;
  },
): Promise<void> {
  const view: CrView = emptyCrView();
  if (initial.draft !== undefined) {
    const draft = crProgressStateSchema.parse(initial.draft);
    assertCrState(draft);
    if (
      draft.crId !== crId ||
      draft.lifecycle.kind !== 'draft' ||
      draft.generation !== 0 ||
      draft.seq !== 0
    )
      throw new CrProjectionConflictError('initial progress must be a generation-zero draft');
    view.progress = { state: draft, updatedAt: new Date().toISOString() };
  }
  await tx.$executeRaw`
    INSERT INTO change_requests.cr (cr_id, doc, generation, version, status, customer_id)
    SELECT c.id, ${JSON.stringify(view)}::jsonb, ${initial.generation}, 0, ${initial.status},
           pd.customer_id
      FROM change_requests.change_requests c
      LEFT JOIN organization.repositories r ON r.id = c.repository_id
      LEFT JOIN organization.projects pj ON pj.id = r.project_id
      LEFT JOIN organization.products pd ON pd.id = pj.product_id
     WHERE c.id = ${crId}::uuid`;
}

// The progress of a change request inside a caller's transaction (8.6: a claim or a restatement
// deciding on its draft under its own lock); null when it has none.
export async function progressStateIn(tx: Tx, crId: string): Promise<CrProgressState | null> {
  const found = await progressOfIn(tx, [crId]);
  return found.get(crId)?.progress.state ?? null;
}

// A stranded reset's draft (`resetStrandedToDraft`), inside its transaction, after the reset's
// `recoveryStarted` moved the document to the draft's generation: `progressWritten` (`reset`).
export async function writeResetProgressIn(tx: Tx, state: CrProgressState): Promise<CrApplied> {
  return await applyCrChangeIn(
    tx,
    state.crId,
    {
      ...(await fenceIn(tx, state.crId)),
      opId: `progress:reset:${state.crId}:g${String(state.generation)}`,
    },
    {
      kind: 'progressWritten',
      mode: 'reset',
      state,
      at: new Date().toISOString(),
      correlationId: state.correlationId,
    },
  );
}

async function fenceIn(tx: Tx, crId: string): Promise<{ generation: number; version: number }> {
  const row = await lockedRow(tx, crId);
  return { generation: row.generation, version: row.version };
}

// The index columns a write keeps beside the document outside a change (a stranded reset's
// draft): the status, and what the change request waits on.
export async function writeCrIndexIn(
  tx: Tx,
  crId: string,
  index: { readonly status: string; readonly waitingOn: string | null },
): Promise<void> {
  await tx.crDocument.updateMany({
    where: { crId },
    data: { status: index.status, waitingOn: index.waitingOn, updatedAt: new Date() },
  });
}

// A new generation inside a caller's transaction (a recovery restart, a stranded reset's draft):
// `recoveryStarted` at the row's own generation and version, its operation id named by the
// generation it starts — so the caller's retried transaction applies it once. Null for a change
// request with no row (a fixture's, made outside its creation): nothing of it can be written
// through the store, so there is nothing to fence.
export async function startRecoveryIn(
  tx: Tx,
  crId: string,
  generation: number,
  reason: 'restart' | 'reset',
): Promise<CrApplied | null> {
  const row = await lockedRowOrNull(tx, crId);
  if (row === null) return null;
  return await applyLockedIn(
    tx,
    row,
    {
      generation: row.generation,
      version: row.version,
      opId: `recovery:${crId}:g${String(generation)}`,
    },
    { kind: 'recoveryStarted', generation, reason },
  );
}

// A restart closing the earlier run (`PrismaRestartCloser`), inside its transaction: every ask the
// run left open — drafted, or asked and never answered — created before `before`, withdrawn by one
// `askWithdrawn`. How many.
export async function withdrawOpenAsksIn(tx: Tx, crId: string, before: Date): Promise<number> {
  const row = await lockedRowOrNull(tx, crId);
  if (row === null) return 0;
  const ids = (parseCrView(row.doc).asks ?? [])
    .filter((ask) => new Date(ask.createdAt) < before && askWithdrawable(ask, 'open'))
    .map((ask) => ask.id);
  if (ids.length === 0) return 0;
  await applyLockedIn(
    tx,
    row,
    {
      generation: row.generation,
      version: row.version,
      opId: `asks:restart-closed:${before.toISOString()}`,
    },
    { kind: 'askWithdrawn', askIds: ids, from: 'open' },
  );
  return ids.length;
}

async function redoClearedIn(
  tx: Tx,
  crId: string,
  clear: RedoClear,
  prior: CrView,
  next: CrView,
): Promise<string[]> {
  const rows = await tx.activityRecord.findMany({
    where: { changeRequestId: crId },
    select: { id: true, runId: true, roundId: true, phaseId: true, inputData: true },
  });
  return redoClearedAttemptIds(
    prior,
    next,
    clear,
    rows.map((row) => {
      const input = row.inputData;
      const key =
        input !== null && typeof input === 'object' && !Array.isArray(input)
          ? input['stepKey']
          : null;
      return {
        id: row.id,
        runId: row.runId,
        roundId: row.roundId,
        phaseId: row.phaseId,
        inputStepKey: typeof key === 'string' ? key : null,
      };
    }),
  );
}

// The change request's own columns a change keeps as its index (Phases 7.5, 7.6), in the write's
// transaction: the stop's parameter (`stop_after`) and the arrival (`stopped_at`, an earlier release
// cleared), the leave (`stopped_at` cleared) and the pass (released by `system:no-stop` while no
// release is recorded) — what the Dispatcher's row reads.
async function indexEffectsIn(
  tx: Tx,
  crId: string,
  change: CrChange,
  now: Date,
  next: CrView,
  prior: CrView,
): Promise<void> {
  if (change.kind === 'redoStamped' && change.clear) {
    const ids = await redoClearedIn(tx, crId, change.clear, prior, next);
    if (ids.length === 0) return;
    const activityRecordId = { in: ids };
    const where = { changeRequestId: crId, activityRecordId };
    await tx.producedDocument.deleteMany({ where });
    await tx.producedDocumentRevision.deleteMany({ where });
    await tx.crTranscript.deleteMany({ where: { crId, activityRecordId } });
    await tx.interactiveTicket.deleteMany({ where });
    await tx.activityRecord.deleteMany({ where: { changeRequestId: crId, id: activityRecordId } });
    return;
  }
  if (movesProgressIndex(change) && next.progress !== undefined) {
    await progressColumnsIn(tx, crId, next.progress.state, now);
    return;
  }
  if (change.kind === 'stopSet') {
    await tx.changeRequest.update({ where: { id: crId }, data: { stopAfter: change.after } });
    return;
  }
  if (change.kind !== 'stopReached') return;
  if (change.at === 'arrived') {
    await tx.changeRequest.update({
      where: { id: crId },
      data: { stoppedAt: now, releasedBy: null, releasedAt: null },
    });
  } else if (change.at === 'left') {
    await tx.changeRequest.update({ where: { id: crId }, data: { stoppedAt: null } });
  } else {
    await tx.changeRequest.updateMany({
      where: { id: crId, releasedAt: null },
      data: { releasedBy: NO_STOP_RELEASE, releasedAt: now },
    });
  }
}

// The change request's own columns its progress keeps (Phase 8, what the state projection wrote):
// its status, its pull request, when it started (its first active progress), when it ended (a
// terminal one; a failed or cancelled one redone runs again) and since when it is paused.
async function progressColumnsIn(
  tx: Tx,
  crId: string,
  state: CrProgressState,
  now: Date,
): Promise<void> {
  const cr = await tx.changeRequest.findUnique({
    where: { id: crId },
    select: { startedAt: true, completedAt: true, pausedAt: true },
  });
  if (cr === null) return;
  await tx.changeRequest.update({
    where: { id: crId },
    data: progressColumns(state, cr, now),
  });
}

export function progressColumns(
  state: CrProgressState,
  cr: { startedAt: Date | null; completedAt: Date | null; pausedAt: Date | null },
  now: Date,
): Prisma.ChangeRequestUncheckedUpdateInput {
  const status = statusOf(state);
  return {
    status,
    prUrl: state.delivery.pr?.url ?? null,
    ...(cr.startedAt === null && state.lifecycle.kind === 'active' ? { startedAt: now } : {}),
    ...(state.lifecycle.kind === 'terminal' ? { completedAt: new Date(state.lifecycle.at) } : {}),
    // A failed or cancelled CR redone (`CrRecovery.redoFrom`) is running again.
    ...(state.lifecycle.kind === 'active' && cr.completedAt !== null ? { completedAt: null } : {}),
    pausedAt: status === 'paused' ? (cr.pausedAt ?? now) : null,
  };
}

// ── Control inputs and evidence inside a caller's transaction (Phase 6.5, 6.6) ──────────────────

// A restart closing the earlier run (`PrismaRestartCloser`), inside its transaction: every control
// input the workflow had not finished with (pending or accepted), created before `before`,
// superseded by one `inputsSuperseded` — final, never delivered to the next run. How many.
export async function supersedeOpenInputsIn(tx: Tx, crId: string, before: Date): Promise<number> {
  const row = await lockedRowOrNull(tx, crId);
  if (row === null) return 0;
  const ids = (parseCrView(row.doc).inputs ?? [])
    .filter((input) => new Date(input.createdAt) < before && inputIsOpen(input))
    .map((input) => input.id);
  if (ids.length === 0) return 0;
  await applyLockedIn(
    tx,
    row,
    {
      generation: row.generation,
      version: row.version,
      opId: `inputs:restart-closed:${before.toISOString()}`,
    },
    { kind: 'inputsSuperseded', inputIds: ids, at: new Date().toISOString() },
  );
  return ids.length;
}

// The highest generation the change request's kept facts name — its evidence's, its control
// inputs' envelopes' — or null when none does: a stranded reset's draft starts past it
// (`PrismaChangeRequestService.nextGenerationAfterKept`).
export async function generationsUsedIn(tx: Tx, crId: string): Promise<number | null> {
  const rows = await tx.$queryRaw<{ doc: Prisma.JsonValue }[]>`
    SELECT doc FROM change_requests.cr WHERE cr_id = ${crId}::uuid`;
  const doc = rows[0]?.doc;
  if (doc === undefined) return null;
  const view = parseCrView(doc);
  const used = [
    ...(view.evidence ?? []).map((entry) => entry.generation),
    ...(view.inputs ?? []).flatMap((input) =>
      typeof input.input['generation'] === 'number' ? [input.input['generation']] : [],
    ),
  ];
  return used.length === 0 ? null : Math.max(...used);
}

// One change inside a caller's transaction, decided on the locked document (one-cr-store 6.1,
// 6.2: a restart archiving the earlier run's phases, a seed restoring its run history, a redo's
// phase effects beside its request's stamp): applied at the row's own generation and version, so
// the caller's lock is the fence. `decide` answers null for nothing to do. Null for a change
// request with no row.
export async function applyDecidedIn(
  tx: Tx,
  crId: string,
  decide: (view: CrView) => { readonly change: CrChange; readonly opId: string } | null,
): Promise<CrApplied | null> {
  const row = await lockedRowOrNull(tx, crId);
  if (row === null) return null;
  const decision = decide(parseCrView(row.doc));
  if (decision === null) return null;
  return await applyLockedIn(
    tx,
    row,
    { generation: row.generation, version: row.version, opId: decision.opId },
    decision.change,
  );
}

// The change request's row first, then its `cr` row: the order every writer of a change request
// takes, so a store write and a projection write never deadlock.
async function lockedRowOrNull(tx: Tx, crId: string): Promise<CrRow | null> {
  await tx.$queryRaw`SELECT id FROM change_requests.change_requests WHERE id = ${crId}::uuid FOR UPDATE`;
  const rows = await tx.$queryRaw<CrRow[]>`
    SELECT cr_id AS "crId", doc, generation, version
      FROM change_requests.cr WHERE cr_id = ${crId}::uuid FOR UPDATE`;
  return rows[0] ?? null;
}

async function lockedRow(tx: Tx, crId: string): Promise<CrRow> {
  const row = await lockedRowOrNull(tx, crId);
  if (row === null) throw new CrStoreMissingError(crId);
  return row;
}

export async function applyCrChangeIn(
  tx: Tx,
  crId: string,
  fence: CrFence,
  change: CrChange,
): Promise<CrApplied> {
  return await applyLockedIn(tx, await lockedRow(tx, crId), fence, change);
}

async function applyLockedIn(
  tx: Tx,
  row: CrRow,
  fence: CrFence,
  rawChange: CrChange,
): Promise<CrApplied> {
  return await applyLockedChangesIn(tx, row, fence, [rawChange]);
}

async function applyLockedChangesIn(
  tx: Tx,
  row: CrRow,
  fence: CrFence,
  rawChanges: readonly CrChange[],
): Promise<CrApplied> {
  const changes = rawChanges.map((change) => crChangeSchema.parse(change));
  const first = changes[0];
  if (first === undefined) throw new TypeError('a CR store write needs a change');
  const current = readOf(row);
  const receipts = await tx.crOutbox.findMany({
    where: {
      crId: row.crId,
      opId: { in: changes.map((_change, index) => changeOpId(fence.opId, index)) },
    },
  });
  const receiptOf = (index: number) =>
    receipts.find((receipt) => receipt.opId === changeOpId(fence.opId, index)) ?? null;
  const firstReceipt = receiptOf(0);
  const stored = firstReceipt === null ? null : crChangeSchema.parse(firstReceipt.change);
  switch (crFenceDecision({ row, fence, change: first, receipt: stored, same: sameChange })) {
    case 'generation': {
      throw new CrGenerationMismatchError(row.crId, fence.generation, row.generation);
    }
    case 'receipt': {
      throw new CrReceiptConflictError(row.crId, fence.opId);
    }
    case 'stale': {
      throw new CrStaleVersionError(row.crId, fence.version, current);
    }
    case 'repeated': {
      // The whole write was applied once (one transaction): every later change is its receipt.
      const rest = changes.slice(1).every((change, index) => {
        const receipt = receiptOf(index + 1);
        return receipt !== null && sameChange(crChangeSchema.parse(receipt.change), change);
      });
      if (!rest) throw new CrReceiptConflictError(row.crId, fence.opId);
      return {
        ...current,
        outcome: 'repeated',
        appliedAt: firstReceipt?.version ?? row.version,
        events: await repeatedEventsIn(tx, current.view, changes),
      };
    }
    case 'apply': {
      break;
    }
  }
  let doc = { view: current.view, generation: current.generation };
  let version = row.version;
  const now = new Date();
  const events = [];
  for (const [index, change] of changes.entries()) {
    const next = applyCrChange(doc, change);
    version += 1;
    const opId = changeOpId(fence.opId, index);
    await indexEffectsIn(tx, row.crId, change, now, next.view, doc.view);
    await tx.crOutbox.create({
      data: {
        crId: row.crId,
        version,
        opId,
        // A change is JSON by its schema (`crChangeSchema`).
        change: change as Prisma.InputJsonObject,
        at: now,
      },
    });
    const event = crChangeEvent({
      crId: row.crId,
      change,
      version,
      generation: next.generation,
      opId,
      at: now.toISOString(),
      prior: doc.view,
      next: next.view,
      ...(movesProgressIndex(change) &&
        next.view.progress?.state.park != null && {
          parkRecordIds: parkRecordIdsOf(next.view, await placedIn(tx, row.crId)),
        }),
    });
    await appendEventIn(tx, `cr/${row.crId}`, {
      eventId: event.eventId ?? '',
      eventType: event.type,
      entityType: 'change_request',
      entityId: row.crId,
      changeRequestId: row.crId,
      correlationId: event.correlationId,
      // The event's own time: a progress revision's is its change's (`at`), any other's the write's.
      occurredAt: new Date(event.occurredAt),
      eventData: event.data,
      envelope: encodeEventEnvelope(event),
    });
    events.push(event);
    await projectCrChangeIn(tx, row.crId, change);
    doc = next;
  }
  const progress = doc.view.progress?.state;
  await tx.crDocument.update({
    where: { crId: row.crId },
    data: {
      doc: doc.view as Prisma.InputJsonObject,
      generation: doc.generation,
      version,
      updatedAt: now,
      // Phase 6.5: the index column of open control inputs.
      pendingInputs: pendingInputsOf(doc.view) as unknown as Prisma.InputJsonArray,
      // Phase 8: the status and what it waits on follow the progress.
      ...(changes.some((change) => movesProgressIndex(change)) &&
        progress !== undefined && {
          status: statusOf(progress),
          waitingOn: progress.park?.kind ?? null,
        }),
    },
  });
  return {
    view: doc.view,
    generation: doc.generation,
    version,
    outcome: 'applied',
    appliedAt: row.version + 1,
    events,
  };
}

// A repeated write's progress events, found again by their ids (each progress revision's event id
// names its generation and sequence), so a fan-out retried after the commit can publish them.
async function repeatedEventsIn(
  tx: Tx,
  view: CrView,
  changes: readonly CrChange[],
): Promise<WorkflowEvent[]> {
  const state = view.progress?.state;
  if (state === undefined || !changes.some((change) => movesProgressIndex(change))) return [];
  const saved = await findByEventIdIn(tx, projectionEventId(state));
  if (saved === null) return [];
  return [
    {
      eventId: saved.eventId ?? projectionEventId(state),
      type: saved.eventType,
      correlationId: saved.correlationId ?? '',
      changeRequestId: state.crId,
      occurredAt: saved.occurredAt.toISOString(),
      data: saved.eventData ?? {},
    } as WorkflowEvent,
  ];
}

// ── Phase 6.4: what the store projects onto the change request's own row ──
// A functional area list revision is projected into `change_requests.metadata.areas` in the same
// transaction (15-functional-domain-gates, "Data"), so dispatch, admission, the web and similarity,
// which read the projection, never disagree with the list.
export async function projectCrChangeIn(tx: Tx, crId: string, change: CrChange): Promise<void> {
  if (change.kind !== 'areaListRevised') return;
  const { revision } = change;
  const rows = await tx.$queryRaw<{ metadata: unknown }[]>`
    SELECT metadata FROM change_requests.change_requests WHERE id = ${crId}::uuid`;
  const current = rows[0]?.metadata;
  const metadata =
    current !== null && typeof current === 'object' && !Array.isArray(current)
      ? (current as Record<string, unknown>)
      : {};
  await tx.changeRequest.update({
    where: { id: crId },
    data: {
      metadata: {
        ...metadata,
        ...projectionPatch(
          revision.entries,
          revision.revisedBy,
          revision.actor,
          new Date(revision.createdAt),
        ),
      } as Prisma.InputJsonObject,
    },
  });
}

// The GIN-indexed sections `PrismaCrIndex.holding` reads (`cr_doc_<section>_idx`), by name: the
// SQL names a section only through this map.
const INDEXED_SECTION_PATHS: Readonly<Record<CrIndexedSection, string>> = {
  redos: 'redos',
  stepIns: 'stepIns',
  baseConflicts: 'baseConflicts',
  decisionActions: 'decisionActions',
};

// The placement columns an attempt's row carries: the ids and the link (one-cr-store 5.1).
function placementColumns(placement: AttemptPlacement) {
  return {
    runId: placement.runId,
    roundId: placement.roundId,
    seatKind: placement.seatKind,
    seatKey: placement.seatKey,
    stepKey: placement.stepKey,
    runNumber: placement.run,
    roundNumber: placement.round,
    seat: seatColumnOf(placement),
  };
}

// The attempts (`activity_records`): opened and changed here, and the only writer of their place in
// the run history.
class PrismaCrAttempts implements ICrAttempts {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly records: () => Pick<IActivityRecordRepository, 'listForChangeRequest'>,
    private readonly view: ((crId: string) => Promise<CrView | null>) | null,
  ) {}

  list(crId: string) {
    return this.records().listForChangeRequest(crId);
  }

  // The run, round and phase the attempt names are its change request's (one-cr-store 6.1, 6.2):
  // the foreign keys the folded tables held, checked against the document (`assertAttemptStart`).
  async start(attempt: AttemptStart): Promise<{ id: string; attemptNumber: number }> {
    if (attempt.phaseId === null && attempt.placement === null)
      return await openAttemptIn(this.prisma, attempt);
    if (this.view !== null) {
      const [view, existing] = await Promise.all([
        this.view(attempt.changeRequestId),
        attempt.retry
          ? this.prisma.activityRecord.findUnique({
              where: { id: attempt.id },
              select: { id: true },
            })
          : Promise.resolve(null),
      ]);
      assertAttemptStart(view ?? emptyCrView(), attempt, existing !== null);
      return await openAttemptIn(this.prisma, attempt);
    }
    return await this.prisma.$transaction(async (tx) => {
      const row = await lockedRowOrNull(tx, attempt.changeRequestId);
      const existing = attempt.retry
        ? await tx.activityRecord.findUnique({ where: { id: attempt.id }, select: { id: true } })
        : null;
      assertAttemptStart(
        row === null ? emptyCrView() : parseCrView(row.doc),
        attempt,
        existing !== null,
      );
      return await openAttemptIn(tx, attempt);
    });
  }

  // Every placed attempt, by creation then id (6.1).
  placed(crId: string): Promise<PlacedRecord[]> {
    return placedIn(this.prisma, crId);
  }

  async update(id: string, patch: AttemptPatch, fence?: CrAttemptFence): Promise<void> {
    if (fence === undefined) {
      await updateAttemptIn(this.prisma, id, patch);
      return;
    }
    await this.prisma.$transaction(async (tx) => {
      const cr = await lockedRow(tx, fence.crId);
      if (cr.generation !== fence.generation)
        throw new CrGenerationMismatchError(fence.crId, fence.generation, cr.generation);
      if (fence.outputData === undefined) throw new CrAttemptWriteConflictError(fence.crId, id);
      const updated = await tx.activityRecord.updateMany({
        where: {
          id,
          changeRequestId: fence.crId,
          outputData: { equals: jsonColumn(fence.outputData) },
        },
        data: patchData(patch),
      });
      if (updated.count !== 1) throw new CrAttemptWriteConflictError(fence.crId, id);
    });
  }

  get(id: string): Promise<ActivityRecordRow | null> {
    return getAttemptIn(this.prisma, id);
  }

  find(query: AttemptQuery): Promise<ActivityRecordRow[]> {
    return findAttemptsIn(this.prisma, query);
  }

  updateWhile(
    ids: readonly string[],
    statuses: readonly string[],
    patch: AttemptPatch,
  ): Promise<number> {
    return updateAttemptsWhileIn(this.prisma, ids, statuses, patch);
  }

  async placementOf(crId: string, id: string): Promise<AttemptPlacement | null> {
    const row = await this.prisma.activityRecord.findUnique({
      where: { id },
      select: {
        changeRequestId: true,
        runId: true,
        roundId: true,
        seatKind: true,
        seatKey: true,
        stepKey: true,
        runNumber: true,
        roundNumber: true,
      },
    });
    if (
      row?.changeRequestId !== crId ||
      row.runId === null ||
      row.roundId === null ||
      row.stepKey === null ||
      row.runNumber === null ||
      row.roundNumber === null
    ) {
      return null;
    }
    return {
      runId: row.runId,
      roundId: row.roundId,
      seatKind: (row.seatKind ?? 'single') as AttemptPlacement['seatKind'],
      seatKey: row.seatKey ?? 'main',
      stepKey: row.stepKey,
      run: row.runNumber,
      round: row.roundNumber,
    };
  }
}

class PrismaCrDocuments implements ICrDocuments {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly blobs: IBlobStore<Tx>,
  ) {}

  async put(
    crId: string,
    role: string,
    value: BlobJson | Uint8Array,
    kind: string,
  ): Promise<string> {
    const digest = sha256(value instanceof Uint8Array ? value : canonicalJson(value));
    await this.blobs.put(BLOB_SCOPE, digest, value, kind);
    await this.prisma.$transaction(async (tx) => {
      // Owned as the change request (`change_request`): what its deletion trigger removes
      // (`change_requests.remove_cr_blob_content`), as evidence and transcripts own theirs.
      await this.blobs.refIn(tx, BLOB_SCOPE, { kind: BLOB_OWNER_KIND, id: crId }, role, digest);
    });
    return digest;
  }

  async get(_crId: string, digest: string): Promise<BlobJson | Uint8Array | null> {
    const blob = await this.blobs.get(BLOB_SCOPE, digest);
    return blob?.value ?? null;
  }
}

// What a run, a step or a round of a document's runs contains, for a containment probe.
function runProbe(
  ref: { readonly runId: string } | { readonly runStepId: string } | { readonly roundId: string },
): Record<string, unknown> {
  if ('runId' in ref) return { id: ref.runId };
  if ('runStepId' in ref) return { steps: [{ id: ref.runStepId }] };
  return { steps: [{ rounds: [{ id: ref.roundId }] }] };
}

class PrismaCrIndex implements ICrIndex {
  constructor(private readonly prisma: PrismaClient) {}

  async terminal({
    repositoryIds,
    cursor,
    limit,
  }: {
    repositoryIds: readonly string[];
    cursor?: string;
    limit: number;
  }): Promise<{ ids: string[]; nextCursor: string | null }> {
    if (repositoryIds.length === 0) return { ids: [], nextCursor: null };
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT c.cr_id AS id FROM change_requests.cr c
      JOIN change_requests.change_requests r ON r.id=c.cr_id
      WHERE r.repository_id=ANY(${[...repositoryIds]}::uuid[])
        AND c.status IN ('completed','failed','cancelled')
        AND (${cursor ?? null}::uuid IS NULL OR
          ((c.doc#>>'{progress,state,lifecycle,at}')::timestamptz,c.cr_id) <
          (SELECT (p.doc#>>'{progress,state,lifecycle,at}')::timestamptz,p.cr_id
            FROM change_requests.cr p
            JOIN change_requests.change_requests pr ON pr.id=p.cr_id
            WHERE p.cr_id=${cursor ?? null}::uuid
              AND pr.repository_id=ANY(${[...repositoryIds]}::uuid[])
              AND p.status IN ('completed','failed','cancelled')))
      ORDER BY (c.doc#>>'{progress,state,lifecycle,at}')::timestamptz DESC,c.cr_id DESC
      LIMIT ${limit + 1}`;
    return {
      ids: rows.slice(0, limit).map((row) => row.id),
      nextCursor: rows.length > limit ? (rows[limit - 1]?.id ?? null) : null,
    };
  }

  async waiting(customerId: string): Promise<CrWaiting[]> {
    const rows = await this.prisma.crDocument.findMany({
      where: { customerId, waitingOn: { not: null } },
      select: { crId: true, status: true, waitingOn: true },
      orderBy: { updatedAt: 'asc' },
    });
    return rows.flatMap((row) =>
      row.waitingOn === null
        ? []
        : [{ crId: row.crId, status: row.status, waitingOn: row.waitingOn }],
    );
  }

  async disputes(): Promise<{ crId: string; dispute: CrViewDispute }[]> {
    const rows = await this.prisma.$queryRaw<{ crId: string; dispute: unknown }[]>`
      SELECT cr_id AS "crId", d AS dispute
        FROM change_requests.cr, jsonb_array_elements(doc->'disputes') AS d
       WHERE doc ? 'disputes'`;
    return rows
      .map((row) => ({ crId: row.crId, dispute: crViewDisputeSchema.parse(row.dispute) }))
      .toSorted((a, b) => a.dispute.at.localeCompare(b.dispute.at));
  }

  // By jsonb containment on the document's asks (`cr_doc_asks_idx`).
  async askOwner(
    ref: { readonly askId: string } | { readonly ticketId: string },
  ): Promise<string | null> {
    const probe = JSON.stringify(['askId' in ref ? { id: ref.askId } : { ticketId: ref.ticketId }]);
    const rows = await this.prisma.$queryRaw<{ crId: string }[]>`
      SELECT cr_id AS "crId" FROM change_requests.cr
       WHERE doc->'asks' @> ${probe}::jsonb LIMIT 1`;
    return rows[0]?.crId ?? null;
  }

  // ── Phase 6.3, 6.4 ── By jsonb containment on one section (its `cr_doc_<section>_idx`).
  async holding(
    section: CrIndexedSection,
    probe: Readonly<Record<string, unknown>>,
    options: { readonly statuses?: readonly string[]; readonly limit?: number } = {},
  ): Promise<string[]> {
    // eslint-disable-next-line security/detect-object-injection -- `section` is the closed `CrIndexedSection` union
    const key = INDEXED_SECTION_PATHS[section];
    const json = JSON.stringify([probe]);
    const statuses = options.statuses === undefined ? null : [...options.statuses];
    const limit = options.limit ?? 1000;
    const rows = await this.prisma.$queryRaw<{ crId: string }[]>`
      SELECT d.cr_id AS "crId" FROM change_requests.cr d
        JOIN change_requests.change_requests c ON c.id = d.cr_id
       WHERE d.doc->${key} @> ${json}::jsonb
         AND (${statuses}::text[] IS NULL OR d.status = ANY(${statuses}::text[]))
       ORDER BY c.created_at ASC, d.cr_id ASC
       LIMIT ${limit}`;
    return rows.map((row) => row.crId);
  }

  // By jsonb containment on the document's runs (`cr_doc_runs_idx`, 6.1): a run, a step of a run,
  // a round of a step.
  async runOwner(
    ref: { readonly runId: string } | { readonly runStepId: string } | { readonly roundId: string },
  ): Promise<string | null> {
    const probe = JSON.stringify([runProbe(ref)]);
    const rows = await this.prisma.$queryRaw<{ crId: string }[]>`
      SELECT cr_id AS "crId" FROM change_requests.cr
       WHERE doc->'runs' @> ${probe}::jsonb LIMIT 1`;
    return rows[0]?.crId ?? null;
  }

  // By jsonb containment on the document's phases (`cr_doc_phases_idx`, 6.2).
  async phaseOwner(phaseId: string): Promise<string | null> {
    const probe = JSON.stringify([{ id: phaseId }]);
    const rows = await this.prisma.$queryRaw<{ crId: string }[]>`
      SELECT cr_id AS "crId" FROM change_requests.cr
       WHERE doc->'phases' @> ${probe}::jsonb LIMIT 1`;
    return rows[0]?.crId ?? null;
  }

  // The control inputs the workflow has not finished with, oldest first, from the index column
  // the store writes with every document (`cr.pending_inputs`, Phase 6.5).
  async pendingInputs(limit: number): Promise<CrPendingInput[]> {
    const rows = await this.prisma.$queryRaw<{ crId: string; inputId: string }[]>`
      SELECT c.cr_id AS "crId", p.value->>'id' AS "inputId"
        FROM change_requests.cr c
       CROSS JOIN LATERAL jsonb_array_elements(c.pending_inputs) AS p(value)
       WHERE c.pending_inputs <> '[]'::jsonb
       ORDER BY p.value->>'at', p.value->>'id'
       LIMIT ${limit}`;
    return rows.map((row) => ({ crId: row.crId, inputId: row.inputId }));
  }

  // Phase 6.7
  leases(state: CrLeaseState): Promise<CrLease[]> {
    return listCrLeases(this.prisma, state);
  }

  // Phase 7.3
  untranscribed(since: Date, limit: number): Promise<CrUntranscribed[]> {
    return listUntranscribed(this.prisma, since, limit);
  }
}

export class PrismaCrStore implements ICrStore {
  readonly attempts: ICrAttempts;
  readonly documents: ICrDocuments;
  readonly index: ICrIndex;
  readonly evidence: ICrEvidenceStore;
  readonly leases: ICrLeases;
  readonly transcripts: ICrTranscripts;
  readonly outbox: ICrOutbox;
  readonly decisions: ICrDecisions;

  constructor(
    private readonly prisma: PrismaClient,
    deps: {
      readonly records: () => Pick<IActivityRecordRepository, 'listForChangeRequest'>;
      // Where `attempts.start` reads the document it checks against. Without it the start reads this
      // store's own under the change request's lock, in one transaction with its insert.
      readonly readView?: (crId: string) => Promise<CrView | null>;
      readonly blobs: IBlobStore<Tx>;
    },
  ) {
    this.attempts = new PrismaCrAttempts(prisma, deps.records, deps.readView ?? null);
    this.documents = new PrismaCrDocuments(prisma, deps.blobs);
    this.index = new PrismaCrIndex(prisma);
    this.evidence = new PrismaCrEvidenceStore(prisma, applyCrChangeIn);
    this.leases = new PrismaCrLeases(prisma);
    this.transcripts = new PrismaCrTranscripts(prisma);
    this.outbox = new PrismaCrOutbox(prisma);
    this.decisions = new PrismaCrDecisions(prisma);
  }

  async read(crId: string): Promise<CrRead | null> {
    const row = await this.prisma.crDocument.findUnique({
      where: { crId },
      select: { crId: true, doc: true, generation: true, version: true },
    });
    return row === null ? null : readOf(row);
  }

  async readMany(crIds: readonly string[]): Promise<Map<string, CrRead>> {
    const rows = await this.prisma.crDocument.findMany({
      where: { crId: { in: [...new Set(crIds)] } },
      select: { crId: true, doc: true, generation: true, version: true },
    });
    return new Map(rows.map((row) => [row.crId, readOf(row)]));
  }

  async applyIn(tx: unknown, crId: string, opId: string, change: CrChange): Promise<CrApplied> {
    const client = tx as Tx;
    const row = await lockedRow(client, crId);
    return await applyLockedIn(
      client,
      row,
      { generation: row.generation, version: row.version, opId },
      change,
    );
  }

  apply(crId: string, fence: CrFence, change: CrChange): Promise<CrApplied> {
    return this.applyChanges(crId, fence, [change]);
  }

  applyChanges(crId: string, fence: CrFence, changes: readonly CrChange[]): Promise<CrApplied> {
    return retryEventLogTransaction(() =>
      this.prisma.$transaction(
        async (tx) => await applyLockedChangesIn(tx, await lockedRow(tx, crId), fence, changes),
        { isolationLevel: 'Serializable' },
      ),
    );
  }

  async progressOf(crIds: readonly string[]): Promise<Map<string, CrProgressRead>> {
    return await progressOfIn(this.prisma, crIds);
  }
}

// Each change request's progress alone (`doc->'progress'`), with its document's fence — for a
// reader inside its own transaction as for the store's `progressOf`.
export async function progressOfIn(
  client: Pick<Tx, '$queryRaw'>,
  crIds: readonly string[],
): Promise<Map<string, CrProgressRead>> {
  const ids = [...new Set(crIds)];
  if (ids.length === 0) return new Map();
  const rows = await client.$queryRaw<
    { crId: string; progress: unknown; generation: number; version: number }[]
  >`
    SELECT cr_id::text AS "crId", doc->'progress' AS progress, generation, version
      FROM change_requests.cr
     WHERE cr_id = ANY(${ids}::uuid[]) AND doc ? 'progress'`;
  return new Map(
    rows.map((row) => [
      row.crId,
      {
        progress: ownProgress(row.crId, row.progress),
        generation: row.generation,
        version: row.version,
      },
    ]),
  );
}

// A stored progress, checked to be its document's own: its state names the change request.
function ownProgress(crId: string, value: unknown): CrViewProgress {
  const progress = crViewProgressSchema.parse(value);
  if (progress.state.crId !== crId)
    throw new CrProjectionConflictError('stored projection identity does not match its state');
  return progress;
}

// Every change request's progress (8.6: the readers that sweep every one — the endings, the
// blocked, the cleanup), oldest written first; or only those of `crIds`.
export async function everyProgressIn(
  client: Pick<Tx, '$queryRaw'>,
  crIds?: readonly string[],
): Promise<{ crId: string; progress: CrViewProgress }[]> {
  const ids = crIds === undefined ? null : [...new Set(crIds)];
  if (ids?.length === 0) return [];
  const rows = await client.$queryRaw<{ crId: string; progress: unknown }[]>`
    SELECT cr_id::text AS "crId", doc->'progress' AS progress
      FROM change_requests.cr
     WHERE doc ? 'progress' AND (${ids}::uuid[] IS NULL OR cr_id = ANY(${ids}::uuid[]))
     ORDER BY doc->'progress'->>'updatedAt' ASC, cr_id ASC`;
  return rows.map((row) => ({ crId: row.crId, progress: ownProgress(row.crId, row.progress) }));
}

async function openAttemptIn(
  client: Pick<Tx, 'activityRecord'>,
  attempt: AttemptStart,
): Promise<{ id: string; attemptNumber: number }> {
  const placement = attempt.placement === null ? {} : placementColumns(attempt.placement);
  const create = {
    id: attempt.id,
    changeRequestId: attempt.changeRequestId,
    phaseId: attempt.phaseId,
    activityType: attempt.activityType,
    agentId: attempt.agentId,
    status: 'in_progress',
    attemptNumber: attempt.attemptNumber,
    inputData: jsonColumn(attempt.inputData),
    correlationId: attempt.correlationId,
    headAtStart: attempt.headAtStart,
    deploySha: attempt.deploySha,
    taskQueue: attempt.taskQueue,
    startedAt: attempt.startedAt,
    ...placement,
  };
  const row = attempt.retry
    ? await client.activityRecord.upsert({
        where: { id: attempt.id },
        create,
        update: {
          ...(attempt.placeOnRetry && placement),
          agentId: attempt.agentId,
          status: 'in_progress',
          attemptNumber: attempt.attemptNumber,
          errorMessage: null,
          // A retry runs the attempt again: the last try's failure is not this one's.
          failureClass: Prisma.DbNull,
          errorDetail: Prisma.DbNull,
          deploySha: attempt.deploySha,
          taskQueue: attempt.taskQueue,
          // A retry runs the attempt again: its rows are not all written.
          captureReadyAt: null,
          startedAt: attempt.startedAt,
        },
      })
    : await client.activityRecord.create({ data: create });
  return { id: row.id, attemptNumber: row.attemptNumber };
}

// Every placed attempt of a change request, by creation then id (6.1), on the client given — in a
// write, its transaction (the park's attempts its event names, 8.4).
async function placedIn(client: Pick<Tx, 'activityRecord'>, crId: string): Promise<PlacedRecord[]> {
  const rows = await client.activityRecord.findMany({
    where: { changeRequestId: crId, runId: { not: null } },
    select: {
      id: true,
      activityType: true,
      runId: true,
      roundId: true,
      seatKind: true,
      seatKey: true,
      status: true,
      attemptNumber: true,
      createdAt: true,
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return rows.map((row) => ({
    id: row.id,
    activityType: row.activityType,
    runId: row.runId,
    roundId: row.roundId,
    seat:
      row.seatKind === null || row.seatKey === null
        ? null
        : { kind: row.seatKind as SeatKind, key: row.seatKey },
    status: row.status,
    attemptNumber: row.attemptNumber,
    createdAt: row.createdAt,
  }));
}

// Each change request's run history and placed attempts, by id (one-cr-store 8.5: what a snapshot
// derives its record ids from), read on the client given — in a transaction, its own.
export async function runHistoriesIn(
  client: Pick<Tx, '$queryRaw'>,
  crIds: readonly string[],
): Promise<{
  runsOf: Map<string, CrViewRun[]>;
  attemptsOf: Map<string, ProgressAttempt[]>;
}> {
  const ids = [...new Set(crIds)];
  if (ids.length === 0) return { runsOf: new Map(), attemptsOf: new Map() };
  const [docs, attempts] = await Promise.all([
    client.$queryRaw<{ crId: string; runs: unknown }[]>`
      SELECT cr_id::text AS "crId", doc->'runs' AS runs
        FROM change_requests.cr
       WHERE cr_id = ANY(${ids}::uuid[])`,
    client.$queryRaw<
      {
        id: string;
        crId: string;
        activityType: string;
        status: string;
        roundId: string | null;
        seatKind: string | null;
        seatKey: string | null;
      }[]
    >`
      SELECT id::text AS id, change_request_id::text AS "crId", activity_type AS "activityType",
             status, round_id::text AS "roundId", seat_kind AS "seatKind", seat_key AS "seatKey"
        FROM change_requests.activity_records
       WHERE change_request_id = ANY(${ids}::uuid[]) AND run_id IS NOT NULL
       ORDER BY created_at ASC, id ASC`,
  ]);
  const runsOf = new Map(
    docs.map((doc) => [doc.crId, z.array(crViewRunSchema).parse(doc.runs ?? [])]),
  );
  const attemptsOf = new Map<string, ProgressAttempt[]>();
  for (const row of attempts) {
    const list = attemptsOf.get(row.crId) ?? [];
    list.push({
      id: row.id,
      activityType: row.activityType,
      status: row.status,
      roundId: row.roundId,
      seat:
        row.seatKind === null || row.seatKey === null
          ? null
          : { kind: row.seatKind as SeatKind, key: row.seatKey },
    });
    attemptsOf.set(row.crId, list);
  }
  return { runsOf, attemptsOf };
}

// Each change request's frozen definition (`definition_snapshot`), by id; null: none recorded.
export async function definitionsIn(
  client: Pick<Tx, '$queryRaw'>,
  crIds: readonly string[],
): Promise<Map<string, unknown>> {
  const ids = [...new Set(crIds)];
  if (ids.length === 0) return new Map();
  const rows = await client.$queryRaw<{ id: string; definition: unknown }[]>`
    SELECT id::text AS id, definition_snapshot AS definition
      FROM change_requests.change_requests
     WHERE id = ANY(${ids}::uuid[])`;
  return new Map(rows.map((row) => [row.id, row.definition]));
}
