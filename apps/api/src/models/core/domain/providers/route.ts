// The route one run takes: which provider, at which URL, with which credential
// variable, asking for which model (_plans/llm-provider-design/design.md, D2).
//
// Resolved from the provider and entry rows by the registry when a run starts
// — never from the env, which the seed reads once to fill a row's URL. A
// harness turns a route into its own configuration (dsh writes it into
// pi-ai's provider block); it never looks a provider up itself.

import { EFFORT_RUNGS, type Effort, type Wire } from '@rogo/api-schemas';

import { formatLevels, kindFormat, providerKind, type ReasoningStyle } from './kinds.js';
import {
  type ModelEntryRecord,
  modelRefOf,
  type ProviderKind,
  type ProviderRecord,
  providerKeyEnv,
  splitModelRef,
} from './provider.js';

export interface ModelRoute {
  readonly providerId: string;
  readonly kind: ProviderKind;
  readonly baseURL: string;
  // The wire the request goes over: the entry's, else the provider's (D6).
  readonly wire: Wire;
  // How the provider is told how hard to think: its kind's spelling on this
  // wire (D5, plan 5b.2). Null when the kind has no such format built: a
  // harness that builds the request refuses the route, naming it.
  readonly reasoning: ReasoningStyle | null;
  // The efforts the model takes, lowest first: its entry's, else every rung —
  // cut to what the format can say (plan 6.2).
  readonly levels: readonly Effort[];
  // Sent as-is on every request: the headers the kind makes of the provider's
  // account settings (R8), then the provider's headers, then the entry's (D3)
  // — a later one wins on the same name. A dsh run declares one
  // provider block per model, so its route headers are this entry's alone.
  readonly headers: Readonly<Record<string, string>>;
  // The entry's request settings (plan 5b), checked against its kind and
  // model when saved. Sent over what Rogo derives: by the one-shot client in
  // its request, by dsh through its provider block's `body`.
  readonly body: Readonly<Record<string, unknown>>;
  // Whether the provider takes a credential (D4).
  readonly keyed: boolean;
  // Always `ROGO_PROVIDER_<ID>_KEY` (D2). Whether the box sets it is the env's
  // business, read by whoever sends the request.
  readonly keyEnv: string;
  readonly servedName: string;
  // The entry the model names, or null for a model on a declared provider
  // that no entry describes (an agent row written before entries existed).
  readonly entry: ModelEntryRecord | null;
}

export interface ProviderRows {
  readonly providers: readonly ProviderRecord[];
  readonly entries: readonly ModelEntryRecord[];
}

// A run that cannot be routed: the message names what is missing and where it
// is set, so a step that fails on it says what to fix.
export class ProviderRouteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderRouteError';
  }
}

function declared(rows: ProviderRows): string {
  const ids = rows.providers.map((p) => p.id).toSorted((a, b) => a.localeCompare(b));
  return ids.length === 0 ? '(none)' : ids.join(', ');
}

// The entry a model key names, or null.
export function entryFor(rows: ProviderRows, model: string): ModelEntryRecord | null {
  return rows.entries.find((e) => modelRefOf(e) === model) ?? null;
}

// An entry by id, with the provider it is on.
export function entryWithProvider(
  rows: ProviderRows,
  id: string,
): { entry: ModelEntryRecord; provider: ProviderRecord } | null {
  const entry = rows.entries.find((e) => e.id === id);
  const provider = entry && rows.providers.find((p) => p.id === entry.providerId);
  return entry === undefined || provider === undefined ? null : { entry, provider };
}

export function resolveModelRoute(rows: ProviderRows, model: string): ModelRoute {
  const ref = splitModelRef(model);
  if (ref === null) {
    throw new ProviderRouteError(
      `model '${model}' is not '<provider>/<model>': a routed model names the provider that serves it first ` +
        `(for example 'openrouter/@preset/rogo-qwen3-8-flash').`,
    );
  }
  const provider = rows.providers.find((p) => p.id === ref.providerId);
  if (provider === undefined) {
    throw new ProviderRouteError(
      `provider '${ref.providerId}' is not declared: no provider row has that id. Declared: ${declared(rows)}.`,
    );
  }
  if (provider.disabled) {
    throw new ProviderRouteError(
      `provider '${provider.id}' is disabled: enable it on the Providers page.`,
    );
  }
  if (provider.baseURL === null) {
    throw new ProviderRouteError(
      `provider '${provider.id}' has no URL on this box: set it on the provider row ` +
        `(a ROGO_PROVIDER_${provider.id.toUpperCase()}_URL in the env is copied into an empty row once, when the api starts).`,
    );
  }
  const entry = entryFor(rows, model);
  if (entry?.disabled === true) {
    throw new ProviderRouteError(
      `model entry '${model}' is disabled: enable it on the Providers page.`,
    );
  }
  const wire = entry?.wire ?? provider.wire;
  return {
    providerId: provider.id,
    kind: provider.kind,
    baseURL: provider.baseURL,
    wire,
    reasoning: kindFormat(provider.kind, wire)?.reasoning ?? null,
    levels: (entry === null || entry.levels.length === 0 ? EFFORT_RUNGS : entry.levels).filter(
      (level) => formatLevels(provider.kind, wire).includes(level),
    ),
    headers: {
      ...providerKind(provider.kind).accountHeaders(provider.account),
      ...provider.settings.headers,
      ...entry?.settings.headers,
    },
    body: { ...entry?.settings.body },
    keyed: provider.keyed,
    keyEnv: providerKeyEnv(provider.id),
    servedName: ref.servedName,
    entry,
  };
}
