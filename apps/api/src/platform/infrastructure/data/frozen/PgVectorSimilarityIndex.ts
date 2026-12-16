// pgvector on the existing Postgres (intake detailed design Phase 4) — the
// production path. One embedded row per CR in `cr_similarity_index`; queries
// embed the text once and rank by cosine distance.
//
// Selected by SIMILARITY_ADAPTER=pgvector, which also REQUIRES
// VOYAGE_API_KEY (enforced at boot — explicit, no env-sniffing fallback).
// The vector column width must match IEmbeddingProvider.dimensions; the
// migration pins both.

import type { PrismaClient } from '@prisma/client';

import type { IEmbeddingProvider } from '../../../core/ports/EmbeddingProvider.port.js';
import type {
  ISimilarityIndex,
  SimilarityDocument,
  SimilarityMatch,
} from '../../../core/ports/SimilarityIndex.port.js';

interface MatchRow {
  change_request_id: string;
  distance: number;
}

export class PgVectorSimilarityIndex implements ISimilarityIndex {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly embeddings: IEmbeddingProvider,
  ) {}

  async upsert(doc: SimilarityDocument): Promise<void> {
    const [vector] = await this.embeddings.embed([doc.text]);
    if (vector === undefined) {
      throw new Error(`embedding provider returned no vector for CR ${doc.changeRequestId}`);
    }
    // Idempotent by CR id — the backfill is safe to re-run.
    await this.prisma.$executeRaw`
      INSERT INTO platform.cr_similarity_index (change_request_id, embedding, indexed_text, updated_at)
      VALUES (${doc.changeRequestId}::uuid, ${toVectorLiteral(vector)}::vector, ${doc.text}, now())
      ON CONFLICT (change_request_id)
      DO UPDATE SET embedding = EXCLUDED.embedding,
                    indexed_text = EXCLUDED.indexed_text,
                    updated_at = now()
    `;
  }

  async query(text: string, limit: number, excludeCrId?: string): Promise<SimilarityMatch[]> {
    const [vector] = await this.embeddings.embed([text]);
    if (vector === undefined) return [];
    const literal = toVectorLiteral(vector);
    // `<=>` is cosine distance (0 = identical). Exclusion is a real SQL
    // predicate, not a post-filter, so `limit` returns `limit` rows.
    const rows = await this.prisma.$queryRaw<MatchRow[]>`
      SELECT change_request_id::text AS change_request_id,
             embedding <=> ${literal}::vector AS distance
      FROM platform.cr_similarity_index
      WHERE change_request_id <> COALESCE(${excludeCrId ?? null}::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
      ORDER BY embedding <=> ${literal}::vector
      LIMIT ${limit}
    `;
    return rows.map((row) => ({
      changeRequestId: row.change_request_id,
      // Cosine distance 0..2 → similarity 0..1, comparable with the lexical
      // adapter's Jaccard score.
      score: Math.max(0, 1 - row.distance),
    }));
  }
}

// pgvector's text input format: '[0.1,0.2,…]'.
function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(',')}]`;
}
