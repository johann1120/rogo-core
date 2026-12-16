// The workflow code version, and through it the task queue (`rogo-v<N>`,
// computed in env.ts). Bump it for a BREAKING workflow change — one the
// replay corpus rejects — and refresh the corpus in the same change
// (CLAUDE.md "Workflow code edits"). Workers serve one queue: a `worker-prev`
// on `rogo-v<N-1>` lets in-flight CRs finish on the code they started on
// while new CRs start on the current queue. A non-breaking change keeps the
// number and uses `wf.patched`.
//
// 8 (obligation-list-review-and-scoped-revision 5.6): the old review flow left
// the gates — the concern lenses, the questions round before a verdict, the L3
// refuter, review panels and thread escalation — and with them the markers
// `lenses-by-change`, `lenses-ops-documents`, `review-questions`,
// `review-escalation` and `activity-panel`. A v7 history that took any of them
// no longer replays; one in flight at the release is stranded on `rogo-v7`
// (no `worker-prev`, by decision).
//
// 10 (one-cr-store Phase 8): the workflow keeps only ids. Its progress is the CR store's
// (`doc.progress`): every checkpoint is `applyCrChangesFn` (the ops of one decision, fenced by the
// generation and the version the run last applied, receipted by an op id the revision names) in
// place of `projectCrStateFn`; a new run — a start, a continue-as-new, a recovery's restart —
// reads its progress through `readCrProgressFn` first, so a continue-as-new carries no state;
// a step's outputs are read by its accepted attempt's placement (`loadStepOutputsFn` takes
// steps, not record ids), and the progress names no attempt at all (8.4): a gate's records are
// read by placement at a new run's first read (`readCrProgressFn` returns them) and kept in the
// run's memory, the snapshot derives every step's, gate's and park's. `cr_state` is dropped, so a v9 history cannot run on this code, and
// v9's code cannot run without the table: the deploy happens with no CR in flight — running CRs
// finish or are cancelled first, and the deploy guard (`_rogo/deploy.sh`) refuses otherwise. No
// `worker-prev` on `rogo-v9`, by decision.
//
// Bundled into the workflow sandbox, so nothing but the constant lives here.

export const WORKFLOW_VERSION = 10;
