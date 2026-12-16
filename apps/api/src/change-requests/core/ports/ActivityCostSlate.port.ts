// What an activity attempt consumed, left where the audit interceptor can
// find it.
//
// WHY THIS EXISTS. `activity.finished` is emitted by `auditInterceptor`, which
// is a generic `ActivityInboundCallsInterceptor`: it sees `input.args[0]` and
// the opaque `unknown` that `next(input)` returns, and it brackets EVERY
// activity — `setCrStatusFn`, `publish-event`, `transition-phase-state` —
// none of which has a model behind it. For it to report tokens and money it
// would have to sniff `{ result: { session: { tokenUsage, estimatedCost } } }`
// out of that `unknown`, inside a file whose own header says it is "a witness,
// never a participant".
//
// So the direction is inverted. The executor — the one thing that actually
// holds a run result — leaves the numbers here on its way out, and the
// interceptor picks up whatever is there without knowing what an agent is. An
// activity that leaves nothing simply reports nothing.
//
// ORDERING is what makes this safe: the interceptor's `finally` runs strictly
// after the activity function it wrapped, so the slate is always written
// before it is read.
//
// `take` REMOVES the entry. A retried attempt therefore starts clean, and an
// entry whose interceptor never ran (no workflow identity, so no audit at all)
// is swept rather than held for the life of the worker.

export interface ActivityCostFacts {
  tokensInput?: number;
  /** The share of `tokensInput` served from cache. Inside it, never added on. */
  tokensCachedInput?: number;
  tokensOutput?: number;
  /**
   * A number = the provider billed it and said so. `0` = genuinely free (a
   * local unauthenticated endpoint, or no model at all). `null` = NOT PRICED:
   * billed, amount not reported. Never flatten the last two together.
   */
  costUsd?: number | null;
  /** The model asked for. */
  model?: string;
  /** The model that answered, when a preset's fallback took the turn. */
  answeredModel?: string;
  provider?: string;
  // Where the attempt's time went (cr-retro 1.6): gathering its context, the agent's own
  // loop, delivering what it made. Rides on the same slate as the cost because the same
  // frame measures both and the same `finally` reports both.
  timing?: { contextMs: number; agentLoopMs: number; deliverMs: number };
}

// Keyed by activityRecordId — the same id the interceptor derives from the
// Temporal identity, so the two agree without passing anything between them.
const slate = new Map<string, ActivityCostFacts>();

// A worker runs a bounded number of activities at once, but a write with no
// matching read (an activity whose interceptor never ran) would still pile up
// over days. The cap keeps a leak bounded and loses the OLDEST entry, which is
// the one least likely to still be waiting for its `finally`.
const MAX_ENTRIES = 512;

export function recordActivityCost(activityRecordId: string, facts: ActivityCostFacts): void {
  if (activityRecordId === '') return;
  if (slate.size >= MAX_ENTRIES && !slate.has(activityRecordId)) {
    const oldest = slate.keys().next();
    if (!oldest.done) slate.delete(oldest.value);
  }
  slate.set(activityRecordId, facts);
}

/** Read and remove. Absent = this activity had no model behind it. */
export function takeActivityCost(activityRecordId: string): ActivityCostFacts | undefined {
  const facts = slate.get(activityRecordId);
  if (facts !== undefined) slate.delete(activityRecordId);
  return facts;
}

/** Tests only. */
export function resetActivityCostSlate(): void {
  slate.clear();
}
