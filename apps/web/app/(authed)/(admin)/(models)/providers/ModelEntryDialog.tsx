'use client';

// Add model / Edit model (_plans/llm-provider-design/design.md, D3, D5, D6, D8, D15). A model
// entry is one model on one provider: the name it is served as, the label agents are named with,
// its family, its window, the levels (efforts) it takes, the wire it speaks when not its
// provider's, its request settings and its headers.
//
// Adding one starts from what the provider says it serves: "Fetch models" searches the
// provider (as it is typed, a moment after the last key) and picking a result fills the served
// name and the window, the label following the served name until it is typed over. A provider
// that cannot be asked — no URL on this box, unreachable — says why beside the search, and the
// fields can still be typed.
//
// The request settings are one typed field per setting the kind declares on the entry's wire,
// narrowed by what the provider lists the model takes (plan 5b.8, `ModelSettingsFields`); the
// api checks the same on save, and says when it could not read the provider's list.
//
// On a provider whose kind has presets (the api says which), an entry may be a preset instead:
// a slug, a chain picked from the same search, and parameters (`PresetFields`). Saving writes the
// preset on the provider; the provider cannot pin a version, so a save reaches runs already in
// progress, and the form says so.
//
// A kind's decision-model wires (System One; _plans/jev/jev-openrouter-and-fallback.md 1.4) are
// offered beside its formats. An entry on one is called by Decide alone: it takes no levels and
// is never a preset, so neither control is shown and neither is sent. On a provider whose own
// wire is another (OpenRouter), "Fetch models" reads the plain model list, which leaves decision
// models out, and the served name says to type it; a provider whose own wire it is (TypeSafe)
// lists its decision models itself.
//
// Its provider, served name and wire never change — nor a preset's slug — so an edit shows them
// as text. Family is fixed once an agent runs the entry (a family edit could make a review pair
// same-family in the middle of a change request); a relabel renames every agent on it, and the
// api refuses one that would give two agents one name; a level an agent's effort uses cannot be
// removed.

import {
  EFFORT_RUNGS,
  type Effort,
  type ModelEntry,
  type Provider,
  type ProviderKindInfo,
  wireSchema,
} from '@rogo/api-schemas';
import { countOf } from '@rogo/api-schemas/primitives';
import { type Ref, useEffect, useId, useRef, useState } from 'react';
import { effortWord } from '@/agent-execution/lib/agents';
import { declaredSettings } from '@/models/lib/modelSettings';
import {
  addModelEntry,
  changeModelEntry,
  type EntrySaved,
  failureWords,
} from '@/models/lib/providersClient';
import { isDecisionWire, WIRE_LABEL, wireWords } from '@/models/lib/providerWords';
import { Button } from '@/shared/components/ui/button';
import { Checkbox } from '@/shared/components/ui/checkbox';
import { Dialog } from '@/shared/components/ui/dialog';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';
import { SegmentedControl } from '@/shared/components/ui/segmented-control';
import { Select } from '@/shared/components/ui/select';
import { useBrowserApi } from '@/shared/lib/browserApi';
import { cn } from '@/shared/lib/utils';

import { Discovery } from './Discovery';
import {
  changesOf,
  type EntryDraft,
  type EntryField,
  type EntryProblems,
  entryDraftOf,
  entryDraftProblems,
  entrySupported,
  entryTaken,
  entryWire,
  inRungOrder,
  newEntryBody,
  pickDiscovered,
  refusalProblems,
  toggleLevel,
  withPublished,
} from './entryForm';
import { ModelSettingsFields } from './ModelSettingsFields';
import { PresetFields } from './PresetFields';
import { EMPTY_PRESET } from './preset';

type EntryShape = 'model' | 'preset';

function labelHint(entry: ModelEntry | undefined): string {
  if (entry === undefined || entry.agentCount === 0) {
    return 'Agents on this model are named with it. Empty takes the served name.';
  }
  return `Agents are named with it: ${countOf(entry.agentCount, 'agent runs', 'agents run')} this model, and a new label renames them.`;
}

// Family is fixed from the first agent (D15): a family edit could make a review pair
// same-family in the middle of a change request.
function familyHint(entry: ModelEntry | undefined): string {
  if (entry === undefined || entry.agentCount === 0) {
    return 'The model’s lineage, never the provider. A review pair must differ.';
  }
  return `Fixed: ${countOf(entry.agentCount, 'agent runs', 'agents run')} this model. A different family is a new entry.`;
}

// A level an agent's effort uses is never removed (D15); the api names which, on a refusal.
function levelsHint(entry: ModelEntry | undefined): string {
  const base = 'The efforts the model takes. None ticked: not stated, and every rung passes.';
  return entry === undefined || entry.agentCount === 0
    ? base
    : `${base} A level an agent’s effort uses cannot be removed.`;
}

// What saving a preset does on its provider (D8): a new version, which runs already in progress
// take up, since the provider cannot pin one.
function presetSaveWords(adding: boolean, kindName: string): string {
  return adding
    ? `Adding it writes the preset on ${kindName}.`
    : `Saving a new chain or new parameters writes a new preset version on ${kindName}; runs already in progress take it up, since ${kindName} cannot pin a version.`;
}

// The served name, typed or picked. A decision model on a wire not its provider's is not in what
// "Fetch models" reads (OpenRouter's plain `/models`), so it is typed.
function servedNameHint(providerId: string, unlisted: boolean): string {
  const fixed = 'Never changes: a different model is a new entry.';
  return unlisted
    ? `Typed: “Fetch models” reads ${providerId}’s plain model list, which leaves decision models out (e.g. typesafe/jev-1.13). ${fixed}`
    : `The name the provider serves it as. ${fixed}`;
}

function wireHint(decision: boolean): string {
  return decision
    ? 'A decision model’s: only Decide calls it, so it takes no levels and is never a preset. Never changes.'
    : 'Only when this model speaks another API than its provider — one its kind has built, or a decision model’s. Never changes.';
}

function LevelsField({
  idPrefix,
  levels,
  problem,
  hint,
  onChange,
}: {
  readonly idPrefix: string;
  readonly levels: readonly Effort[];
  readonly problem: string | undefined;
  readonly hint: string;
  readonly onChange: (levels: Effort[]) => void;
}) {
  const hintId = `${idPrefix}-levels-hint`;
  return (
    <fieldset className="flex flex-col gap-1.5" aria-describedby={hintId}>
      <legend className="mb-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">
        Levels
      </legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
        {EFFORT_RUNGS.map((rung) => (
          <Checkbox
            key={rung}
            label={effortWord(rung)}
            checked={levels.includes(rung)}
            aria-invalid={problem === undefined ? undefined : true}
            onCheckedChange={(on) => {
              onChange(toggleLevel(levels, rung, on));
            }}
          />
        ))}
      </div>
      <FieldHint id={hintId} {...(problem !== undefined && { tone: 'error' })}>
        {problem ?? hint}
      </FieldHint>
    </fieldset>
  );
}

function Hint({
  id,
  problem,
  children,
}: {
  readonly id: string;
  readonly problem: string | undefined;
  readonly children: string;
}) {
  return problem === undefined ? (
    <FieldHint id={id}>{children}</FieldHint>
  ) : (
    <FieldHint id={id} tone="error">
      {problem}
    </FieldHint>
  );
}

// A plain model's add: picked from what the provider serves, or typed; its wire when not the
// provider's — one of its kind's formats or decision wires.
function PlainModelFields({
  idPrefix,
  provider,
  kind,
  draft,
  problems,
  setDraft,
  searchRef,
  servedRef,
}: {
  readonly idPrefix: string;
  readonly provider: Provider;
  // The provider's kind, for the wires it has built; every wire while unknown.
  readonly kind: ProviderKindInfo | undefined;
  readonly draft: EntryDraft;
  readonly problems: EntryProblems;
  readonly setDraft: (change: (was: EntryDraft) => EntryDraft) => void;
  readonly searchRef: Ref<HTMLInputElement>;
  readonly servedRef: Ref<HTMLInputElement>;
}) {
  const servedField = `${idPrefix}-served`;
  const wireField = `${idPrefix}-wire`;
  const wire = draft.wire ?? provider.wire;
  const decision = isDecisionWire(kind, wire);
  return (
    <>
      <Discovery
        searchRef={searchRef}
        provider={provider}
        chosen={[draft.servedName]}
        verb={(servedName) => `Use ${servedName}`}
        pickHint="Pick one to fill the served name and the window."
        typeInstead="Type the served name below instead."
        onPick={(model) => {
          setDraft((was) => pickDiscovered(was, model));
        }}
      />
      <Field>
        <Label htmlFor={servedField}>Served name</Label>
        <Input
          ref={servedRef}
          id={servedField}
          value={draft.servedName}
          maxLength={255}
          autoComplete="off"
          spellCheck={false}
          className="font-mono text-[13px]"
          aria-invalid={problems.servedName === undefined ? undefined : true}
          aria-describedby={`${idPrefix}-servedName-hint`}
          onChange={(event) => {
            const servedName = event.target.value;
            setDraft((was) => ({
              ...was,
              servedName,
              label:
                was.label.trim() === '' || was.label === was.servedName ? servedName : was.label,
            }));
          }}
        />
        <Hint id={`${idPrefix}-servedName-hint`} problem={problems.servedName}>
          {servedNameHint(provider.id, decision && wire !== provider.wire)}
        </Hint>
      </Field>
      <Field>
        <Label htmlFor={wireField}>Wire</Label>
        <Select
          id={wireField}
          value={draft.wire ?? ''}
          aria-invalid={problems.wire === undefined ? undefined : true}
          aria-describedby={`${idPrefix}-wire-hint`}
          onChange={(event) => {
            const wire = wireSchema.safeParse(event.target.value);
            setDraft((was) => ({ ...was, wire: wire.success ? wire.data : null }));
          }}
        >
          <option value="">The provider’s ({wireWords(provider.wire)})</option>
          {wireSchema.options
            .filter((each) => each !== provider.wire)
            .filter(
              (each) =>
                kind === undefined ||
                kind.formats.some((f) => f.wire === each) ||
                kind.decisionWires.includes(each),
            )
            .map((each) => (
              <option key={each} value={each}>
                {WIRE_LABEL.get(each) ?? each}
              </option>
            ))}
        </Select>
        <Hint id={`${idPrefix}-wire-hint`} problem={problems.wire}>
          {wireHint(decision)}
        </Hint>
      </Field>
    </>
  );
}

// What an edit shows as text: what never changes once the entry exists.
function FixedFacts({
  provider,
  entry,
}: {
  readonly provider: Provider;
  readonly entry: ModelEntry;
}) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
      <dt className="text-muted-foreground">Provider</dt>
      <dd className="font-mono">{provider.id}</dd>
      <dt className="text-muted-foreground">Served name</dt>
      <dd className="font-mono break-all">{entry.servedName}</dd>
      <dt className="text-muted-foreground">Wire</dt>
      <dd>
        {entry.wire === null
          ? `The provider’s (${wireWords(provider.wire)})`
          : wireWords(entry.wire)}
      </dd>
    </dl>
  );
}

export function ModelEntryDialog({
  open,
  provider,
  kind,
  entry,
  onClose,
  onSaved,
}: {
  /** Kept mounted once closed, so the dialog closes itself and gives focus back. */
  readonly open: boolean;
  readonly provider: Provider;
  /** The provider's kind as the api serves it: whether its entries can be presets, its name. */
  readonly kind?: ProviderKindInfo | undefined;
  /** The entry to edit; absent to add one to `provider`. */
  readonly entry?: ModelEntry | undefined;
  readonly onClose: () => void;
  /** The entry saved, with the api's word on its preset and its provider's list, when given. */
  readonly onSaved: (saved: EntrySaved, added: boolean) => void;
}) {
  const api = useBrowserApi();
  const ids = useId();
  const labelRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const servedRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<EntryDraft>(() =>
    entryDraftOf(entry, entryTaken(kind, provider, entry)),
  );
  const [problems, setProblems] = useState<EntryProblems>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const adding = entry === undefined;
  const familyFixed = entry !== undefined && entry.agentCount > 0;
  const presets = kind?.presets ?? false;
  const kindName = kind?.displayName ?? provider.kind;
  const preset = draft.preset;
  // What the entry takes moves with the model picked on an add; an edit's is the stored list.
  const wire = entryWire(provider, entry, draft);
  const taken = entryTaken(kind, provider, entry, draft);
  // A decision model (System One): no levels, never a preset.
  const decision = isDecisionWire(kind, wire);

  // The dialog has opened by now (its effect runs first): an edit starts on the label, an add on
  // the search, or on the served name when the provider cannot be asked.
  const searchable = provider.baseUrl !== null;
  useEffect(() => {
    if (!open) return;
    if (!adding) labelRef.current?.focus();
    else if (searchable) searchRef.current?.focus();
    else servedRef.current?.focus();
  }, [open, adding, searchable]);

  const set = (change: Partial<EntryDraft>): void => {
    setDraft((was) => ({ ...was, ...change }));
  };

  const save = async (): Promise<void> => {
    // A decision model's levels and preset are hidden, and never sent: what was ticked before
    // its wire was picked is dropped, and an edit keeps the levels it has.
    const sent: EntryDraft = decision
      ? { ...draft, levels: inRungOrder(entry?.levels ?? []), preset: null }
      : draft;
    const found = entryDraftProblems(sent, provider, entry, taken);
    setProblems(found);
    setFailure(null);
    if (Object.keys(found).length > 0) return;
    const body = entry === undefined ? null : changesOf(entry, sent, taken);
    if (entry !== undefined && body === null) {
      onClose();
      return;
    }
    setSaving(true);
    try {
      const saved =
        entry === undefined || body === null
          ? await addModelEntry(api, provider.id, newEntryBody(sent, provider, taken))
          : await changeModelEntry(api, entry.id, body);
      setSaving(false);
      onSaved(saved, adding);
    } catch (error) {
      setSaving(false);
      const refused = refusalProblems(error, body, provider.id, preset !== null);
      if (refused === null) setFailure(failureWords(error));
      else setProblems(refused);
    }
  };

  const hintOf = (field: EntryField, hint: string) => (
    // eslint-disable-next-line security/detect-object-injection -- a field of the closed union
    <Hint id={`${ids}-${field}-hint`} problem={problems[field]}>
      {hint}
    </Hint>
  );
  const invalid = (field: EntryField): true | undefined =>
    // eslint-disable-next-line security/detect-object-injection -- a field of the closed union
    problems[field] === undefined ? undefined : true;

  const labelField = `${ids}-label`;
  const familyField = `${ids}-family`;
  const windowField = `${ids}-window`;
  const shape: EntryShape = preset === null ? 'model' : 'preset';

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={
        <span id={`${ids}-title`}>
          {entry === undefined ? `Add a model to ${provider.id}` : `Edit ${entry.label}`}
        </span>
      }
      aria-labelledby={`${ids}-title`}
      className="w-[min(36rem,90vw)]"
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
        className="flex flex-col gap-4"
      >
        <div className="flex flex-col gap-3">
          {adding && presets && !decision ? (
            <SegmentedControl<EntryShape>
              aria-label="What the entry is"
              options={[
                { value: 'model', label: 'Model' },
                { value: 'preset', label: 'Preset' },
              ]}
              value={shape}
              onValueChange={(next) => {
                set({ preset: next === 'preset' ? (preset ?? EMPTY_PRESET) : null });
              }}
              className="self-start"
            />
          ) : null}
          {entry === undefined ? null : <FixedFacts provider={provider} entry={entry} />}
          {adding && preset === null ? (
            <PlainModelFields
              idPrefix={ids}
              provider={provider}
              kind={kind}
              draft={draft}
              problems={problems}
              setDraft={setDraft}
              searchRef={searchRef}
              servedRef={servedRef}
            />
          ) : null}
          {preset === null ? null : (
            <PresetFields
              idPrefix={ids}
              provider={provider}
              kindName={kindName}
              slugFixed={!adding}
              draft={preset}
              problems={problems}
              onChange={(next) => {
                set({ preset: next });
              }}
              onPicked={(model) => {
                // The first window known fills an empty one; it can be typed over.
                if (draft.contextWindow === '' && model.contextWindow !== null) {
                  set({ contextWindow: String(model.contextWindow) });
                }
                setDraft((was) => withPublished(was, model));
              }}
            />
          )}
          <Field>
            <Label htmlFor={labelField}>Label</Label>
            <Input
              ref={labelRef}
              id={labelField}
              value={draft.label}
              maxLength={255}
              placeholder={(preset === null ? draft.servedName : preset.slug) || undefined}
              autoComplete="off"
              aria-invalid={invalid('label')}
              aria-describedby={`${ids}-label-hint`}
              onChange={(event) => {
                set({ label: event.target.value });
              }}
            />
            {hintOf('label', labelHint(entry))}
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <Label htmlFor={familyField}>Family</Label>
              <Input
                id={familyField}
                value={draft.family}
                maxLength={64}
                readOnly={familyFixed}
                placeholder="e.g. qwen"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={invalid('family')}
                aria-describedby={`${ids}-family-hint`}
                className={cn(familyFixed && 'text-muted-foreground')}
                onChange={(event) => {
                  set({ family: event.target.value });
                }}
              />
              {hintOf('family', familyHint(entry))}
            </Field>
            <Field>
              <Label htmlFor={windowField}>Window</Label>
              <Input
                id={windowField}
                value={draft.contextWindow}
                inputMode="numeric"
                placeholder="tokens"
                autoComplete="off"
                aria-invalid={invalid('contextWindow')}
                aria-describedby={`${ids}-contextWindow-hint`}
                onChange={(event) => {
                  set({ contextWindow: event.target.value });
                }}
              />
              {hintOf('contextWindow', 'Context window in tokens.')}
            </Field>
          </div>
          {decision ? null : (
            <LevelsField
              idPrefix={ids}
              levels={draft.levels}
              problem={problems.levels}
              hint={levelsHint(entry)}
              onChange={(levels) => {
                set({ levels });
              }}
            />
          )}
          <ModelSettingsFields
            idPrefix={ids}
            providerId={provider.id}
            kindName={kindName}
            wire={wire}
            declared={declaredSettings(kind, wire)}
            taken={taken}
            narrowed={entrySupported(entry, draft) !== null}
            draft={draft.settings}
            problems={problems}
            onChange={(settings) => {
              set({ settings });
            }}
          />
        </div>
        {preset === null ? null : (
          <p className="text-xs text-muted-foreground">{presetSaveWords(adding, kindName)}</p>
        )}
        {failure === null ? null : (
          <FieldHint tone="error" role="alert">
            {failure}
          </FieldHint>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={saving}>
            {adding ? 'Add model' : 'Save'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
