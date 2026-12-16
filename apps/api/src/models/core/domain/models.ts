// The default model ids — the ones code picks when no agent row names one.
//
// Never the `sonnet` / `opus` / `haiku` aliases. An alias resolves inside the
// SDK and moves under us between releases: the same prompt and the same config
// hash then name a different model, which makes an effort sweep unattributable
// and a recorded run unreproducible. Pinning costs one line per model upgrade
// and buys a run history that means something.
//
// This file used to hold a CATALOG as well — every model id the platform was
// allowed to run, each with its harness, route and family. It is gone
// (_plans/openrouter-presets.md). Rogo deals in AGENTS: the agent row says
// which model it runs, how big that model's window is and what family it
// belongs to, and the harness's own configuration says how to reach the route.
// A list in code beside those two said the same thing a third time, so adding
// a model meant editing code and an id could be right in one place and wrong
// in another. What the allow-list protected against — a model nobody wired up
// running silently — the harness still refuses on its own: dsh is handed one
// model per run and answers `UNKNOWN_MODEL` for anything else.
//
// A leaf module on purpose — env.ts and the agents both read it, and importing
// env.ts for a string would drag full environment validation into unit tests.

// The Claude SESSION profiles (auto_session, user_session) when the Agent row
// leaves `model` null. The headless Claude profiles name their model outright,
// so none of them defaults through here.
export const DEFAULT_CODE_MODEL = 'claude-sonnet-5';
// Cheap judges: the consistency oracle and the golden-eval grader.
export const DEFAULT_JUDGE_MODEL = 'claude-haiku-4-5-20251001';
// On-call triage's LLM verdict — stronger than the judges by design.
export const DEFAULT_TRIAGE_MODEL = 'claude-sonnet-5';

// The default model for the `dsh` harness. A dsh id is
// `<provider>/<model as the route serves it>`: a profile names the ROUTE, and
// two routes serving the same weights are different facts (one unauthenticated
// on ml01, one metered through OpenRouter).
export const DEFAULT_DSH_MODEL = 'ollama/qwen3-coder:30b';
