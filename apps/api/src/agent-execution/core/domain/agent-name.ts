// An agent's name is COMPUTED from its own attributes, never stored and
// never typed by hand (admin-ui-execution-and-defaults Phase 10, operator
// directive). There is no `name` column: two agents with the same
// harness/mode/model/effort ARE the same agent, so the name is just those
// attributes said out loud.
//
//   {harness}-{session-kind}-{model}-{effort}
//
//   harness       `claude` for claude_code, otherwise the harness word
//   session-kind  `headless`, or `session-system` / `session-human` — the
//                 mode says WHO STARTS the session, and two agents differing
//                 only on that must not compute the same name
//   model         `{provider}-{model word}` for a model on a provider, the
//                 model word alone for one that is not (`claude-sonnet-5` →
//                 `sonnet-5`, `ollama/qwen3.8:27b` → `ollama-qwen3-8-27b`).
//                 The provider is part of WHICH agent this is: the same
//                 weights served from mac01 and from OpenRouter bill
//                 differently, fail differently and are worth telling apart at
//                 a glance. The model word is the agent's model entry's label
//                 (_plans/llm-provider-design/design.md, D12), else the
//                 served name, humanized and slugified. No provider's
//                 name is matched by pattern here (R13).
//   effort        always present on a model agent — how hard it thinks is
//                 part of WHICH agent it is, not an optional extra. A name
//                 that stopped at the model used to mean "effort unstated",
//                 which is not a thing an agent can be any more.
//
// A subscription chain (subscription-fallback D4) is part of WHICH agent this
// is: each fallback link appends `+{harness}-{model}-{effort}` — the session
// kind is the row's and is said once — so two agents differing only in their
// fallbacks compute different names.
//
// The three kinds that run no model are named after their own `type`:
// `human`, `system`, `null`.

import type { SubscriptionLink } from '@rogo/api-schemas';
import { slug } from '@rogo/api-schemas/primitives';
import { splitModelRef } from '../../../models/core/domain/providers/provider.js';
import { parseSubscriptionLinks } from '../../../models/core/domain/subscriptions/chain.js';
import { executionProfile, isKnownProfile } from './profile-catalog.js';

export interface AgentNameAttributes {
  type: string;
  harness: string;
  model: string | null;
  mode: string | null;
  effort: string | null;
  fast?: boolean | undefined;
  // The model entry's label. Absent or null: the word falls back to the id. Not
  // a stored column on the agent: the caller looks it up beside the row, so
  // relabelling an entry renames every agent running it.
  modelLabel?: string | null;
  // The provider the model entry is on. Absent or null: the model id's first
  // segment, when it names one.
  modelProvider?: string | null;
  // The subscription chain's fallback links, in order — as the row stores them
  // (JSON), read leniently. Absent or empty: none.
  subscriptionFallbacks?: unknown;
}

const KNOWN_MODEL_NAME = new Map<string, string>([
  ['claude-sonnet-5', 'Sonnet 5'],
  ['claude-opus-5', 'Opus 5'],
  ['claude-sonnet-5-5', 'Sonnet 5.5'],
  ['claude-opus-5-5', 'Opus 5.5'],
  ['claude-opus-5-6', 'Opus 5.6'],
  ['claude-fable-5-1', 'Fable 5.1'],
]);

// A model id with no label, in words: the served name only — the provider is
// its own segment of the name.
function humanizeModel(name: string): string {
  const known = KNOWN_MODEL_NAME.get(name);
  if (known) return known;
  const sized = /^(.+):(\d+)([a-z])$/i.exec(name);
  const [, base, size, unit] = sized ?? [];
  if (base !== undefined && size !== undefined && unit !== undefined) {
    return `${base} ${size}${unit.toUpperCase()}`;
  }
  return name;
}

// The model segment of the name: the provider, then what the model is called.
// A label that already opens with its own provider is not repeated. A segment with no ASCII
// letter or digit slugs to '' (no fallback).
export function modelWord(model: string, label?: string | null, provider?: string | null): string {
  const ref = splitModelRef(model);
  const name = slug(label ?? humanizeModel(ref?.servedName ?? model), { fallback: '' });
  const route = provider ?? ref?.providerId ?? null;
  if (route === null) return name;
  const routeSlug = slug(route, { fallback: '' });
  return name === routeSlug || name.startsWith(`${routeSlug}-`) ? name : `${routeSlug}-${name}`;
}

// `headless` (nobody starts it — it just runs) or `session-{who starts it}`.
// `Mode` is already named after WHO STARTS THE SESSION (execution-profile.ts):
// Rogo hosts an `auto_session`, the person opens a `user_session` in their own
// editor. Collapsing both to plain `session` made two agents that differ only
// on that compute the SAME name, so the distinction is carried here.
function sessionKind(mode: string | null): string {
  if (mode === 'headless') return 'headless';
  if (mode === 'auto_session') return 'session-system';
  if (mode === 'user_session') return 'session-human';
  return 'session';
}

// What the name says for one fallback link: `{harness}-{model}-{effort}`. A
// profile gone from the catalog is named by its id, so the row still has a
// name to show.
export function linkNameSegment(link: SubscriptionLink): string {
  if (!isKnownProfile(link.profile)) return `${link.profile}-${link.effort}`;
  const profile = executionProfile(link.profile);
  const harness = profile.harness === 'claude_code' ? 'claude' : profile.harness;
  return `${harness}-${modelWord(profile.model ?? link.profile)}-${link.effort}`;
}

export function computeAgentName(attrs: AgentNameAttributes): string {
  if (attrs.type !== 'model') return attrs.type;
  if (attrs.harness === 'none' || attrs.model === null) return 'no-model';
  const harnessWord = attrs.harness === 'claude_code' ? 'claude' : attrs.harness;
  const parts = [
    harnessWord,
    sessionKind(attrs.mode),
    modelWord(attrs.model, attrs.modelLabel, attrs.modelProvider),
  ];
  if (attrs.effort) parts.push(attrs.effort);
  if (attrs.fast === true) parts.push('fast');
  const links = parseSubscriptionLinks(attrs.subscriptionFallbacks).map(
    (link) => `+${linkNameSegment(link)}`,
  );
  return parts.join('-') + links.join('');
}
