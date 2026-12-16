// What a change request was written against, and the base of one started
// before that was recorded (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 7b "Recorded from now"). From 7b on, start records `base_sha`: the head of
// the branch it just cut. A CR started before has none; its base is read once,
// lazily, as the parent of its start commit (the `request_intake` record's
// `deliveredSha`, the one commit that gave the branch its brief), and stored.
// A CR started since always records `base_sha`; its start makes no commit
// (_plans/cr-lands-as-one-commit.md 1.1), so this fallback is for those older
// ones only.
//
// PipelineView asks it for every started CR with no base, so the basis it
// publishes (and the Dispatcher reads through the in-flight view) always
// carries the best one known. It is asked at most once per CR per process:
// after the write the row has it, and a commit the clone cannot answer for is
// not asked about again.

export interface BaseReads {
  // The first parent of `sha` in the repository's clone; null for a root
  // commit or a sha the clone does not have (`IGitService.commitParent`).
  parentOf(repositoryId: string, sha: string): Promise<string | null>;
  // Stores it on the row (`IChangeRequestService.recordBaseSha`).
  record(changeRequestId: string, sha: string): Promise<void>;
  warn(message: string, fields: Record<string, unknown>): void;
}

export interface NeedsBase {
  id: string;
  repositoryId: string;
  status: string;
  baseSha: string | null;
  startSha: string | null;
}

export class LazyBase {
  private readonly asked = new Map<string, Promise<string | null>>();

  constructor(private readonly reads: BaseReads) {}

  // Its base: the recorded one, else the parent of its start commit, stored.
  // Null for a draft (no branch yet), a CR whose start commit is not recorded,
  // or one the clone cannot answer for.
  baseOf(cr: NeedsBase): Promise<string | null> {
    if (cr.baseSha !== null) return Promise.resolve(cr.baseSha);
    if (cr.status === 'draft' || cr.startSha === null) return Promise.resolve(null);
    const known = this.asked.get(cr.id);
    if (known !== undefined) return known;
    const startSha = cr.startSha;
    const found = this.read(cr, startSha);
    this.asked.set(cr.id, found);
    return found;
  }

  private async read(cr: NeedsBase, startSha: string): Promise<string | null> {
    try {
      const base = await this.reads.parentOf(cr.repositoryId, startSha);
      if (base !== null) await this.reads.record(cr.id, base);
      return base;
    } catch (error) {
      // Asked again on the next read: a store or a clone that failed now may not later.
      this.asked.delete(cr.id);
      this.reads.warn('change_request.base.backfill_failed', {
        changeRequestId: cr.id,
        err: error,
      });
      return null;
    }
  }
}
