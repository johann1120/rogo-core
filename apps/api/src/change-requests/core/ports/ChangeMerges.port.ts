export interface ChangeMerge {
  repositoryId: string;
  mergeSha: string | null;
}

export interface ChangeMerges {
  mergesOf(changeRequestIds: readonly string[]): Promise<Map<string, ChangeMerge>>;
}
