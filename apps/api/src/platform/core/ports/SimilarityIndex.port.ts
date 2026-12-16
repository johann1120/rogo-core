// One embedded row per CR, queried by text (intake detailed design Phase 4).
// Narrow by design (ISP): upsert and query, nothing about pgvector, Voyage,
// or SQL. `LexicalSimilarityIndex` substitutes `PgVectorSimilarityIndex`
// behind this port for fakes/tests/hermetic e2e (LSP) — same contract, same
// ordering guarantee.

export interface SimilarityDocument {
  changeRequestId: string;
  // Title + restated request + requirement statements + area ids — the
  // indexed surface, composed by the caller (buildSimilarityText).
  text: string;
}

export interface SimilarityMatch {
  changeRequestId: string;
  // 0..1, higher = more similar. Comparable within one adapter only.
  score: number;
}

export interface ISimilarityIndex {
  // Idempotent by changeRequestId — re-running a backfill produces the same
  // rows, never duplicates.
  upsert(doc: SimilarityDocument): Promise<void>;
  // Best matches first, at most `limit`. Never includes `excludeCrId` (the
  // CR asking the question).
  query(text: string, limit: number, excludeCrId?: string): Promise<SimilarityMatch[]>;
}

let _impl: ISimilarityIndex | undefined;

export function registerSimilarityIndex(impl: ISimilarityIndex): void {
  _impl = impl;
}

export function getSimilarityIndex(): ISimilarityIndex {
  if (!_impl) {
    throw new Error('ISimilarityIndex not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetSimilarityIndex(): void {
  _impl = undefined;
}
