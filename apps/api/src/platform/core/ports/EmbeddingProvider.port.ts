// Text → vector, the one narrow seam a similarity backend needs from a
// vendor (intake detailed design Phase 4, ISP). Nothing about storage, no
// vendor type leaks: an implementation takes strings and returns vectors of
// a fixed dimension.
//
// Adapter choice is EXPLICIT config (SIMILARITY_ADAPTER); there is no
// env-sniffing fallback and no default registration — an unwired provider
// throws rather than silently degrading.

export interface IEmbeddingProvider {
  // Vectors come back in input order, one per text, all of `dimensions`
  // length. Throws on a provider/transport error — callers decide whether
  // similarity is best-effort at their call site.
  embed(texts: string[]): Promise<number[][]>;
  // Fixed output dimension — the index's column width must match.
  readonly dimensions: number;
}

let _impl: IEmbeddingProvider | undefined;

export function registerEmbeddingProvider(impl: IEmbeddingProvider): void {
  _impl = impl;
}

export function getEmbeddingProvider(): IEmbeddingProvider {
  if (!_impl) {
    throw new Error('IEmbeddingProvider not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetEmbeddingProvider(): void {
  _impl = undefined;
}
