// The model entries an agent can run and fall back to (_plans/llm-provider-design/design.md, D4,
// D6, D7), as the agent form and the roster read them from `GET /api/providers`.
//
// A fallback chain (D7, R41) is the entries a run moves to, in order, when its own entry's
// provider is rate-limited, unreachable, failing or silent. The api holds the rules and refuses a
// chain that breaks one; the form offers only what passes them: an enabled entry the harness can
// drive, in the picked entry's family (a family-less entry offers none), not the picked entry,
// not one already in the chain.

import type { ModelEntry, Provider, Wire } from '@rogo/api-schemas';

export interface EntryGroup {
  readonly provider: Provider;
  readonly entries: readonly ModelEntry[];
}

export interface EntryRef {
  readonly provider: Provider;
  readonly entry: ModelEntry;
}

/**
 * What a routed harness can run, by provider: the enabled entries of the enabled providers that
 * speak a wire it drives — the entry's own wire, else its provider's (D6).
 */
export function offeredEntries(
  providers: readonly Provider[],
  wires: readonly Wire[],
): EntryGroup[] {
  return providers
    .filter((provider) => !provider.disabled)
    .map((provider) => ({
      provider,
      entries: provider.entries.filter(
        (entry) => !entry.disabled && wires.includes(entry.wire ?? provider.wire),
      ),
    }))
    .filter((group) => group.entries.length > 0);
}

/** An entry as a chain names it: `gateway · qwen-flash`. */
export function entryWords(ref: EntryRef): string {
  return `${ref.provider.id} · ${ref.entry.label}`;
}

function refsOf(groups: readonly EntryGroup[]): EntryRef[] {
  return groups.flatMap(({ provider, entries }) => entries.map((entry) => ({ provider, entry })));
}

export interface FallbackChoices {
  /** The picked entry's family; null when it states none, and then nothing is offered. */
  readonly family: string | null;
  /** The chain as it stands, each link still one that passes the rules. */
  readonly chain: readonly EntryRef[];
  /** What may be added, by provider. */
  readonly choices: readonly EntryGroup[];
}

/**
 * The chain for `picked` out of `wanted`, and what may still be added to it. A link that no
 * longer passes — the picked entry itself, another family (the picked entry changed family), an
 * entry disabled since, a duplicate — drops out.
 */
export function fallbackChoices(
  groups: readonly EntryGroup[],
  picked: string,
  wanted: readonly string[],
): FallbackChoices {
  const refs = refsOf(groups);
  const family = refs.find((ref) => ref.entry.id === picked)?.entry.family ?? null;
  if (family === null) return { family, chain: [], choices: [] };
  const eligible = refs.filter((ref) => ref.entry.id !== picked && ref.entry.family === family);
  const chain = [...new Set(wanted)].flatMap((id) => {
    const ref = eligible.find((each) => each.entry.id === id);
    return ref === undefined ? [] : [ref];
  });
  const chained = new Set(chain.map((ref) => ref.entry.id));
  const choices = groups
    .map(({ provider, entries }) => ({
      provider,
      entries: entries.filter((entry) =>
        eligible.some((ref) => ref.entry.id === entry.id && !chained.has(entry.id)),
      ),
    }))
    .filter((group) => group.entries.length > 0);
  return { family, chain, choices };
}

/** The chain with one link moved a place up (-1) or down (1); unchanged at either end. */
export function moveLink(chain: readonly string[], id: string, by: -1 | 1): string[] {
  const from = chain.indexOf(id);
  const to = from + by;
  if (from === -1 || to < 0 || to >= chain.length) return [...chain];
  const moved = [...chain];
  moved.splice(from, 1);
  moved.splice(to, 0, id);
  return moved;
}

/**
 * The roster's line for an agent's chain — `then gateway · qwen-flash, then splash · qwen` —
 * or null when it has none. A link no provider lists any more is named by its id.
 */
export function fallbackLine(
  ids: readonly string[] | undefined,
  providers: readonly Provider[],
): string | null {
  if (ids === undefined || ids.length === 0) return null;
  const refs = providers.flatMap((provider) =>
    provider.entries.map((entry) => ({ provider, entry })),
  );
  return ids
    .map((id) => {
      const ref = refs.find((each) => each.entry.id === id);
      return `then ${ref === undefined ? id : entryWords(ref)}`;
    })
    .join(', ');
}
