// Removing content from a run record (_plans/cr-retro/run-analysis-service.md, 3.2): the one
// exception to immutability. The body goes, the digest stays, and the purge is logged with who
// and why. Purging a purged part logs again and changes nothing else.

export interface RunRecordPurge {
  // False for an unknown digest.
  purge(digest: string, purgedBy: string, reason: string): Promise<boolean>;
}
