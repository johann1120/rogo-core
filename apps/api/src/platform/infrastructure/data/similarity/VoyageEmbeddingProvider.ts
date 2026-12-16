// Voyage AI embeddings (intake detailed design Phase 4). `voyage-3.5-lite`
// is the cost/quality point this use wants: short request texts, top-k
// recall, one embed per settled query.
//
// Wired ONLY when SIMILARITY_ADAPTER=pgvector, which requires VOYAGE_API_KEY
// (boot-enforced). Nothing here is reached by the hermetic test stack.

import type { IEmbeddingProvider } from '../../../core/ports/EmbeddingProvider.port.js';

const VOYAGE_URL = 'https://api.voyageai.com/v1/embeddings';
const MODEL = 'voyage-3.5-lite';

interface VoyageResponse {
  data?: { embedding: number[]; index: number }[];
}

export class VoyageEmbeddingProvider implements IEmbeddingProvider {
  // voyage-3.5-lite's native output width; the vector column matches.
  readonly dimensions = 1024;

  constructor(private readonly apiKey: string) {}

  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const res = await fetch(VOYAGE_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({ model: MODEL, input: texts, input_type: 'document' }),
    });
    if (!res.ok) {
      throw new Error(`Voyage embeddings failed: ${String(res.status)} ${await res.text()}`);
    }
    const body = (await res.json()) as VoyageResponse;
    const data = body.data;
    if (data?.length !== texts.length) {
      throw new Error(
        `Voyage returned ${String(data?.length ?? 0)} embeddings for ${String(texts.length)} inputs`,
      );
    }
    // Voyage may return out of order — index is authoritative.
    return data.toSorted((a, b) => a.index - b.index).map((d) => d.embedding);
  }
}
