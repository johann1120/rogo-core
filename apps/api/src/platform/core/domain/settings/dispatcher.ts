// Settings owned by the `dispatcher` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.

import { defineSetting } from './setting.js';

// The Dispatcher's switch, moved from `dispatch.settings.acts`
// (_plans/settings-registry/settings-registry.md, 6.1; that table is dropped since 6.1b).
// Customer scope only: global would switch every customer on, and a repository means nothing to
// it. Written only by `DispatchService.setActs` (`ownWriter`), which logs the switch and
// evaluates on switch-on; the Dispatcher and start admission read it uncached from the overrides.
export const DISPATCH_ACTS = defineSetting({
  key: 'dispatcher.acts',
  owner: 'dispatcher',
  formerly: ['dispatching-the-work.acts'],
  kind: 'boolean',
  description:
    'Whether the Dispatcher acts for this customer: starts a draft whose turn has come, pauses ' +
    "work that came to overlap, and holds a person's start of a draft that overlaps started work " +
    '(OVERLAP_HELD instead of OVERLAP_WARNING). Off by default.',
  default: false,
  scopes: ['customer'],
  effect: 'live',
  ownWriter: true,
});

// The Dispatcher's env variables (6.2): each stays a layer under a database override (decision 7),
// read once at boot.
export const DISPATCH_SWEEP_MS = defineSetting({
  key: 'dispatcher.sweepMs',
  owner: 'dispatcher',
  formerly: ['dispatching-the-work.sweepMs'],
  kind: 'integer',
  description:
    'How often, in milliseconds, the Dispatcher evaluates every customer besides the checks ' +
    'events trigger. 0 turns the sweep off.',
  default: 60_000,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
  env: 'DISPATCH_SWEEP_MS',
});

export const DISPATCH_JUDGE_MAX_PER_DAY = defineSetting({
  key: 'dispatcher.judgeMaxPerDay',
  owner: 'dispatcher',
  formerly: ['dispatching-the-work.judgeMaxPerDay'],
  kind: 'integer',
  description: 'How many model judgements the Dispatcher may ask for per customer per day.',
  default: 50,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
  env: 'DISPATCH_JUDGE_MAX_PER_DAY',
});

export const DISPATCH_JUDGE_RETRY_MS = defineSetting({
  key: 'dispatcher.judgeRetryMs',
  owner: 'dispatcher',
  formerly: ['dispatching-the-work.judgeRetryMs'],
  kind: 'integer',
  description:
    'How long, in milliseconds, the Dispatcher waits before asking a failed judgement again ' +
    '(once).',
  default: 900_000,
  min: 1,
  scopes: ['global'],
  effect: 'restart',
  env: 'DISPATCH_JUDGE_RETRY_MS',
});

export const DISPATCH_MAX_STARTS_PER_HOUR = defineSetting({
  key: 'dispatcher.maxStartsPerHour',
  owner: 'dispatcher',
  formerly: ['dispatching-the-work.maxStartsPerHour'],
  kind: 'integer',
  description:
    'How many change requests the Dispatcher may start per customer per hour; past it the rest ' +
    'become suggestions.',
  default: 10,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
  env: 'DISPATCH_MAX_STARTS_PER_HOUR',
});

// How many times the Dispatcher resumes a change request parked because one step's run was
// interrupted (_plans/mvp-rework/01-session-resume.md, Decision 8): per step of the change request,
// counted with no window. The next interruption of that step stays parked for a person.
export const DISPATCH_MAX_INTERRUPT_RESUMES = defineSetting({
  key: 'dispatcher.maxInterruptResumes',
  owner: 'dispatcher',
  kind: 'integer',
  description:
    'How many times the Dispatcher resumes a change request parked because a step was interrupted ' +
    '(a worker restart), per step of the change request; past it the park waits for a person.',
  default: 2,
  min: 0,
  max: 20,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
  env: 'DISPATCH_MAX_INTERRUPT_RESUMES',
});

export const DISPATCH_ACTED_WINDOW_MS = defineSetting({
  key: 'dispatcher.actedWindowMs',
  owner: 'dispatcher',
  formerly: ['dispatching-the-work.actedWindowMs'],
  kind: 'integer',
  description:
    "How far back, in milliseconds, the Dispatcher's log of actions on the Dashboard reaches.",
  default: 86_400_000,
  min: 1,
  scopes: ['global'],
  effect: 'restart',
  env: 'DISPATCH_ACTED_WINDOW_MS',
});

export const DISPATCH_CHECK_FETCH_MS = defineSetting({
  key: 'dispatcher.checkFetchMs',
  owner: 'dispatcher',
  formerly: ['dispatching-the-work.checkFetchMs'],
  kind: 'integer',
  description:
    "The deadline, in milliseconds, on the Dispatcher's git fetch: for the inputs check and for " +
    'each repository the sweep fetches.',
  default: 5000,
  min: 1,
  scopes: ['global'],
  effect: 'restart',
  env: 'DISPATCH_CHECK_FETCH_MS',
});

export const DISPATCH_FETCH_MS = defineSetting({
  key: 'dispatcher.fetchMs',
  owner: 'dispatcher',
  formerly: ['dispatching-the-work.fetchMs'],
  kind: 'integer',
  description:
    "How old, in milliseconds, a repository's last fetch may be before the Dispatcher's sweep " +
    'fetches it again.',
  default: 60_000,
  min: 1,
  scopes: ['global'],
  effect: 'restart',
  env: 'DISPATCH_FETCH_MS',
});

// The stop point (_plans/mvp-rework/10-cr-orchestration.md): a change request the admission starts
// stops after this step and waits for its release into implementation; designs run in parallel
// whatever their functional areas, and the overlap hold moves to the release. Read by the admission
// at the claim, at the repository's scope, and kept on the row: a change while change requests
// wait changes only new starts. Not a change-request setting (`effect: 'change_request'`): the
// freeze runs after the admission, which must decide from the value the run runs on.
export const DISPATCH_STOP_AFTER = defineSetting({
  key: 'dispatcher.stopAfter',
  owner: 'dispatcher',
  kind: 'enum',
  description:
    'Where a change request stops and waits to be released into implementation: none, or after ' +
    'the solution design review (solution_architect), the detailed design review, or plan review ' +
    '(release_planner). With a stop, designs run in parallel and overlapping work is held at the ' +
    'release instead of at the start.',
  default: 'solution_architect',
  options: ['none', 'solution_architect', 'detailed_design', 'release_planner'],
  scopes: ['global', 'customer', 'repository'],
  effect: 'live',
});

// How many change requests of one repository may implement at once (10, "The implementation cap's
// scope"): checked when the Dispatcher releases one, under the admission lock. A completed one whose
// merge is not seen counts. A person's release is not capped. 0: no cap beyond the overlap hold.
export const DISPATCH_MAX_IMPLEMENTING = defineSetting({
  key: 'dispatcher.maxImplementing',
  owner: 'dispatcher',
  kind: 'integer',
  description:
    'How many change requests of a repository the Dispatcher lets implement at once when it ' +
    "releases one from its stop point. 0: no cap beyond the overlap hold. A person's release is " +
    'not capped.',
  default: 3,
  min: 0,
  scopes: ['global', 'customer', 'repository'],
  effect: 'live',
});

// How many times the Dispatcher redoes one change request's design on its own before a person
// decides (10, "No usable judgement").
export const DISPATCH_MAX_REDOS_PER_CHANGE_REQUEST = defineSetting({
  key: 'dispatcher.maxRedosPerChangeRequest',
  owner: 'dispatcher',
  kind: 'integer',
  description:
    'How many times the Dispatcher redoes the design of one change request waiting at its stop ' +
    'point on its own; past it, a person decides.',
  default: 2,
  min: 0,
  max: 20,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

// Which of `unblock_cr`'s safe rows act alone (_plans/dispatcher-keeps-work-moving.md 3.8): any of
// `interrupted`, `transient`, `provider_down`. A row not listed only reads and records what it
// would have done, so each row is proved on its record before it is switched on. The default is
// `interrupted` alone: it is the Dispatcher's former rule 3 (resume an interrupted park), which
// acted alone before it moved into `unblock_cr` (3.6). Every other row needs a person's approval
// whatever this says.
export const DISPATCH_UNBLOCK_ACTS = defineSetting({
  key: 'dispatcher.unblockActs',
  owner: 'dispatcher',
  kind: 'string_list',
  description:
    "Which of unblock_cr's safe rows act alone: interrupted, transient, provider_down. A row not " +
    'listed records what it would have done. Other rows always need a person.',
  default: ['interrupted'],
  maxItems: 3,
  maxLength: 20,
  scopes: ['global'],
  effect: 'live',
});

// ── next_to_run and unblock_cr (_plans/dispatcher-keeps-work-moving.md 2.7, 3.5, 3.8) ──────────

export const NEXT_TO_RUN_TRIES_PER_SPELL = defineSetting({
  key: 'dispatcher.nextToRun.triesPerSpell',
  owner: 'dispatcher',
  kind: 'integer',
  description:
    'How many times next_to_run tries one act on one change request in one spell (a pause, a stop, ' +
    'a ready draft) before a person decides.',
  default: 3,
  min: 1,
  max: 20,
  scopes: ['global'],
  effect: 'live',
});

export const NEXT_TO_RUN_READ_DEDUPE_MS = defineSetting({
  key: 'dispatcher.nextToRun.readDedupeMs',
  owner: 'dispatcher',
  kind: 'integer',
  description:
    'How long, in milliseconds, next_to_run does not record the same read answer for a change request again.',
  default: 600_000,
  min: 0,
  scopes: ['global'],
  effect: 'live',
});

export const NEXT_TO_RUN_HISTORY_READ = defineSetting({
  key: 'dispatcher.nextToRun.historyRead',
  owner: 'dispatcher',
  kind: 'integer',
  description:
    "How many of a change request's latest history entries next_to_run reads before it decides.",
  default: 20,
  min: 1,
  max: 200,
  scopes: ['global'],
  effect: 'live',
});

export const UNBLOCK_GRACE_MS = defineSetting({
  key: 'dispatcher.unblock.graceMs',
  owner: 'dispatcher',
  kind: 'integer',
  description:
    'How long, in milliseconds, after a failure unblock_cr acts on nothing alone, so it never races a person or a recovery under way.',
  default: 120_000,
  min: 0,
  scopes: ['global'],
  effect: 'live',
});

export const UNBLOCK_MAX_ACTS_PER_SPELL = defineSetting({
  key: 'dispatcher.unblock.maxActsPerSpell',
  owner: 'dispatcher',
  kind: 'integer',
  description:
    "unblock_cr's automatic acts per change request per stuck spell; past it, the next is a person's.",
  default: 2,
  min: 0,
  max: 20,
  scopes: ['global'],
  effect: 'live',
});

export const UNBLOCK_BACKOFF_MS = defineSetting({
  key: 'dispatcher.unblock.backoffMs',
  owner: 'dispatcher',
  kind: 'integer',
  description:
    'How long, in milliseconds, unblock_cr waits after the last act on a step before its first transient retry; each next one waits twice as long.',
  default: 60_000,
  min: 0,
  scopes: ['global'],
  effect: 'live',
});

export const UNBLOCK_MAX_WAIT_RETRIES = defineSetting({
  key: 'dispatcher.unblock.maxWaitRetries',
  owner: 'dispatcher',
  kind: 'integer',
  description:
    "unblock_cr's retries of a step once its provider is back, so a provider that fails again and again does not loop.",
  default: 5,
  min: 0,
  max: 50,
  scopes: ['global'],
  effect: 'live',
});

export const UNBLOCK_READ_TIMEOUT_MS = defineSetting({
  key: 'dispatcher.unblock.readTimeoutMs',
  owner: 'dispatcher',
  kind: 'integer',
  description:
    "How long, in milliseconds, each of unblock_cr's reads (a park re-read, park triage's answer) may take.",
  default: 10_000,
  min: 1,
  scopes: ['global'],
  effect: 'live',
});

export const HEARTBEAT_STALE_INTERVALS = defineSetting({
  key: 'dispatcher.heartbeat.staleIntervals',
  owner: 'dispatcher',
  kind: 'integer',
  description:
    "How many sweep intervals the Dispatcher's last successful pass may be old before the dispatch.heartbeat check fails.",
  default: 3,
  min: 1,
  max: 100,
  scopes: ['global'],
  effect: 'live',
});

export const DISPATCH_DECISION = defineSetting({
  key: 'dispatcher.decision',
  owner: 'dispatcher',
  kind: 'enum',
  description:
    'Dispatch release policy: hold (legacy), shadow (record degree decisions), or degree.',
  default: 'degree',
  options: ['hold', 'shadow', 'degree'],
  scopes: ['global', 'customer', 'repository'],
  effect: 'live',
});

export const DISPATCH_SCORE_MAX_PER_DAY = defineSetting({
  key: 'dispatcher.scoreMaxPerDay',
  owner: 'dispatcher',
  kind: 'integer',
  description:
    'Maximum overlap-scoring model asks per customer per UTC day, including failed asks.',
  default: 50,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
  env: 'DISPATCH_SCORE_MAX_PER_DAY',
});

export const DISPATCH_CHURN_FRESHNESS_MS = defineSetting({
  key: 'dispatcher.overlapChurnFreshnessMs',
  owner: 'dispatcher',
  kind: 'integer',
  description:
    'Overlap evidence uses one fixed 90-day churn window per freshness epoch. Changing this invalidates current snapshots.',
  default: 86_400_000,
  min: 60_000,
  max: 604_800_000,
  scopes: ['global'],
  effect: 'restart',
  env: 'DISPATCH_OVERLAP_CHURN_FRESHNESS_MS',
});

// Durable scoring runs only in the existing worker. These caps control admission of
// background work; they do not increase Ask's effective evidence/model budgets.
export const DISPATCH_OVERLAP_POLL_MS = defineSetting({
  key: 'dispatcher.overlapWorker.pollMs',
  owner: 'dispatcher',
  kind: 'integer',
  description: 'Worker polling interval for durable overlap scoring, in milliseconds.',
  default: 5000,
  min: 100,
  max: 60_000,
  scopes: ['global'],
  effect: 'restart',
});
export const DISPATCH_OVERLAP_CONCURRENCY = defineSetting({
  key: 'dispatcher.overlapWorker.concurrency',
  owner: 'dispatcher',
  kind: 'integer',
  description: 'Maximum overlap scoring jobs running in this worker process.',
  default: 4,
  min: 1,
  max: 64,
  scopes: ['global'],
  effect: 'restart',
});
export const DISPATCH_OVERLAP_PER_CUSTOMER = defineSetting({
  key: 'dispatcher.overlapWorker.perCustomer',
  owner: 'dispatcher',
  kind: 'integer',
  description: 'Maximum active overlap scoring claims per customer across worker processes.',
  default: 1,
  min: 1,
  max: 16,
  scopes: ['global'],
  effect: 'restart',
});
export const DISPATCH_OVERLAP_MAX_PER_PASS = defineSetting({
  key: 'dispatcher.overlapWorker.maxPerPass',
  owner: 'dispatcher',
  kind: 'integer',
  description: 'Maximum durable overlap jobs considered in one fair polling pass.',
  default: 16,
  min: 1,
  max: 256,
  scopes: ['global'],
  effect: 'restart',
});
export const DISPATCH_OVERLAP_RUNTIME_MS = defineSetting({
  key: 'dispatcher.overlapWorker.runtimeMs',
  owner: 'dispatcher',
  kind: 'integer',
  description: 'Deadline for loading and judging one overlap job, in milliseconds.',
  default: 180_000,
  min: 1000,
  max: 900_000,
  scopes: ['global'],
  effect: 'restart',
});
export const DISPATCH_OVERLAP_LEASE_MS = defineSetting({
  key: 'dispatcher.overlapWorker.leaseMs',
  owner: 'dispatcher',
  kind: 'integer',
  description: 'Renewed claim lifetime for overlap jobs; expired claims recover after a crash.',
  default: 60_000,
  min: 1000,
  max: 600_000,
  scopes: ['global'],
  effect: 'restart',
});
export const DISPATCH_OVERLAP_MAX_ATTEMPTS = defineSetting({
  key: 'dispatcher.overlapWorker.maxAttempts',
  owner: 'dispatcher',
  kind: 'integer',
  description: 'Maximum paid attempts for one immutable pair of overlap snapshots.',
  default: 3,
  min: 1,
  max: 10,
  scopes: ['global'],
  effect: 'restart',
});
export const DISPATCH_OVERLAP_RETRY_MS = defineSetting({
  key: 'dispatcher.overlapWorker.retryMs',
  owner: 'dispatcher',
  kind: 'integer',
  description: 'Initial overlap retry delay; later attempts back off up to one day.',
  default: 60_000,
  min: 1000,
  max: 86_400_000,
  scopes: ['global'],
  effect: 'restart',
});

// Independent impact-worker bounds; the existing impact daily cap and retry delay remain above.
export const DISPATCH_IMPACT_POLL_MS = defineSetting({
  key: 'dispatcher.impactWorker.pollMs',
  owner: 'dispatcher',
  kind: 'integer',
  description: 'Worker polling interval for change-impact assessments, in milliseconds.',
  default: 5000,
  min: 100,
  max: 60_000,
  scopes: ['global'],
  effect: 'restart',
});
export const DISPATCH_IMPACT_CONCURRENCY = defineSetting({
  key: 'dispatcher.impactWorker.concurrency',
  owner: 'dispatcher',
  kind: 'integer',
  description: 'Maximum change-impact jobs running in this worker process.',
  default: 2,
  min: 1,
  max: 64,
  scopes: ['global'],
  effect: 'restart',
});
export const DISPATCH_IMPACT_PER_CUSTOMER = defineSetting({
  key: 'dispatcher.impactWorker.perCustomer',
  owner: 'dispatcher',
  kind: 'integer',
  description: 'Maximum active change-impact claims per customer across worker processes.',
  default: 1,
  min: 1,
  max: 16,
  scopes: ['global'],
  effect: 'restart',
});
export const DISPATCH_IMPACT_MAX_PER_PASS = defineSetting({
  key: 'dispatcher.impactWorker.maxPerPass',
  owner: 'dispatcher',
  kind: 'integer',
  description: 'Maximum change-impact jobs considered in one fair polling pass.',
  default: 8,
  min: 1,
  max: 256,
  scopes: ['global'],
  effect: 'restart',
});
export const DISPATCH_IMPACT_RUNTIME_MS = defineSetting({
  key: 'dispatcher.impactWorker.runtimeMs',
  owner: 'dispatcher',
  kind: 'integer',
  description: 'Deadline for loading and judging one change-impact job, in milliseconds.',
  default: 180_000,
  min: 1000,
  max: 900_000,
  scopes: ['global'],
  effect: 'restart',
});
export const DISPATCH_IMPACT_LEASE_MS = defineSetting({
  key: 'dispatcher.impactWorker.leaseMs',
  owner: 'dispatcher',
  kind: 'integer',
  description: 'Renewed change-impact claim lifetime; expired claims recover after a crash.',
  default: 60_000,
  min: 1000,
  max: 600_000,
  scopes: ['global'],
  effect: 'restart',
});
