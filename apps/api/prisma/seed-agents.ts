// The provider, model entry and agent rows the seed writes, as data.
//
// `seed.ts` upserts them; the per-agent resolution spec
// (`test/unit/agent-execution/agent-resolution-snapshot.spec.ts`) resolves every one and states,
// agent by agent, what its harness is given. They live here rather than inline in the seed so the
// spec reads the same rows the database gets without needing a database
// (_plans/llm-provider-design/design.md, D16).

import type { Prisma } from '@prisma/client';
import { EFFORT_RUNGS, type SubscriptionLink, type Wire } from '@rogo/api-schemas';
import { CATALOG_AGENT_IDS } from '../src/agent-execution/core/assignments/global-default-policy.js';
import type { Effort } from '../src/agent-execution/core/domain/execution-profile.js';
import {
  executionProfile,
  NO_MODEL_PROFILE,
} from '../src/agent-execution/core/domain/profile-catalog.js';

import type {
  ModelEntryRecord,
  ProviderKind,
} from '../src/models/core/domain/providers/provider.js';

// The execution profiles the seeded agent rows run. One row per profile an
// agent is actually assigned somewhere — an agent is UNIQUE on its attributes
// (admin-ui-execution-and-defaults Phase 10, operator directive): no second
// "reviewing" row on the same harness/model, and no `rogo` fleet (never
// assigned, gated behind an unset env var).
// The model agents: Opus 5.5 ⇄ GPT-6.3 Astra, each the other's subscription fallback, both at
// medium effort, and GPT-6.3 Astra at low effort for the fast steps.
const HEADLESS_CLAUDE_OPUS_PROFILE = 'headless-claude-opus-5-5';
const HEADLESS_CODEX_GPT_PROFILE = 'headless-codex-gpt-6-3-astra';
// The hosted conversations' one agent: the same Opus 5.5, in a session Rogo hosts — a headless
// agent cannot host a chat (intake, the target chat, a CR's assistant, a run conversation).
const AUTO_SESSION_OPUS_PROFILE = 'auto-session-claude-opus-5-5';

// Which depth scenario the Null agent's canned payloads take. Seeded data,
// never env-sniffed at run time: a hermetic `minimal` run seeds a scoped
// Null variant instead of flipping a global.
const NULL_SCENARIO = 'full';

export interface SeedProvider {
  readonly id: string;
  readonly kind: ProviderKind;
  readonly wire: Wire;
  // Whether it takes a credential (`ROGO_PROVIDER_<ID>_KEY`, D4).
  readonly keyed: boolean;
}

// The entry columns the seed writes on a new row; once it exists, its
// settings and disabled state are the environment's (D15), and what the
// provider publishes it takes is read at boot (plan 5b.3).
export type SeedModelEntry = Omit<ModelEntryRecord, 'disabled' | 'supportedSettings'>;

// The default providers (_plans/llm-provider-design/design.md, D2). No URL: a
// URL is per box, so the seed writes none, and copies a box's
// `ROGO_PROVIDER_<ID>_URL` into a row that has no URL instead. ml01's `ollama`
// has no row: ml01 is gone (D14). `typesafe` is TypeSafe direct, a decision
// model's provider (_plans/jev/jev-pilots-implementation.md 2.7), seeded
// everywhere with no URL: a box without ROGO_PROVIDER_TYPESAFE_URL and _KEY lists
// it, fails nothing and sends nothing through it — production sets neither until
// the data decision is made. The decide uses go through `openrouter` instead
// (_plans/jev/jev-openrouter-and-fallback.md 2.3).
export const SEED_PROVIDERS: readonly SeedProvider[] = [
  { id: 'splash', kind: 'openai_compatible', wire: 'chat_completions', keyed: false },
  { id: 'openrouter', kind: 'openrouter', wire: 'chat_completions', keyed: true },
  { id: 'typesafe', kind: 'typesafe', wire: 'system_one', keyed: true },
];

const SPLASH_QWEN38_ENTRY = '00000000-0000-4000-8000-000000000060';
// The two OpenRouter agent entries keep the ids the retired Preset rows had:
// they are the presets, as entries (D8, D14).
const OR_QWEN_FLASH_ENTRY = '00000000-0000-4000-8000-000000000050';
const OR_DEEPSEEK_V4_ENTRY = '00000000-0000-4000-8000-000000000051';
// Jev 1.13, pinned, on TypeSafe direct (jev 2.7): what production's decide model uses start on
// (jev-openrouter-and-fallback 2.3); off production it can be chosen on the Model uses page.
export const TYPESAFE_JEV_ENTRY = '00000000-0000-4000-8000-000000000070';

// The decision models on OpenRouter (_plans/jev/jev-openrouter-and-fallback.md 2.1): Jev through
// OpenRouter's System One surface, and Mercury Decide and Solar Decide Flash, two vendors' models on
// the same contract, as its fallbacks. Fixed ids (`…0071`–`…0073` are fixture ids in
// `model-uses.int.spec.ts`).
export const OPENROUTER_JEV_ENTRY = '00000000-0000-4000-8000-000000000074';
export const OPENROUTER_MERCURY_DECIDE_ENTRY = '00000000-0000-4000-8000-000000000075';
export const OPENROUTER_SOLAR_DECIDE_FLASH_ENTRY = '00000000-0000-4000-8000-000000000076';

// The default model entries. Each label is the model word its agents were
// named with before entries existed, so no agent is renamed (R27): Splash's
// is its served name, an OpenRouter preset's is the preset's name. All three
// take every effort rung (Splash: R37; OpenRouter's `reasoning.effort`).
export const SEED_MODEL_ENTRIES: readonly SeedModelEntry[] = [
  {
    id: SPLASH_QWEN38_ENTRY,
    providerId: 'splash',
    servedName: 'incoai/Qwen3.8-27B-Splash',
    label: 'incoai/Qwen3.8-27B-Splash',
    family: 'qwen',
    contextWindow: 249_849,
    levels: EFFORT_RUNGS,
    wire: null,
    preset: null,
    // Qwen's recommended sampling for thinking mode (`_docs/model-settings.md`,
    // plan 5b.6); migration `20261002610000_splash_entry_sampling` gives it to
    // a row seeded before.
    settings: { body: { temperature: 1, top_p: 0.95, top_k: 20 } },
  },
  {
    id: OR_QWEN_FLASH_ENTRY,
    providerId: 'openrouter',
    servedName: '@preset/rogo-qwen3-8-flash',
    label: 'qwen3-8-flash',
    family: 'qwen',
    contextWindow: 256_000,
    levels: EFFORT_RUNGS,
    wire: null,
    // The chain as it stood on OpenRouter on 2026-10-02 (version 1), with
    // Qwen's recommended sampling for thinking mode (`_docs/model-settings.md`):
    // one set for the chain, top_k as two of its three models take it.
    preset: {
      slug: 'rogo-qwen3-8-flash',
      models: ['qwen/qwen3.8-flash', 'qwen/qwen3-coder-next', 'qwen/qwen3.8-27b'],
      parameters: { temperature: 1, top_p: 0.95, top_k: 20 },
    },
    // Its sampling is the preset's parameters, which OpenRouter applies.
    settings: {},
  },
  {
    id: OR_DEEPSEEK_V4_ENTRY,
    providerId: 'openrouter',
    servedName: '@preset/rogo-deepseek-v4-flash',
    label: 'deepseek-v4-flash',
    family: 'deepseek',
    contextWindow: 163_840,
    levels: EFFORT_RUNGS,
    wire: null,
    preset: {
      slug: 'rogo-deepseek-v4-flash',
      models: [
        'deepseek/deepseek-v4-flash-0731',
        'deepseek/deepseek-v4-flash',
        'deepseek/deepseek-v3.2',
      ],
      parameters: {},
    },
    settings: {},
  },
  // Jev on TypeSafe direct (jev 2.7): no effort and no request setting — its kind builds no format.
  // Its window is the API's per-request cap (https://docs.typesafe.ai/models).
  {
    id: TYPESAFE_JEV_ENTRY,
    providerId: 'typesafe',
    servedName: 'jev-1.13.0',
    label: 'jev-1.13.0',
    family: 'jev',
    contextWindow: 64_000,
    levels: [],
    wire: null,
    preset: null,
    settings: {},
  },
];

// The OpenRouter decision entries (2.1): wire `system_one` on the `openrouter` provider, so each
// answers only where `ROGO_PROVIDER_OPENROUTER_KEY` is set. No effort, no preset, no request
// setting: a decision wire takes none. Each window is what OpenRouter lists for it on 2026-10-09
// (`/api/v1/models/<id>/endpoints`); Jev's is its `max_prompt_tokens`, 32,000, under its 64,000
// context, and Decide caps a request at it (2.2). Seeded in every environment, production included.
const OPENROUTER_DECISION_ENTRIES: readonly SeedModelEntry[] = [
  {
    id: OPENROUTER_JEV_ENTRY,
    providerId: 'openrouter',
    servedName: 'typesafe/jev-1.13',
    label: 'typesafe/jev-1.13',
    family: 'jev',
    contextWindow: 32_000,
    levels: [],
    wire: 'system_one',
    preset: null,
    settings: {},
  },
  {
    id: OPENROUTER_MERCURY_DECIDE_ENTRY,
    providerId: 'openrouter',
    servedName: 'inception/mercury-decide',
    label: 'inception/mercury-decide',
    family: 'mercury',
    contextWindow: 65_536,
    levels: [],
    wire: 'system_one',
    preset: null,
    settings: {},
  },
  {
    id: OPENROUTER_SOLAR_DECIDE_FLASH_ENTRY,
    providerId: 'openrouter',
    servedName: 'upstage/solar-decide-flash',
    label: 'upstage/solar-decide-flash',
    family: 'solar',
    contextWindow: 524_288,
    levels: [],
    wire: 'system_one',
    preset: null,
    settings: {},
  },
];

// The model entries the seed writes (_plans/jev/jev-openrouter-and-fallback.md 0.2), the same in
// every environment: today's and the OpenRouter decision entries (2.1). Every reader in `seed.ts`
// takes its entries from here, so a boot's entry writes, its preset sync and its catalogue read
// agree on one set.
export function seedModelEntries(): readonly SeedModelEntry[] {
  return [...SEED_MODEL_ENTRIES, ...OPENROUTER_DECISION_ENTRIES];
}

export interface SeedAgent {
  // Fixed, so re-seeding is idempotent and `activity_records.agent_id` keeps
  // pointing at the same row.
  readonly id: string;
  readonly type: 'model' | 'null' | 'system' | 'human';
  // The model's lineage. Null when no model runs: an unknown lineage never
  // satisfies an L3 independence requirement, which is the honest answer.
  readonly family: string | null;
  readonly description: string;
  // The catalog profile the row's harness/model/mode/effort/caps are copied
  // from, once, when it is seeded.
  readonly profile: string;
  // The model entry a routed agent runs; null for Claude, for the agents that
  // run no model, and for the retired ml01 row (D4, D14). Its key is the
  // profile's model (a test holds the two together).
  readonly modelEntryId: string | null;
  // A USD ceiling per run over the profile's (D9, Phase 4c): set high on the
  // metered agents, a guard against a runaway run and not a cost control.
  readonly maxBudgetUsd?: number;
  // The effort the row runs at, over the profile's.
  readonly effort?: Effort;
  // The subscription chain (_plans/subscription-fallback/design.md, D4): at
  // most two `{profile, effort}` links after the row's own. Left out: the seed
  // never writes the column, so a chain an operator put on the row stays.
  readonly subscriptionFallbacks?: readonly SubscriptionLink[];
  readonly configuration: { parameters?: Record<string, unknown> };
}

// harness/model/mode/effort/caps are the agent row's own columns, resolved
// from the named catalog profile at seed time, once. An agent has NO `name`
// column — its name is computed on read from these attributes.
// What the seed writes for an agent: its profile's fields, with the agent's
// own effort, ceiling and chain over the profile's where it states them.
export function seedAgentFields(seed: SeedAgent) {
  return {
    ...agentProfileFields(seed.profile),
    ...(seed.effort !== undefined && { effort: seed.effort }),
    ...(seed.maxBudgetUsd !== undefined && { maxBudgetUsd: seed.maxBudgetUsd }),
    ...(seed.subscriptionFallbacks !== undefined && {
      subscriptionFallbacks: seed.subscriptionFallbacks,
    }),
  };
}

// The seed's write of one agent row, keyed on its fixed id (`seed.ts` runs it for every
// `SEED_AGENTS` row in its one transaction). `update` restates the row's profile, description,
// model entry and configuration — and, for a model row, its type and lineage — so a re-profiled
// row is brought up to date on every boot. The budgets (`maxBudgetUsd`, `taskBudgetTokens`) are in
// `create` only: written when the row is made and never again, so an operator's budget edit on a
// seeded agent survives a boot (_plans/agent-run-caps-as-settings.md 3.2). Its own function so a
// spec can run it over a fake `agent` delegate
// (`test/unit/agent-execution/seed-agent-upsert.spec.ts`).
export async function upsertSeedAgent(
  db: Pick<Prisma.TransactionClient, 'agent'>,
  a: SeedAgent,
): Promise<void> {
  const { maxBudgetUsd, taskBudgetTokens, ...profileFields } = seedAgentFields(a);
  const configuration = a.configuration as Prisma.InputJsonValue;
  await db.agent.upsert({
    where: { id: a.id },
    update: {
      ...(a.type === 'model' && { type: a.type, family: a.family }),
      description: a.description,
      ...profileFields,
      modelEntryId: a.modelEntryId,
      configuration,
    },
    create: {
      id: a.id,
      type: a.type,
      ...(a.family !== null && { family: a.family }),
      description: a.description,
      ...profileFields,
      maxBudgetUsd,
      taskBudgetTokens,
      modelEntryId: a.modelEntryId,
      configuration,
    },
  });
}

export function agentProfileFields(profileId: string) {
  const p = executionProfile(profileId);
  return {
    harness: p.harness,
    model: p.model,
    mode: p.mode,
    effort: p.effort,
    maxBudgetUsd: p.maxBudgetUsd,
    taskBudgetTokens: p.taskBudgetTokens,
    permissionMode: p.permissionMode,
    authMode: p.authMode,
    contextWindow: p.contextWindow,
  };
}

// In the order the seed writes them. One row per distinct set of attributes —
// nothing else identifies an agent.
export const SEED_AGENTS: readonly SeedAgent[] = [
  {
    id: CATALOG_AGENT_IDS.nullAgent,
    type: 'null',
    family: null,
    description:
      'Auto-approve, no-op agent. Used for end-to-end pipeline tests before real agents land.',
    profile: NO_MODEL_PROFILE,
    modelEntryId: null,
    // Which canned payload a STRUCTURED activity produces (design-stage
    // §1.6). Explicit and seeded: the depth the hermetic pipeline exercises
    // is a property of the fixture, never something the code infers.
    configuration: { parameters: { nullScenario: NULL_SCENARIO } },
  },
  // Phase 8 — the deterministic `system` agent (the sibling of `null`).
  // Unconditional — system activities need no LLM credential.
  {
    id: CATALOG_AGENT_IDS.system,
    type: 'system',
    family: null,
    description: 'Deterministic system activities — verify, commit, close, merge.',
    profile: NO_MODEL_PROFILE,
    modelEntryId: null,
    configuration: {},
  },
  {
    id: CATALOG_AGENT_IDS.human,
    type: 'human',
    // A person is not a model, and claiming a lineage for one would let an L3
    // check compare something that does not exist.
    family: null,
    description: 'A person performs the activity and resolves the ticket in the UI.',
    profile: NO_MODEL_PROFILE,
    modelEntryId: null,
    configuration: { parameters: {} },
  },
  // The Claude ⇄ GPT pair (claude-gpt-assignments-everywhere.md): Opus 5.5 medium and GPT-6.3
  // Astra medium, one agent on each subscription, each falling back to the other's, so a plan that
  // runs out moves the step to the other vendor. The only two agents the subscription table
  // assigns (`subscription-chain-policy.ts`), per repository where an environment switches it on
  // (ROGO_SEED_SUBSCRIPTION_ASSIGNMENTS).
  {
    id: CATALOG_AGENT_IDS.claudeChain,
    type: 'model',
    family: 'anthropic',
    description:
      'Claude Code on Opus 5.5, headless, on the subscription — falls back to Codex on GPT-6.3 Astra.',
    profile: HEADLESS_CLAUDE_OPUS_PROFILE,
    modelEntryId: null,
    effort: 'medium',
    subscriptionFallbacks: [{ profile: HEADLESS_CODEX_GPT_PROFILE, effort: 'medium' }],
    configuration: { parameters: {} },
  },
  {
    id: CATALOG_AGENT_IDS.gptChain,
    type: 'model',
    family: 'openai',
    description:
      'Codex on GPT-6.3 Astra, headless, on the ChatGPT plan — falls back to Claude Code on Opus 5.5.',
    profile: HEADLESS_CODEX_GPT_PROFILE,
    modelEntryId: null,
    effort: 'medium',
    subscriptionFallbacks: [{ profile: HEADLESS_CLAUDE_OPUS_PROFILE, effort: 'medium' }],
    configuration: { parameters: {} },
  },
  {
    id: CATALOG_AGENT_IDS.gptFast,
    type: 'model',
    family: 'openai',
    description:
      'Codex on GPT-6.3 Astra at low effort, headless, on the ChatGPT plan, for the fast steps — falls back to Claude Code on Opus 5.5.',
    profile: HEADLESS_CODEX_GPT_PROFILE,
    modelEntryId: null,
    effort: 'low',
    subscriptionFallbacks: [{ profile: HEADLESS_CLAUDE_OPUS_PROFILE, effort: 'medium' }],
    configuration: { parameters: {} },
  },
  // The hosted conversations (intake, the target chat, a CR's assistant, a run conversation) on
  // Opus 5.5 in a session Rogo hosts; the person answers in the Rogo UI.
  {
    id: CATALOG_AGENT_IDS.runConversation,
    type: 'model',
    family: 'anthropic',
    description:
      'Claude Code session on Opus 5.5 that Rogo hosts, for the conversations a person has in the Rogo UI.',
    profile: AUTO_SESSION_OPUS_PROFILE,
    modelEntryId: null,
    configuration: { parameters: {} },
  },
];
