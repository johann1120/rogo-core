// The documents a step produced (design.md, a phase plan, a review write-up),
// kept in the store so a closed CR's cards can still open them after the
// worktree is gone (activity-cards-rework Phase 3, rule 8). Written from the
// ONE save path every produced document already takes —
// `IArtifactPersister.writeArtifact` — so the finalize host, the prose step
// handler and the assessment persist all land here without three seams.
//
// one-cr-store 9.1: this is the store's collection of the CR folder's documents. Every save is an
// immutable revision whose export entry goes on the change request's outbox in the same write; the
// worktree's files are their export (`ICrFolderExport`), never a source.
//
// `latest(crId, path)` is exactly that: the most recent content written for
// this path on this CR. `/:id/file` serves the worktree while it exists and
// this otherwise.

export interface ProducedDocument {
  readonly changeRequestId: string;
  readonly activityRecordId: string | null;
  readonly path: string;
  readonly content: string;
  readonly createdAt: Date;
}

export interface ProducedDocumentRevision extends ProducedDocument {
  readonly id: string;
  readonly contentHash: string;
  // Null/absent on pre-snapshot revisions until the owner backfills their semantic hash.
  readonly sourceContentHash?: string | null;
  readonly writeIntentId: string | null;
  readonly sequence: number;
}

// Immutable source references without loading the retained document's body.
export type ProducedDocumentRevisionMetadata = Omit<ProducedDocumentRevision, 'content'>;

export interface DocumentRevisionFilter {
  readonly paths?: readonly string[];
  readonly recordIds?: readonly string[];
}

export interface IProducedDocumentRepository {
  // The revision's id (one-cr-store 9.1: what its outbox entry names).
  save(
    crId: string,
    recordId: string | null,
    path: string,
    content: string,
    writeIntentId?: string | null,
  ): Promise<string>;
  // Immutable full-content revisions, including unattributed external captures.
  history(crId: string, path: string): Promise<ProducedDocumentRevision[]>;
  // One revision by its id; null when the change request holds none of that id.
  revision(crId: string, revisionId: string): Promise<ProducedDocumentRevision | null>;
  // Every retained revision owned by this exact CR record, ordered oldest first.
  byRecord(crId: string, recordId: string, prefix?: string): Promise<ProducedDocumentRevision[]>;
  // Every matching immutable revision, oldest sequence first. Filters intersect; an empty
  // supplied list selects nothing. The convenience latest-by-path index is not consulted.
  revisionMetadata(
    crId: string,
    filter?: DocumentRevisionFilter,
  ): Promise<ProducedDocumentRevisionMetadata[]>;
  latest(crId: string, path: string): Promise<ProducedDocument | null>;
  // Every document of the CR whose path starts with `prefix`, the latest of each, by path
  // (stage 4, 7c: the Dispatcher's judgement reads a CR's design and plan).
  underPath(crId: string, prefix: string): Promise<ProducedDocument[]>;
  // At a restart (_plans/activity-data-model.md 6.3): the "latest by path" index rebuilt for the
  // new tree. An index row an earlier run left (written before `before`) for a path the new tree
  // does not carry (`keepPaths`) leaves the index; a carried path points at the intake's latest
  // revision of it, when the intake wrote one. The intake's own rows stay, and every revision is
  // kept. Safe to repeat.
  rebuildIndex(crId: string, carried: DocumentIndexCarried): Promise<DocumentIndexRebuilt>;
}

export interface DocumentIndexCarried {
  // The restart's moment: an index row written before it is an earlier run's.
  readonly before: Date;
  // The paths the new tree carries.
  readonly keepPaths: readonly string[];
}

export interface DocumentIndexRebuilt {
  // Paths that left the index.
  readonly removed: number;
  // Carried paths pointed back at the intake's revision.
  readonly repointed: number;
}

let _impl: IProducedDocumentRepository | undefined;

export function registerProducedDocumentRepository(impl: IProducedDocumentRepository): void {
  _impl = impl;
}

export function getProducedDocumentRepository(): IProducedDocumentRepository {
  if (!_impl) {
    throw new Error('IProducedDocumentRepository not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetProducedDocumentRepository(): void {
  _impl = undefined;
}
