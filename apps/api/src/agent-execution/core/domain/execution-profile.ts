// The vocabulary of an execution profile: WHAT running an activity means
// (`Mode`), WHO runs it (`HarnessId`), HOW HARD it thinks (`Effort`), and the
// caps it runs under.
//
// Today those facts are smeared across three places — the `Agent.type` string
// conflates mode and harness, the JSONB `configuration` carries model and
// caps, and `wiring.ts` registers ONE runner per port so the harness is a
// process-wide constant. This module names them separately so a profile can
// fix one legal tuple (`profile-catalog.ts`) instead of every caller
// re-deriving the combination from a type string.
//
// A leaf module on purpose — `models.ts` imports `HarnessId` as a TYPE only,
// so it stays a runtime leaf and unit tests never drag env validation in.

import {
  EFFORT_RUNGS,
  type Effort,
  type HarnessId,
  harnessIdSchema,
  type Wire as ModelApi,
} from '@rogo/api-schemas';

// What running the activity MEANS, named after WHO STARTS THE SESSION rather
// than what runs it (harness-session-modes D6). `null` is not a member: an
// agent that runs no model has no mode, and `ExecutionProfile.mode` is
// nullable for exactly that case.
export type Mode =
  // Rogo starts a hosted session the moment the ticket exists and streams it
  // to the UI; the person answers there. Default for change request intake
  // (`cr_intake`).
  | 'auto_session'
  // The person starts it in their OWN editor (VS Code over Remote-SSH) on
  // whatever harness the profile names — we hand them a folder link and a
  // brief, we hold no session, and they deliver with the `/rogo-verdict`
  // skill. Default for `solution_architect` at design depth `full`.
  | 'user_session'
  // Unattended, one shot, inside a Temporal activity. Default for every
  // other step — the L3 reviews included, as panels where the subscription
  // table applies (review-panels Decisions).
  | 'headless';

// WHO RUNS THE AGENT LOOP. Not who serves the tokens — that is `ModelApi`
// below, and conflating the two is what made an earlier draft of this file
// name a wire format as if it were a harness.
//
//   claude_code — Claude Code. It ships the loop, the tools, the permission
//                 model AND its own model access, which is why it needs no
//                 ModelApi: you cannot point it at an arbitrary endpoint.
//   dsh         — DeepSeek Harness, driven over ACP (`dsh --profile acp`) by
//                 the shared session (`infrastructure/agents/harnesses/acp/`)
//                 with its launch profile (`harnesses/dsh/launch-profile.ts`).
//                 It ships the loop, the tools, the permission seams and the
//                 session log; the tokens come from the provider its model
//                 names (a provider row, `IProviderRegistry`).
//   none        — the agents that run no model at all: `null`, `system`,
//                 `human`, `openai_codex`. Not a placeholder for "undecided".
//
// The id SET is written once, in `@rogo/api-schemas` (`harnessIdSchema`); this
// file declares what each member can do and asserts at import that the two
// agree, so a harness added to one and not the other fails the process at
// boot rather than a request at the far end.
// WHERE THE TOKENS COME FROM is no longer a profile's business
// (llm-provider-design D6): the wire — Chat Completions, Responses, Anthropic
// Messages — is a fact of the provider, or of the model entry where a provider
// serves several. A harness declares the wires it can drive (`modelApis`).
// How much reasoning goes into a run. A SHARED vocabulary of seven rungs
// (`@rogo/api-schemas`, D5), translated by each adapter (Claude →
// CLAUDE_CODE_EFFORT_LEVEL; dsh → its provider kind's spelling). A harness that
// cannot express a level declares a narrower `efforts` below, and a model
// entry states the levels its model takes; an agent's effort is checked
// against both when it is written, not at run time.
export type { Effort, HarnessId, Wire as ModelApi } from '@rogo/api-schemas';

// Same unions the two runner ports already take. Restated here so a profile is
// readable without opening a port, and so `core/domain` does not depend on
// `core/ports`.
export type ProfilePermissionMode = 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions';
// 'none' is a REAL choice, not an absence: plenty of OpenAI-compatible
// endpoints (an Ollama or vLLM server on your network) authenticate nobody, so
// the platform supplies no credential yet still runs the agent. Distinct from
// `authMode: null`, which means "we are not the ones running it"
// (`user_session`).
export type ProfileAuthMode = 'subscription' | 'api_key' | 'none';

// How a harness keeps a look-only run from writing (`HarnessCapabilities.readOnly`).
export type ReadOnlyHold = 'held' | 'checked';

// One named, legal tuple of mode + harness + model + effort + caps.
//
// Every nullable field here is null for exactly one documented reason — none
// of them mean "fall back to something else". Resolution has no fallbacks
// (`authMode` already follows this rule): an unknown id, a model that does not
// belong to the harness, or an effort the harness cannot express throws with
// the offending value named.
export interface ExecutionProfile {
  // Stable, code-owned id. This is what an Agent row and an operator override
  // store — never a free-form (mode, harness, model) triple.
  readonly id: string;
  // Human-facing one-liner for the pickers (agents page, per-CR override).
  readonly description: string;
  // `null` exactly when `harness` is 'none' — no model runs, so there is no
  // mode to be in.
  readonly mode: Mode | null;
  readonly harness: HarnessId;
  // Pinned model id from the catalog in `models.ts`, never an alias. `null`
  // only when `harness` is 'none'.
  readonly model: string | null;
  // How hard the model thinks. REQUIRED for every harness that runs a model,
  // `null` only for harness 'none'.
  //
  // It used to be nullable with "send nothing and let the harness use its own
  // default" as a legal state. That was a value nobody could see: the agents
  // grid showed a blank cell, the computed name dropped the segment, and the
  // answer to "how hard does this agent think" was whatever the SDK happened
  // to pick (`high`, per @anthropic-ai/claude-agent-sdk's own EffortLevel doc)
  // or, on dsh, whatever the provider route did with no `reasoning_effort` at
  // all. Naming it makes the same behaviour legible and puts it in the name.
  readonly effort: Effort | null;
  // The outer safety net. `null` = uncapped.
  //
  // MISNAMED ON dsh, and the name has already misled once
  // (agent-submit-reliability-and-diagnosis 4b): `AcpHeadlessRunner` counts
  // `tool_call` updates against it, not assistant turns. CR-28 "hit maxTurns"
  // at 60 TOOL CALLS on turn one — 13 submits, 9 `record_design_decision` and
  // ~38 reads. So it bounds how much a run may DO, not how many times the
  // model may speak, and a number tuned as if it were turns is tuned for a
  // quantity it does not measure. Claude Code counts its own turns.
  readonly maxTurns: number | null;
  // Hard USD ceiling for one session/run. `null` = uncapped.
  readonly maxBudgetUsd: number | null;
  // API-side task budget in TOKENS — not a stop: the model is TOLD what it has
  // left and paces itself. `null` = it is told nothing.
  //
  // HONOURED BY CLAUDE CODE ONLY (4a). `ClaudeAgentSdkRunner` passes it as
  // `taskBudget.total`; `AcpHeadlessRunner` sends nothing, because dsh
  // publishes no token-budget config option to set — checked against the
  // installed runtime. Every profile that carries a number today is a dsh
  // profile, so every one of those numbers is currently inert. They are kept,
  // and sized against their window, so they are right the day dsh gains one —
  // but nothing is bounded by them now, and a dsh run that "hit a budget cap"
  // hit the AGENT's own `max_tokens`, not this.
  readonly taskBudgetTokens: number | null;
  // `null` when the platform does not hold the session (`user_session`) or no
  // model runs at all.
  readonly permissionMode: ProfilePermissionMode | null;
  // Which credential the platform authenticates with. `null` when the platform
  // supplies no credential — `user_session` (the developer uses their own) or
  // `harness: 'none'`.
  readonly authMode: ProfileAuthMode | null;
  // The window the SERVING endpoint actually runs, in tokens — what the
  // harness compacts against. `null` when it is unknown or no model runs. A
  // harness that sizes its own context (Claude Code, Codex) never reads it at
  // launch; there it is declared only for Rogo's budgeting (the Ask evidence
  // budget, which assumes 128 000 tokens for `null`). For a model behind an OpenRouter preset it
  // is the SMALLEST window in the fallback chain: the harness compacts against
  // the id it asked for, so a fallback with a smaller window must never be
  // crossed. A number above what the server runs means the harness never
  // compacts and the run dies `max-tokens` the moment it passes the real one.
  readonly contextWindow: number | null;
}

export type TurnCapUnit = 'model_turns' | 'tool_calls';

// What one harness can actually do. Adding a harness adds an entry here and
// entries to the profile catalog — no validation branch changes anywhere else
// (OCP).
export interface HarnessCapabilities {
  readonly id: HarnessId;
  // The harness in words, for any surface that shows one to a person.
  readonly displayName: string;
  readonly modes: readonly Mode[];
  readonly efforts: readonly Effort[];
  // Which credentials this harness can authenticate with. Claude Code has the
  // operator's subscription and nothing else — no Anthropic API key, anywhere
  // (llm-provider-design D13); a keyed provider route has a key; an
  // unauthenticated endpoint has neither. Declared rather than assumed, so a
  // bad pairing fails at catalog load with the offending value named instead
  // of at run time inside a Temporal activity.
  readonly authModes: readonly ProfileAuthMode[];
  // Which model APIs this harness can be pointed at. EMPTY means the harness
  // owns its own model access and a profile must not name one — that is
  // Claude Code, not an oversight.
  readonly modelApis: readonly ModelApi[];
  // The modes in which a model entry's request settings reach the request
  // (plan 5b.5): Rogo writes them into the run's own configuration. A mode not
  // listed would store them and never send them, so an agent in it is refused
  // an entry that has any.
  readonly settingsModes: readonly Mode[];
  // Whether a run on this harness can report a USD figure at all. A profile
  // may name `maxBudgetUsd` only when it can: a ceiling nothing measures is a
  // promise nobody keeps, and the catalog refuses it at load.
  readonly usdMetered: boolean;
  readonly fast: boolean;
  // The unit a run's runaway stop counts on this harness — which turn-cap setting it reads
  // (_plans/agent-run-caps-as-settings.md, 1.2): `model_turns` (`harnesses.headless.maxTurns`,
  // `sessions.maxTurns`) where the harness counts model turns, `tool_calls`
  // (`harnesses.headless.maxToolCalls`, `sessions.maxToolCalls`) where the shared ACP runner
  // cancels at a tool-call count. Null where no model runs.
  readonly turnCapUnit: TurnCapUnit | null;
  // Supports injected evidence tools while disabling built-ins and project settings.
  readonly restrictedSessionTools: boolean;
  // The model lineage a harness that owns its model access runs — what an L3
  // independence check compares (subscription-fallback D2, D9). Null when the
  // model entry says (dsh) or no model runs.
  readonly family: string | null;
  // How a run under a look-only contract is kept from changing the worktree,
  // inside the api container (_plans/subscription-fallback/codex-look-only-steps.md):
  //   `held`    — the harness's tool surface or its own sandbox holds it;
  //   `checked` — nothing in the harness can, so Rogo runs it in its own copy of
  //               the worktree, reads what changed and throws the copy away.
  // A `checked` link is skipped on a look-only run that carries no copy
  // (`not_read_only`, D5 rule 5).
  readonly readOnly: ReadOnlyHold;
  // Why more than one run at a time on one subscription of this harness is a
  // risk on one box — shown on the Subscriptions page when its max concurrent
  // is above 1 (subscription-fallback D11). Null: nothing beyond the plan's
  // own terms.
  readonly concurrencyNote: string | null;
  // Whether a run on this harness sees an image it reads from its working folder
  // (_plans/target-chat-and-attachments.md, 2.5, 3.4): its file-read tool returns the image to the
  // model, and the model takes it. A prompt that names an attached image says "you cannot see
  // it" when this is false. Declared per harness: the harnesses whose model is their own say it
  // for that model; dsh's read path returns text only, so no model entry of it needs saying.
  readonly readsImages: boolean;
  // Whether a hosted session on this harness reads exactly its `cwd` plus the session's extra
  // directories (`AgentSessionParams.additionalDirectories`) — so a conversation can be handed a
  // checkout to read from (_plans/chats-read-code.md, 1.7). False where the harness drops the extra
  // directories or cannot read in a read-only chat at all; such a conversation gets no workspace.
  readonly readsDirectories: boolean;
  // Whether a drive can take a previous session id and carry on in that transcript
  // (_plans/mvp-rework/01-session-resume.md, Decision 6). Core and Temporal read this before
  // passing a resume, never the harness id. For an ACP harness it must agree with its launch
  // profile's `resume` (anything but `'none'`) — the composition root checks it at boot.
  readonly resumes: boolean;
  // Whether a session can be copied to a new id while another drive holds it — what a takeover
  // of an EXPIRED lease resumes as, so a thawed writer appends to an orphan (Decision 1, layer 4).
  readonly forks: boolean;
  // Whether a headless run on this harness takes a note while it runs (`RunIntervention.onNote`,
  // read at its next tool boundary): its runner wires the slot watch's notes into the model's next
  // turn (`ClaudeAgentSdkRunner`, `AcpHeadlessRunner`). `note_to_run` refuses `NOTES_UNSUPPORTED`
  // where false, never by harness id (_plans/agent-cr-wait-note-and-step-handoff.md 2.1).
  readonly notes: boolean;
  // What the files a session of this harness reports hold (`agent_sessions.transcript_files`),
  // which the CR store copies when the run ends (_plans/one-cr-store.md 7.3): `transcript` — the
  // session's turns; `usage` — only its token usage (a harness that keeps no session transcript);
  // null where no model runs and nothing is reported.
  readonly sessionFiles: 'transcript' | 'usage' | null;
  // The most characters of one hosted tool's serialized result this harness takes back
  // (model-step-tools 1.2): every Rogo tool server on a run of it pages within this. Claude Code
  // refuses a result over ~53 000 characters (the evidence's `MAX_MCP_OUTPUT` failures); the ACP
  // harnesses declare the same bound, the one no run of theirs has been seen to exceed. Null where
  // no model runs.
  readonly toolResultChars: number | null;
}

const CAPABILITIES: readonly HarnessCapabilities[] = Object.freeze<HarnessCapabilities[]>([
  Object.freeze({
    id: 'claude_code',
    displayName: 'Claude Code',
    modes: Object.freeze(['headless', 'auto_session', 'user_session'] as const),
    efforts: Object.freeze(['low', 'medium', 'high', 'xhigh', 'max'] as const),
    authModes: Object.freeze(['subscription'] as const),
    // Empty on purpose: Claude Code reaches Anthropic itself. There is no
    // endpoint for a profile to choose, and it takes Rogo's effort only.
    modelApis: Object.freeze([] as const),
    settingsModes: Object.freeze([] as const),
    usdMetered: true,
    fast: false,
    turnCapUnit: 'model_turns',
    restrictedSessionTools: true,
    family: 'anthropic',
    // A read-only contract loads `Read`, `Grep`, `Glob` and Rogo's hosted
    // tools only, at `bypassPermissions` too (spike 2026-10-03).
    readOnly: 'held',
    concurrencyNote: null,
    readsImages: true,
    // It forwards `additionalDirectories` to the SDK, and `confineReads` fences Read/Grep/Glob to
    // `cwd` plus those directories (`blockReadsOutsideWorkingDirectories`, spike on SDK 0.3.281).
    readsDirectories: true,
    // `resume` and `forkSession` (sdk.d.ts:1645,2026-2029); cost and tokens carry on across a
    // resume (spike 2026-10-18, 01-session-resume.md Decision 4).
    resumes: true,
    forks: true,
    notes: true,
    sessionFiles: 'transcript',
    toolResultChars: 50_000,
  }),
  // Our own loop. HEADLESS ONLY, and that is a capability statement rather
  // than a staging decision: a chat-completions endpoint has no permission
  // round-trip to drive our approve/deny UI with and no server-side session to
  // DeepSeek Harness through our bundle. All three modes: the bundle answers
  // the approval and question seams in-process, cancels through the Agent
  // handle and resumes from dsh's own session log, so the interactive ports
  // are honoured, not merely typed (dsh-plugin-harness Phase 0, 12/12).
  //
  // Effort passes through (D5): dsh tells pi-ai each model's levels in its
  // provider kind's spelling, so which rungs an agent may pick is its model
  // entry's business, not the harness's. Over ACP it is a session config
  // option. `modelApis` is the wires dsh drives: pi-ai's `openai-completions`,
  // `openai-responses` and `anthropic-messages` (D6, plan 6.1–6.2). dsh
  // carries no price table anywhere.
  Object.freeze({
    id: 'dsh',
    displayName: 'DeepSeek Harness',
    modes: Object.freeze(['headless', 'auto_session', 'user_session'] as const),
    efforts: EFFORT_RUNGS,
    authModes: Object.freeze(['api_key', 'none'] as const),
    modelApis: Object.freeze(['chat_completions', 'responses', 'anthropic_messages'] as const),
    // A `user_session` runs on the developer's own dsh home: Rogo writes no
    // `run.yml` for it, so no setting reaches its requests.
    settingsModes: Object.freeze(['headless', 'auto_session'] as const),
    usdMetered: false,
    fast: false,
    turnCapUnit: 'tool_calls',
    restrictedSessionTools: true,
    family: null,
    // A run permitted no writing tool runs dsh's `read-only` sandbox, and the
    // shell's plugin is not loaded (`dsh-tool-surface.spec.ts`).
    readOnly: 'held',
    concurrencyNote: null,
    readsImages: false,
    // A hosted chat goes through `AcpSession`, whose run never carries `additionalDirectories`.
    readsDirectories: false,
    // From its own session log (`session/resume`); no fork.
    resumes: true,
    forks: false,
    notes: true,
    sessionFiles: 'transcript',
    toolResultChars: 50_000,
  }),
  // OpenAI's Codex over ACP (`@agentclientprotocol/codex-acp`, subscription-
  // fallback D2), on the operator's ChatGPT plan. Headless for every catalog
  // profile (Q2); `auto_session` is declared only so a person can talk to a
  // headless run they stepped into (04-join-any-session, step 8) — no profile
  // makes it a hosted agent anywhere else. Its one
  // way to read a repository is its shell, and its sandbox cannot start inside
  // the api container, so nothing in it holds a look-only run: Rogo checks
  // instead (`readOnly: 'checked'`) — the run works in its own copy of the
  // worktree with full access, and what it changed there is shown on the step
  // and thrown away (codex-look-only-steps.md). Its efforts are the model's;
  // `ultra` has no Rogo rung.
  Object.freeze({
    id: 'codex',
    displayName: 'Codex',
    modes: Object.freeze(['headless', 'auto_session'] as const),
    efforts: Object.freeze(['low', 'medium', 'high', 'xhigh', 'max'] as const),
    authModes: Object.freeze(['subscription'] as const),
    modelApis: Object.freeze([] as const),
    settingsModes: Object.freeze([] as const),
    // A plan's quota, not dollars.
    usdMetered: false,
    fast: true,
    turnCapUnit: 'tool_calls',
    restrictedSessionTools: true,
    family: 'openai',
    readOnly: 'checked',
    // Its login lives in one CODEX_HOME per environment (subscription-fallback D8).
    concurrencyNote:
      'Codex’s refresh token works once and Codex takes no lock across processes (openai/codex#10332): two runs at once on this box can both refresh it, and the loser is logged out. Keep it at 1.',
    readsImages: false,
    // Its one way to read is its shell, and a read-only chat gives it none; `AcpSession` never
    // carries `additionalDirectories` either.
    readsDirectories: false,
    // codex-acp resumes through Codex's `thread/resume`, its rollout's totals carrying on (spike
    // 2026-10-18). It advertises `session/fork` too, but a fork from a process that did not open
    // the session was never run here (04 step 8: codex-acp not installed on the box that ran the
    // spike) — UNVERIFIED, so no fork: a Codex run offers no "Ask a copy".
    resumes: true,
    forks: false,
    notes: true,
    sessionFiles: 'transcript',
    toolResultChars: 50_000,
  }),
  // xAI's Grok Build over ACP (`grok agent stdio`, subscription-fallback D2),
  // on the operator's SuperGrok plan. Headless for every catalog profile (Q2);
  // `auto_session` only for a step-in's chat, as Codex. It holds a read-only
  // run by its tool allowlist (`agentProfile.tools`): writes and subagents are
  // not tools at all there — its kernel sandbox cannot start in the container,
  // so the allowlist is the hold, as Claude's tool surface is (Q11). Efforts
  // are grok-4.6's; `max` is refused.
  Object.freeze({
    id: 'grok',
    displayName: 'Grok',
    modes: Object.freeze(['headless', 'auto_session'] as const),
    efforts: Object.freeze(['low', 'medium', 'high', 'xhigh'] as const),
    authModes: Object.freeze(['subscription'] as const),
    modelApis: Object.freeze([] as const),
    settingsModes: Object.freeze([] as const),
    usdMetered: false,
    fast: false,
    turnCapUnit: 'tool_calls',
    restrictedSessionTools: true,
    family: 'xai',
    readOnly: 'held',
    concurrencyNote: null,
    readsImages: false,
    // A hosted chat goes through `AcpSession`, whose run never carries `additionalDirectories`.
    readsDirectories: false,
    // UNVERIFIED (spike 2026-10-18): grok has `session/resume`, but whether a resume carries its
    // `usage.json` totals on was not observed — so, conservatively, no resume; its launch
    // profile's `resume` is `'none'` to match.
    resumes: false,
    forks: false,
    notes: true,
    // No session transcript: `usage.json` holds its token usage only (`grok/session-usage.ts`).
    sessionFiles: 'usage',
    toolResultChars: 50_000,
  }),
  // The no-model harness. Empty on both axes on purpose: a `none` profile that
  // names a mode or an effort fails catalog validation.
  Object.freeze({
    id: 'none',
    displayName: 'No model',
    modes: Object.freeze([] as const),
    efforts: Object.freeze([] as const),
    authModes: Object.freeze([] as const),
    modelApis: Object.freeze([] as const),
    settingsModes: Object.freeze([] as const),
    usdMetered: false,
    fast: false,
    turnCapUnit: null,
    restrictedSessionTools: false,
    family: null,
    // Runs no model and never reaches the subscription gate.
    readOnly: 'held',
    concurrencyNote: null,
    readsImages: false,
    readsDirectories: false,
    resumes: false,
    forks: false,
    notes: false,
    sessionFiles: null,
    toolResultChars: null,
  }),
] as const);

const BY_ID: ReadonlyMap<HarnessId, HarnessCapabilities> = new Map(
  CAPABILITIES.map((c) => [c.id, c]),
);

// Every member of the id set has a declaration here — checked once, at import.
for (const id of harnessIdSchema.options) {
  if (!BY_ID.has(id)) {
    throw new Error(
      `harness '${id}' is in harnessIdSchema (@rogo/api-schemas) but declares no capabilities in execution-profile.ts.`,
    );
  }
}

// Whether a harness reaches its model's vendor itself, on its own login —
// `modelApis: []` on a harness that runs a model (Claude Code). Such a run has
// no provider route, no probe and no entry chain (subscription-fallback D3).
// `none` declares `modelApis: []` too, and runs no model at all.
export function ownsModelAccess(caps: Pick<HarnessCapabilities, 'modelApis' | 'modes'>): boolean {
  return caps.modelApis.length === 0 && caps.modes.length > 0;
}

export function harnessCapabilities(id: HarnessId): HarnessCapabilities {
  const found = BY_ID.get(id);
  if (!found) {
    const known = [...BY_ID.keys()].join(', ');
    throw new Error(`No harness capabilities declared for '${id}'. Declared: ${known}`);
  }
  return found;
}

// Deliberately NOT a type predicate: `HarnessId` names every harness the
// platform knows about, and a harness may be in the union before its adapter
// is registered. "Is it in the union" and "can it run" are different
// questions, and a predicate here would narrow the un-declared branch to
// `never` at every call site — hiding exactly the case this exists to catch.
export function isHarnessDeclared(id: string): boolean {
  return BY_ID.has(id as HarnessId);
}

export function declaredHarnessIds(): readonly HarnessId[] {
  return [...BY_ID.keys()];
}

// Whether a run on the harness sees an image it reads (`HarnessCapabilities.readsImages`).
// What a session of the harness reports as its files hold (7.3); null for a harness not declared.
export function sessionFilesOf(harness: string | null): 'transcript' | 'usage' | null {
  if (harness === null) return 'transcript';
  return isHarnessDeclared(harness) ? harnessCapabilities(harness as HarnessId).sessionFiles : null;
}

export function readsImages(harness: HarnessId): boolean {
  return harnessCapabilities(harness).readsImages;
}

// Whether a hosted session on the harness reads exactly `cwd` plus its extra directories
// (`HarnessCapabilities.readsDirectories`).
export function readsDirectories(harness: HarnessId): boolean {
  return harnessCapabilities(harness).readsDirectories;
}

// A harness's name for a person; the id itself for one no longer declared
// (a record written before it was removed).
export function harnessDisplayName(id: string): string {
  return allHarnessCapabilities().find((caps) => caps.id === id)?.displayName ?? id;
}

// The whole declaration table, for the surfaces that have to OFFER a choice
// rather than validate one: the create-agent form's effort picker reads its
// options from `efforts` here, so a harness that gains a rung offers it
// without the web learning a second copy of the list.
export function allHarnessCapabilities(): readonly HarnessCapabilities[] {
  return CAPABILITIES;
}
