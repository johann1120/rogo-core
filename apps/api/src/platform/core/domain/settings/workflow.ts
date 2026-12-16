// Settings owned by the `workflow` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.

import { defineSetting } from './setting.js';

// `env.ts` has no default for it: the boot refuses without the variable. The declared default is
// the value every stack sets (300 000: docker-compose.yml and .env.prod.example).
export const WEBHOOK_RECONCILE_INTERVAL_MS = defineSetting({
  key: 'workflow.webhookReconcileIntervalMs',
  owner: 'workflow',
  formerly: ['waiting-for-a-person.webhookReconcileIntervalMs'],
  kind: 'integer',
  description:
    "How often, in milliseconds, every pending step is re-checked at its change request's " +
    'branch head. The timer is what keeps tickets moving when a webhook is missed, so it can ' +
    'never be off. env.ts requires the variable; the default is the value every stack sets.',
  default: 300_000,
  min: 1,
  scopes: ['global'],
  effect: 'restart',
  env: 'WEBHOOK_RECONCILE_INTERVAL_MS',
});

// The leftover reaper (box-disk-maintenance 5.9, 5.10; change-requests/core/cleanup/): what a
// change request of this stack left behind — its preview, its labelled Docker objects, its
// worktrees — once the change request is over. Read by the worker; `live` ones at every pass.
export const CR_REAPER_MODE = defineSetting({
  key: 'workflow.leftoverReaperMode',
  owner: 'workflow',
  kind: 'enum',
  description:
    'Whether the leftover reaper removes what an ended, failed-past-grace or force-killed ' +
    'change request left behind (delete), or only logs what it would remove and removes ' +
    'nothing (report-only).',
  default: 'delete',
  options: ['delete', 'report-only'],
  scopes: ['global'],
  effect: 'live',
  env: 'CR_REAPER_MODE',
});

export const CR_REAPER_FAILED_GRACE_DAYS = defineSetting({
  key: 'workflow.leftoverReaperFailedGraceDays',
  owner: 'workflow',
  kind: 'integer',
  description:
    "How many days a failed or cancelled change request's preview, Docker objects and worktree " +
    'are kept for inspection and redo, counted from when it ended; the reaper removes them once ' +
    'strictly older. A worktree with uncommitted or unpushed work is kept regardless. 0 keeps ' +
    "every failed and cancelled change request's leftovers.",
  default: 7,
  min: 0,
  scopes: ['global'],
  effect: 'live',
  env: 'CR_REAPER_FAILED_GRACE_DAYS',
});

export const CR_REAPER_INTERVAL_MS = defineSetting({
  key: 'workflow.leftoverReaperIntervalMs',
  owner: 'workflow',
  kind: 'integer',
  description:
    'How often, in milliseconds, the leftover reaper makes a pass (one runs when the worker ' +
    'starts). 0 turns it off.',
  default: 3_600_000,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
  env: 'CR_REAPER_INTERVAL_MS',
});

export const CR_REAPER_FORCE_KILLED = defineSetting({
  key: 'workflow.leftoverReaperForceKilled',
  owner: 'workflow',
  kind: 'enum',
  description:
    'Whether the leftover reaper also cleans up after a force-killed change request: one whose ' +
    'row still says an active status while Temporal reports its workflow closed (terminated) ' +
    'or no longer knows it.',
  default: 'on',
  options: ['on', 'off'],
  scopes: ['global'],
  effect: 'live',
  env: 'CR_REAPER_FORCE_KILLED',
});

// The agent-step and panel-member activity proxies of `crWorkflow`
// (_plans/settings-registry/step-execution-limits.md, 1.1 and 2.1): frozen per change request, so
// a change request runs every step with the timeouts it started with. The minimum stays above
// `MAX_DEPLOY_TIMEOUT_MS` (25 min, deploy-file.ts) — `preview_deploy` runs through the same proxy —
// with room for the completion workspace's verification reserve.
export const AGENT_STEP_START_TO_CLOSE_TIMEOUT_MS = defineSetting({
  key: 'workflow.agentStep.startToCloseTimeoutMs',
  owner: 'workflow',
  kind: 'integer',
  description:
    'How long, in milliseconds, one attempt of an agent step (and of a review panel member) may ' +
    'run before Temporal stops it (default 7 200 000 = 2 hours; 30 minutes to 24 hours). The ' +
    'only bound on a run that is hung but still alive. Frozen when a change request starts.',
  default: 7_200_000,
  min: 1_800_000,
  max: 86_400_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const AGENT_STEP_HEARTBEAT_TIMEOUT_MS = defineSetting({
  key: 'workflow.agentStep.heartbeatTimeoutMs',
  owner: 'workflow',
  kind: 'integer',
  description:
    'How long, in milliseconds, an agent step (and a review panel member) may go without a ' +
    'heartbeat before Temporal counts its worker dead (default 90 000 = 90 seconds; 30 seconds to ' +
    '10 minutes). The worker beats at a quarter of it, at most every 2 seconds. Frozen when a ' +
    'change request starts.',
  default: 90_000,
  min: 30_000,
  max: 600_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

// A run asking the person (_plans/mvp-rework/05-asking-the-person.md, "Turning it on"): off by
// default, on per activity by configuration, frozen when a change request starts. Read by the
// executor beside the headless caps (`askPersonFor`).
export const ASK_PERSON_ACTIVITIES = defineSetting({
  key: 'workflow.askPerson.activities',
  owner: 'workflow',
  kind: 'string_list',
  description:
    'The activity types whose runs may stop and ask the person a question, or to do something ' +
    'only they can (the `ask_person` tool). Empty: none asks. An unknown type asks nothing; a ' +
    "panel member's seat and a hosted user_session run never ask. Frozen when a change request " +
    'starts.',
  default: [],
  maxItems: 40,
  maxLength: 100,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const ASK_PERSON_MAX_PER_STEP = defineSetting({
  key: 'workflow.askPerson.maxPerStep',
  owner: 'workflow',
  kind: 'integer',
  description:
    'How many times one step may ask the person (per step key: a send-back to the step asks ' +
    'afresh). Past it the run is told to decide itself and record an assumption. 0 turns asking ' +
    'off. Frozen when a change request starts.',
  default: 3,
  min: 0,
  max: 10,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const ASK_PERSON_JUDGE_DEADLINE_MS = defineSetting({
  key: 'workflow.askPerson.judgeDeadlineMs',
  owner: 'workflow',
  kind: 'integer',
  description:
    "How long, in milliseconds, the ask's judge (the `ask_judge` assignment) has for one ask, " +
    'every try included. Past it the items go to the person marked "not checked": an ' +
    'unavailable judge never fails the step. Frozen when a change request starts.',
  default: 120_000,
  min: 5000,
  max: 600_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

// Execution bounds are captured when a change request starts; feature runs resolve them at launch.

export const WORKFLOW_AUTO_RETRY_CAP = defineSetting({
  key: 'workflow.autoRetryCap',
  owner: 'workflow',
  kind: 'integer',
  description:
    'Automatic repeats allowed for an infrastructure failure before a person must decide. Frozen when a change request starts.',
  default: 2,
  min: 0,
  max: 20,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const AGENT_STEP_MAXIMUM_ATTEMPTS = defineSetting({
  key: 'workflow.agentStep.maximumAttempts',
  owner: 'workflow',
  kind: 'integer',
  description:
    'Temporal attempts allowed for one agent-step activity before it parks. Frozen when a change request starts.',
  default: 1,
  min: 1,
  max: 20,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const PANEL_MEMBER_MAXIMUM_ATTEMPTS = defineSetting({
  key: 'workflow.panelMember.maximumAttempts',
  owner: 'workflow',
  kind: 'integer',
  description:
    'Temporal attempts allowed for one review-panel member activity. Frozen when a change request starts.',
  default: 1,
  min: 1,
  max: 20,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const SYSTEM_ACTIVITY_MAXIMUM_ATTEMPTS = defineSetting({
  key: 'workflow.systemActivity.maximumAttempts',
  owner: 'workflow',
  kind: 'integer',
  description:
    'Temporal attempts for idempotent system activities; 0 keeps retrying until recovery or cancellation. Frozen when a change request starts.',
  default: 0,
  min: 0,
  max: 100,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const SYSTEM_RETRY_INITIAL_INTERVAL_MS = defineSetting({
  key: 'workflow.systemActivity.retryInitialIntervalMs',
  owner: 'workflow',
  kind: 'integer',
  description:
    'Initial retry delay, in milliseconds, for idempotent system activities. Frozen when a change request starts.',
  default: 2000,
  min: 1,
  max: 600_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const SYSTEM_RETRY_MAXIMUM_INTERVAL_MS = defineSetting({
  key: 'workflow.systemActivity.retryMaximumIntervalMs',
  owner: 'workflow',
  kind: 'integer',
  description:
    'Maximum retry delay, in milliseconds, for idempotent system activities. Frozen when a change request starts.',
  default: 60_000,
  min: 1,
  max: 3_600_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const SYSTEM_RETRY_BACKOFF_COEFFICIENT = defineSetting({
  key: 'workflow.systemActivity.retryBackoffCoefficient',
  owner: 'workflow',
  kind: 'number',
  description:
    'Multiplier applied to each system-activity retry delay, up to its maximum. Frozen when a change request starts.',
  default: 2,
  min: 1,
  max: 10,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const ASK_PERSON_JUDGE_TRIES = defineSetting({
  key: 'workflow.askPerson.judgeTries',
  owner: 'workflow',
  kind: 'integer',
  description:
    'Attempts to judge an ask before its items reach the person marked not checked. Frozen when a change request starts.',
  default: 3,
  min: 1,
  max: 20,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const ASK_PERSON_JUDGE_MAX_FALLBACKS = defineSetting({
  key: 'workflow.askPerson.judgeMaxFallbacks',
  owner: 'workflow',
  kind: 'integer',
  description:
    'Fallback subscription links the ask judge may try after its primary link. Frozen when a change request starts.',
  default: 2,
  min: 0,
  max: 2,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const ASK_PERSON_JUDGE_SLOT_WAIT_MS = defineSetting({
  key: 'workflow.askPerson.judgeSlotWaitMs',
  owner: 'workflow',
  kind: 'integer',
  description:
    'Time, in milliseconds, the ask judge waits for a subscription slot before trying another link. Frozen when a change request starts.',
  default: 3000,
  min: 0,
  max: 60_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const INVARIANT_MONITOR_MAXIMUM_ATTEMPTS = defineSetting({
  key: 'workflow.invariantMonitor.maximumAttempts',
  owner: 'workflow',
  kind: 'integer',
  description:
    'Temporal attempts allowed for one invariant-monitor activity; captured in the schedule when the worker starts.',
  default: 2,
  min: 1,
  max: 20,
  scopes: ['global'],
  effect: 'restart',
});

export const DESIGN_CORRECTION_EVIDENCE_MAX_BYTES = defineSetting({
  key: 'workflow.designCorrectionEvidenceMaxBytes',
  owner: 'workflow',
  kind: 'integer',
  description:
    'Maximum bytes in one immutable automatic design correction batch. Frozen when a change request starts.',
  default: 1024 * 1024,
  min: 64 * 1024,
  max: 16 * 1024 * 1024,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});
