// Bundle-safe review limits: singleton descriptors shared by freezing and workflow code.
import { defineSetting } from './setting.js';

export const REVIEW_MAX_CYCLES = defineSetting({
  key: 'review-and-ship.maxCycles',
  owner: 'review-and-ship',
  kind: 'integer',
  description:
    'Review rounds available to a gate before it parks for a person. Frozen when a change request starts.',
  default: 5,
  min: 1,
  max: 20,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const REVIEW_L1_MAX_CYCLES = defineSetting({
  key: 'review-and-ship.l1MaxCycles',
  owner: 'review-and-ship',
  kind: 'integer',
  description:
    'Maximum rounds of a discountable assurance-level-one gate, bounded by its full review allowance. Frozen when a change request starts.',
  default: 2,
  min: 1,
  max: 20,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const VERIFICATION_MAX_FAILURES = defineSetting({
  key: 'review-and-ship.verification.maxFailures',
  owner: 'review-and-ship',
  kind: 'integer',
  description:
    'Failed repository-verification attempts allowed independently of the review-round allowance. Frozen when a change request starts.',
  default: 5,
  min: 1,
  max: 20,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const FINAL_REVIEW_MAX_CYCLES = defineSetting({
  key: 'review-and-ship.finalReviewMaxCycles',
  owner: 'review-and-ship',
  kind: 'integer',
  description:
    'Rounds allowed for the merge gate — checks, developer fix, checks again — before it parks for a person. Frozen when a change request starts.',
  default: 4,
  min: 1,
  max: 20,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

// The repository checks' own limits (_plans/early-lint-and-lint-limits.md, 1.1): each command's
// time, the lint command's, a required script's, and how much of an attempt must be left before
// the developer's checks start. Read through the run's frozen caps (`headlessRunCapsOf`); the
// command limit for one command is decided in one place (`verification-policy.ts`,
// `commandTimeoutMs`).
export const VERIFICATION_LINT_TIMEOUT_MS = defineSetting({
  key: 'review-and-ship.verification.lintTimeoutMs',
  owner: 'review-and-ship',
  kind: 'integer',
  description:
    "How long, in milliseconds, the repository's lint command may run in a check before it is stopped (default 3 000 000 = 50 minutes, ten times a plain command's; 1 second to 2 hours). A ceiling, not the expected time: a warm lint takes seconds. Frozen when a change request starts.",
  default: 3_000_000,
  min: 1000,
  max: 7_200_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const VERIFICATION_COMMAND_TIMEOUT_MS = defineSetting({
  key: 'review-and-ship.verification.commandTimeoutMs',
  owner: 'review-and-ship',
  kind: 'integer',
  description:
    "How long, in milliseconds, one repository check command other than lint (the install, typecheck, test, a reviewer's run_check, a document script) may run in local_verification and the reviewers' checks before it is stopped, when the repository's verification.timeoutMs names none (default 300 000 = 5 minutes; 1 second to 1 hour). Frozen when a change request starts.",
  default: 300_000,
  min: 1000,
  max: 3_600_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const VERIFICATION_ATTEMPT_RESERVE_MS = defineSetting({
  key: 'review-and-ship.verification.attemptReserveMs',
  owner: 'review-and-ship',
  kind: 'integer',
  description:
    "How much of an agent step's attempt, in milliseconds, must be left for its repository checks or a document script to start (default 600 000 = 10 minutes; 0 to 2 hours). With less left the check is unavailable. Frozen when a change request starts.",
  default: 600_000,
  min: 0,
  max: 7_200_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const VERIFICATION_REQUIRED_SCRIPT_TIMEOUT_MS = defineSetting({
  key: 'review-and-ship.verification.requiredScriptTimeoutMs',
  owner: 'review-and-ship',
  kind: 'integer',
  description:
    "How long, in milliseconds, a required verification script (the repository's verification.requiredScripts, run on a managed lease) may run when its own timeoutMs names none (default 1 200 000 = 20 minutes; 1 second to 2 hours). Frozen when a change request starts.",
  default: 1_200_000,
  min: 1000,
  max: 7_200_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

// The base run (_plans/early-lint-and-lint-limits.md Phase 3, `base_verification`; it runs the
// developer's checks since _plans/base-verification-runs-the-developer-gate-checks.md 1.4): how
// long its activity may run — install, lint, typecheck and test at their limits, and a minute's
// setup, the wait for a slot included — and how many may run at once on one worker (a cold lint
// gives each eslint group an 8 GB heap).
export const VERIFICATION_BASE_RUN_START_TO_CLOSE_MS = defineSetting({
  key: 'review-and-ship.verification.baseRunStartToCloseMs',
  owner: 'review-and-ship',
  kind: 'integer',
  description:
    "How long, in milliseconds, the repository's checks on a change request's base (the developer's checks: install, lint, typecheck and test, run while the design steps run) may take before Temporal stops them, the wait for a worker's slot included (default 3 960 000 = 66 minutes: the install's, lint's, typecheck's and test's limits and a minute; 1 minute to 2 hours). A run that times out or is refused is recorded unavailable and the change request parks before its plan, for Resume to run the checks again. Frozen when a change request starts.",
  default: 3_960_000,
  min: 60_000,
  max: 7_200_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const VERIFICATION_BASE_RUN_CONCURRENCY = defineSetting({
  key: 'review-and-ship.verification.baseRunConcurrency',
  owner: 'review-and-ship',
  kind: 'integer',
  description:
    "How many base runs (the repository's checks on a change request's base) one worker runs at the same time (default 1; 1 to 8). A run waiting for a slot keeps waiting, and its change request's plan waits for it; the wait counts against the base run's time (review-and-ship.verification.baseRunStartToCloseMs). Read when a run starts.",
  default: 1,
  min: 1,
  max: 8,
  scopes: ['global'],
  effect: 'live',
});

export const DETAILED_DESIGN_REVIEW_EVIDENCE = defineSetting({
  key: 'review-and-ship.detailedDesignReview.independentEvidence',
  owner: 'review-and-ship',
  kind: 'boolean',
  description:
    'Independent evidence for the detailed design review. On: before the first review of a draft, the agent assigned to claim verification runs one extra session that tests the existing code the draft relies on, and the reviewer is given what it observed. That session is paid usage on top of the review. Off (the default): no extra session starts; the reviewer can still run its own experiments. Frozen when a change request starts, so a change applies to new change requests.',
  default: false,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});
