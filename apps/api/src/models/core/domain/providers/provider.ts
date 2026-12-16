// Providers and model entries (_plans/llm-provider-design/design.md, D1–D3).
//
//   provider kind  — code: how to talk to one family of endpoints.
//   provider       — data: one endpoint of a kind. Its id, kind and URL are a
//                    row (`providers`); its credential is the box's env.
//   model entry    — data: one model on one provider, the name it is served
//                    as, its label, family and window (`model_entries`).
//
// An agent names a model entry. `<provider id>/<served name>` is the entry's
// key from outside the database — what an agent row's `model` already holds,
// and what a one-shot call names (D13). The pair is unique and never changes
// (D15), so the key stays valid however the entry is edited.
//
// Pure: no database, no `process.env`. The registry (`IProviderRegistry`)
// reads the rows; this says what they mean.

import {
  type Effort,
  type EntryPreset,
  type EntrySettings,
  type ProviderAccount,
  type ProviderKind,
  type ProviderSettings,
  providerKindSchema,
  type Wire,
} from '@rogo/api-schemas';

// One family of endpoints, the set written once in `@rogo/api-schemas`. A new
// kind is one module; a new provider of an existing kind is a row, nothing
// else (D1).
//
//   openai_compatible — `/chat/completions` on a server that is not a gateway:
//                       Splash, vLLM.
//   openrouter        — OpenRouter: a gateway with presets, inline cost and a
//                       charge record per generation.
export type {
  EntryPreset,
  EntrySettings,
  ProviderAccount,
  ProviderKind,
  ProviderSettings,
  Wire,
} from '@rogo/api-schemas';

// The served name a preset entry is asked for by (D8).
export function presetServedName(slug: string): string {
  return `@preset/${slug}`;
}
export const PROVIDER_KINDS: readonly ProviderKind[] = providerKindSchema.options;

export interface ProviderRecord {
  // Lowercase `[a-z0-9_]+`: the id is also the middle of the key variable's
  // name, so it is what an env file can spell. Never changes (D15).
  readonly id: string;
  readonly kind: ProviderKind;
  // The endpoint on THIS box, or null when it has not been set here: a URL is
  // per box, so the seed writes none (D2).
  readonly baseURL: string | null;
  // The wire it speaks unless an entry says otherwise (D6).
  readonly wire: Wire;
  // Whether it takes a credential, `ROGO_PROVIDER_<ID>_KEY` (D4: a routed
  // agent's `authMode` follows it). The key is the env's, never a field.
  readonly keyed: boolean;
  // The account settings its kind takes (R8): Alibaba's workspace.
  readonly account: ProviderAccount;
  // Transport only: its headers, sent on every request (plan 5b.4).
  readonly settings: ProviderSettings;
  // Disabled, never deleted: a run on it is refused (D15).
  readonly disabled: boolean;
}

export interface ModelEntryRecord {
  readonly id: string;
  readonly providerId: string;
  // What the provider serves the model as, exactly (R36): Splash refuses any
  // other name, and an OpenRouter preset is `@preset/<slug>`.
  readonly servedName: string;
  // The model word of every agent on the entry (D12). Seeded labels reproduce
  // the names agents had before entries existed, so no agent is renamed (R27).
  readonly label: string;
  // The model's lineage, never the provider's (R18). Null when unknown, which
  // never satisfies an L3 independence check.
  readonly family: string | null;
  // The window the provider serves, in tokens (R17).
  readonly contextWindow: number | null;
  // The efforts the model takes, lowest first (D5, R16). Empty: not stated,
  // and every rung passes through.
  readonly levels: readonly Effort[];
  // The entry's wire when it is not its provider's (D6).
  readonly wire: Wire | null;
  // The preset this entry is, on a kind that has presets (D8): its slug (the
  // served name is `@preset/<slug>`), its chain and parameters. Null otherwise.
  readonly preset: EntryPreset | null;
  // The request settings sent to the model, each one its kind declares for
  // the entry's format and its model takes (plan 5b); its headers over the
  // provider's.
  readonly settings: EntrySettings;
  // What the provider publishes the model takes of its kind's settings (plan
  // 5b.3), read at save and at boot; null when it publishes nothing.
  readonly supportedSettings: readonly string[] | null;
  readonly disabled: boolean;
}

export const PROVIDER_ID = /^[a-z0-9_]+$/;

// The variable holding a provider's credential. Derived from its id, never
// stored and never chosen (D2): a row cannot point a run at another variable.
export function providerKeyEnv(id: string): string {
  return `ROGO_PROVIDER_${id.toUpperCase()}_KEY`;
}

// The variable holding a key for a provider's account API, when its inference
// key cannot write there: OpenRouter's presets (D8). Read only by the preset
// adapter, which falls back to `providerKeyEnv` when it is unset or empty. Its
// name matches the `ROGO_PROVIDER_*_KEY` family below, so dsh, which strips the
// family from its child and sets back only its route's own key, never hands it
// to a run. A Claude Code child inherits it, as it inherits every provider key
// today (implementation-plan review, Critical 2).
export function providerManagementKeyEnv(id: string): string {
  return `ROGO_PROVIDER_${id.toUpperCase()}_MANAGEMENT_KEY`;
}

const KEY_VAR = /^ROGO_PROVIDER_[A-Z0-9_]+_KEY$/;

// Every credential variable of the family present in `env`, by name. A
// harness strips ALL of them from a child's environment and sets back exactly
// the one its route names, so a run can never pick a credential by precedence.
export function providerKeyEnvsIn(env: NodeJS.ProcessEnv): string[] {
  return Object.keys(env).filter((name) => KEY_VAR.test(name));
}

export interface ModelRef {
  readonly providerId: string;
  readonly servedName: string;
}

// `<provider id>/<served name>`, split on the FIRST slash only: the provider
// is one segment, the served name may hold more (`@preset/rogo-qwen3-8-flash`,
// `incoai/Qwen3.8-27B-Splash`). Null for an id that names no provider (every
// Claude model).
export function splitModelRef(model: string): ModelRef | null {
  const cut = model.indexOf('/');
  if (cut <= 0 || cut === model.length - 1) return null;
  return { providerId: model.slice(0, cut), servedName: model.slice(cut + 1) };
}

export function modelRefOf(entry: Pick<ModelEntryRecord, 'providerId' | 'servedName'>): string {
  return `${entry.providerId}/${entry.servedName}`;
}

const URL_VAR = /^ROGO_PROVIDER_([A-Z0-9_]+)_URL$/;

// An endpoint is reached over HTTP; `new URL` alone would accept `ml01:11434`
// as scheme `ml01:`.
export function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    // silent-catch-ok: URL parse predicate — not a URL is not an http one
    return false;
  }
}

// The `ROGO_PROVIDER_<ID>_URL` values a box's env declares, by provider id.
// Read once, by the seed, to copy a URL into a provider row that has none
// (D2, D14); after that the row holds it and the env value is not read. An
// empty value is "not set"; a malformed one is a mistake worth naming.
export function envProviderUrls(env: NodeJS.ProcessEnv): ReadonlyMap<string, string> {
  const urls = new Map<string, string>();
  for (const [name, value] of Object.entries(env)) {
    const upper = URL_VAR.exec(name)?.[1];
    if (upper === undefined) continue;
    const url = (value ?? '').trim();
    if (url.length === 0) continue;
    if (!isHttpUrl(url)) throw new Error(`${name}='${url}' is not an http(s) URL.`);
    urls.set(upper.toLowerCase(), url);
  }
  return urls;
}
