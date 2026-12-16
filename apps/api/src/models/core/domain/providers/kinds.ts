// What each provider kind is, declared once (_plans/llm-provider-design/design.md,
// D1, D5, D6) — the way `execution-profile.ts` declares what each harness can do.
// A harness reads these facts off a route and translates them; nothing outside
// a kind's declaration says how a provider spells reasoning.
//
// Behaviour that needs I/O — a kind's one-shot client, its cost source, its
// probe — lives under `infrastructure/providers/<kind>/` when it is built.

import {
  EFFORT_RUNGS,
  type Effort,
  type ProviderAccount,
  type ProviderKind,
  providerKindSchema,
  type SettingDeclaration,
  type SettingType,
  type Wire,
} from '@rogo/api-schemas';

// How a provider is told how hard to think, in harness-neutral words:
//
//   reasoning_effort      — `reasoning_effort: <level>` (Chat Completions;
//                           Splash, vLLM). Splash reasons when it is absent, so
//                           it is always sent (R37).
//   openrouter_reasoning  — `reasoning: { effort: <level> }` (OpenRouter).
//   qwen_thinking         — `enable_thinking: <bool>` (Alibaba Cloud Model
//                           Studio's Qwen): `none` is off, any other rung on.
//   responses_effort      — `reasoning: { effort: <level> }` (Responses).
//                           Splash thinks when it is absent, so `none` is sent.
//   adaptive_thinking     — `thinking: { type: disabled }` for `none`, else
//                           `thinking: { type: adaptive }` and
//                           `output_config: { effort: <level> }` (Anthropic
//                           Messages). Thinking is off when it is absent.
export type ReasoningStyle =
  | 'reasoning_effort'
  | 'openrouter_reasoning'
  | 'qwen_thinking'
  | 'responses_effort'
  | 'adaptive_thinking';

// What a kind takes on one request format (plan 5b.2): how it is told how hard
// to think there, and every request setting its providers take there, typed.
// Both are facts of kind × format, not of the kind: the same provider spells
// them differently on another format (Phase 6).
export interface KindFormat {
  readonly reasoning: ReasoningStyle;
  readonly settings: readonly SettingDeclaration[];
  // The efforts the format can say, when not every rung (plan 6.2: Anthropic
  // Messages' `output_config.effort` has no `minimal`). An entry's levels are
  // checked against them, and a route's are cut to them.
  readonly levels?: readonly Effort[];
}

export interface ProviderKindDeclaration {
  readonly kind: ProviderKind;
  readonly displayName: string;
  // The wire a new provider of this kind speaks unless it says otherwise.
  readonly defaultWire: Wire;
  // Whether its entries can be presets, written through its preset API (D8).
  readonly presets: boolean;
  // The account settings it takes (R8), and the headers they become on every
  // request. Never the host: the URL is the provider row's own.
  readonly accountFields: readonly (keyof ProviderAccount)[];
  accountHeaders(account: ProviderAccount): Readonly<Record<string, string>>;
  // Per request format (plan 5b.2, `_docs/model-settings.md`): one provider
  // can speak several, and the names differ. A format not listed is not built
  // for the kind yet: no setting, no reasoning spelling. Never a setting: what
  // a run owns (`model`, `messages`, `tools`, `stream`…, refused by the
  // settings schema) and the fields the reasoning spelling writes from the
  // agent's effort.
  readonly formats: Readonly<Partial<Record<Wire, KindFormat>>>;
  // The decision-model wires its entries can speak (_plans/jev/jev-openrouter-and-fallback.md
  // 1.1). Not a format: a decision model is called by Decide alone, never by a harness or a text
  // consumer, so it has no reasoning spelling, no settings and no levels by construction.
  readonly decisionWires: readonly Wire[];
  // Whether its provider publishes, per model, which settings the model takes
  // (OpenRouter's catalogue `supported_parameters`, plan 5b.3).
  readonly publishesSupported: boolean;
  // How `GET <url>/models` lists its models, for discovery and the readiness
  // probe: `data`, the OpenAI-style `{ data: [{ id, name?, context_length? }] }`;
  // `models`, TypeSafe's `{ models: [{ name, description, release_date }] }`
  // (https://docs.typesafe.ai/models), served at `/v1/models` under a `/v1` URL.
  readonly modelList: 'data' | 'models';
}

function setting(
  key: string,
  type: SettingType,
  range: { min?: number; max?: number; gateway?: boolean } = {},
): SettingDeclaration {
  return Object.freeze({
    key,
    type,
    min: range.min ?? null,
    max: range.max ?? null,
    gateway: range.gateway ?? false,
  });
}

// Splash's set, measured 2026-10-02 (`_docs/model-settings.md`): it answers
// 400 to `min_p`, `presence_penalty` and `frequency_penalty`. `top_k` -1 is
// "off", as vLLM spells it.
const OPENAI_COMPATIBLE_CHAT: readonly SettingDeclaration[] = Object.freeze([
  setting('temperature', 'number', { min: 0, max: 2 }),
  setting('top_p', 'number', { min: 0, max: 1 }),
  setting('top_k', 'integer', { min: -1 }),
  setting('seed', 'integer'),
  setting('stop', 'string_list'),
  setting('max_tokens', 'integer', { min: 1 }),
]);

// OpenRouter's chat API. `provider` is its routing object: the gateway's,
// never narrowed by a model (plan 5b.3). `reasoning` is the effort's.
const OPENROUTER_CHAT: readonly SettingDeclaration[] = Object.freeze([
  setting('temperature', 'number', { min: 0, max: 2 }),
  setting('top_p', 'number', { min: 0, max: 1 }),
  setting('top_k', 'integer', { min: 0 }),
  setting('min_p', 'number', { min: 0, max: 1 }),
  setting('top_a', 'number', { min: 0, max: 1 }),
  setting('frequency_penalty', 'number', { min: -2, max: 2 }),
  setting('presence_penalty', 'number', { min: -2, max: 2 }),
  setting('repetition_penalty', 'number', { min: 0, max: 2 }),
  setting('seed', 'integer'),
  setting('stop', 'string_list'),
  setting('max_tokens', 'integer', { min: 1 }),
  setting('parallel_tool_calls', 'boolean'),
  setting('provider', 'object', { gateway: true }),
]);

// Model Studio's chat parameters in its OpenAI-compatible mode.
// `enable_thinking` is the effort's (`qwen_thinking`); `thinking_budget` is a
// setting of its own — the effort only switches thinking on or off.
const ALIBABA_CHAT: readonly SettingDeclaration[] = Object.freeze([
  setting('temperature', 'number', { min: 0, max: 2 }),
  setting('top_p', 'number', { min: 0, max: 1 }),
  setting('top_k', 'integer', { min: 0 }),
  setting('presence_penalty', 'number', { min: -2, max: 2 }),
  setting('repetition_penalty', 'number', { min: 0 }),
  setting('seed', 'integer'),
  setting('stop', 'string_list'),
  setting('max_tokens', 'integer', { min: 1 }),
  setting('parallel_tool_calls', 'boolean'),
  setting('thinking_budget', 'integer', { min: 1 }),
  setting('preserve_thinking', 'boolean'),
]);

// Splash's Responses set, measured 2026-10-02: the cap is `max_output_tokens`
// (`max_tokens` is ignored there), `stop` takes at most four. It accepts and
// ignores `min_p` and the penalties, so they are not declared.
const OPENAI_COMPATIBLE_RESPONSES: readonly SettingDeclaration[] = Object.freeze([
  setting('temperature', 'number', { min: 0, max: 2 }),
  setting('top_p', 'number', { min: 0, max: 1 }),
  setting('top_k', 'integer', { min: -1 }),
  setting('seed', 'integer'),
  setting('stop', 'string_list'),
  setting('max_output_tokens', 'integer', { min: 1 }),
]);

// Splash's Anthropic Messages set, measured 2026-10-02: `stop_sequences`, not
// `stop`; `max_tokens` is required, and the harness always sends one.
const OPENAI_COMPATIBLE_MESSAGES: readonly SettingDeclaration[] = Object.freeze([
  setting('temperature', 'number', { min: 0, max: 1 }),
  setting('top_p', 'number', { min: 0, max: 1 }),
  setting('top_k', 'integer', { min: -1 }),
  setting('seed', 'integer'),
  setting('stop_sequences', 'string_list'),
  setting('max_tokens', 'integer', { min: 1 }),
]);

// `output_config.effort` takes `low` … `max`; `none` is thinking disabled.
const ADAPTIVE_LEVELS: readonly Effort[] = Object.freeze(
  EFFORT_RUNGS.filter((level) => level !== 'minimal'),
);

// Ollama's OpenAI-compatible endpoint (v0.35.0): it drops `top_k`, `min_p` and
// `max_completion_tokens` without a word, so they are not declared.
const OLLAMA_CHAT: readonly SettingDeclaration[] = Object.freeze([
  setting('temperature', 'number', { min: 0, max: 2 }),
  setting('top_p', 'number', { min: 0, max: 1 }),
  setting('seed', 'integer'),
  setting('stop', 'string_list'),
  setting('max_tokens', 'integer', { min: 1 }),
  setting('frequency_penalty', 'number', { min: -2, max: 2 }),
  setting('presence_penalty', 'number', { min: -2, max: 2 }),
]);

const NO_ACCOUNT: Pick<ProviderKindDeclaration, 'accountFields' | 'accountHeaders'> = {
  accountFields: [],
  accountHeaders: () => ({}),
};

const DECLARATIONS: readonly ProviderKindDeclaration[] = Object.freeze<ProviderKindDeclaration[]>([
  Object.freeze({
    kind: 'openai_compatible',
    displayName: 'OpenAI-compatible',
    defaultWire: 'chat_completions',
    presets: false,
    ...NO_ACCOUNT,
    // Splash speaks all three (plan 6.0–6.2); its sets are the kind's until
    // another provider of the kind takes different ones (then it splits).
    formats: Object.freeze({
      chat_completions: Object.freeze({
        reasoning: 'reasoning_effort',
        settings: OPENAI_COMPATIBLE_CHAT,
      }),
      responses: Object.freeze({
        reasoning: 'responses_effort',
        settings: OPENAI_COMPATIBLE_RESPONSES,
      }),
      anthropic_messages: Object.freeze({
        reasoning: 'adaptive_thinking',
        settings: OPENAI_COMPATIBLE_MESSAGES,
        levels: ADAPTIVE_LEVELS,
      }),
    }),
    decisionWires: Object.freeze([]),
    publishesSupported: false,
    modelList: 'data',
  }),
  Object.freeze({
    kind: 'openrouter',
    displayName: 'OpenRouter',
    defaultWire: 'chat_completions',
    presets: true,
    ...NO_ACCOUNT,
    formats: Object.freeze({
      chat_completions: Object.freeze({
        reasoning: 'openrouter_reasoning',
        settings: OPENROUTER_CHAT,
      }),
    }),
    decisionWires: Object.freeze(['system_one'] as const),
    publishesSupported: true,
    modelList: 'data',
  }),
  // Alibaba Cloud Model Studio (DashScope) over its OpenAI-compatible mode. A
  // workspace other than the account's default is named per request; the region
  // is the host, so it is the provider's URL, never a setting (R8).
  Object.freeze({
    kind: 'alibaba',
    displayName: 'Alibaba Cloud Model Studio',
    defaultWire: 'chat_completions',
    presets: false,
    accountFields: ['workspace'] as const,
    accountHeaders: (account: ProviderAccount): Readonly<Record<string, string>> =>
      account.workspace === undefined ? {} : { 'X-DashScope-WorkSpace': account.workspace },
    formats: Object.freeze({
      chat_completions: Object.freeze({ reasoning: 'qwen_thinking', settings: ALIBABA_CHAT }),
    }),
    decisionWires: Object.freeze([]),
    publishesSupported: false,
    modelList: 'data',
  }),
  // Ollama over its OpenAI-compatible endpoint (D1, plan 6.3). A missing effort
  // means thinking on, so `none` is always sent (R21); it folds `minimal` to
  // `low` and `xhigh` to `max` itself. Its window is `num_ctx`, read from its
  // own `/api/show` (`infrastructure/providers/ollama/`), not from `/models`.
  Object.freeze({
    kind: 'ollama',
    displayName: 'Ollama',
    defaultWire: 'chat_completions',
    presets: false,
    ...NO_ACCOUNT,
    formats: Object.freeze({
      chat_completions: Object.freeze({ reasoning: 'reasoning_effort', settings: OLLAMA_CHAT }),
    }),
    decisionWires: Object.freeze([]),
    publishesSupported: false,
    modelList: 'data',
  }),
  // TypeSafe (_plans/jev/jev-pilots-implementation.md 2.1): a decision model's
  // provider, Jev, over its System One API (`POST <url>/systemone`, the URL ending
  // in `/v1`). It is called only by Decide, never by a harness or a text consumer,
  // so it takes no request settings and no effort: no format is built, and its one
  // wire is its default. The key is a bearer token.
  Object.freeze({
    kind: 'typesafe',
    displayName: 'TypeSafe',
    defaultWire: 'system_one',
    presets: false,
    ...NO_ACCOUNT,
    formats: Object.freeze({}),
    decisionWires: Object.freeze(['system_one'] as const),
    publishesSupported: false,
    modelList: 'models',
  }),
]);

const BY_KIND: ReadonlyMap<ProviderKind, ProviderKindDeclaration> = new Map(
  DECLARATIONS.map((d) => [d.kind, d]),
);

// Every member of the kind set has a declaration — checked once, at import.
for (const kind of providerKindSchema.options) {
  if (!BY_KIND.has(kind)) {
    throw new Error(
      `provider kind '${kind}' is in providerKindSchema (@rogo/api-schemas) but has no declaration in kinds.ts.`,
    );
  }
}

export function providerKind(kind: ProviderKind): ProviderKindDeclaration {
  const found = BY_KIND.get(kind);
  if (found === undefined) throw new Error(`No declaration for provider kind '${kind}'.`);
  return found;
}

// What a kind takes on a format, or null when the format is not built for it.
export function kindFormat(kind: ProviderKind, wire: Wire): KindFormat | null {
  return new Map(Object.entries(providerKind(kind).formats)).get(wire) ?? null;
}

// The efforts a kind's format can say: every rung unless it says fewer.
export function formatLevels(kind: ProviderKind, wire: Wire): readonly Effort[] {
  return kindFormat(kind, wire)?.levels ?? EFFORT_RUNGS;
}
