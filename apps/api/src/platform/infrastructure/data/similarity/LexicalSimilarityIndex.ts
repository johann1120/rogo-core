// Token-overlap similarity, no network, no extension (intake detailed design
// Phase 4). Substitutes PgVectorSimilarityIndex behind ISimilarityIndex for
// tests, dev, and the hermetic e2e stack (LSP) — same contract, same
// best-first ordering. Selected by SIMILARITY_ADAPTER=lexical, explicitly.
//
// In-memory: the process holds the index. That is the point — the hermetic
// stack must not need pgvector or an embeddings credential.

import type {
  ISimilarityIndex,
  SimilarityDocument,
  SimilarityMatch,
} from '../../../core/ports/SimilarityIndex.port.js';

export class LexicalSimilarityIndex implements ISimilarityIndex {
  private readonly docs = new Map<string, Set<string>>();

  upsert(doc: SimilarityDocument): Promise<void> {
    // Idempotent by CR id — a re-run replaces, never duplicates.
    this.docs.set(doc.changeRequestId, new Set(tokens(doc.text)));
    return Promise.resolve();
  }

  query(text: string, limit: number, excludeCrId?: string): Promise<SimilarityMatch[]> {
    const queryTokens = new Set(tokens(text));
    if (queryTokens.size === 0) return Promise.resolve([]);

    const matches: SimilarityMatch[] = [];
    for (const [changeRequestId, docTokens] of this.docs) {
      if (changeRequestId === excludeCrId) continue;
      const score = jaccard(queryTokens, docTokens);
      if (score > 0) matches.push({ changeRequestId, score });
    }
    return Promise.resolve(matches.toSorted((a, b) => b.score - a.score).slice(0, limit));
  }
}

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((t) => t.length > 2);
}

// Intersection over union — bounded 0..1, so scores are comparable with the
// pgvector adapter's normalized cosine distance.
function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) if (b.has(token)) intersection += 1;
  return intersection / (a.size + b.size - intersection);
}
