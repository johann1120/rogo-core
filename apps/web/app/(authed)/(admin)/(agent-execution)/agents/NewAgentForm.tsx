'use client';

import {
  type Agent,
  EFFORT_RUNGS,
  type Effort,
  type ExecutionProfileDto,
  effortSchema,
  type HarnessCapabilitiesDto,
  type Provider,
  type SubscriptionLink,
  wireSchema,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { SyntheticEvent } from 'react';
import { useState } from 'react';
import {
  effortsFor,
  effortWord,
  fastUse,
  readBudget,
  sessionKind,
} from '@/agent-execution/lib/agents';
import {
  type NamePreviewQuery,
  namePreviewParams,
  previewAgentName,
} from '@/agent-execution/lib/agentsClient';
import { wireWords } from '@/models/lib/providerWords';
import { Button } from '@/shared/components/ui/button';
import { Checkbox } from '@/shared/components/ui/checkbox';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';
import { Select } from '@/shared/components/ui/select';
import { useDebouncedLoad } from '@/shared/hooks/useDebouncedLoad';
import { BrowserApiError, useBrowserApi } from '@/shared/lib/browserApi';

import type { NewAgentInput } from './actions';
import { BudgetField, billed, budgetToSend } from './BudgetField';
import { type EntryGroup, fallbackChoices, offeredEntries } from './entries';
import { FallbackField } from './FallbackField';
import { SubscriptionChainField } from './SubscriptionChainField';
import { chainState } from './subscriptionChain';

const PREVIEW_DELAY_MS = 250;

// The picks, as the fields hold them. `model` is an entry id on a routed
// harness and a catalog model id on one that is not; `effort` '' is the
// template's own; `fallbacks` the entries a routed agent falls back to, in
// order (D7); `budget` the USD ceiling as typed, null while untouched (the
// template's own shows) and whenever nothing the agent runs on is billed (D9).
interface Picks {
  readonly harness: string;
  readonly kind: string;
  readonly model: string;
  readonly effort: string;
  readonly fast: boolean;
  readonly fallbacks: readonly string[];
  readonly budget: string | null;
  // The subscription chain's fallbacks, in order (subscription-fallback D4).
  readonly links: readonly SubscriptionLink[];
}

// What the picks are read against.
interface Catalog {
  readonly runnable: readonly ExecutionProfileDto[];
  // Every profile, the headless ones a subscription chain picks from included.
  readonly profiles: readonly ExecutionProfileDto[];
  readonly harnesses: readonly HarnessCapabilitiesDto[];
  readonly providers: readonly Provider[];
  // Each entry's levels (D5): empty is not stated, and every rung passes.
  readonly levels: ReadonlyMap<string, readonly Effort[]>;
}

// The entries a harness can run, by provider: none for one that is not routed.
function groupsFor(catalog: Catalog, harness: string): EntryGroup[] {
  const capabilities = catalog.harnesses.find((h) => h.id === harness);
  return capabilities?.routed ? offeredEntries(catalog.providers, capabilities.wires) : [];
}

function entryIdsFor(catalog: Catalog, harness: string): string[] {
  return groupsFor(catalog, harness).flatMap((group) => group.entries.map((entry) => entry.id));
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

function isRouted(catalog: Catalog, harness: string): boolean {
  return catalog.harnesses.find((h) => h.id === harness)?.routed ?? false;
}

// The rung of `efforts` closest to `target` from below, else the lowest above
// it: a model that cannot think at `high` runs at its highest rung under it.
function nearestEffort(efforts: readonly Effort[], target: Effort): Effort | null {
  const at = EFFORT_RUNGS.indexOf(target);
  const below = efforts.filter((effort) => EFFORT_RUNGS.indexOf(effort) <= at);
  return below.at(-1) ?? efforts[0] ?? null;
}

// The effort sent: the operator's pick while it is legal; otherwise the
// template's own, or the legal rung nearest it. A pick that falls out of the
// set is reset, never sent for the API to refuse.
function chosenEffort(
  efforts: readonly Effort[],
  pick: string,
  template: ExecutionProfileDto | null,
): Effort | null {
  const picked = effortSchema.safeParse(pick);
  if (picked.success && efforts.includes(picked.data)) return picked.data;
  const own = template?.effort ?? null;
  if (own === null || efforts.length === 0 || efforts.includes(own)) return own;
  return nearestEffort(efforts, own);
}

function firstOfKind(
  profiles: readonly ExecutionProfileDto[],
  kind: string,
): ExecutionProfileDto | undefined {
  return profiles.find((p) => sessionKind(p.mode) === kind);
}

// What the picks come to: the lists each select offers, the model actually
// picked, the catalog profile the agent is written from, and the effort sent.
function resolve(catalog: Catalog, picks: Picks) {
  const routed = isRouted(catalog, picks.harness);
  const forHarness = catalog.runnable.filter((p) => p.harness === picks.harness);
  const kinds = unique(forHarness.map((p) => sessionKind(p.mode)));
  const forKind = forHarness.filter((p) => sessionKind(p.mode) === picks.kind);
  const catalogModels = unique(forKind.map((p) => p.model ?? ''));
  const groups = groupsFor(catalog, picks.harness);
  const options = routed
    ? groups.flatMap((group) => group.entries.map((entry) => entry.id))
    : catalogModels;
  // A pick the list no longer holds (an entry disabled since) falls to the first.
  const model = options.includes(picks.model) ? picks.model : (options[0] ?? '');
  const template = routed ? (forKind[0] ?? null) : (forKind.find((p) => p.model === model) ?? null);
  const efforts = effortsFor(
    catalog.harnesses.find((h) => h.id === template?.harness)?.efforts ?? [],
    routed ? catalog.levels.get(model) : undefined,
  );
  const chosen = chosenEffort(efforts, picks.effort, template);
  // The subscription chain, on a headless agent of a subscription harness.
  const chain = chainState(template, picks.links, catalog.profiles, catalog.harnesses);
  const fastOn = fastUse(picks.harness, chain.links, catalog.profiles, catalog.harnesses);
  const fast = fastOn !== 'none' && picks.fast;
  const query: NamePreviewQuery | null =
    template === null || model === ''
      ? null
      : {
          profile: template.id,
          effort: chosen,
          ...(fast && { fast }),
          ...(routed && { modelEntryId: model }),
          ...(chain.links.length > 0 && { subscriptionFallbacks: chain.links }),
        };
  // The chain keeps only links that still pass: another family drops them all.
  const fallback = fallbackChoices(groups, routed ? model : '', picks.fallbacks);
  // A ceiling is asked for only when something the agent runs on is billed.
  const asksBudget = routed && billed(groups, model, fallback.chain);
  const templateBudget = template?.maxBudgetUsd ?? null;
  const budgetText = picks.budget ?? (templateBudget === null ? '' : String(templateBudget));
  return {
    routed,
    kinds,
    catalogModels,
    groups,
    options,
    model,
    template,
    efforts,
    chosen,
    fastOn,
    fast,
    query,
    fallback,
    chain,
    asksBudget,
    budgetText: asksBudget ? budgetText : '',
    budgetOk: !asksBudget || readBudget(budgetText).ok,
  };
}

// The picks with the effort and the chain settled against what they now allow.
function settled(catalog: Catalog, picks: Picks): Picks {
  const run = resolve(catalog, picks);
  return {
    ...picks,
    effort: run.chosen ?? '',
    fast: run.fast,
    fallbacks: run.fallback.chain.map((ref) => ref.entry.id),
    links: run.chain.links,
    // Hidden is cleared: shown again, it starts from the template's.
    budget: run.asksBudget ? picks.budget : null,
  };
}

// A pick further left narrows what is legal to its right; the narrower picks
// snap to something that still exists rather than leaving a combination the
// catalog cannot run. An entry pick survives a harness or kind change: it is
// not the catalog's. The effort is settled after every pick: a new template or
// a new entry may not take the one chosen.
function withHarness(catalog: Catalog, picks: Picks, harness: string): Picks {
  const forHarness = catalog.runnable.filter((p) => p.harness === harness);
  const kind = sessionKind(forHarness[0]?.mode ?? null);
  const entryIds = entryIdsFor(catalog, harness);
  const model = isRouted(catalog, harness)
    ? (entryIds.find((id) => id === picks.model) ?? entryIds[0] ?? '')
    : (firstOfKind(forHarness, kind)?.model ?? '');
  return settled(catalog, { ...picks, harness, kind, model });
}

function withKind(catalog: Catalog, picks: Picks, kind: string): Picks {
  const forHarness = catalog.runnable.filter((p) => p.harness === picks.harness);
  const model = isRouted(catalog, picks.harness)
    ? picks.model
    : (firstOfKind(forHarness, kind)?.model ?? '');
  return settled(catalog, { ...picks, kind, model });
}

function withModel(catalog: Catalog, picks: Picks, model: string): Picks {
  return settled(catalog, { ...picks, model });
}

interface NameLine {
  readonly text: string;
  readonly tone: 'muted' | 'error';
}

// The name the api would give, and whether it lets the form add the agent:
// not when the name is taken, and not when the api says the combination
// cannot run (a 400). Nothing while it is asked.
function useNamePreview(query: NamePreviewQuery | null): {
  readonly line: NameLine | null;
  readonly blocks: boolean;
} {
  const api = useBrowserApi();
  const preview = useDebouncedLoad(
    query === null ? null : namePreviewParams(query),
    (params, signal) => previewAgentName(api, params, signal),
    PREVIEW_DELAY_MS,
  );
  if (preview?.state === 'done') {
    const { name, taken } = preview.value;
    return taken
      ? { line: { text: `${name} already exists`, tone: 'error' }, blocks: true }
      : { line: { text: name, tone: 'muted' }, blocks: false };
  }
  if (preview?.state === 'failed') {
    const why = errorMessage(preview.error, 'the request failed');
    const refused = preview.error instanceof BrowserApiError && preview.error.status === 400;
    return {
      line: { text: refused ? why : `The name could not be previewed: ${why}`, tone: 'error' },
      blocks: refused,
    };
  }
  return { line: null, blocks: false };
}

function ModelOptions({
  routed,
  groups,
  catalogModels,
}: {
  readonly routed: boolean;
  readonly groups: readonly EntryGroup[];
  readonly catalogModels: readonly string[];
}) {
  if (!routed) {
    return catalogModels.map((m) => (
      <option key={m} value={m}>
        {m}
      </option>
    ));
  }
  return groups.map(({ provider, entries }) => (
    <optgroup
      key={provider.id}
      label={provider.baseUrl === null ? `${provider.id} (no URL on this box)` : provider.id}
    >
      {entries.map((entry) => (
        <option key={entry.id} value={entry.id}>
          {entry.label}
        </option>
      ))}
    </optgroup>
  ));
}

// Why a routed harness has nothing to offer: no enabled model at all, or none
// on a wire the harness drives.
function noneWords(providers: readonly Provider[], harness: HarnessCapabilitiesDto | undefined) {
  const anyEnabled = offeredEntries(providers, wireSchema.options).length > 0;
  if (!anyEnabled || harness === undefined) return 'No enabled model on any provider.';
  const wires = harness.wires.map((wire) => wireWords(wire)).join(' or ');
  return `No enabled model speaks a wire ${harness.displayName} drives (${wires}).`;
}

function ModelHint({ routed, none }: { readonly routed: boolean; readonly none: string | null }) {
  if (!routed) {
    return <FieldHint id="new-agent-model-hint">The harness reaches this model itself.</FieldHint>;
  }
  if (none !== null) {
    return (
      <FieldHint id="new-agent-model-hint" tone="error">
        {none}{' '}
        <Link href="/providers" className="underline underline-offset-2">
          Add one on Providers.
        </Link>
      </FieldHint>
    );
  }
  return (
    <FieldHint id="new-agent-model-hint">
      A model on a provider.{' '}
      <Link href="/providers" className="underline underline-offset-2">
        Manage them on Providers.
      </Link>
    </FieldHint>
  );
}

// An agent is a run shape plus a model (llm-provider-design D4): harness,
// session kind, model, effort — the parts its name is made of, in that order.
// No name field: the name is what you picked, and the api says what it is.
//
// HARNESS and SESSION KIND come from the execution-profile catalog, so only
// combinations the platform can run are offerable. The catalog profile they
// land on is the TEMPLATE the API copies the run shape (caps, permission mode)
// from.
//
// MODEL depends on the harness. A routed harness (dsh: `routed` in `GET
// /api/agents/harnesses`) runs a model entry, so the list is every enabled
// entry on an enabled provider that speaks a wire the harness drives (its
// `wires`), grouped by provider, and the template is the
// kind's first catalog profile — the API takes the model, family, window and
// credential from the entry and its provider. A harness that owns its model
// access (Claude Code) offers the catalog's own models, and the template is
// the profile that names the picked one.
//
// EFFORT is offered from what the chosen harness DECLARES it can express, not
// from the catalog: a catalog entry is a preset, not the list of legal
// efforts. On a routed harness it is narrowed to the levels the picked entry
// takes (D5), and a pick the new set does not hold is reset.
//
// The NAME and whether one already exists come from `GET
// /api/agents/name-preview`, asked a moment after the last pick (D12); nothing
// shows while it is asked.
export function NewAgentForm({
  profiles,
  harnesses,
  providers,
  onCreate,
  onCreated,
}: {
  readonly profiles: readonly ExecutionProfileDto[];
  readonly harnesses: readonly HarnessCapabilitiesDto[];
  // The model entries a routed harness runs, under their providers.
  readonly providers: readonly Provider[];
  readonly onCreate: (input: NewAgentInput) => Promise<Agent>;
  // After the agent was added: the Add agent dialog closes.
  readonly onCreated?: (() => void) | undefined;
}) {
  const router = useRouter();
  const catalog: Catalog = {
    runnable: profiles.filter((p) => p.harness !== 'none' && p.model !== null),
    profiles,
    harnesses,
    providers,
    levels: new Map(
      providers.flatMap((p) => p.entries.map((entry) => [entry.id, entry.levels] as const)),
    ),
  };
  const harnessIds = unique(catalog.runnable.map((p) => p.harness));
  const [picks, setPicks] = useState<Picks>(() =>
    withHarness(
      catalog,
      {
        harness: '',
        kind: '',
        model: '',
        effort: '',
        fast: false,
        fallbacks: [],
        budget: null,
        links: [],
      },
      harnessIds[0] ?? '',
    ),
  );
  const run = resolve(catalog, picks);
  const preview = useNamePreview(run.query);

  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: SyntheticEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (run.query === null) return;
    setSaving(true);
    setError(null);
    try {
      await onCreate({
        description,
        type: 'model',
        profile: run.query.profile,
        effort: run.chosen,
        ...(run.fast && { fast: true }),
        ...(run.query.modelEntryId !== undefined && { modelEntryId: run.query.modelEntryId }),
        ...(run.fallback.chain.length > 0 && {
          fallbackEntryIds: run.fallback.chain.map((ref) => ref.entry.id),
        }),
        ...(run.chain.links.length > 0 && { subscriptionFallbacks: [...run.chain.links] }),
        ...budgetToSend(run.asksBudget, run.budgetText, run.template?.maxBudgetUsd ?? null),
      });
      setSaving(false);
      setDescription('');
      router.refresh();
      onCreated?.();
    } catch (submitError) {
      setSaving(false);
      setError(errorMessage(submitError, 'Create failed'));
    }
  }

  return (
    <form
      aria-label="Add an agent"
      onSubmit={(event) => void handleSubmit(event)}
      className="flex w-[min(36rem,85vw)] flex-col gap-3"
    >
      <Field>
        <Label htmlFor="new-agent-harness">Harness</Label>
        <Select
          id="new-agent-harness"
          value={picks.harness}
          onChange={(event) => {
            setPicks(withHarness(catalog, picks, event.target.value));
          }}
        >
          {harnessIds.map((h) => (
            <option key={h} value={h}>
              {harnesses.find((c) => c.id === h)?.displayName ?? h}
            </option>
          ))}
        </Select>
      </Field>

      <Field>
        <Label htmlFor="new-agent-kind">Session kind</Label>
        <Select
          id="new-agent-kind"
          value={picks.kind}
          onChange={(event) => {
            setPicks(withKind(catalog, picks, event.target.value));
          }}
        >
          {run.kinds.map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </Select>
      </Field>

      <Field>
        <Label htmlFor="new-agent-model">Model</Label>
        <Select
          id="new-agent-model"
          value={run.model}
          disabled={run.options.length === 0}
          aria-describedby="new-agent-model-hint"
          onChange={(event) => {
            setPicks(withModel(catalog, picks, event.target.value));
          }}
        >
          <ModelOptions routed={run.routed} groups={run.groups} catalogModels={run.catalogModels} />
        </Select>
        <ModelHint
          routed={run.routed}
          none={
            run.options.length === 0
              ? noneWords(
                  providers,
                  harnesses.find((h) => h.id === picks.harness),
                )
              : null
          }
        />
      </Field>

      {run.routed && run.model !== '' ? (
        <FallbackField
          family={run.fallback.family}
          chain={run.fallback.chain}
          choices={run.fallback.choices}
          onChange={(fallbacks) => {
            setPicks(settled(catalog, { ...picks, fallbacks }));
          }}
        />
      ) : null}

      {run.chain.links.length > 0 || run.chain.choices.length > 0 ? (
        <SubscriptionChainField
          links={run.chain.links}
          choices={run.chain.choices}
          profiles={profiles}
          harnesses={harnesses}
          onChange={(links) => {
            setPicks(settled(catalog, { ...picks, links }));
          }}
        />
      ) : null}

      {run.asksBudget ? (
        <BudgetField
          text={run.budgetText}
          onChange={(budget) => {
            setPicks({ ...picks, budget });
          }}
        />
      ) : null}

      <Field>
        <Label htmlFor="new-agent-effort">Effort</Label>
        <Select
          id="new-agent-effort"
          value={run.chosen ?? ''}
          onChange={(event) => {
            setPicks({ ...picks, effort: event.target.value });
          }}
        >
          {run.efforts.map((e) => (
            <option key={e} value={e}>
              {effortWord(e)}
            </option>
          ))}
        </Select>
        <FieldHint>
          How hard the model thinks. Part of the name.
          {run.routed ? ' Only the levels the model takes.' : ''}
        </FieldHint>
      </Field>

      {run.fastOn === 'none' ? null : (
        <Field>
          <Checkbox
            checked={run.fast}
            onCheckedChange={(fast) => {
              setPicks({ ...picks, fast });
            }}
            label="Fast"
          />
          <FieldHint>
            Faster answers that use more of the plan. Separate from effort. Part of the name.
            {run.fastOn === 'fallback' ? ' Applies only when the run falls back to Codex.' : ''}
          </FieldHint>
        </Field>
      )}

      <Field>
        <Label htmlFor="new-agent-description">Description</Label>
        <Input
          id="new-agent-description"
          value={description}
          onChange={(event) => {
            setDescription(event.target.value);
          }}
          placeholder="what this agent is for"
          aria-describedby="new-agent-name"
        />
        <FieldHint
          id="new-agent-name"
          aria-live="polite"
          className="min-h-4"
          tone={preview.line?.tone ?? 'muted'}
        >
          {preview.line?.text}
        </FieldHint>
      </Field>

      {error && <FieldHint tone="error">{error}</FieldHint>}

      <div>
        <Button
          type="submit"
          size="sm"
          disabled={saving || preview.blocks || run.query === null || !run.budgetOk}
        >
          Add agent
        </Button>
      </div>
    </form>
  );
}
