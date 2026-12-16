// The CR store (_plans/one-cr-store.md, 3.1): every fact about a change request is read and
// written through this one port. The small facts are one versioned document per change request
// (`CrView`, `cr.doc`), changed only by `apply` with a closed `CrChange`; big, append-only data are
// its child collections; what spans change requests is its `index`.
//
// `apply` keeps what the state projection always guaranteed:
//   - a generation fence — a write at another generation is refused for good (never retried); only
//     `recoveryStarted` moves the generation, so an activity left over from an execution recovery
//     terminated cannot write;
//   - a receipt per operation id — the same `opId` with the same change returns what it applied,
//     once (a lost reply retried); with a different change it is refused;
//   - optimistic versions — a stale version is refused with the current document, which the caller
//     re-validates its transition against before applying again;
//   - the durable event appended, and the change put on the outbox, in the same transaction.
//
// Its child collections: `attempts`, `documents`, `evidence`, `leases` and `transcripts`.

import type { CrView, CrViewDispute, CrViewEvidence, CrViewProgress } from '@rogo/api-schemas';

import type { BlobJson } from '../../../shared/core/ports/BlobStore.port.js';
import type { ActivityRecordRow } from '../domain/activity-record.js';
import type {
  AttemptPatch,
  AttemptPlacement,
  AttemptQuery,
  AttemptStart,
} from '../domain/cr-store/attempt.js';
import type { CrChange } from '../domain/cr-store/changes.js';
import type { CrExport } from '../domain/cr-store/export.js';
import type { PlacedRecord } from '../domain/run-history.js';
import type { WorkflowEvent } from '../domain/workflow.js';

export interface CrRead {
  readonly view: CrView;
  readonly generation: number;
  readonly version: number;
}

// What a write is fenced by: the generation and version the caller read, and its operation id.
export interface CrFence {
  readonly generation: number;
  readonly version: number;
  readonly opId: string;
}

export interface CrApplied extends CrRead {
  // `repeated`: the operation id was applied before — this is its receipt, nothing was written.
  readonly outcome: 'applied' | 'repeated';
  // The version the change was applied at (a repeat: the version its first apply wrote).
  readonly appliedAt: number;
  // The durable events the write appended, in order — a repeat: its progress changes' events found
  // again, so a fan-out retried after the commit publishes them (8.3). Absent on a write that
  // appended none it reports.
  readonly events?: readonly WorkflowEvent[];
}

// A change request's progress as the store holds it (8.2), with the document's fence.
export interface CrProgressRead {
  readonly progress: CrViewProgress;
  readonly generation: number;
  readonly version: number;
}

export {
  CrAttemptWriteConflictError,
  CrGenerationMismatchError,
  CrReceiptConflictError,
  CrStaleVersionError,
  CrStoreMissingError,
} from '../domain/cr-store/errors.js';

/** An exact output amendment cannot cross recovery or overwrite a concurrent output writer. */
export interface CrAttemptFence {
  readonly crId: string;
  readonly generation: number;
  readonly outputData: unknown;
}

// The change request's attempts (`activity_records`): opened and changed only here, so the step →
// attempt link (its round path, run, round and seat) has one writer (Phase 5, B-20).
export interface ICrAttempts {
  list(crId: string): Promise<ActivityRecordRow[]>;
  // Opens the attempt's row (a retry: opens it again). Its id and attempt number.
  start(attempt: AttemptStart): Promise<{ id: string; attemptNumber: number }>;
  update(id: string, patch: AttemptPatch, fence?: CrAttemptFence): Promise<void>;
  // Where the attempt sits, as its row holds it; null when it is unplaced (or has no link yet).
  placementOf(crId: string, id: string): Promise<AttemptPlacement | null>;
  // Every placed attempt of the change request (a run and a round), by creation then id: what the
  // run history lists of a round or a run (6.1).
  placed(crId: string): Promise<PlacedRecord[]>;
  // ── Phase 10.1 ── One attempt by its id, every column; null when there is none.
  get(id: string): Promise<ActivityRecordRow | null>;
  // The attempts `query` names, every column, in its order.
  find(query: AttemptQuery): Promise<ActivityRecordRow[]>;
  // `patch` set on each attempt of `ids` whose status is one of `statuses` at the write (a run
  // closed in between keeps its own outcome); how many it changed.
  updateWhile(
    ids: readonly string[],
    statuses: readonly string[],
    patch: AttemptPatch,
  ): Promise<number>;
}

// A document's bytes, by digest, referenced by the change request that holds them (`shared.blobs`).
export interface ICrDocuments {
  // The digest the value is stored under; the change request keeps it under `role`.
  put(crId: string, role: string, value: BlobJson | Uint8Array, kind: string): Promise<string>;
  get(crId: string, digest: string): Promise<BlobJson | Uint8Array | null>;
}

// A change request that waits, as the index holds it: what it waits on (its park's kind).
export interface CrWaiting {
  readonly crId: string;
  readonly status: string;
  readonly waitingOn: string;
}

// A control input the workflow has not finished with (pending or accepted), for the cross-CR
// sweep: the index column `cr.pending_inputs` the store writes with every document (Phase 6.5).
export interface CrPendingInput {
  readonly crId: string;
  readonly inputId: string;
}

// ── Evidence (Phase 6.6) ───────────────────────────────────────────────────────────────────────

// The evidence's entry (`doc.evidence`) and its content: the bytes are a blob (`shared.blobs`,
// scope `change-requests`, referenced by the change request), the entry holds its digest.
export interface ICrEvidenceStore {
  // The content stored by digest and the entry applied (`evidenceSaved`) in one write: the blob,
  // its reference and the document together, or nothing. Fenced as `apply` is.
  save(
    crId: string,
    fence: CrFence,
    entry: CrViewEvidence,
    content: Record<string, unknown>,
  ): Promise<CrApplied>;
  // The contents of the change request's evidence by digest, as stored; a digest with no blob is
  // absent from the map.
  contents(crId: string, digests: readonly string[]): Promise<Map<string, unknown>>;
}

// ── Leases (Phase 6.7) ─────────────────────────────────────────────────────────────────────────

// A change request's preview lease (`change_requests.cr_leases`): a table, not a document
// section, because the capacity it counts is shared across change requests and is claimed under
// a lock. `held` from the moment a preview is about to start until it is confirmed gone;
// `waiting` while the cap is full.
export type CrLeaseState = 'waiting' | 'held';

export interface CrLease {
  readonly crId: string;
  // How the change request is named: "rogo-mvp CR-12".
  readonly repositoryName: string;
  readonly number: number;
  readonly repositoryId: string;
  readonly workflowId: string;
  readonly state: CrLeaseState;
  readonly requestedAt: Date;
  // When it last became held; null while waiting.
  readonly acquiredAt: Date | null;
  // The current deployment attempt, refreshed on every acquire.
  readonly attemptStartedAt: Date | null;
}

export interface CrLeaseClaim {
  readonly crId: string;
  readonly repositoryId: string;
  readonly workflowId: string;
  // How many may be held at once, across every change request of this database.
  readonly max: number;
  // The time the claim is stamped with.
  readonly at: Date;
}

export type CrLeaseClaimed =
  | { readonly taken: true; readonly previous: CrLeaseState | null }
  | {
      readonly taken: false;
      readonly previous: CrLeaseState | null;
      // Holders oldest first.
      readonly holders: readonly CrLease[];
    };

// A managed verification run's port block (Phase 7.2), in the same table as a lease of kind
// `verification`, one per run: which attempt of which change request owns it. Recorded before the
// Docker claim is made and removed after the claim is gone, so every claim this code makes has its
// owner here; the `rogo.*` labels on the Docker objects only find them.
export interface CrVerificationLease {
  readonly crId: string;
  readonly repositoryId: string;
  // The owning attempt (`activity_records.id`).
  readonly attemptId: string;
  readonly runId: string;
  // The run's compose project (`rogo-v-<runId without dashes>`).
  readonly project: string;
  // `waiting` until a port block is claimed, then `held`.
  readonly state: CrLeaseState;
  readonly requestedAt: Date;
  readonly acquiredAt: Date | null;
  readonly portBase: number | null;
  // The Docker claim container's id.
  readonly claimId: string | null;
}

export interface CrVerificationLeaseOpen {
  readonly crId: string;
  readonly repositoryId: string;
  readonly attemptId: string;
  readonly runId: string;
  readonly project: string;
  readonly at: Date;
}

export interface ICrVerificationLeases {
  // The owner recorded, `waiting`, before any claim. Idempotent for the same run and owner; a run
  // id another owner holds is refused.
  open(lease: CrVerificationLeaseOpen): Promise<void>;
  // The claim made: `held`, with its port block and claim container. A run with no lease refuses.
  hold(
    runId: string,
    claim: { readonly portBase: number; readonly claimId: string; readonly at: Date },
  ): Promise<void>;
  get(runId: string): Promise<CrVerificationLease | null>;
  // Every verification lease of this database, oldest first.
  list(): Promise<CrVerificationLease[]>;
  // Idempotent: true when there was one.
  release(runId: string): Promise<boolean>;
}

export interface ICrLeases {
  // ── The preview lease (6.7), one per change request ──
  // Count and claim, as one: held when fewer than `max` are held (every change request counts),
  // else waiting (a waiting lease keeps when it first asked). Held already: still held, its
  // attempt restarted. Lowering `max` never evicts.
  claim(claim: CrLeaseClaim): Promise<CrLeaseClaimed>;
  // Idempotent: the lease removed whatever its state; true when there was one.
  release(crId: string): Promise<boolean>;
  get(crId: string): Promise<CrLease | null>;
  // ── Verification leases (7.2), one per run ──
  readonly verification: ICrVerificationLeases;
}

// ── Transcripts (Phase 7.3) ────────────────────────────────────────────────────────────────────

// A harness transcript file of an attempt's session, as the store copied it when the run ended
// (`change_requests.cr_transcripts`; the bytes a blob of `shared.blobs`, scope `change-requests`,
// referenced by the change request). One per file of each path the harness reported.
export type CrTranscriptKind = 'transcript' | 'usage';
export type CrTranscriptState = 'copied' | 'missing' | 'too_large';

export interface CrTranscriptFile {
  readonly id: string;
  readonly crId: string;
  readonly activityRecordId: string;
  readonly agentSessionId: string;
  readonly harness: string | null;
  // `transcript`: the session's turns; `usage`: a harness that keeps only its token usage.
  readonly kind: CrTranscriptKind;
  // `copied` (its bytes stored), `missing` (the reported path was not there) or `too_large`.
  readonly state: CrTranscriptState;
  // The path the harness reported, and the file's path relative to it (its own name for a file,
  // empty for a missing path).
  readonly sourcePath: string;
  readonly relativePath: string;
  // The reported path's place in the session's list: the first is the transcript itself.
  readonly pathIndex: number;
  readonly bytes: number;
  // sha256 of the bytes; null when none were stored.
  readonly digest: string | null;
  readonly copiedAt: Date;
}

// One file of a copy: its bytes when it is `copied`.
export interface CrTranscriptCopy {
  readonly activityRecordId: string;
  readonly agentSessionId: string;
  readonly harness: string | null;
  readonly kind: CrTranscriptKind;
  readonly state: CrTranscriptState;
  readonly sourcePath: string;
  readonly relativePath: string;
  readonly pathIndex: number;
  // The bytes of a `copied` file; null otherwise.
  readonly content: Uint8Array | null;
  // A `too_large` file's size; a `copied` file's is its content's.
  readonly bytes: number;
}

export interface ICrTranscripts {
  // The change request's copied files — of one attempt, or of one session — by session, path and
  // file.
  list(
    crId: string,
    filter?: { readonly activityRecordId?: string; readonly agentSessionId?: string },
  ): Promise<CrTranscriptFile[]>;
  // A session's copy, every file in one write: the bytes stored by digest and referenced by the
  // change request, a row per file. A file this session has copied already is kept as it is, so a
  // copy repeated (the run's end and the sweep at once) writes it once.
  save(crId: string, files: readonly CrTranscriptCopy[]): Promise<void>;
  // A copied file's bytes, by digest; null when the change request holds none of it.
  content(crId: string, digest: string): Promise<Uint8Array | null>;
}

// An ended attempt whose sessions reported transcript files the store has not copied (a worker
// killed before the copy): what the transcript sweep copies.
export interface CrUntranscribed {
  readonly crId: string;
  readonly activityRecordId: string;
}

// ── The outbox's export entries (Phase 9.1) ────────────────────────────────────────────────────

// Every revision of a CR folder document is an entry on the change request's outbox, put there in
// the revision's own transaction (`documentWritten`, `core/domain/cr-store/export.ts`): what the
// exporter writes into the worktree, marked exported once the commit carrying it landed.
export interface ICrOutbox {
  // The change request's entries written by `activityRecordId` (null: by no attempt), oldest first;
  // `pending` keeps only those not yet marked exported.
  exports(
    crId: string,
    filter: { readonly activityRecordId: string | null; readonly pending?: boolean },
  ): Promise<CrExport[]>;
  // Marks the entries exported (an entry marked already keeps its mark). How many it marked.
  acknowledge(crId: string, ids: readonly string[], at: Date): Promise<number>;
}

// ── Decisions (Phase 9.6) ──────────────────────────────────────────────────────────────────────

// A repository's design decisions: repository precedent, kept per repository (not in any change
// request's document) and outliving the change request that made them. A change request proposes
// — and on its design's approval accepts, and supersedes an older one — by writing the decision's
// file, which the store keeps as that change request's revision, on its branch only; the
// repository's files at a commit are imported there once, landed. Which revisions a branch sees
// (what its base had, and its own) is governance's reading (`WorktreeDecisionMemory`).
export interface CrDecisionRevision {
  readonly id: string;
  readonly repositoryId: string;
  // `dm-<crNumber>-<slug>`, the file's name.
  readonly decisionId: string;
  // In the order written, across the repository.
  readonly seq: number;
  // The decision file's text (`_rogo/decisions/<id>.md`).
  readonly content: string;
  readonly digest: string;
  // The change request whose branch wrote it; null for a file imported from the repository.
  readonly changeRequestId: string | null;
  // The commit it was imported at; null for a change request's write on its branch.
  readonly landedSha: string | null;
  readonly at: Date;
}

export interface CrDecisionFile {
  readonly decisionId: string;
  readonly content: string;
}

export interface ICrDecisions {
  // A change request's write of a decision file: the revision on its branch, its repository the
  // change request's. Once per bytes per change request.
  written(crId: string, file: CrDecisionFile): Promise<void>;
  // Every revision of the repository's decisions, by `seq`.
  revisions(repositoryId: string): Promise<CrDecisionRevision[]>;
  // Whether the repository's decision files at `sha` were imported.
  imported(repositoryId: string, sha: string): Promise<boolean>;
  // The files read at `sha` that the store did not hold there, as revisions landed at `sha`, and
  // the sha marked imported — in one write, once per sha (a repeat records nothing). How many it
  // recorded.
  land(repositoryId: string, sha: string, files: readonly CrDecisionFile[]): Promise<number>;
}

// What spans change requests: read from the index columns the store writes beside each document.
export interface ICrIndex {
  // All terminal outcomes, paged by terminal time and id, newest first.
  terminal(input: {
    repositoryIds: readonly string[];
    cursor?: string;
    limit: number;
  }): Promise<{ ids: string[]; nextCursor: string | null }>;
  waiting(customerId: string): Promise<CrWaiting[]>;
  // Every verifier dispute of every change request, oldest first (Phase 7.4, the review bench).
  disputes(): Promise<{ crId: string; dispute: CrViewDispute }[]>;
  // The change request holding an ask, found by the ask's id or its ticket; null when none does.
  askOwner(ref: { readonly askId: string } | { readonly ticketId: string }): Promise<string | null>;
  // Oldest first, across change requests.
  pendingInputs(limit: number): Promise<CrPendingInput[]>;
  // ── Phase 6.3, 6.4 ── The change requests whose document's `section` holds an element containing
  // `probe` (jsonb containment, `@>`, on a GIN index per section): how a record is found by its
  // own id when the caller holds no change request id, and how the cross-CR sweeps (a person's
  // open step-ins, the merge-conflict proposal queue) find their change requests. `statuses`
  // keeps only change requests whose index status is one of them. Oldest change request first.
  holding(
    section: CrIndexedSection,
    probe: Readonly<Record<string, unknown>>,
    options?: { readonly statuses?: readonly string[]; readonly limit?: number },
  ): Promise<string[]>;
  // Phase 6.7: every preview lease in the state, holders by when they became held, waiters by
  // when they asked.
  leases(state: CrLeaseState): Promise<CrLease[]>;
  // The change request holding a run, a run step or a round of its run history (6.1), found by
  // its id; null when none does.
  runOwner(
    ref: { readonly runId: string } | { readonly runStepId: string } | { readonly roundId: string },
  ): Promise<string | null>;
  // The change request holding an implementation phase (6.2); null when none does.
  phaseOwner(phaseId: string): Promise<string | null>;
  // Phase 7.3: ended attempts with a session that ended at `since` or later, reported transcript
  // files and has no copied row — newest first, at most `limit`.
  untranscribed(since: Date, limit: number): Promise<CrUntranscribed[]>;
}

// The document sections `ICrIndex.holding` can search, each with its GIN index.
export const CR_INDEXED_SECTIONS = [
  'redos',
  'stepIns',
  'baseConflicts',
  'decisionActions',
] as const;
export type CrIndexedSection = (typeof CR_INDEXED_SECTIONS)[number];

export interface ICrStore {
  read(crId: string): Promise<CrRead | null>;
  // Each change request's document that has a row, by id.
  readMany(crIds: readonly string[]): Promise<Map<string, CrRead>>;
  apply(crId: string, fence: CrFence, change: CrChange): Promise<CrApplied>;
  // The changes of one decision, in order, in one write (8.3): one fence and one operation id for
  // all of them — the first change's receipt is the operation id, each later one's `<opId>#<n>`
  // (n from 2) — each rule applied to the document the one before it made, each its own version,
  // outbox row and durable event. A repeat of the whole is its receipt; nothing or all is written.
  applyChanges(crId: string, fence: CrFence, changes: readonly CrChange[]): Promise<CrApplied>;
  // Each change request's progress that has one, by id, read alone (8.6: what the api and the
  // Dispatcher read many of at once, without the rest of each document).
  progressOf(crIds: readonly string[]): Promise<Map<string, CrProgressRead>>;
  // The same write inside a caller's own transaction (its adapter's client, as `IBlobStore.refIn`
  // takes one), fenced by the document as that transaction reads it: for a write that must commit
  // with the caller's own — a start's claim and its stop (7.6). Its operation id makes a retried
  // transaction apply it once.
  applyIn(tx: unknown, crId: string, opId: string, change: CrChange): Promise<CrApplied>;
  readonly attempts: ICrAttempts;
  readonly documents: ICrDocuments;
  readonly index: ICrIndex;
  // Phase 6.6, 6.7
  readonly evidence: ICrEvidenceStore;
  readonly leases: ICrLeases;
  // Phase 7.3
  readonly transcripts: ICrTranscripts;
  // Phase 9.1
  readonly outbox: ICrOutbox;
  // Phase 9.6: repository-scoped, behind the same store.
  readonly decisions: ICrDecisions;
}

let impl: ICrStore | undefined;

export function registerCrStore(value: ICrStore): void {
  impl = value;
}

export function getCrStore(): ICrStore {
  if (impl === undefined)
    throw new Error('ICrStore not wired. Call wireInfrastructurePorts() first.');
  return impl;
}
export function findCrStore(): ICrStore | undefined {
  return impl;
}

export function resetCrStore(): void {
  impl = undefined;
}
