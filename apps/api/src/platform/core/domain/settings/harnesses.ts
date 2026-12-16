// Settings owned by the `harnesses` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`. Split from the
// former `code-harnesses` file: the Claude Code fan-out ceilings.
//
// The env variables of 6.2 (_plans/settings-registry/settings-registry.md, 1.6): each stays a layer
// under a database override (decision 7), and `default` equals `env.ts`'s zod default
// (`settings-registry-env-declarations.spec.ts`).

import { defineSetting } from './setting.js';

export const CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH = defineSetting({
  key: 'harnesses.claudeCodeMaxSubagentSpawnDepth',
  owner: 'harnesses',
  formerly: ['code-harnesses.claudeCodeMaxSubagentSpawnDepth'],
  kind: 'integer',
  description:
    "How many levels deep a Claude Code run's subagents may spawn subagents of their own. 1 " +
    'means a subagent cannot spawn another, the shape the delegation prompt block asks for.',
  default: 1,
  min: 0,
  scopes: ['global'],
  effect: 'live',
  env: 'CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH',
});

export const CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS = defineSetting({
  key: 'harnesses.claudeCodeMaxConcurrentSubagents',
  owner: 'harnesses',
  formerly: ['code-harnesses.claudeCodeMaxConcurrentSubagents'],
  kind: 'integer',
  description: 'How many subagents one Claude Code run may have running at the same time.',
  default: 3,
  min: 1,
  scopes: ['global'],
  effect: 'live',
  env: 'CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS',
});

// Which credential a non-interactive Claude Code run uses: the subscription's OAuth token, or the
// `ANTHROPIC_API_KEY` (the Max plan's monthly API credits). Read per run, so a bot flips it with one
// `PUT /api/settings/harnesses.claudeCode.useApiKey`. It is the master switch: a run goes on the key
// only when it is on, the run's use is listed in `harnesses.claudeCode.apiKeyFor`, and the key is
// set (_plans/claude-api-key-per-use.md). A run or hosted session on the key refused for a credit
// balance too low, or with the key refused, turns it back off itself (`system`). User sessions run
// on whatever the person's own harness is logged into.
export const CLAUDE_CODE_USE_API_KEY = defineSetting({
  key: 'harnesses.claudeCode.useApiKey',
  owner: 'harnesses',
  kind: 'boolean',
  description:
    'The master switch for ANTHROPIC_API_KEY: while it is on, the Claude runs, hosted sessions and ' +
    'text completions whose use harnesses.claudeCode.apiKeyFor lists use the key instead of the ' +
    'subscription; everything else stays on the subscription. Rogo turns it off itself when the ' +
    'API refuses a run for a credit balance too low or refuses the key. Off by default.',
  default: false,
  scopes: ['global'],
  effect: 'live',
});

// Which uses go on ANTHROPIC_API_KEY while `harnesses.claudeCode.useApiKey` is on. A use is what a
// Claude run is for (`ClaudeApiKeyUse` in the harness, one list with these options): people
// creating work items (`work_items`, the work-item chat), intake (`intake`: its hosted session, its
// headless draft, a draft from an attachment), a change request's own work (`cr_work`: its steps,
// its hosted sessions, merge resolution) and the judges (`judges`: the ask and plan-adherence
// judges, the claim verifier and other text completions). By default the people's work goes on the
// key and a change request's stays on the subscription. A run that declares no use never does.
export type ClaudeApiKeyUse = 'work_items' | 'intake' | 'cr_work' | 'judges';

export const CLAUDE_CODE_API_KEY_FOR = defineSetting({
  key: 'harnesses.claudeCode.apiKeyFor',
  owner: 'harnesses',
  kind: 'string_list',
  description:
    'Which Claude uses run on ANTHROPIC_API_KEY while harnesses.claudeCode.useApiKey is on: ' +
    'work_items (the work-item chat), intake (its session and drafts), cr_work (change request ' +
    'steps, their sessions and merge resolution), judges (the ask and plan-adherence judges, ' +
    'the claim verifier, and other text completions). Anything not listed stays on the subscription.',
  default: ['work_items', 'intake'],
  options: ['work_items', 'intake', 'cr_work', 'judges'] satisfies ClaudeApiKeyUse[],
  scopes: ['global'],
  effect: 'live',
});

// The headless run caps (_plans/settings-registry/step-execution-limits.md, 1.4): frozen per change
// request, read where the attempt's context is built (`ActivityExecutor.agentContextFor`) and
// handed to the harness; a harness never reads settings itself. A run without a change request
// (intake, merge resolution, run analysis) resolves the same settings when it starts. The soft deadline and the follow-up
// bound reach every headless harness — headless Claude honours `onTurnEnd` too since
// design-review-convergence 8.8; the refused-submit ceiling and the upstream retries only the ACP
// harnesses read. The turn cap is a pair named by unit (`HEADLESS_MAX_TURNS`,
// `HEADLESS_MAX_TOOL_CALLS`): each harness reads the one its `turnCapUnit` names.
export const HEADLESS_SOFT_DEADLINE_MARGIN_MS = defineSetting({
  key: 'harnesses.headless.softDeadlineMarginMs',
  owner: 'harnesses',
  kind: 'integer',
  description:
    "How long, in milliseconds, before an agent step's timeout the run is told to wrap up and " +
    'submit (default 300 000 = 5 minutes; 0, no nudge, to 20 minutes). Applies to every headless ' +
    'harness: the ACP harnesses (dsh, codex, grok) and headless Claude. Frozen when a change ' +
    'request starts.',
  default: 300_000,
  min: 0,
  max: 1_200_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const HEADLESS_MAX_REJECTED_SUBMITS = defineSetting({
  key: 'harnesses.headless.maxRejectedSubmits',
  owner: 'harnesses',
  kind: 'integer',
  description:
    'How many consecutive submits a headless run may have rejected before the step fails (an ' +
    'accepted submit resets the count; default 14; 1 to 50). Applies to every headless harness: ' +
    'the ACP harnesses (dsh, codex, grok) and headless Claude. Frozen when a change request starts.',
  default: 14,
  min: 1,
  max: 50,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const HEADLESS_MAX_FOLLOW_UPS = defineSetting({
  key: 'harnesses.headless.maxFollowUps',
  owner: 'harnesses',
  kind: 'integer',
  description:
    'How many follow-ups each completion check may send in one headless run (default 5; 0 disables ' +
    'follow-ups, to 10). Each check has its own allowance, so one finding cannot spend another ' +
    'check’s budget. ' +
    'Applies to every headless harness: the ACP harnesses (dsh, codex, grok) and headless Claude. Frozen when a change request starts.',
  default: 5,
  min: 0,
  max: 10,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const ACP_MAX_UPSTREAM_RETRIES = defineSetting({
  key: 'harnesses.acp.maxUpstreamRetries',
  owner: 'harnesses',
  kind: 'integer',
  description:
    'How many times in a row a headless run re-sends its prompt after the model call failed ' +
    'upstream (default 2; 0, no retry, to 10). Applies to the ACP harnesses (dsh, codex, grok), not headless Claude. ' +
    'Frozen when a change request starts.',
  default: 2,
  min: 0,
  max: 10,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

// The runaway stop of a headless run (_plans/agent-run-caps-as-settings.md, 1.1), named by the unit
// it counts rather than by harness: each harness declares its `turnCapUnit`
// (`HarnessCapabilities`) and reads the one setting in that unit. A profile with a cap of its own
// (the intake draft's 1, the golden eval's 20) keeps it; no setting overrides it.
export const HEADLESS_MAX_TURNS = defineSetting({
  key: 'harnesses.headless.maxTurns',
  owner: 'harnesses',
  kind: 'integer',
  description:
    'How many model turns a headless run may take before it is stopped (default 1000; 1 to ' +
    '10 000). Counted in model turns, the unit headless Claude Code reads. Never applies to the ' +
    'intake draft or the golden eval, which keep their own caps. Frozen when a change request starts.',
  default: 1000,
  min: 1,
  max: 10_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const HEADLESS_MAX_TOOL_CALLS = defineSetting({
  key: 'harnesses.headless.maxToolCalls',
  owner: 'harnesses',
  kind: 'integer',
  description:
    'How many tool calls a headless run may make before it is stopped (default 1000; 1 to ' +
    '10 000). Counted in tool calls, the unit the ACP harnesses (dsh, codex, grok) read. Never ' +
    'applies to the intake draft or the golden eval, which keep their own caps. Frozen when a ' +
    'change request starts.',
  default: 1000,
  min: 1,
  max: 10_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

// Execution bounds are captured when a change request starts; feature runs resolve them at launch.

export const HEADLESS_SOFT_TURN_CAP_SHARE = defineSetting({
  key: 'harnesses.headless.softTurnCapShare',
  owner: 'harnesses',
  kind: 'number',
  description:
    "Share of the run's tool-call budget at which it is told to submit its current result. Frozen when a change request starts.",
  default: 0.9,
  min: 0.1,
  max: 1,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const HEADLESS_COMPLETION_IO_TIMEOUT_MS = defineSetting({
  key: 'harnesses.headless.completion.ioTimeoutMs',
  owner: 'harnesses',
  kind: 'integer',
  description:
    'Default deadline, in milliseconds, for one I/O completion check; expiration records it unavailable. Frozen when a change request starts.',
  default: 300_000,
  min: 1000,
  max: 3_600_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const HEADLESS_DOCUMENT_SCRIPTS_TIMEOUT_MS = defineSetting({
  key: 'harnesses.headless.completion.documentScriptsTimeoutMs',
  owner: 'harnesses',
  kind: 'integer',
  description:
    'Deadline, in milliseconds, for the document-script completion check. Frozen when a change request starts.',
  default: 900_000,
  min: 1000,
  max: 7_200_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const HEADLESS_REPO_CHECKS_TIMEOUT_MS = defineSetting({
  key: 'harnesses.headless.completion.repoChecksTimeoutMs',
  owner: 'harnesses',
  kind: 'integer',
  description:
    "Ceiling, in milliseconds, on the developer's in-session repository checks as a whole (install, lint, typecheck, test together; default 7 200 000 = 2 hours, the agent step's own attempt). Each command has its own limit (review-and-ship.verification.*); this one only stops a run that would outlast the attempt anyway. Frozen when a change request starts.",
  default: 7_200_000,
  min: 1000,
  max: 7_200_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

// The reading claim verifier's budget (verified-review-cycle 3.2): one headless run per submit with
// claims only reading settles, batched, given this many tool calls (or model turns, in the
// harness's unit) and this much wall clock PER CLAIM in the batch — a batch of four gets four times
// each. A run past its time is `timeout`, past its turns `budget`; the check asks again what is
// still unanswered, up to `claimVerifierAttempts` runs, and then the step fails rather than deliver
// a claim nobody verified (no silent skip).
export const HEADLESS_CLAIM_VERIFIER_TURNS_PER_CLAIM = defineSetting({
  key: 'harnesses.headless.claimVerifier.turnsPerClaim',
  owner: 'harnesses',
  kind: 'integer',
  description:
    "Tool calls (or model turns, in the harness's unit) the reading claim verifier may spend per claim in one run. Frozen when a change request starts.",
  default: 25,
  min: 1,
  max: 500,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const HEADLESS_CLAIM_VERIFIER_MS_PER_CLAIM = defineSetting({
  key: 'harnesses.headless.claimVerifier.msPerClaim',
  owner: 'harnesses',
  kind: 'integer',
  description:
    'Wall clock, in milliseconds, the reading claim verifier may spend per claim in one run; past it the run is stopped as timed out. Frozen when a change request starts.',
  default: 180_000,
  min: 1000,
  max: 3_600_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const HEADLESS_CLAIM_VERIFIER_ATTEMPTS = defineSetting({
  key: 'harnesses.headless.claimVerifier.attempts',
  owner: 'harnesses',
  kind: 'integer',
  description:
    'Runs of the reading claim verifier to obtain a verdict on every claim it is asked about before the step stops unverified. Frozen when a change request starts.',
  default: 2,
  min: 1,
  max: 10,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const HEADLESS_MAX_CONTINUATIONS = defineSetting({
  key: 'harnesses.headless.maxContinuations',
  owner: 'harnesses',
  kind: 'integer',
  description:
    'Additional runs allowed after a budget-nudged partial submission; exhaustion parks the step. Frozen when a change request starts.',
  default: 2,
  min: 0,
  max: 20,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const HEADLESS_CONTINUATION_EVIDENCE_MAX_BYTES = defineSetting({
  key: 'harnesses.headless.continuationEvidenceMaxBytes',
  owner: 'harnesses',
  kind: 'integer',
  description:
    'Maximum bytes in one immutable budget-continuation checkpoint or accepted partial. Frozen when a change request starts.',
  default: 16 * 1024 * 1024,
  min: 64 * 1024,
  max: 64 * 1024 * 1024,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const HEADLESS_CONTINUATION_UPDATE_TIMEOUT_MS = defineSetting({
  key: 'harnesses.headless.continuationUpdateTimeoutMs',
  owner: 'harnesses',
  kind: 'integer',
  description:
    'Bound for obtaining a workflow-owned continuation reservation; an uncertain response retries the same source. Frozen when a change request starts.',
  default: 3000,
  min: 100,
  max: 30_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});
