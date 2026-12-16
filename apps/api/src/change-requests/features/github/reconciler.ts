// The reconcile timer, wired from index.ts. The sweep itself lives in
// core/reconcile (git-derived done-ness): every pending ticket, evaluated at
// its CR branch head after a fast-forward from origin — so a result pushed by
// a local Claude Code session lands even when the webhook never arrives.
export {
  reconcilePendingTickets as reconcileStalePendingTickets,
  startReconcileTimer as startReconciler,
} from '../../core/reconcile/index.js';
