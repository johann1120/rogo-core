// Narrow persisted governance identity read. A transaction holds the publication fence.
export interface ICodeMapRevisionReader {
  current(
    repositoryId: string,
    transaction?: unknown,
  ): Promise<{ readonly version: string } | null>;
}
