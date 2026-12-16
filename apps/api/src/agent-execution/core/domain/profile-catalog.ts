// The execution profile catalog — every legal (mode, harness, model, effort,
// caps) tuple the platform can run, named.
//
// Code-owned and frozen, not a table. An illegal combination should be
// UNREPRESENTABLE rather than rejected at run time: a caller names a profile
// id, and the id is the guarantee that the combination was checked. The check
// runs at module load (`assertCatalogConsistent` below), so a bad entry fails
// the process that imports it, not the CR that happens to hit it.
//
// Adding a harness = implement its adapters, declare its capabilities in
// `execution-profile.ts`, add entries here. No validation branch changes (OCP).

import { DEFAULT_CODE_MODEL, DEFAULT_DSH_MODEL } from '../../../models/core/domain/models.js';
import {
  type Effort,
  type ExecutionProfile,
  type HarnessCapabilities,
  type HarnessId,
  harnessCapabilities,
  isHarnessDeclared,
} from './execution-profile.js';

// The turn cap of a general-purpose profile is not here: `maxTurns: null` on a `headless` or
// `auto_session` profile means "from the setting" (_plans/agent-run-caps-as-settings.md), in the
// unit its harness counts (`HarnessCapabilities.turnCapUnit`) — `harnesses.headless.maxTurns` /
// `maxToolCalls` for a headless run, `sessions.maxTurns` / `maxToolCalls` for a hosted one, 1000
// each by default. A runaway stop, not a pace: a run it ends is paid for again in full on the
// rerun. The ordinary stops are elsewhere: the rejected-submit ceiling, the activity's timeout
// (`workflow.agentStep.startToCloseTimeoutMs`) and, on a metered route, the key's own spend
// limit. Only a fixed-purpose profile names a number (the intake draft's 1, the golden eval's
// 20), and no setting overrides it.

// ── The profiles ────────────────────────────────────────────────────────────
//
// Each entry is the exact config a seeded Agent row carries.
//
// HEADLESS CLAUDE IS BACK, ON THE SUBSCRIPTION (operator directive,
// 2026-09-29). It was banned (2026-09-10) as the platform's most expensive
// habit: every unattended step drew on the subscription for tens of minutes
// with nobody reading the output. The operator reversed that — Rogo runs for
// its owner alone, on their own Claude plan, which Anthropic's terms allow for
// the unmodified Claude Code binary; the cost is plan quota, not an invoice.
// dsh stays the DEFAULT headless harness (`globalDefaultPolicy`): a headless
// Claude agent works a step only where an assignment names it.
//
// The entries deleted with the ban stay deleted — `headless-claude-sonnet`,
// `headless-claude-sonnet-review`, `headless-claude-sonnet-intake-draft`,
// `headless-claude-sonnet-golden-eval`, `headless-claude-opus-xhigh`. The ones
// below are new, on the 5.5 models; the intake draft and golden-eval callers
// stay on dsh.
//
// EVERY model profile names an effort — there is no "send nothing and let the
// harness decide" state any more. `high` is not an invented number: it is what
// @anthropic-ai/claude-agent-sdk documents as its own default (`'high' — Deep
// reasoning (default)`, EffortLevel in sdk.d.ts), so stating it changes what
// the agents page SHOWS and what the computed name ENDS WITH, not what Claude
// Code actually does. dsh is stated at the same rung — the top one its provider
// route accepts — which for it IS a change: it used to send no
// `reasoning_effort` at all and let the route pick.

const PROFILES: readonly ExecutionProfile[] = Object.freeze<ExecutionProfile[]>([
  // Today's `claude-code-interactive` row. The platform holds the session and
  // the human answers in our UI, so the USD cap is the one that binds — the
  // SDK budget counter is cumulative across a resumed transcript and
  // AgentSessionService does the resume arithmetic.
  Object.freeze({
    id: 'auto-session-claude-sonnet',
    description: 'Claude Code session driven by the platform; the human answers in the Rogo UI.',
    mode: 'auto_session',
    harness: 'claude_code',
    model: DEFAULT_CODE_MODEL,
    effort: 'high',
    maxTurns: null,
    maxBudgetUsd: 10,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: 'subscription',
    contextWindow: null,
  }),
  // The developer runs the harness in their own editor. We hold no session, so
  // we set no permission mode and supply no credential — theirs is the one
  // that runs. The model is still named: it is what the pushed INSTRUCTIONS.md
  // tells them to start (plan Phase 8).
  Object.freeze({
    id: 'user-session-claude',
    description: 'The developer runs Claude Code themselves in their own editor.',
    mode: 'user_session',
    harness: 'claude_code',
    model: DEFAULT_CODE_MODEL,
    effort: 'high',
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: null,
    contextWindow: null,
  }),
  // The reviewing half of the pair above, for exactly the reason the dsh pair
  // has two rows: independence is checked per ROW. `solution_architect` at
  // design depth `full` defaults to a person in their own editor; the L3
  // reviews run headless (panels where the subscription table applies), but a
  // scope can still put a person on one. One row for both would make the L3
  // review of an escalated design structurally impossible — it throws
  // `IndependenceViolationError` before it runs, the gate counts a missing
  // verdict, and the producer is sent round again to hit the same wall until
  // the cycles exhaust.
  //
  // `medium` is what makes the computed name differ (a name reads
  // harness/mode/model/effort); at equal effort the second row is refused as a
  // twin. It is also honest: a reviewer reads, it does not draft.
  Object.freeze({
    id: 'user-session-claude-review',
    description: 'The developer reviews in their own editor — the reviewing half of the pair.',
    mode: 'user_session',
    harness: 'claude_code',
    model: DEFAULT_CODE_MODEL,
    effort: 'medium',
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: null,
    contextWindow: null,
  }),
  // A platform-driven session on the stronger model at raised effort. Nothing
  // resolves to it by default — it is there for the operator override (plan
  // Phase 9), which is the whole point of effort being configuration rather
  // than a constant.
  Object.freeze({
    id: 'auto-session-claude-opus-xhigh',
    description: 'Platform-driven Claude Code session on Opus 5 at xhigh effort.',
    mode: 'auto_session',
    harness: 'claude_code',
    model: 'claude-opus-5',
    effort: 'xhigh',
    maxTurns: null,
    maxBudgetUsd: 10,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: 'subscription',
    contextWindow: null,
  }),
  // ── Fable 5.1 — session-only, assigned nowhere by default ─────────────────
  //
  // Kept so a scope can still put an agent on Fable; no seeded row runs these
  // any more — `cr_intake` and the escalated `solution_architect` moved to
  // Opus 5.5 (_plans/high-level-design/plan.md, Phase 1). Session-only: there
  // is no headless Fable entry.
  Object.freeze({
    id: 'auto-session-claude-fable',
    description: 'Claude Code session on Fable 5.1, platform-driven; the human answers in the UI.',
    mode: 'auto_session',
    harness: 'claude_code',
    model: 'claude-fable-5-1',
    effort: 'high',
    maxTurns: null,
    maxBudgetUsd: 10,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: 'subscription',
    contextWindow: null,
  }),
  Object.freeze({
    id: 'user-session-claude-fable',
    description: 'The developer runs Claude Code on Fable 5.1 themselves in their own editor.',
    mode: 'user_session',
    harness: 'claude_code',
    model: 'claude-fable-5-1',
    effort: 'high',
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: null,
    contextWindow: null,
  }),
  // ── Sonnet 5.5 and Opus 5.5 — every mode ──────────────────────────────────
  //
  // One entry per (mode, model): the agents page offers a model for a mode
  // only when the catalog holds that pair, and the effort is the agent row's
  // own choice. The seeded rows that run them: the intake session
  // (`auto-session-claude-opus-5-5` at `xhigh`), the run conversation (the same
  // profile at `high`), the target chat (the Sonnet medium entry) and the
  // escalated architect's own editor (`user-session-claude-opus-5-5`).
  Object.freeze({
    id: 'auto-session-claude-sonnet-5-5',
    description: 'Claude Code session on Sonnet 5.5, platform-driven; the human answers in the UI.',
    mode: 'auto_session',
    harness: 'claude_code',
    model: 'claude-sonnet-5-5',
    effort: 'high',
    maxTurns: null,
    maxBudgetUsd: 10,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: 'subscription',
    contextWindow: null,
  }),
  Object.freeze({
    id: 'auto-session-claude-opus-5-5',
    description: 'Claude Code session on Opus 5.5, platform-driven; the human answers in the UI.',
    mode: 'auto_session',
    harness: 'claude_code',
    model: 'claude-opus-5-5',
    effort: 'high',
    maxTurns: null,
    maxBudgetUsd: 10,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: 'subscription',
    contextWindow: null,
  }),
  // The default assistant of a target chat (_plans/target-chat-and-attachments.md, 3.3): Sonnet 5.5
  // at medium effort, hosted on the subscription, short turns and a small budget — it drafts a
  // form's fields, not a design.
  Object.freeze({
    id: 'auto-session-claude-sonnet-5-5-medium',
    description:
      'Claude Code session on Sonnet 5.5 at medium effort, platform-driven: the assistant a person talks to beside a form.',
    mode: 'auto_session',
    harness: 'claude_code',
    model: 'claude-sonnet-5-5',
    effort: 'medium',
    maxTurns: null,
    maxBudgetUsd: 2,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: 'subscription',
    contextWindow: null,
  }),
  Object.freeze({
    id: 'user-session-claude-sonnet-5-5',
    description: 'The developer runs Claude Code on Sonnet 5.5 themselves in their own editor.',
    mode: 'user_session',
    harness: 'claude_code',
    model: 'claude-sonnet-5-5',
    effort: 'high',
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: null,
    contextWindow: null,
  }),
  Object.freeze({
    id: 'user-session-claude-opus-5-5',
    description: 'The developer runs Claude Code on Opus 5.5 themselves in their own editor.',
    mode: 'user_session',
    harness: 'claude_code',
    model: 'claude-opus-5-5',
    effort: 'high',
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: null,
    contextWindow: null,
  }),
  // Headless, on the operator's subscription. `maxBudgetUsd` is null: the
  // subscription spends plan quota, not dollars, so the stops are the turn cap
  // (`harnesses.headless.maxTurns`, model turns), the rejected-submit ceiling and the activity's
  // timeout (`workflow.agentStep.startToCloseTimeoutMs`). `taskBudgetTokens` is
  // null for the reason the dsh pair learned the hard way — a cumulative
  // allowance counts cached reads, and a number picked round turns into a wall a
  // real step dies on.
  Object.freeze({
    id: 'headless-claude-sonnet-5-5',
    description: 'Claude Code, headless, Sonnet 5.5 on the subscription — producing half.',
    mode: 'headless',
    harness: 'claude_code',
    model: 'claude-sonnet-5-5',
    effort: 'high',
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: 'bypassPermissions',
    authMode: 'subscription',
    contextWindow: null,
  }),
  // The reviewing half. Independence is checked per agent ROW and a row is
  // unique on its computed name (harness/mode/model/effort), so a producer and
  // a reviewer on one model need different efforts to be two rows at all.
  // `medium` is also honest: a reviewer reads, it does not draft. Same family
  // as the producer, so it reviews at L1/L2 only — L3 demands another lineage.
  Object.freeze({
    id: 'headless-claude-sonnet-5-5-review',
    description:
      'Claude Code, headless, Sonnet 5.5 on the subscription — reviewing half, medium effort.',
    mode: 'headless',
    harness: 'claude_code',
    model: 'claude-sonnet-5-5',
    effort: 'medium',
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: 'bypassPermissions',
    authMode: 'subscription',
    contextWindow: null,
  }),
  Object.freeze({
    id: 'headless-claude-opus-5-5',
    description: 'Claude Code, headless, Opus 5.5 on the subscription — for the hard steps.',
    mode: 'headless',
    harness: 'claude_code',
    model: 'claude-opus-5-5',
    effort: 'high',
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: 'bypassPermissions',
    authMode: 'subscription',
    // Declared for Rogo's own budgeting (the Ask evidence budget,
    // execution-budget.ts), which otherwise assumes 128 000 tokens and refused
    // every prod change_impact ask as context_limit (2026-11-23/24). Claude Code
    // sizes its own context and its launch never reads this. 1M: Opus 5.5's
    // window, and a prod Claude Code turn read 983 580 input tokens (2026-11).
    contextWindow: 1_000_000,
  }),
  // ── Codex over ACP, on the operator's ChatGPT plan ───────────────────────
  //
  // subscription-fallback D2. Codex reads a repository through its shell, and
  // its sandbox cannot start inside the api container, so nothing in it holds
  // a look-only run: on a review it works in its own copy of the worktree, and
  // what it writes there is shown on the step and thrown away
  // (codex-look-only-steps.md). One row produces and reviews. Its cap
  // counts tool calls over ACP, as dsh's does (`harnesses.headless.maxToolCalls`); `maxBudgetUsd` is null — the
  // plan is a quota, not dollars. Models from the spike's catalog (2026-10-03):
  // the plan's own list comes from the backend at login.
  Object.freeze({
    id: 'headless-codex-gpt-6-1-sol',
    description:
      'Codex, headless, GPT-6.1 Sol on the ChatGPT plan — producing, and reviewing in a copy of the worktree.',
    mode: 'headless',
    harness: 'codex',
    model: 'gpt-6.1-sol',
    effort: 'high',
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: 'bypassPermissions',
    authMode: 'subscription',
    // Declared for Rogo's own budgeting, as the Opus profile's above; Codex's
    // launch never reads it. Codex's models_cache.json on prod gives GPT-6.1
    // Sol a 500 000 window at 95% effective, and its sessions run at
    // model_context_window 475 000 (2026-11-30).
    contextWindow: 475_000,
  }),
  Object.freeze({
    id: 'headless-codex-gpt-6-luna',
    description:
      'Codex, headless, GPT-6 Luna on the ChatGPT plan — producing, and reviewing in a copy of the worktree; fast and light.',
    mode: 'headless',
    harness: 'codex',
    model: 'gpt-6-luna',
    effort: 'high',
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: 'bypassPermissions',
    authMode: 'subscription',
    contextWindow: null,
  }),
  // ── Grok Build over ACP, on the operator's SuperGrok plan ─────────────────
  //
  // subscription-fallback D2. A producing and a reviewing half — Grok holds a
  // read-only run by its tool allowlist, so it can review — two rows because
  // independence is checked per row, told apart by effort. Counted in tool
  // calls over ACP; a quota, not dollars.
  Object.freeze({
    id: 'headless-grok-4-6',
    description: 'Grok Build, headless, grok-4.6 on the SuperGrok plan — producing.',
    mode: 'headless',
    harness: 'grok',
    model: 'grok-4.6',
    effort: 'high',
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: 'bypassPermissions',
    authMode: 'subscription',
    contextWindow: null,
  }),
  Object.freeze({
    id: 'headless-grok-4-6-review',
    description:
      'Grok Build, headless, grok-4.6 on the SuperGrok plan — reviewing half, medium effort.',
    mode: 'headless',
    harness: 'grok',
    model: 'grok-4.6',
    effort: 'medium',
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: 'bypassPermissions',
    authMode: 'subscription',
    contextWindow: null,
  }),
  // ── DeepSeek Harness through our bundle ───────────────────────────────────
  //
  // Named after the ROUTE they pin (`ollama/…`), because for dsh the route is
  // the fact: the same model behind OpenRouter is a different, metered profile.
  // `maxBudgetUsd` is null on every one of these and the catalog enforces it —
  // dsh has no price table, and a ceiling nothing measures is a fiction.
  // The cap counts the run's tool calls over ACP (the shared runner cancels at the cap) —
  // `turnCapUnit: 'tool_calls'`, so it reads `harnesses.headless.maxToolCalls`, not the model-turn
  // setting Claude reads.
  Object.freeze({
    id: 'headless-dsh-qwen3-coder',
    description: 'DeepSeek Harness, headless, Qwen3 Coder 30B on ml01 — producing half.',
    mode: 'headless',
    harness: 'dsh',
    model: DEFAULT_DSH_MODEL,
    effort: 'high',
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: 800_000,
    permissionMode: 'bypassPermissions',
    authMode: 'none',
    contextWindow: 65_536,
  }),
  Object.freeze({
    id: 'headless-dsh-qwen3-coder-review',
    description:
      'DeepSeek Harness, headless, Qwen3 Coder 30B — reviewing half, tighter budget, a different family.',
    mode: 'headless',
    harness: 'dsh',
    model: DEFAULT_DSH_MODEL,
    effort: 'high',
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: 400_000,
    permissionMode: 'bypassPermissions',
    authMode: 'none',
    contextWindow: 65_536,
  }),
  // Qwen3.8 27B on ml01 — the general model (262k context) rather than the
  // coder. The pair the rig's non-interactive activities run on: design,
  // plans, triage and code on the producing half; every review on the other.
  //
  // `taskBudgetTokens` is sized against the WINDOW, not picked round (4a). It
  // is a cumulative token allowance for the whole run, and `totalTokens`
  // counts cached reads — a CR-27 usage record reads 332 input + 27 442
  // cache-read + 628 output = 28 402 for ONE request — so a step working near
  // full context costs about a window per request. The old 200 000 against a
  // 131 072 window was ~1.5 requests' worth for a run allowed 60 tool calls:
  // not a pace, a wall. Sized at window × 12 for a producing half and × 6 for
  // a reviewing one, which is the shape of what the two actually do.
  //
  // It is INERT on dsh today — see the field's note in `execution-profile.ts`.
  // The numbers are right for the day it is honoured; nothing is bounded by
  // them now.
  //
  // The cap is `harnesses.headless.maxToolCalls` — on dsh it counts TOOL CALLS,
  // not turns (4b). It was 60 here and 30 on the reviewing half, each raised
  // after a real step died on it with the work nearly done: at 30 the ledgerly
  // phase (6 steps) finished five and died on the sixth; at 20 an OpenRouter
  // `solution_architect` was cut off still reading. Every such stop bought a
  // full rerun, so the ceiling is now a runaway stop only.
  Object.freeze({
    id: 'headless-dsh-qwen3-8',
    description: 'DeepSeek Harness, headless, Qwen3.8 27B on ml01 — producing half.',
    mode: 'headless',
    harness: 'dsh',
    model: 'ollama/qwen3.8:27b',
    effort: 'high',
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: 1_600_000,
    permissionMode: 'bypassPermissions',
    authMode: 'none',
    contextWindow: 131_072,
  }),
  // One-shot draft of a change request from a dropped artifact
  // (`features/intake/draft-from-attachment.routes.ts`). No repository, no worktree, one
  // turn. Named so that route states its config instead of sniffing a
  // credential. Was Claude headless; headless is dsh now.
  Object.freeze({
    id: 'headless-dsh-qwen3-8-intake-draft',
    description: 'One-turn headless draft of a request from a dropped artifact. No repository.',
    mode: 'headless',
    harness: 'dsh',
    model: 'splash/incoai/Qwen3.8-27B-Splash',
    effort: 'high',
    maxTurns: 1,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: 'none',
    contextWindow: 249_849,
  }),
  // The offline golden-eval harness (`infrastructure/agents/eval/`). Its own
  // entry because a sweep runs many cases back to back and wants a tighter
  // turn ceiling than the pipeline's. Was Claude on the metered API key — the
  // one headless caller that billed per token; on dsh it bills nothing, which
  // is the point of moving it.
  Object.freeze({
    id: 'headless-dsh-qwen3-8-golden-eval',
    description:
      'DeepSeek Harness, headless, Qwen3.8 27B on Splash on mac01 — the golden-eval harness.',
    mode: 'headless',
    harness: 'dsh',
    model: 'splash/incoai/Qwen3.8-27B-Splash',
    effort: 'high',
    maxTurns: 20,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: 'bypassPermissions',
    authMode: 'none',
    contextWindow: 249_849,
  }),
  // Qwen3.8 27B on Splash on mac01 (_plans/splash-on-mac01.md), reached over the
  // tailnet — the headless producing default since ml01 went away. The
  // same model as `headless-dsh-qwen3-8` behind a different route, so a
  // different profile. The window is the one Splash reports on `/status` at
  // its `--max-memory 26G` budget — it follows that budget, so a new budget
  // means a new number here. `taskBudgetTokens` is window × 12, the producing
  // half's sizing above (inert on dsh today).
  Object.freeze({
    id: 'headless-dsh-splash-qwen3-8',
    description: 'DeepSeek Harness, headless, Qwen3.8 27B on Splash on mac01 — producing half.',
    mode: 'headless',
    harness: 'dsh',
    model: 'splash/incoai/Qwen3.8-27B-Splash',
    effort: 'high',
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: 3_000_000,
    permissionMode: 'bypassPermissions',
    authMode: 'none',
    contextWindow: 249_849,
  }),
  // The interactive twin: the platform drives a dsh session and the human
  // answers approvals and questions in the Rogo UI (dsh-plugin-harness §3).
  Object.freeze({
    id: 'auto-session-dsh-qwen3-coder',
    description:
      'DeepSeek Harness session driven by the platform; the human answers in the Rogo UI.',
    mode: 'auto_session',
    harness: 'dsh',
    model: DEFAULT_DSH_MODEL,
    effort: 'high',
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: 'none',
    contextWindow: 65_536,
  }),
  // The developer runs `dsh web` in the worktree themselves.
  Object.freeze({
    id: 'user-session-dsh',
    description: 'The developer runs DeepSeek Harness themselves (dsh web) in the worktree.',
    mode: 'user_session',
    harness: 'dsh',
    model: DEFAULT_DSH_MODEL,
    effort: 'high',
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: null,
    contextWindow: 65_536,
  }),
  // ── The OpenRouter headless pair (operator trial) ─────────────────────────
  //
  // `developer` produces on the Qwen, `code_review_l3` reviews on the DeepSeek.
  // Two families because that is what an L3 review costs: the check demands a
  // different model lineage, and the same model on both halves throws before
  // the reviewer runs. Metered, so both budgets are tighter than the ml01 pair
  // — a local GPU bills nothing for a long run and OpenRouter bills every
  // token of it.
  //
  // `maxBudgetUsd` stays null and the catalog enforces it: dsh reports no USD
  // (`usdMetered: false`), and a ceiling nothing measures is a fiction.
  //
  // CORRECTED 2026-09-21 (agent-submit-reliability-and-diagnosis 4a): this
  // used to say the real stop was `taskBudgetTokens` plus a spend limit on the
  // OpenRouter key. The first half was never true. `taskBudgetTokens` is read
  // by `ClaudeAgentSdkRunner` ALONE, and dsh publishes no token-budget config
  // option for `AcpHeadlessRunner` to set — checked against the installed
  // runtime, not assumed. So on this metered route the only stops are
  // `maxTurns`, the rejected-submit ceiling (2b) and the key's own spend
  // limit. Treat the key's limit as the real one until dsh gains a budget.
  Object.freeze({
    id: 'headless-dsh-openrouter-qwen3-8-flash',
    description:
      'DeepSeek Harness, headless, Qwen3.8 Flash via OpenRouter — producing half, metered route.',
    mode: 'headless',
    harness: 'dsh',
    model: 'openrouter/@preset/rogo-qwen3-8-flash',
    effort: 'high',
    // From the setting, as on the ml01 producing half: a developer walks a phase
    // plan step by step and each step costs an edit, a test run and a
    // `report_step`. At 30 the ledgerly phase died on its sixth step with the
    // work on disk and nothing submitted.
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: 1_500_000,
    permissionMode: 'bypassPermissions',
    authMode: 'api_key',
    contextWindow: 256_000,
  }),
  Object.freeze({
    id: 'headless-dsh-openrouter-deepseek-v4-flash-review',
    description:
      'DeepSeek Harness, headless, DeepSeek V4 Flash via OpenRouter — reviewing half, a different family.',
    mode: 'headless',
    harness: 'dsh',
    model: 'openrouter/@preset/rogo-deepseek-v4-flash',
    effort: 'high',
    // 60, like every other headless profile. This cap counts TOOL CALLS, not
    // model turns (execution-profile.ts, "MISNAMED ON dsh"), and 20 is fewer
    // than a step reads before it can say anything: cr:test pins
    // `solution_architect` here as the escalated designer (cr-test.ts), and
    // CR-8 and CR-9 on develop (2026-09-22) were both cancelled at exactly 21
    // calls — 18 reads and 3 globs of the assessment documents and the code
    // map — with zero text and no submit. A review of a CR that touches more
    // than a handful of files reads past 20 the same way.
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: 650_000,
    permissionMode: 'bypassPermissions',
    authMode: 'api_key',
    contextWindow: 163_840,
  }),
  // The agents that run no model at all: `null`, `system`, `human`, and
  // `openai_codex` (registered as a second family for L3, no runner yet). They
  // have no mode because nothing executes a model for them — that is the
  // honest shape, not a placeholder. Their per-agent behaviour still lives in
  // the row's `parameters`, which is not part of a profile.
  Object.freeze({
    id: 'no-model',
    description: 'Runs no model — the Null, system, human and not-yet-runnable agents.',
    mode: null,
    harness: 'none',
    model: null,
    effort: null,
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: null,
    contextWindow: null,
  }),
]);

// ── Validation ──────────────────────────────────────────────────────────────
//
// Split into one function per rule family rather than one long branch: the
// point of the catalog is that these rules are readable, and a reviewer should
// be able to check "what does harness 'none' forbid" without reading the rest.

function assertIdentity(p: ExecutionProfile): void {
  if (p.id.trim().length === 0) throw new Error('An execution profile must have a non-empty id.');
  if (p.description.trim().length === 0) {
    throw new Error(`execution profile '${p.id}': description is empty.`);
  }
}

// harness 'none' = no model runs. Nothing that describes a model run may be set.
function assertNoModelProfile(p: ExecutionProfile): void {
  const where = `execution profile '${p.id}'`;
  const forbidden: readonly (readonly [string, string | null])[] = [
    ['mode', p.mode],
    ['model', p.model],
    ['effort', p.effort],
    ['permissionMode', p.permissionMode],
    ['authMode', p.authMode],
  ];
  for (const [field, value] of forbidden) {
    if (value !== null) {
      throw new Error(
        `${where}: harness 'none' runs no model, so ${field} must be null, got '${value}'.`,
      );
    }
  }
}

// The aliases the Claude SDK resolves at call time. Not a catalog of what may
// run — a list of the four spellings that mean "whatever is current".
const MOVING_ALIASES: ReadonlySet<string> = new Set([
  'sonnet',
  'opus',
  'haiku',
  'claude-sonnet-latest',
]);

// No allow-list of model ids any more. Rogo deals in AGENTS: the row says
// which model it runs, the harness's own configuration says how to reach the
// route, and a model the harness cannot serve fails at the harness naming
// itself. What is still checked is the SHAPE the harness needs — a dsh id
// names its route first (`<provider>/<model>`), and a Claude id never does.
function assertModelShapeForHarness(harness: HarnessId, model: string, where: string): void {
  // A harness pointed at a provider (it declares a model API) names the ROUTE
  // first; one that owns its model access (Claude Code) names the model alone.
  const routed = harnessCapabilities(harness).modelApis.length > 0;
  if (routed && !/^[^/\s]+\/\S+$/.test(model)) {
    throw new Error(
      `${where}: model '${model}' on harness '${harness}' must be '<provider>/<model>' — the id names the ROUTE ` +
        `that serves the model (for example 'openrouter/@preset/rogo-qwen3-8-flash').`,
    );
  }
  // Never a moving alias. An alias resolves inside the SDK and moves under us
  // between releases: the same prompt and the same config hash then name a
  // different model, which makes an effort sweep unattributable and a recorded
  // run unreproducible. Pinning costs one line per model upgrade and buys a run
  // history that means something.
  if (harness === 'claude_code' && MOVING_ALIASES.has(model)) {
    throw new Error(
      `${where}: Claude model '${model}' is an alias that moves between SDK releases — ` +
        `name the pinned id instead (for example '${DEFAULT_CODE_MODEL}').`,
    );
  }
}

function assertModelProfile(p: ExecutionProfile, caps: HarnessCapabilities): void {
  const where = `execution profile '${p.id}'`;
  if (p.mode === null) throw new Error(`${where}: harness '${p.harness}' requires a mode.`);
  if (!caps.modes.includes(p.mode)) {
    throw new Error(
      `${where}: harness '${p.harness}' does not support mode '${p.mode}'. Supported: ${caps.modes.join(', ')}.`,
    );
  }
  if (p.model === null) throw new Error(`${where}: harness '${p.harness}' requires a model.`);
  assertModelShapeForHarness(p.harness, p.model, where);
  assertCredentialRules(p);
  assertAuthModeSupported(p, caps);
  assertBudgetRules(p, caps);
}

// A USD ceiling is only a real cap on a harness that reports USD. Declared on
// the capability rather than branched on here, so a new harness states the
// fact once and the rule stays additive.
function assertBudgetRules(p: ExecutionProfile, caps: HarnessCapabilities): void {
  if (!caps.usdMetered && p.maxBudgetUsd !== null) {
    throw new Error(
      `execution profile '${p.id}': harness '${p.harness}' reports no USD cost — ` +
        `maxBudgetUsd must be null, got ${String(p.maxBudgetUsd)}.`,
    );
  }
}

// A harness authenticates the way it authenticates. Claude Code has the
// operator's subscription only (llm-provider-design D13), so a Claude profile
// on `api_key` is refused here; a local endpoint has no credential, and a keyed
// provider route has only a key. Checked against the declared capability
// rather than hardcoded here, so adding a harness stays additive (OCP).
function assertAuthModeSupported(p: ExecutionProfile, caps: HarnessCapabilities): void {
  if (p.authMode === null) return;
  if (!caps.authModes.includes(p.authMode)) {
    throw new Error(
      `execution profile '${p.id}': harness '${p.harness}' cannot authenticate with authMode ` +
        `'${p.authMode}'. Supported: ${caps.authModes.join(', ') || '(none)'}.`,
    );
  }
}

// `user_session` means the developer's own harness and the developer's own
// credential. Naming a permission mode or an auth mode there would claim
// control the platform does not have. Every other mode runs on OUR credential,
// so it states which one — the rule `authMode` already follows on the agent row.
function assertCredentialRules(p: ExecutionProfile): void {
  const where = `execution profile '${p.id}'`;
  if (p.mode === 'user_session') {
    if (p.permissionMode !== null) {
      throw new Error(
        `${where}: mode 'user_session' does not hold the session — permissionMode must be null.`,
      );
    }
    if (p.authMode !== null) {
      throw new Error(
        `${where}: mode 'user_session' uses the developer's own credential — authMode must be null.`,
      );
    }
    return;
  }
  if (p.authMode === null) {
    throw new Error(
      `${where}: mode '${String(p.mode)}' runs on our credential — authMode must be set.`,
    );
  }
}

// A harness that runs a model is ALWAYS told how hard to think. The old
// nullable state ("send nothing, let the harness decide") is gone: it made the
// answer to "how hard does this agent think" invisible — a blank grid cell and
// a name missing its last segment — and it was never actually an absence, just
// an unstated value. Enforced here so a new catalog entry cannot reintroduce it.
function assertEffort(p: ExecutionProfile, caps: HarnessCapabilities): void {
  if (p.effort === null) {
    if (caps.efforts.length === 0) return;
    throw new Error(
      `execution profile '${p.id}': harness '${p.harness}' runs a model, so it must name an ` +
        `effort. Pick one of: ${caps.efforts.join(', ')}.`,
    );
  }
  if (!caps.efforts.includes(p.effort)) {
    throw new Error(
      `execution profile '${p.id}': harness '${p.harness}' cannot express effort '${p.effort}'. Supported: ${caps.efforts.join(', ') || '(none)'}.`,
    );
  }
}

function assertCaps(p: ExecutionProfile): void {
  const where = `execution profile '${p.id}'`;
  // A headless or hosted run always has a runaway stop. A profile with no cap of
  // its own reads the setting in its harness's unit
  // (_plans/agent-run-caps-as-settings.md 3.1), so that harness must count one:
  // a `turnCapUnit` of null would leave the run unbounded.
  if (
    (p.mode === 'headless' || p.mode === 'auto_session') &&
    p.maxTurns === null &&
    harnessCapabilities(p.harness).turnCapUnit === null
  ) {
    throw new Error(
      `${where}: mode '${p.mode}' needs a turn cap — harness '${p.harness}' counts no unit, ` +
        'so maxTurns must be set.',
    );
  }
  const counts: readonly (readonly [string, number | null])[] = [
    ['maxTurns', p.maxTurns],
    ['taskBudgetTokens', p.taskBudgetTokens],
  ];
  for (const [field, value] of counts) {
    if (value !== null && (!Number.isInteger(value) || value <= 0)) {
      throw new Error(`${where}: ${field} must be a positive integer, got ${String(value)}.`);
    }
  }
  if (p.maxBudgetUsd !== null && p.maxBudgetUsd <= 0) {
    throw new Error(`${where}: maxBudgetUsd must be positive, got ${String(p.maxBudgetUsd)}.`);
  }
}

// Every rule an entry has to satisfy, in one place. Exported so the unit suite
// can run it against hand-built entries as well as the shipped catalog.
export function assertValidProfile(p: ExecutionProfile): void {
  assertIdentity(p);
  if (!isHarnessDeclared(p.harness)) {
    throw new Error(
      `execution profile '${p.id}': harness '${p.harness}' has no declared capabilities.`,
    );
  }
  const caps = harnessCapabilities(p.harness);
  if (p.harness === 'none') assertNoModelProfile(p);
  else assertModelProfile(p, caps);
  assertEffort(p, caps);
  assertCaps(p);
}

export function assertCatalogConsistent(profiles: readonly ExecutionProfile[]): void {
  const seen = new Set<string>();
  for (const p of profiles) {
    if (seen.has(p.id)) throw new Error(`Duplicate execution profile id '${p.id}'.`);
    seen.add(p.id);
    assertValidProfile(p);
  }
}

// Runs at import. The catalog is code, so a bad entry is a build-time-shaped
// mistake and should fail like one.
assertCatalogConsistent(PROFILES);

// ── Lookup ──────────────────────────────────────────────────────────────────

const BY_ID: ReadonlyMap<string, ExecutionProfile> = new Map(PROFILES.map((p) => [p.id, p]));

// Throws with the offending id named — there is no default profile, and a
// missing one is a mis-seeded agent row, not something to paper over.
export function executionProfile(id: string): ExecutionProfile {
  const found = BY_ID.get(id);
  if (!found) {
    throw new Error(
      `Unknown execution profile '${id}'. Catalogued: ${[...BY_ID.keys()].join(', ')}`,
    );
  }
  return found;
}

export function isKnownProfile(id: string): boolean {
  return BY_ID.has(id);
}

export function allExecutionProfiles(): readonly ExecutionProfile[] {
  return PROFILES;
}

// Named constants for the profiles code (not an operator) picks.
export const INTAKE_DRAFT_PROFILE = 'headless-dsh-qwen3-8-intake-draft';
// The reading claim verifier's agent (verified-review-cycle 3.2): pinned, and recorded on every
// verdict it gives — GPT-6.1 Sol through Codex on the ChatGPT plan, the profile the retired
// obligation judge resolved (11.4); which family verifies is the admin's setting, never derived
// from the doer's (`review-and-ship.independence.*`). At medium effort, stated as an agent row
// states it, so no profile of its own.
export const CLAIM_VERIFIER_PROFILE = 'headless-codex-gpt-6-1-sol';
export const CLAIM_VERIFIER_EFFORT: Effort = 'medium';
export const GOLDEN_EVAL_PROFILE = 'headless-dsh-qwen3-8-golden-eval';
export const NO_MODEL_PROFILE = 'no-model';
export const DEEPSEEK_R1_PROFILE = 'headless-deepseek-r1-32b';
export const DEEPSEEK_R1_REVIEW_PROFILE = 'headless-deepseek-r1-32b-review';
export const DSH_QWEN_PROFILE = 'headless-dsh-qwen3-coder';
export const DSH_QWEN_REVIEW_PROFILE = 'headless-dsh-qwen3-coder-review';
export const DSH_QWEN_SESSION_PROFILE = 'auto-session-dsh-qwen3-coder';
export const DSH_USER_SESSION_PROFILE = 'user-session-dsh';

// Re-exported so a caller needing the effort vocabulary does not have to know
// which module declares it.
export type { Effort } from './execution-profile.js';
