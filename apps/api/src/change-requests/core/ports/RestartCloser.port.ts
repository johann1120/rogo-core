// What a restart does to the runs before it (_plans/activity-data-model.md, Phase 6, "Restart
// dispositions"): Restart (a redo from the first step) and the stranded restart put a change
// request back to the moment its intake was approved and start a new run. Every fact an earlier
// run left STAYS — it belongs to that run — and what is still live is closed, so the new run starts
// clean: pending tickets cancelled, drafted asks withdrawn, live step-ins ended, pending control
// inputs superseded, open base conflicts superseded, the runs' conversations closed (their
// workspaces released), their hosted sessions ended, the live phases superseded, the
// functional-area list put back to the intake's (as its next revision), and the documents index
// rebuilt from what the new tree carries (`keepPaths`). Records and their cascades, revisions,
// transcripts, step comments, evidence, redo requests, events, notifications, the outbox, asks of a
// model, model decisions and functional-area revisions are kept as they are.
//
// History of the decision: on 2026-10-30 the operator decided "deleted, never hidden" — a restart
// deleted every earlier run's facts but the intake's. The 2026-11-01 triage reversed it: all
// activity data stays visible, so an earlier run is closed and kept, never deleted, and readers
// scope to the current run through the run history (`RunHistory`).
//
// Only what was made before `before` — the restart's own moment — is touched, so a retry after
// the new run began leaves the new run's facts alone, and a second close changes nothing.

export interface CloseEarlierRuns {
  readonly changeRequestId: string;
  // The restart's moment: what was made before it is an earlier run's.
  readonly before: Date;
  // The documents the new tree carries, by path: the files the restart carried onto the new base.
  // Every other earlier path leaves the documents index; its revisions stay.
  readonly keepPaths: readonly string[];
}

export interface ClosedRuns {
  // Rows closed, by table (`<schema>.<table>`): each one's disposition changed by this close.
  readonly closed: Readonly<Record<string, number>>;
  // The earlier runs' conversations, every one now closed: their workspaces are the caller's to
  // release.
  readonly conversationIds: readonly string[];
}

export interface IRestartCloser {
  // The earlier runs' conversations still open, for the caller to close (`Conversations.close`)
  // before the rest is closed.
  openRunConversations(changeRequestId: string, before: Date): Promise<string[]>;
  closeEarlierRuns(input: CloseEarlierRuns): Promise<ClosedRuns>;
}

let impl: IRestartCloser | undefined;
export function registerRestartCloser(value: IRestartCloser): void {
  impl = value;
}
export function getRestartCloser(): IRestartCloser {
  if (impl === undefined) throw new Error('IRestartCloser not wired.');
  return impl;
}
export function resetRestartCloser(): void {
  impl = undefined;
}
