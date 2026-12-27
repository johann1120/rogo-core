// Settings owned by the `review-and-ship` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.

import { CR_REVIEW_STORED_CEILING, SUBMIT_REVIEW_GATE_CAPS } from '@rogo/api-schemas';

import { defineSetting } from './setting.js';

// `SUBMIT_REVIEW_GATE_CAPS` (`@rogo/api-schemas` cr-review.ts), 5.2a: the review submit's caps, in
// characters. Stored reviews are read up to the fixed ceiling `storedCeiling` (decision 5), so a
// person's final-review verdict (up to 20 000 characters) is never refused on read.
export const SUBMIT_REVIEW_GATE_CAPS_COMMENTS = defineSetting({
  key: 'review-and-ship.submitReviewGateCaps.comments',
  owner: 'review-and-ship',
  formerly: ['reviewing-and-shipping.submitReviewGateCaps.comments'],
  kind: 'integer',
  description:
    "The most characters a review submit's `comments` may hold, in total. Drives the review " +
    'submit schema, its advertised tool schema and the prompt; stored reviews are read up to the ' +
    'fixed ceiling.',
  default: SUBMIT_REVIEW_GATE_CAPS.comments,
  min: 500,
  max: 8000,
  storedCeiling: CR_REVIEW_STORED_CEILING,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const SUBMIT_REVIEW_GATE_CAPS_DESCRIPTION = defineSetting({
  key: 'review-and-ship.submitReviewGateCaps.description',
  owner: 'review-and-ship',
  formerly: ['reviewing-and-shipping.submitReviewGateCaps.description'],
  kind: 'integer',
  description:
    "The most characters one review issue's `description` may hold, in total. Drives the review " +
    'submit schema, its advertised tool schema and the prompt; stored reviews are read up to the ' +
    'fixed ceiling.',
  default: SUBMIT_REVIEW_GATE_CAPS.description,
  min: 200,
  max: 4000,
  storedCeiling: CR_REVIEW_STORED_CEILING,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

// What a reviewer re-checks after a failed round (obligation-list-review-and-scoped-revision 4.1,
// 4.3): `all` — every obligation on the list, every round; `failed` — an agent reviewer owes only
// what it has not confirmed in this gate run on an unchanged answer, unchanged cited parts of the
// producer's own delivery and unchanged cited files (verified-review-cycle 5.6). Frozen per change
// request; a person reviews as with `all` (decision 8).
//
// The default became `failed` with verified-review-cycle 5.6 (2026-11-04; it was `all`). A change
// request's frozen snapshot holds the value it started with, so one frozen under `all` keeps it;
// one whose snapshot lacks the key reads the default, and so moves to `failed` mid-run — accepted
// (the plan's "Live rules" risk).
export const RECHECK_SCOPE = defineSetting({
  key: 'review-and-ship.recheckScope',
  owner: 'review-and-ship',
  kind: 'enum',
  description:
    'What an agent reviewer re-checks after a failed review round: all — attest every obligation ' +
    'on the list again, every round; failed (the default since 2026-11-04, formerly all) — attest ' +
    'only what it has not confirmed in this gate run on an unchanged answer, unchanged cited parts ' +
    "of the producer's delivery and unchanged cited files (its earlier confirms carry). A changed " +
    'or added obligation is owed again (the whole list, under review-and-ship.tickLapse list); a ' +
    'level change, a park resume, a verify-only round and a part changed outside the failed ' +
    'bounds owe the list again. A person reviews as with all. A change request whose ' +
    'frozen settings lack this key reads the default, so one started before the change moves to ' +
    'failed.',
  default: 'failed',
  options: ['all', 'failed'],
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

// What a carried confirm — a tick — is bound to on its producer's list (design-levels-adoption
// 2.4): `obligation` — the obligation's own digest (its id, level and text), so an obligation added
// to or changed on the list unticks only itself; `list` — the digest of the producer's whole list,
// so one added obligation unticks every confirm of that producer (the rule before 2.4). Frozen per
// change request; a snapshot WITHOUT the key — a change request started before 2.4 — keeps `list`
// (`frozenValueOrBefore`, read in `for-run.ts`), so an in-flight change request keeps its rule.
export const TICK_LAPSE = defineSetting({
  key: 'review-and-ship.tickLapse',
  owner: 'review-and-ship',
  kind: 'enum',
  description:
    "What an agent reviewer's carried confirm is bound to on its producer's list: obligation " +
    "(the default) — the obligation's own digest, so an added or changed obligation is owed " +
    'again and every other confirm still carries; list — the whole list digest, so one added ' +
    'obligation owes the whole list again. A change request whose frozen settings lack this key ' +
    'started before it existed and keeps list.',
  default: 'obligation',
  options: ['list', 'obligation'],
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

// Formerly the `merge-conflicts` file: base conflicts are a part of review-and-ship.
export const BASE_CONFLICT_PROPOSE_MS = defineSetting({
  key: 'review-and-ship.baseConflictProposeMs',
  owner: 'review-and-ship',
  formerly: ['merge-conflicts.proposeMs'],
  kind: 'integer',
  description:
    'How often, in milliseconds, the api takes the next queued merge conflict with a change ' +
    "request's target branch for a proposed resolution, one a pass under a lease. 0 turns " +
    'proposals off.',
  default: 5000,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
  env: 'BASE_CONFLICT_PROPOSE_MS',
});

// How many CR previews may exist in this environment at once
// (_plans/rogo-preview-cap-and-build.md, 1.5). Each environment counts its own;
// the box total is the sum of every environment's value. Live: a raised limit
// lets waiting CRs through on their next check; a lowered one never evicts a
// holder — new acquisitions wait until fewer are held.
export const PREVIEW_MAX_CONCURRENT = defineSetting({
  key: 'review-and-ship.previews.maxConcurrent',
  owner: 'review-and-ship',
  kind: 'integer',
  description:
    'The most CR previews (`preview_deploy` stacks) this environment runs at once. A CR that ' +
    'finds every lease taken waits at `preview_deploy` until one is released. Per environment: ' +
    "the box's total is the sum of every environment's value.",
  default: 2,
  min: 1,
  max: 20,
  scopes: ['global'],
  effect: 'live',
});

// How far a reviewer must sit from the work's author, per assurance level
// (_plans/review-independence-setting.md): the admin's call, not code. `none` — any agent may
// review, the author's own row included; `agent` — another agent row than the author, and than
// every seat of the author's panel; `family` — that, and another model family (a reviewer on a
// subscription chain may run a link of another family). Frozen per change request; read by the
// executor, the assignment save and the `assignments.independence` status through one policy
// (`change-requests/core/domain/independence.ts`).
const INDEPENDENCE_OPTIONS = ['none', 'agent', 'family'];

const independenceDescription = (level: number): string =>
  `How far a reviewer at assurance level ${String(level)} must sit from the work's author: ` +
  "none — any agent, the author's own included; agent — another agent row than the author and " +
  "than every seat of the author's panel; family — that, and another model family. Frozen when " +
  'a change request starts.';

export const REVIEW_INDEPENDENCE_L1 = defineSetting({
  key: 'review-and-ship.independence.l1',
  owner: 'review-and-ship',
  kind: 'enum',
  description: independenceDescription(1),
  default: 'none',
  options: INDEPENDENCE_OPTIONS,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const REVIEW_INDEPENDENCE_L2 = defineSetting({
  key: 'review-and-ship.independence.l2',
  owner: 'review-and-ship',
  kind: 'enum',
  description: independenceDescription(2),
  default: 'none',
  options: INDEPENDENCE_OPTIONS,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const REVIEW_INDEPENDENCE_L3 = defineSetting({
  key: 'review-and-ship.independence.l3',
  owner: 'review-and-ship',
  kind: 'enum',
  description: independenceDescription(3),
  default: 'none',
  options: INDEPENDENCE_OPTIONS,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

const SESSION_OPTIONS = ['fresh', 'resume'];

const sessionDescription = (pair: string, role: 'doer' | 'reviewer'): string =>
  `How the ${role} of the ${pair} pair starts a later round of its gate: fresh (the default) — ` +
  'a new session with the full brief, every round; resume — it carries on its own last accepted ' +
  'session of this change request, gate and phase, told what changed. The two roles never share ' +
  'a session, and the first round is always fresh. Resume applies only where the tool that runs ' +
  'the role declares it can resume a session; a missing, expired or incompatible session, a ' +
  "changed agent or model, a redo and a session grown past the model's window start fresh with " +
  'the full brief. Frozen when a change request starts.';

export const SESSION_ARCHITECT_DOER = defineSetting({
  key: 'review-and-ship.sessions.architect.doer',
  owner: 'review-and-ship',
  kind: 'enum',
  description: sessionDescription('solution design', 'doer'),
  default: 'fresh',
  options: SESSION_OPTIONS,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const SESSION_ARCHITECT_REVIEWER = defineSetting({
  key: 'review-and-ship.sessions.architect.reviewer',
  owner: 'review-and-ship',
  kind: 'enum',
  description: sessionDescription('solution design', 'reviewer'),
  default: 'fresh',
  options: SESSION_OPTIONS,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const SESSION_DETAILED_DESIGN_DOER = defineSetting({
  key: 'review-and-ship.sessions.detailed_design.doer',
  owner: 'review-and-ship',
  kind: 'enum',
  description: sessionDescription('detailed design', 'doer'),
  default: 'fresh',
  options: SESSION_OPTIONS,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const SESSION_DETAILED_DESIGN_REVIEWER = defineSetting({
  key: 'review-and-ship.sessions.detailed_design.reviewer',
  owner: 'review-and-ship',
  kind: 'enum',
  description: sessionDescription('detailed design', 'reviewer'),
  default: 'fresh',
  options: SESSION_OPTIONS,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const SESSION_PLANNER_DOER = defineSetting({
  key: 'review-and-ship.sessions.planner.doer',
  owner: 'review-and-ship',
  kind: 'enum',
  description: sessionDescription('plan', 'doer'),
  default: 'fresh',
  options: SESSION_OPTIONS,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const SESSION_PLANNER_REVIEWER = defineSetting({
  key: 'review-and-ship.sessions.planner.reviewer',
  owner: 'review-and-ship',
  kind: 'enum',
  description: sessionDescription('plan', 'reviewer'),
  default: 'fresh',
  options: SESSION_OPTIONS,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const SESSION_DEVELOPER_DOER = defineSetting({
  key: 'review-and-ship.sessions.developer.doer',
  owner: 'review-and-ship',
  kind: 'enum',
  description: sessionDescription('code', 'doer'),
  default: 'fresh',
  options: SESSION_OPTIONS,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const SESSION_DEVELOPER_REVIEWER = defineSetting({
  key: 'review-and-ship.sessions.developer.reviewer',
  owner: 'review-and-ship',
  kind: 'enum',
  description: sessionDescription('code', 'reviewer'),
  default: 'fresh',
  options: SESSION_OPTIONS,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

// Execution bounds are captured when a change request starts; feature runs resolve them at launch.

export const GIT_PUSH_MAX_RETRIES = defineSetting({
  key: 'review-and-ship.git.pushMaxRetries',
  owner: 'review-and-ship',
  kind: 'integer',
  description:
    'Retries after a transient git push failure before the step stops; 0 tries only once. Frozen when a change request starts.',
  default: 3,
  min: 0,
  max: 20,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const GIT_PUSH_RETRY_INITIAL_DELAY_MS = defineSetting({
  key: 'review-and-ship.git.pushRetryInitialDelayMs',
  owner: 'review-and-ship',
  kind: 'integer',
  description:
    'Delay, in milliseconds, before the first transient-push retry. Frozen when a change request starts.',
  default: 2000,
  min: 0,
  max: 600_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const GIT_PUSH_RETRY_BACKOFF_COEFFICIENT = defineSetting({
  key: 'review-and-ship.git.pushRetryBackoffCoefficient',
  owner: 'review-and-ship',
  kind: 'number',
  description:
    'Multiplier applied to each transient-push retry delay, up to its maximum. Frozen when a change request starts.',
  default: 2.5,
  min: 1,
  max: 10,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const GIT_PUSH_RETRY_MAX_DELAY_MS = defineSetting({
  key: 'review-and-ship.git.pushRetryMaxDelayMs',
  owner: 'review-and-ship',
  kind: 'integer',
  description:
    'Maximum delay, in milliseconds, between transient-push attempts. Frozen when a change request starts.',
  default: 10_000,
  min: 0,
  max: 600_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const GITHUB_MERGE_ATTEMPTS = defineSetting({
  key: 'review-and-ship.git.mergeAttempts',
  owner: 'review-and-ship',
  kind: 'integer',
  description:
    'GitHub pull-request merge attempts before leaving the deliverable PR open. Frozen when a change request starts.',
  default: 4,
  min: 1,
  max: 20,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const GITHUB_MERGE_BACKOFF_MS = defineSetting({
  key: 'review-and-ship.git.mergeBackoffMs',
  owner: 'review-and-ship',
  kind: 'integer',
  description:
    'Delay, in milliseconds, between GitHub pull-request merge attempts. Frozen when a change request starts.',
  default: 1500,
  min: 0,
  max: 600_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export {
  DETAILED_DESIGN_REVIEW_EVIDENCE,
  FINAL_REVIEW_MAX_CYCLES,
  REVIEW_L1_MAX_CYCLES,
  REVIEW_MAX_CYCLES,
  VERIFICATION_ATTEMPT_RESERVE_MS,
  VERIFICATION_BASE_RUN_CONCURRENCY,
  VERIFICATION_BASE_RUN_START_TO_CLOSE_MS,
  VERIFICATION_COMMAND_TIMEOUT_MS,
  VERIFICATION_LINT_TIMEOUT_MS,
  VERIFICATION_MAX_FAILURES,
  VERIFICATION_REQUIRED_SCRIPT_TIMEOUT_MS,
} from './review-limits.js';
