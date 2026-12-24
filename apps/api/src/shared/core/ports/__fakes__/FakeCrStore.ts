import type { StopPointSource } from '@rogo/api-schemas';
// In-memory `ICrStore` (one-cr-store Phase 3): the rows in the shared in-memory store
// (`crDocuments`, `crOutbox`), every write through the same rules as `PrismaCrStore`
// (`core/domain/cr-store/apply.ts`) and the same order of checks — generation, receipt, version —
// with the durable event appended to the store's event log beside it. A write that throws leaves
// nothing behind: the next row is built first and stored last.

import { randomUUID } from 'node:crypto';

import type { CrProgressState, CrState, CrView, CrViewEvidence } from '@rogo/api-schemas';

import type { ActivityRecordRow } from '../../../../change-requests/core/domain/activity-record.js';
import {
  applyCrChange,
  changeOpId,
  crFenceDecision,
  pendingInputsOf,
  sameCrChange,
} from '../../../../change-requests/core/domain/cr-store/apply.js';
import {
  type AttemptPatch,
  type AttemptPlacement,
  type AttemptQuery,
  type AttemptStart,
  assertAttemptStart,
} from '../../../../change-requests/core/domain/cr-store/attempt.js';
import {
  type CrChange,
  crChangeSchema,
} from '../../../../change-requests/core/domain/cr-store/changes.js';
import { PROGRESS_CHANGE_KINDS } from '../../../../change-requests/core/domain/cr-store/changes-progress.js';
import {
  crChangeEvent,
  crStoreEventId,
  movesProgressIndex,
} from '../../../../change-requests/core/domain/cr-store/event.js';
import {
  type CrExport,
  type CrExportEntry,
  crExportEntrySchema,
  exportOpId,
} from '../../../../change-requests/core/domain/cr-store/export.js';
import {
  type RedoClear,
  redoClearedAttemptIds,
} from '../../../../change-requests/core/domain/cr-store/redo-clear.js';
import { emptyCrView } from '../../../../change-requests/core/domain/cr-store/view.js';
import type { PlacedRecord } from '../../../../change-requests/core/domain/run-history.js';
import { NO_STOP_RELEASE } from '../../../../change-requests/core/domain/stop-point.js';
import type { WorkflowEvent } from '../../../../change-requests/core/domain/workflow.js';
import type { IActivityRecordRepository } from '../../../../change-requests/core/ports/ActivityRecordRepository.port.js';
import {
  type CrApplied,
  type CrAttemptFence,
  CrAttemptWriteConflictError,
  type CrDecisionFile,
  type CrDecisionRevision,
  type CrFence,
  CrGenerationMismatchError,
  type CrLease,
  type CrLeaseClaim,
  type CrLeaseClaimed,
  type CrLeaseState,
  type CrPendingInput,
  type CrProgressRead,
  type CrRead,
  CrReceiptConflictError,
  CrStaleVersionError,
  CrStoreMissingError,
  type CrTranscriptCopy,
  type CrTranscriptFile,
  type CrUntranscribed,
  type CrVerificationLease,
  type CrVerificationLeaseOpen,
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
  type ICrVerificationLeases,
} from '../../../../change-requests/core/ports/CrStore.port.js';
import {
  deriveCrState,
  parkRecordIdsOf,
} from '../../../../change-requests/core/state/progress-records.js';
import { projectionEventId } from '../../../../change-requests/core/state/projection.js';
import { statusOf } from '../../../../change-requests/core/state/status.js';
import { canonicalJson, sha256 } from '../../domain/content-digest.js';
import type { BlobJson } from '../BlobStore.port.js';
import { fakeFindAttempts, fakeUpdateAttemptsWhile } from './FakeCrStoreAttempts.js';
import { fakeHolding, projectFakeCrChange } from './FakeCrStoreIndex.js';
import type {
  FakeCrDocumentRow,
  FakeCrLeaseRow,
  FakeCrVerificationLeaseRow,
  InMemoryStore,
} from './store.js';
import { fakeUuid } from './store.js';

const sameChange = (a: CrChange, b: CrChange): boolean => sameCrChange(a, b, canonicalJson);

function readOf(row: FakeCrDocumentRow): CrRead {
  return { view: structuredClone(row.view), generation: row.generation, version: row.version };
}

// As `createCrDocumentIn`: an empty document, its status and its customer through its repository.
export function createFakeCrDocument(
  store: InMemoryStore,
  crId: string,
  initial: { readonly generation: number; readonly status: string },
): void {
  const repositoryId = store.changeRequests.get(crId)?.repositoryId;
  const projectId =
    repositoryId === undefined ? undefined : store.repositories.get(repositoryId)?.projectId;
  const productId = projectId === undefined ? undefined : store.projects.get(projectId)?.productId;
  const customerId =
    productId === undefined ? null : (store.products.get(productId)?.customerId ?? null);
  store.crDocuments.set(crId, {
    crId,
    // A fixture may have put a phase in it before the change request was made.
    view: store.crDocuments.get(crId)?.view ?? emptyCrView(),
    generation: initial.generation,
    version: 0,
    status: initial.status,
    waitingOn: null,
    customerId,
    updatedAt: new Date(),
  });
}

// As `writeCrIndexIn`.
export function writeFakeCrIndex(
  store: InMemoryStore,
  crId: string,
  index: { readonly status: string; readonly waitingOn: string | null },
): void {
  const row = store.crDocuments.get(crId);
  if (row === undefined) return;
  store.crDocuments.set(crId, { ...row, ...index, updatedAt: new Date() });
}

// A terminal state's end; none while it runs (a failed CR restarted runs again); a draft keeps
// the row's.
function completedAtOf(state: CrProgressState, prior: Date | null): Date | null {
  if (state.lifecycle.kind === 'terminal') return new Date(state.lifecycle.at);
  return state.lifecycle.kind === 'active' ? null : prior;
}

// As `startRecoveryIn`: null for a change request with no row.
export function startFakeRecovery(
  store: InMemoryStore,
  crId: string,
  generation: number,
  reason: 'restart' | 'reset',
): CrApplied | null {
  const row = store.crDocuments.get(crId);
  if (row === undefined) return null;
  return applyFakeCrChange(
    store,
    crId,
    {
      generation: row.generation,
      version: row.version,
      opId: `recovery:${crId}:g${String(generation)}`,
    },
    { kind: 'recoveryStarted', generation, reason },
  );
}

function clearRedoRecords(
  store: InMemoryStore,
  crId: string,
  clear: RedoClear,
  prior: CrView,
  next: CrView,
): void {
  const attempts = [...store.activityRecords.values()]
    .filter((record) => record.changeRequestId === crId)
    .map((record) => {
      const placement = store.attemptPlacements.get(record.id);
      const key = record.inputData?.['stepKey'];
      return {
        id: record.id,
        runId: placement?.runId ?? record.runId ?? null,
        roundId: placement?.roundId ?? null,
        phaseId: record.phaseId ?? null,
        inputStepKey: typeof key === 'string' ? key : null,
      };
    });
  const ids = new Set(redoClearedAttemptIds(prior, next, clear, attempts));
  for (const id of ids) {
    if (store.activityRecords.get(id)?.changeRequestId !== crId) continue;
    store.activityRecords.delete(id);
    store.attemptPlacements.delete(id);
  }
  for (const [key, row] of store.producedDocuments)
    if (key.startsWith(`${crId}:`) && ids.has(row.recordId ?? ''))
      store.producedDocuments.delete(key);
  for (const [key, row] of store.producedDocumentRevisions)
    if (row.changeRequestId === crId && ids.has(row.activityRecordId ?? ''))
      store.producedDocumentRevisions.delete(key);
  for (const [key, row] of store.interactiveTickets)
    if (row.changeRequestId === crId && ids.has(row.activityRecordId))
      store.interactiveTickets.delete(key);
  store.crTranscripts = store.crTranscripts.filter(
    (row) => row.crId !== crId || !ids.has(row.activityRecordId),
  );
  store.activityRecordsDeleted?.(ids);
}

// As `indexEffectsIn`: the change request's stop columns, and the columns its progress keeps.
function fakeIndexEffects(
  store: InMemoryStore,
  crId: string,
  change: CrChange,
  now: Date,
  next: CrView,
  prior: CrView,
): void {
  if (change.kind === 'redoStamped' && change.clear) {
    clearRedoRecords(store, crId, change.clear, prior, next);
    return;
  }
  const cr = store.changeRequests.get(crId);
  if (cr === undefined) return;
  const progress = next.progress?.state;
  if (movesProgressIndex(change) && progress !== undefined) {
    const status = statusOf(progress);
    store.changeRequests.set(crId, {
      ...cr,
      status,
      prUrl: progress.delivery.pr?.url ?? null,
      updatedAt: now,
      startedAt: cr.startedAt ?? (progress.lifecycle.kind === 'active' ? now : null),
      completedAt: completedAtOf(progress, cr.completedAt ?? null),
      pausedAt: status === 'paused' ? (cr.pausedAt ?? now) : null,
    });
    return;
  }
  if (change.kind === 'stopSet') {
    store.changeRequests.set(crId, { ...cr, stopAfter: change.after });
  } else if (change.kind === 'stopReached') {
    let next = cr;
    if (change.at === 'arrived')
      next = { ...cr, stoppedAt: now, releasedBy: null, releasedAt: null };
    else if (change.at === 'left') next = { ...cr, stoppedAt: null };
    else if ((cr.releasedAt ?? null) === null)
      next = { ...cr, releasedBy: NO_STOP_RELEASE, releasedAt: now };
    store.changeRequests.set(crId, next);
  }
}

// As a start's `applyIn(…, stopSet)`: the stop, once, at the row's own fence. A change request a
// fixture made without its row keeps the row's column only.
export function setFakeStop(
  store: InMemoryStore,
  crId: string,
  opId: string,
  after: string | null,
  source?: StopPointSource,
): void {
  const row = store.crDocuments.get(crId);
  if (row === undefined) {
    const cr = store.changeRequests.get(crId);
    if (cr !== undefined) store.changeRequests.set(crId, { ...cr, stopAfter: after });
    return;
  }
  applyFakeCrChange(
    store,
    crId,
    { generation: row.generation, version: row.version, opId },
    { kind: 'stopSet', after, ...(source === undefined ? {} : { source }) },
  );
}

// A fixture's run arriving at its stop, as the workflow records it (`stopReached`, 7.5).
export function arriveFakeStop(store: InMemoryStore, crId: string, at: Date, epoch = 1): void {
  const row = store.crDocuments.get(crId);
  if (row === undefined) throw new CrStoreMissingError(crId);
  applyFakeCrChange(
    store,
    crId,
    {
      generation: row.generation,
      version: row.version,
      opId: `stop:${crId}:e${String(epoch)}:arrived`,
    },
    {
      kind: 'stopReached',
      at: 'arrived',
      stopAfter: row.view.control?.stop.after ?? 'detailed_design',
      stepIndex: 0,
      epoch,
      when: at.toISOString(),
    },
  );
}

export function applyFakeCrChange(
  store: InMemoryStore,
  crId: string,
  fence: CrFence,
  rawChange: CrChange,
): CrApplied {
  return applyFakeCrChanges(store, crId, fence, [rawChange]);
}

// As `PrismaCrStore.applyChanges`: one fence and one operation id for the changes of one decision,
// each later change's receipt `<opId>#<n>`; nothing is stored unless every rule passed.
export function applyFakeCrChanges(
  store: InMemoryStore,
  crId: string,
  fence: CrFence,
  rawChanges: readonly CrChange[],
): CrApplied {
  const changes = rawChanges.map((change) => crChangeSchema.parse(change));
  const first = changes[0];
  if (first === undefined) throw new TypeError('a CR store write needs a change');
  const row = store.crDocuments.get(crId);
  if (row === undefined || !store.changeRequests.has(crId)) throw new CrStoreMissingError(crId);
  const current = readOf(row);
  const receiptOf = (index: number) =>
    store.crOutbox.find(
      (entry) => entry.crId === crId && entry.opId === changeOpId(fence.opId, index),
    );
  const receipt = receiptOf(0);
  switch (
    crFenceDecision({
      row,
      fence,
      change: first,
      receipt: receipt?.change ?? null,
      same: sameChange,
    })
  ) {
    case 'generation': {
      throw new CrGenerationMismatchError(crId, fence.generation, row.generation);
    }
    case 'receipt': {
      throw new CrReceiptConflictError(crId, fence.opId);
    }
    case 'stale': {
      throw new CrStaleVersionError(crId, fence.version, current);
    }
    case 'repeated': {
      const rest = changes.slice(1).every((change, index) => {
        const stored = receiptOf(index + 1);
        return stored !== undefined && sameChange(stored.change, change);
      });
      if (!rest) throw new CrReceiptConflictError(crId, fence.opId);
      return {
        ...current,
        outcome: 'repeated',
        appliedAt: receipt?.version ?? row.version,
        events: repeatedFakeEvents(store, current.view, changes),
      };
    }
    case 'apply': {
      break;
    }
  }
  // Every rule first, on the documents the changes before it made: a refusal stores nothing.
  const now = new Date();
  const steps: { change: CrChange; prior: CrView; next: CrView; generation: number }[] = [];
  let doc = { view: current.view, generation: current.generation };
  for (const change of changes) {
    const next = applyCrChange(doc, change);
    steps.push({ change, prior: doc.view, next: next.view, generation: next.generation });
    doc = next;
  }
  let version = row.version;
  const events: WorkflowEvent[] = [];
  for (const [index, step] of steps.entries()) {
    version += 1;
    const opId = changeOpId(fence.opId, index);
    const event = crChangeEvent({
      crId,
      change: step.change,
      version,
      generation: step.generation,
      opId,
      at: now.toISOString(),
      prior: step.prior,
      next: step.next,
      ...(movesProgressIndex(step.change) && {
        parkRecordIds: parkRecordIdsOf(step.next, fakePlacedRecords(store, crId)),
      }),
    });
    fakeIndexEffects(store, crId, step.change, now, step.next, step.prior);
    store.crOutbox.push({
      crId,
      version,
      opId,
      change: structuredClone(step.change),
      at: now,
      exportedAt: null,
    });
    projectFakeCrChange(store, crId, step.change);
    // A progress revision's event row takes a fake id, as the state projection's always did; any
    // other's row id is its event id, so it moves no other fixture's ids.
    const eventId = event.eventId ?? crStoreEventId(crId, version);
    store.eventLog.push({
      id: movesProgressIndex(step.change) ? fakeUuid() : eventId,
      eventId,
      eventType: event.type,
      changeRequestId: crId,
      correlationId: event.correlationId,
      // The event's own time: a progress revision's is its change's (`at`), any other's the write's.
      occurredAt: new Date(event.occurredAt),
      entityType: 'change_request',
      entityId: crId,
      eventData: event.data,
      createdAt: now,
    });
    events.push(event);
  }
  const latest = store.crDocuments.get(crId) ?? row;
  const progress = doc.view.progress?.state;
  const movesProgress = changes.some((change) => PROGRESS_CHANGE_KINDS.has(change.kind));
  // A write of another fact keeps the stored progress object itself, so a fixture holding the
  // state it read (`crProjections.get`) still edits the stored one, as it did on the map.
  const stored = structuredClone(doc.view);
  if (!movesProgress && latest.view.progress !== undefined) stored.progress = latest.view.progress;
  store.crDocuments.set(crId, {
    ...latest,
    view: stored,
    generation: doc.generation,
    version,
    updatedAt: now,
    ...(changes.some((change) => movesProgressIndex(change)) &&
      progress !== undefined && {
        status: statusOf(progress),
        waitingOn: progress.park?.kind ?? null,
      }),
  });
  return {
    view: structuredClone(doc.view),
    generation: doc.generation,
    version,
    outcome: 'applied',
    appliedAt: row.version + 1,
    events,
  };
}

// As `repeatedEventsIn`: a repeated progress write's event, found again in the log.
function repeatedFakeEvents(
  store: InMemoryStore,
  view: CrView,
  changes: readonly CrChange[],
): WorkflowEvent[] {
  const state = view.progress?.state;
  if (state === undefined || !changes.some((change) => movesProgressIndex(change))) return [];
  const id = projectionEventId(state);
  const row = store.eventLog.find((event) => event.eventId === id);
  return row === undefined
    ? []
    : [
        {
          eventId: id,
          type: row.eventType,
          changeRequestId: row.changeRequestId,
          correlationId: row.correlationId,
          occurredAt: row.occurredAt.toISOString(),
          data: structuredClone(row.eventData),
        },
      ];
}

// Whether a document's runs hold the run, step or round (`index.runOwner`, 6.1).
function holdsRun(
  view: FakeCrDocumentRow['view'],
  ref: { readonly runId: string } | { readonly runStepId: string } | { readonly roundId: string },
): boolean {
  for (const run of view.runs ?? []) {
    if ('runId' in ref && run.id === ref.runId) return true;
    for (const step of run.steps) {
      if ('runStepId' in ref && step.id === ref.runStepId) return true;
      if ('roundId' in ref && step.rounds.some((round) => round.id === ref.roundId)) return true;
    }
  }
  return false;
}

// The change request's placed attempts (`attempts.placed`, 6.1): each record of it in a run — its
// round and seat the placement the store holds for it, none when it holds none — by creation then
// id, as `PrismaCrAttempts.placed` reads `activity_records`.
export function fakePlacedRecords(store: InMemoryStore, crId: string): PlacedRecord[] {
  return [...store.activityRecords.values()]
    .filter((record) => record.changeRequestId === crId)
    .flatMap((record): PlacedRecord[] => {
      const placement = store.attemptPlacements.get(record.id);
      const runId = placement?.runId ?? record.runId ?? null;
      if (runId === null) return [];
      return [
        {
          id: record.id,
          activityType: record.activityType,
          runId,
          roundId: placement?.roundId ?? null,
          seat:
            placement === undefined ? null : { kind: placement.seatKind, key: placement.seatKey },
          status: record.status,
          attemptNumber: record.attemptNumber,
          createdAt: record.createdAt,
        },
      ];
    })
    .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1));
}

// As `PrismaCrAttempts`: the rows in the store's `activityRecords`, their place in
// `attemptPlacements`.
class FakeCrAttempts implements ICrAttempts {
  constructor(
    private readonly store: InMemoryStore,
    private readonly records?: () => Pick<IActivityRecordRepository, 'listForChangeRequest'>,
  ) {}

  list(crId: string): Promise<ActivityRecordRow[]> {
    if (this.records !== undefined) return this.records().listForChangeRequest(crId);
    return Promise.resolve(
      [...this.store.activityRecords.values()]
        .filter((r) => r.changeRequestId === crId)
        .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
    );
  }

  start(attempt: AttemptStart): Promise<{ id: string; attemptNumber: number }> {
    const prior = this.store.activityRecords.get(attempt.id);
    // The run, round and phase it names are its change request's (one-cr-store 6.1, 6.2).
    if (attempt.phaseId !== null || attempt.placement !== null) {
      try {
        assertAttemptStart(
          this.store.crDocuments.get(attempt.changeRequestId)?.view ?? emptyCrView(),
          attempt,
          prior !== undefined,
        );
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }
    const now = new Date();
    const placement = attempt.placement;
    const row: ActivityRecordRow =
      attempt.retry && prior !== undefined
        ? {
            ...prior,
            agentId: attempt.agentId,
            status: 'in_progress',
            attemptNumber: attempt.attemptNumber,
            errorMessage: null,
            failureClass: null,
            deploySha: attempt.deploySha,
            taskQueue: attempt.taskQueue,
            captureReadyAt: null,
            startedAt: attempt.startedAt,
            ...(attempt.placeOnRetry && placement !== null && { runId: placement.runId }),
            updatedAt: now,
          }
        : {
            id: attempt.id,
            changeRequestId: attempt.changeRequestId,
            phaseId: attempt.phaseId,
            activityType: attempt.activityType,
            agentId: attempt.agentId,
            status: 'in_progress',
            attemptNumber: attempt.attemptNumber,
            maxAttempts: 3,
            inputData: attempt.inputData as ActivityRecordRow['inputData'],
            outputData: null,
            errorMessage: null,
            correlationId: attempt.correlationId,
            runId: placement?.runId ?? null,
            headAtStart: attempt.headAtStart,
            deploySha: attempt.deploySha,
            taskQueue: attempt.taskQueue,
            startedAt: attempt.startedAt,
            completedAt: null,
            createdAt: now,
            updatedAt: now,
          };
    this.store.activityRecords.set(row.id, row);
    const placeNow =
      placement !== null && (!attempt.retry || prior === undefined || attempt.placeOnRetry);
    if (placeNow) this.store.attemptPlacements.set(row.id, { ...placement });
    return Promise.resolve({ id: row.id, attemptNumber: row.attemptNumber });
  }

  update(id: string, patch: AttemptPatch, fence?: CrAttemptFence): Promise<void> {
    const row = this.store.activityRecords.get(id);
    if (fence !== undefined) {
      const cr = this.store.crDocuments.get(fence.crId);
      if (cr === undefined) return Promise.reject(new CrStoreMissingError(fence.crId));
      if (cr.generation !== fence.generation)
        return Promise.reject(
          new CrGenerationMismatchError(fence.crId, fence.generation, cr.generation),
        );
      if (
        row?.changeRequestId !== fence.crId ||
        fence.outputData === undefined ||
        canonicalJson(row.outputData) !== canonicalJson(fence.outputData)
      )
        return Promise.reject(new CrAttemptWriteConflictError(fence.crId, id));
    }
    if (row === undefined) return Promise.reject(new Error(`no activity record ${id}`));
    const set = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    this.store.activityRecords.set(id, {
      ...row,
      ...(set as Partial<ActivityRecordRow>),
      updatedAt: new Date(),
    });
    return Promise.resolve();
  }

  // Every placed attempt, by creation then id (6.1): a record's placement as the store holds it.
  placed(crId: string): Promise<PlacedRecord[]> {
    return Promise.resolve(fakePlacedRecords(this.store, crId));
  }

  placementOf(crId: string, id: string): Promise<AttemptPlacement | null> {
    if (this.store.activityRecords.get(id)?.changeRequestId !== crId) return Promise.resolve(null);
    const placement = this.store.attemptPlacements.get(id);
    return Promise.resolve(placement === undefined ? null : { ...placement });
  }

  get(id: string): Promise<ActivityRecordRow | null> {
    const row = this.store.activityRecords.get(id);
    return Promise.resolve(row === undefined ? null : { ...row });
  }

  find(query: AttemptQuery): Promise<ActivityRecordRow[]> {
    return Promise.resolve(fakeFindAttempts(this.store, query));
  }

  updateWhile(
    ids: readonly string[],
    statuses: readonly string[],
    patch: AttemptPatch,
  ): Promise<number> {
    return Promise.resolve(fakeUpdateAttemptsWhile(this.store, ids, statuses, patch));
  }
}

// As `PrismaCrDocuments`: the bytes by digest, each ref owned by the change request
// (`change_request`), so its deletion removes them (`removeFakeCrBlobContent`).
class FakeCrDocuments implements ICrDocuments {
  constructor(private readonly store: InMemoryStore) {}

  put(crId: string, role: string, value: BlobJson | Uint8Array, _kind: string): Promise<string> {
    const digest = sha256(value instanceof Uint8Array ? value : canonicalJson(value));
    if (!this.store.crDocumentBlobs.has(digest))
      this.store.crDocumentBlobs.set(digest, structuredClone(value));
    const refs = this.store.crDocumentRefs;
    if (!refs.some((r) => r.ownerId === crId && r.role === role && r.digest === digest))
      refs.push({ ownerKind: 'change_request', ownerId: crId, role, digest });
    return Promise.resolve(digest);
  }

  get(_crId: string, digest: string): Promise<BlobJson | Uint8Array | null> {
    const value = this.store.crDocumentBlobs.get(digest) as BlobJson | Uint8Array | undefined;
    return Promise.resolve(value === undefined ? null : structuredClone(value));
  }
}

// What the change request's deletion trigger does (`change_requests.remove_cr_blob_content`): its
// refs removed, and the bytes no other ref keeps.
export function removeFakeCrBlobContent(store: InMemoryStore, crId: string): void {
  store.crDocumentRefs = store.crDocumentRefs.filter(
    (r) => !(r.ownerKind === 'change_request' && r.ownerId === crId),
  );
  const kept = new Set(store.crDocumentRefs.map((r) => r.digest));
  for (const digest of store.crDocumentBlobs.keys()) {
    if (!kept.has(digest)) store.crDocumentBlobs.delete(digest);
  }
}

// ── Transcripts (Phase 7.3) ────────────────────────────────────────────────────────────────────

// As `PrismaCrTranscripts`: a row per file in the store's `crTranscripts`, the bytes by digest in
// `crTranscriptContents` (`shared.blobs`). A file its session copied already is kept as it is.
class FakeCrTranscripts implements ICrTranscripts {
  constructor(private readonly store: InMemoryStore) {}

  list(
    crId: string,
    filter: { readonly activityRecordId?: string; readonly agentSessionId?: string } = {},
  ): Promise<CrTranscriptFile[]> {
    return Promise.resolve(
      this.store.crTranscripts
        .filter(
          (row) =>
            row.crId === crId &&
            (filter.activityRecordId === undefined ||
              row.activityRecordId === filter.activityRecordId) &&
            (filter.agentSessionId === undefined || row.agentSessionId === filter.agentSessionId),
        )
        .toSorted(
          (a, b) =>
            a.agentSessionId.localeCompare(b.agentSessionId) ||
            a.pathIndex - b.pathIndex ||
            a.relativePath.localeCompare(b.relativePath),
        )
        .map((row) => ({ ...row })),
    );
  }

  save(crId: string, files: readonly CrTranscriptCopy[]): Promise<void> {
    if (!this.store.crDocuments.has(crId)) return Promise.reject(new CrStoreMissingError(crId));
    const at = new Date();
    for (const file of files) {
      const held = this.store.crTranscripts.some(
        (row) =>
          row.agentSessionId === file.agentSessionId &&
          row.sourcePath === file.sourcePath &&
          row.relativePath === file.relativePath,
      );
      if (held) continue;
      const digest = file.content === null ? null : sha256(file.content);
      if (digest !== null && file.content !== null) {
        this.store.crTranscriptContents.set(digest, new Uint8Array(file.content));
      }
      this.store.crTranscripts.push({
        id: randomUUID(),
        crId,
        activityRecordId: file.activityRecordId,
        agentSessionId: file.agentSessionId,
        harness: file.harness,
        kind: file.kind,
        state: file.state,
        sourcePath: file.sourcePath,
        relativePath: file.relativePath,
        pathIndex: file.pathIndex,
        bytes: file.content === null ? file.bytes : file.content.byteLength,
        digest,
        copiedAt: at,
      });
    }
    return Promise.resolve();
  }

  content(crId: string, digest: string): Promise<Uint8Array | null> {
    const held = this.store.crTranscripts.some((row) => row.crId === crId && row.digest === digest);
    const bytes = held ? this.store.crTranscriptContents.get(digest) : undefined;
    return Promise.resolve(bytes === undefined ? null : new Uint8Array(bytes));
  }
}

// ── Evidence and leases (Phase 6.6, 6.7) ───────────────────────────────────────────────────────

// As `PrismaCrEvidenceStore`: the entry through the rules, then its content by digest in the
// store's `crEvidenceContents` (`shared.blobs`); a refused change leaves neither.
class FakeCrEvidenceStore implements ICrEvidenceStore {
  constructor(private readonly store: InMemoryStore) {}

  save(
    crId: string,
    fence: CrFence,
    entry: CrViewEvidence,
    content: Record<string, unknown>,
  ): Promise<CrApplied> {
    try {
      const applied = applyFakeCrChange(this.store, crId, fence, {
        kind: 'evidenceSaved',
        evidence: { ...entry, checked: true },
      });
      // As `PrismaBlobStore.putIn` stores JSON: its canonical form, the first put kept.
      if (!this.store.crEvidenceContents.has(entry.digest)) {
        this.store.crEvidenceContents.set(entry.digest, JSON.parse(canonicalJson(content)));
      }
      return Promise.resolve(applied);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  contents(_crId: string, digests: readonly string[]): Promise<Map<string, unknown>> {
    const out = new Map<string, unknown>();
    for (const digest of digests) {
      const content = this.store.crEvidenceContents.get(digest);
      if (content !== undefined) out.set(digest, structuredClone(content));
    }
    return Promise.resolve(out);
  }
}

// A fixture: a piece of evidence put in its change request's document as it stands, past the
// rules (no version, no event), and its content by digest — never a write path. The change
// request's CR row is made when the fixture has none, at its state projection's generation.
export function seedFakeCrEvidence(
  store: InMemoryStore,
  crId: string,
  row: {
    readonly id: string;
    readonly generation: number;
    readonly key: string;
    readonly kind: string;
    readonly payload: Record<string, unknown>;
    readonly createdAt: string;
  },
): void {
  if (!store.crDocuments.has(crId)) {
    createFakeCrDocument(store, crId, {
      generation: store.crProjections.get(crId)?.generation ?? row.generation,
      status: 'draft',
    });
  }
  const doc = store.crDocuments.get(crId);
  if (doc === undefined) return;
  const digest = sha256(canonicalJson(row.payload));
  store.crEvidenceContents.set(digest, JSON.parse(canonicalJson(row.payload)));
  const entry: CrViewEvidence = {
    id: row.id,
    generation: row.generation,
    key: row.key,
    kind: row.kind,
    digest,
    checked: true,
    createdAt: row.createdAt,
  };
  const evidence = (doc.view.evidence ?? []).filter((one) => one.id !== row.id);
  store.crDocuments.set(crId, { ...doc, view: { ...doc.view, evidence: [...evidence, entry] } });
}

export type FakeCrEvidenceRow = CrViewEvidence & {
  changeRequestId: string;
  payload: Record<string, unknown>;
};

// Every piece of evidence the documents hold, by id: its change request, entry and content.
export function fakeCrEvidenceRows(store: InMemoryStore): Map<string, FakeCrEvidenceRow> {
  const out = new Map<string, FakeCrEvidenceRow>();
  for (const doc of store.crDocuments.values()) {
    for (const entry of doc.view.evidence ?? []) {
      out.set(entry.id, {
        ...entry,
        changeRequestId: doc.crId,
        payload: structuredClone(store.crEvidenceContents.get(entry.digest)) as Record<
          string,
          unknown
        >,
      });
    }
  }
  return out;
}

// As `PrismaCrVerificationLeases`: the store's `crVerificationLeases`, by run id (7.2).
class FakeCrVerificationLeases implements ICrVerificationLeases {
  private seq = 0;

  constructor(private readonly store: InMemoryStore) {}

  private leaseOf(row: FakeCrVerificationLeaseRow): CrVerificationLease {
    return {
      crId: row.crId,
      repositoryId: row.repositoryId,
      attemptId: row.attemptId,
      runId: row.runId,
      project: row.project,
      state: row.state,
      requestedAt: row.requestedAt,
      acquiredAt: row.acquiredAt,
      portBase: row.portBase,
      claimId: row.claimId,
    };
  }

  open(lease: CrVerificationLeaseOpen): Promise<void> {
    const existing = this.store.crVerificationLeases.get(lease.runId);
    if (existing !== undefined) {
      if (existing.crId !== lease.crId || existing.attemptId !== lease.attemptId) {
        return Promise.reject(new Error(`verification run ${lease.runId} is another attempt's`));
      }
      return Promise.resolve();
    }
    this.store.crVerificationLeases.set(lease.runId, {
      crId: lease.crId,
      repositoryId: lease.repositoryId,
      attemptId: lease.attemptId,
      runId: lease.runId,
      project: lease.project,
      state: 'waiting',
      requestedAt: lease.at,
      acquiredAt: null,
      portBase: null,
      claimId: null,
      seq: this.seq++,
    });
    return Promise.resolve();
  }

  hold(
    runId: string,
    claim: { readonly portBase: number; readonly claimId: string; readonly at: Date },
  ): Promise<void> {
    const row = this.store.crVerificationLeases.get(runId);
    if (row === undefined)
      return Promise.reject(new Error(`verification run ${runId} has no lease`));
    this.store.crVerificationLeases.set(runId, {
      ...row,
      state: 'held',
      portBase: claim.portBase,
      claimId: claim.claimId,
      acquiredAt: claim.at,
    });
    return Promise.resolve();
  }

  get(runId: string): Promise<CrVerificationLease | null> {
    const row = this.store.crVerificationLeases.get(runId);
    return Promise.resolve(row === undefined ? null : this.leaseOf(row));
  }

  list(): Promise<CrVerificationLease[]> {
    return Promise.resolve(
      [...this.store.crVerificationLeases.values()]
        .toSorted((a, b) => a.requestedAt.getTime() - b.requestedAt.getTime() || a.seq - b.seq)
        .map((row) => this.leaseOf(row)),
    );
  }

  release(runId: string): Promise<boolean> {
    return Promise.resolve(this.store.crVerificationLeases.delete(runId));
  }
}

// How a lease names its change request: "rogo-mvp CR-12".
export type DescribeCrLease = (crId: string) => { repositoryName: string; number: number };

// As `PrismaCrLeases`: the rows in the store's `crLeases`, named through the store's change
// requests and repositories (or `describe`, for a spec that names change requests it never made).
class FakeCrLeases implements ICrLeases {
  private seq = 0;
  readonly verification: ICrVerificationLeases;

  constructor(
    private readonly store: InMemoryStore,
    private readonly describe: DescribeCrLease,
  ) {
    this.verification = new FakeCrVerificationLeases(store);
  }

  private leaseOf(row: FakeCrLeaseRow): CrLease {
    const { repositoryName, number } = this.describe(row.crId);
    return {
      crId: row.crId,
      repositoryName,
      number,
      repositoryId: row.repositoryId,
      workflowId: row.workflowId,
      state: row.state,
      requestedAt: row.requestedAt,
      acquiredAt: row.acquiredAt,
      attemptStartedAt: row.attemptStartedAt,
    };
  }

  // Holders oldest by when they became held, waiters by when they asked.
  list(state: CrLeaseState): CrLease[] {
    const key = (row: FakeCrLeaseRow): number =>
      (state === 'held' ? (row.acquiredAt ?? row.requestedAt) : row.requestedAt).getTime();
    return [...this.store.crLeases.values()]
      .filter((row) => row.state === state)
      .toSorted((a, b) => key(a) - key(b) || a.seq - b.seq)
      .map((row) => this.leaseOf(row));
  }

  claim(claim: CrLeaseClaim): Promise<CrLeaseClaimed> {
    const { crId, repositoryId, workflowId, max, at } = claim;
    const existing = this.store.crLeases.get(crId);
    const previous = existing?.state ?? null;
    if (existing?.state === 'held') {
      this.store.crLeases.set(crId, {
        ...existing,
        repositoryId,
        workflowId,
        attemptStartedAt: at,
      });
      return Promise.resolve({ taken: true, previous });
    }
    const held = [...this.store.crLeases.values()].filter((row) => row.state === 'held').length;
    const base = {
      id: existing?.id ?? randomUUID(),
      crId,
      repositoryId,
      workflowId,
      // A waiting row keeps its `requestedAt`.
      requestedAt: existing?.requestedAt ?? at,
      seq: existing?.seq ?? this.seq++,
    };
    if (held < max) {
      this.store.crLeases.set(crId, {
        ...base,
        state: 'held',
        acquiredAt: at,
        attemptStartedAt: at,
      });
      return Promise.resolve({ taken: true, previous });
    }
    this.store.crLeases.set(crId, {
      ...base,
      state: 'waiting',
      acquiredAt: null,
      attemptStartedAt: null,
    });
    return Promise.resolve({ taken: false, previous, holders: this.list('held') });
  }

  release(crId: string): Promise<boolean> {
    return Promise.resolve(this.store.crLeases.delete(crId));
  }

  get(crId: string): Promise<CrLease | null> {
    const row = this.store.crLeases.get(crId);
    return Promise.resolve(row === undefined ? null : this.leaseOf(row));
  }
}

// As `enqueueExportIn` (one-cr-store 9.1): the revision's export entry, once per revision. Postgres
// has a store row for every change request; a fixture that made none still exports its folder.
export function enqueueFakeExport(store: InMemoryStore, crId: string, entry: CrExportEntry): void {
  const parsed = crExportEntrySchema.parse(entry);
  const opId = exportOpId(parsed.revisionId);
  if (store.crOutboxExports.some((row) => row.crId === crId && row.opId === opId)) return;
  store.crOutboxExports.push({
    // Not from the fakes' counter: an export entry moves no other fixture's ids.
    id: `${crId}:${opId}`,
    crId,
    opId,
    entry: structuredClone(parsed),
    activityRecordId: parsed.activityRecordId,
    at: new Date(),
    exportedAt: null,
  });
}

class FakeCrOutbox implements ICrOutbox {
  constructor(private readonly store: InMemoryStore) {}

  exports(
    crId: string,
    filter: { readonly activityRecordId: string | null; readonly pending?: boolean },
  ): Promise<CrExport[]> {
    return Promise.resolve(
      this.store.crOutboxExports
        .filter(
          (row) =>
            row.crId === crId &&
            row.activityRecordId === filter.activityRecordId &&
            (filter.pending !== true || row.exportedAt === null),
        )
        .map((row) => ({
          id: row.id,
          crId: row.crId,
          entry: structuredClone(row.entry),
          at: row.at,
          exportedAt: row.exportedAt,
        })),
    );
  }

  acknowledge(crId: string, ids: readonly string[], at: Date): Promise<number> {
    const wanted = new Set(ids);
    let marked = 0;
    for (const row of this.store.crOutboxExports) {
      if (row.crId !== crId || !wanted.has(row.id) || row.exportedAt !== null) continue;
      row.exportedAt = at;
      marked += 1;
    }
    return Promise.resolve(marked);
  }
}

// As `PrismaCrDecisions` (9.6): repository-scoped, plain ids — a revision outlives its change
// request's row.
class FakeCrDecisions implements ICrDecisions {
  constructor(private readonly store: InMemoryStore) {}

  written(crId: string, file: CrDecisionFile): Promise<void> {
    const repositoryId = this.store.changeRequests.get(crId)?.repositoryId;
    if (repositoryId === undefined) {
      return Promise.reject(new Error(`change request ${crId} not found for its decision`));
    }
    const digest = sha256(file.content);
    const known = this.store.decisionRevisions.some(
      (row) =>
        row.repositoryId === repositoryId &&
        row.changeRequestId === crId &&
        row.decisionId === file.decisionId &&
        row.digest === digest,
    );
    if (!known) this.push(repositoryId, file, { changeRequestId: crId, landedSha: null });
    return Promise.resolve();
  }

  revisions(repositoryId: string): Promise<CrDecisionRevision[]> {
    return Promise.resolve(
      this.store.decisionRevisions
        .filter((row) => row.repositoryId === repositoryId)
        .map((row) => ({ ...row })),
    );
  }

  imported(repositoryId: string, sha: string): Promise<boolean> {
    return Promise.resolve(this.store.decisionImports.has(`${repositoryId}:${sha}`));
  }

  land(repositoryId: string, sha: string, files: readonly CrDecisionFile[]): Promise<number> {
    const key = `${repositoryId}:${sha}`;
    if (this.store.decisionImports.has(key)) return Promise.resolve(0);
    this.store.decisionImports.add(key);
    for (const file of files)
      this.push(repositoryId, file, { changeRequestId: null, landedSha: sha });
    return Promise.resolve(files.length);
  }

  private push(
    repositoryId: string,
    file: CrDecisionFile,
    side: { changeRequestId: string | null; landedSha: string | null },
  ): void {
    this.store.decisionRevisions.push({
      id: `decision-${String(this.store.decisionRevisions.length + 1)}`,
      repositoryId,
      decisionId: file.decisionId,
      seq: this.store.decisionRevisions.length + 1,
      content: file.content,
      digest: sha256(file.content),
      ...side,
      at: new Date(),
    });
  }
}

export class FakeCrStore implements ICrStore {
  readonly attempts: ICrAttempts;
  readonly documents: ICrDocuments;
  readonly index: ICrIndex;
  readonly evidence: ICrEvidenceStore;
  readonly leases: ICrLeases;
  readonly transcripts: ICrTranscripts;
  readonly outbox: ICrOutbox;
  readonly decisions: ICrDecisions;

  constructor(
    private readonly store: InMemoryStore,
    deps: {
      readonly records?: () => Pick<IActivityRecordRepository, 'listForChangeRequest'>;
      // How a lease names its change request; by default through the store's rows.
      readonly describeLease?: DescribeCrLease;
    } = {},
  ) {
    this.attempts = new FakeCrAttempts(store, deps.records);
    this.documents = new FakeCrDocuments(store);
    this.evidence = new FakeCrEvidenceStore(store);
    this.transcripts = new FakeCrTranscripts(store);
    this.outbox = new FakeCrOutbox(store);
    this.decisions = new FakeCrDecisions(store);
    const leases = new FakeCrLeases(store, deps.describeLease ?? ((crId) => this.named(crId)));
    this.leases = leases;
    this.index = {
      terminal: async ({ repositoryIds, cursor, limit }) => {
        const rows = [...store.crProjections.values()]
          .filter(
            (projection) =>
              projection.state.lifecycle.kind === 'terminal' &&
              repositoryIds.includes(
                store.changeRequests.get(projection.state.crId)?.repositoryId ?? '',
              ),
          )
          .toSorted((a, b) => {
            const left = a.state.lifecycle.kind === 'terminal' ? a.state.lifecycle.at : '';
            const right = b.state.lifecycle.kind === 'terminal' ? b.state.lifecycle.at : '';
            return Date.parse(right) - Date.parse(left) || b.state.crId.localeCompare(a.state.crId);
          });
        const start =
          cursor === undefined ? 0 : rows.findIndex((row) => row.state.crId === cursor) + 1;
        if (cursor !== undefined && start === 0) return { ids: [], nextCursor: null };
        const page = rows.slice(start, start + limit + 1);
        return {
          ids: page.slice(0, limit).map((row) => row.state.crId),
          nextCursor: page.length > limit ? (page[limit - 1]?.state.crId ?? null) : null,
        };
      },
      waiting: (customerId) => Promise.resolve(this.waiting(customerId)),
      disputes: () =>
        Promise.resolve(
          [...store.crDocuments.values()]
            .flatMap((row) =>
              (row.view.disputes ?? []).map((dispute) => ({ crId: row.crId, dispute })),
            )
            .toSorted((a, b) => a.dispute.at.localeCompare(b.dispute.at)),
        ),
      askOwner: (ref) =>
        Promise.resolve(
          [...store.crDocuments.values()].find((row) =>
            (row.view.asks ?? []).some((ask) =>
              'askId' in ref ? ask.id === ref.askId : ask.ticketId === ref.ticketId,
            ),
          )?.crId ?? null,
        ),
      // Phase 6.3, 6.4: jsonb containment on one section, as `PrismaCrIndex.holding`.
      holding: (section, probe, options) =>
        Promise.resolve(fakeHolding(store, section, probe, options)),
      // As the index column `cr.pending_inputs`, across the documents, oldest first.
      pendingInputs: (limit) =>
        Promise.resolve(
          [...store.crDocuments.values()]
            .flatMap((row) =>
              pendingInputsOf(row.view).map((entry) => ({ crId: row.crId, ...entry })),
            )
            .toSorted((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
            .slice(0, limit)
            .map((entry): CrPendingInput => ({ crId: entry.crId, inputId: entry.id })),
        ),
      leases: (state) => Promise.resolve(leases.list(state)),
      runOwner: (ref) =>
        Promise.resolve(
          [...store.crDocuments.values()].find((row) => holdsRun(row.view, ref))?.crId ?? null,
        ),
      untranscribed: (since, limit) => Promise.resolve(this.untranscribed(since, limit)),
      phaseOwner: (phaseId) =>
        Promise.resolve(
          [...store.crDocuments.values()].find((row) =>
            (row.view.phases ?? []).some((phase) => phase.id === phaseId),
          )?.crId ?? null,
        ),
    };
  }

  // A change request named as `PrismaCrLeases` joins it: its repository's name and its number.
  private named(crId: string): { repositoryName: string; number: number } {
    const cr = this.store.changeRequests.get(crId);
    const repository = cr === undefined ? undefined : this.store.repositories.get(cr.repositoryId);
    return { repositoryName: repository?.name ?? 'repo', number: cr?.crNumber ?? 0 };
  }

  // As `PrismaCrIndex.untranscribed`: the store's sessions (`agentSessions`) of its attempts.
  private untranscribed(since: Date, limit: number): CrUntranscribed[] {
    const copied = new Set(this.store.crTranscripts.map((row) => row.agentSessionId));
    const found = new Map<string, CrUntranscribed & { endedAt: number }>();
    for (const session of this.store.agentSessions.values()) {
      const record =
        session.activityRecordId === null
          ? undefined
          : this.store.activityRecords.get(session.activityRecordId);
      const files = Array.isArray(session.transcriptFiles) ? session.transcriptFiles : [];
      const endedAt = session.endedAt ?? null;
      if (
        record === undefined ||
        endedAt === null ||
        endedAt < since ||
        files.length === 0 ||
        record.status === 'in_progress' ||
        copied.has(session.id) ||
        !this.store.crDocuments.has(record.changeRequestId)
      ) {
        continue;
      }
      const prior = found.get(record.id);
      if (prior === undefined || prior.endedAt < endedAt.getTime()) {
        found.set(record.id, {
          crId: record.changeRequestId,
          activityRecordId: record.id,
          endedAt: endedAt.getTime(),
        });
      }
    }
    return [...found.values()]
      .toSorted((a, b) => b.endedAt - a.endedAt)
      .slice(0, limit)
      .map(({ crId, activityRecordId }) => ({ crId, activityRecordId }));
  }

  private waiting(customerId: string): CrWaiting[] {
    return [...this.store.crDocuments.values()]
      .filter((row) => row.customerId === customerId && row.waitingOn !== null)
      .toSorted((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime())
      .flatMap((row) =>
        row.waitingOn === null
          ? []
          : [{ crId: row.crId, status: row.status, waitingOn: row.waitingOn }],
      );
  }

  read(crId: string): Promise<CrRead | null> {
    const row = this.store.crDocuments.get(crId);
    return Promise.resolve(row === undefined ? null : readOf(row));
  }

  readMany(crIds: readonly string[]): Promise<Map<string, CrRead>> {
    return Promise.resolve(
      new Map(
        crIds.flatMap((id) => {
          const row = this.store.crDocuments.get(id);
          return row === undefined ? [] : [[id, readOf(row)] as const];
        }),
      ),
    );
  }

  // The in-memory store has no transactions: the caller's is ignored.
  applyIn(_tx: unknown, crId: string, opId: string, change: CrChange): Promise<CrApplied> {
    const row = this.store.crDocuments.get(crId);
    if (row === undefined) return Promise.reject(new CrStoreMissingError(crId));
    return this.apply(crId, { generation: row.generation, version: row.version, opId }, change);
  }

  apply(crId: string, fence: CrFence, change: CrChange): Promise<CrApplied> {
    return this.applyChanges(crId, fence, [change]);
  }

  applyChanges(crId: string, fence: CrFence, changes: readonly CrChange[]): Promise<CrApplied> {
    try {
      return Promise.resolve(applyFakeCrChanges(this.store, crId, fence, changes));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  progressOf(crIds: readonly string[]): Promise<Map<string, CrProgressRead>> {
    return Promise.resolve(
      new Map(
        [...new Set(crIds)].flatMap((id) => {
          const row = this.store.crDocuments.get(id);
          const progress = row?.view.progress;
          return row === undefined || progress === undefined
            ? []
            : [
                [
                  id,
                  {
                    progress: structuredClone(progress),
                    generation: row.generation,
                    version: row.version,
                  },
                ] as const,
              ];
        }),
      ),
    );
  }
}

// A change request's snapshot as the fakes read it beside `ICrStateReader` (one-cr-store 8.5): its
// progress with the record ids derived from the store's placements, its run history and its frozen
// definition (`deriveCrState`). Null when it has no progress.
export function fakeCrSnapshot(store: InMemoryStore, crId: string): CrState | null {
  const view = store.crDocuments.get(crId)?.view;
  const progress = view?.progress?.state;
  if (view === undefined || progress === undefined) return null;
  return deriveCrState({
    progress,
    runs: view.runs ?? [],
    attempts: fakePlacedRecords(store, crId),
    definition: store.crDefinitions.get(crId) ?? null,
  });
}
