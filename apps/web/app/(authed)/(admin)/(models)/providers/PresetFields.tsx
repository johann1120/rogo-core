'use client';

// The preset part of the entry dialog (_plans/llm-provider-design/design.md, D8, D15; R22, R42),
// on a provider whose kind has presets. A new preset is named by its slug, and its served name,
// `@preset/<slug>`, follows — shown, never typed; the slug is fixed once it exists. The chain is
// picked from what the provider serves ("Fetch models"), one model at a time, and ordered: the
// first is the model asked for, the rest what the provider falls back to. Only when the provider
// cannot be asked may an id be typed. Parameters are a JSON object sent with the chain.

import type { DiscoveredModel, Provider } from '@rogo/api-schemas';
import { type Ref, useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { ChevronDownIcon, XIcon } from '@/shared/components/ui/icons';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';
import { Textarea } from '@/shared/components/ui/textarea';

import { Discovery } from './Discovery';
import {
  addToChain,
  CHAIN_LIMIT,
  moveInChain,
  type PresetDraft,
  type PresetProblems,
  presetServedName,
} from './preset';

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

function ChainList({
  models,
  onChange,
}: {
  readonly models: readonly string[];
  readonly onChange: (models: string[]) => void;
}) {
  if (models.length === 0) return null;
  return (
    <ol aria-label="Chain, in order" className="flex flex-col gap-1">
      {models.map((model, index) => (
        <li
          key={model}
          className="flex items-center gap-1 rounded-md border bg-card px-2 py-0.5 text-[13px]"
        >
          <span className="w-5 tabular-nums text-muted-foreground">{index + 1}.</span>
          <span className="min-w-0 flex-1 truncate font-mono text-xs">{model}</span>
          <span className="shrink-0 text-xs text-muted-foreground">
            {index === 0 ? 'asked for' : 'falls back to'}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground"
            aria-label={`Move ${model} up`}
            disabled={index === 0}
            onClick={() => {
              onChange(moveInChain(models, index, -1));
            }}
          >
            <ChevronDownIcon className="size-3.5 rotate-180" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground"
            aria-label={`Move ${model} down`}
            disabled={index === models.length - 1}
            onClick={() => {
              onChange(moveInChain(models, index, 1));
            }}
          >
            <ChevronDownIcon className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground"
            aria-label={`Remove ${model}`}
            onClick={() => {
              onChange(models.filter((each) => each !== model));
            }}
          >
            <XIcon className="size-3.5" />
          </Button>
        </li>
      ))}
    </ol>
  );
}

// An id typed by hand: only where the provider cannot list what it serves.
function TypedModel({
  idPrefix,
  full,
  onAdd,
}: {
  readonly idPrefix: string;
  readonly full: boolean;
  readonly onAdd: (model: string) => void;
}) {
  const [typed, setTyped] = useState('');
  const fieldId = `${idPrefix}-typed-model`;
  const add = (): void => {
    if (typed.trim() === '') return;
    onAdd(typed);
    setTyped('');
  };
  return (
    <Field>
      <Label htmlFor={fieldId}>Model id</Label>
      <div className="flex gap-2">
        <Input
          id={fieldId}
          value={typed}
          disabled={full}
          placeholder="e.g. qwen/qwen3.8-flash"
          autoComplete="off"
          spellCheck={false}
          className="font-mono text-[13px]"
          onChange={(event) => {
            setTyped(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            add();
          }}
        />
        <Button type="button" variant="outline" disabled={full} onClick={add}>
          Add
        </Button>
      </div>
    </Field>
  );
}

export function PresetFields({
  idPrefix,
  provider,
  kindName,
  slugFixed,
  draft,
  problems,
  onChange,
  onPicked,
  searchRef,
}: {
  readonly idPrefix: string;
  readonly provider: Provider;
  /** The provider's kind as the api names it, for "what <kind> falls back to". */
  readonly kindName: string;
  /** An existing preset: its slug is its served name and never changes (D15). */
  readonly slugFixed: boolean;
  readonly draft: PresetDraft;
  readonly problems: PresetProblems;
  readonly onChange: (draft: PresetDraft) => void;
  /** A model picked from what the provider serves, after it joined the chain. */
  readonly onPicked?: (model: DiscoveredModel) => void;
  readonly searchRef?: Ref<HTMLInputElement> | undefined;
}) {
  const slugId = `${idPrefix}-slug`;
  const parametersId = `${idPrefix}-parameters`;
  const full = draft.models.length >= CHAIN_LIMIT;
  const slug = draft.slug.trim();

  return (
    <div className="flex flex-col gap-3">
      {slugFixed ? (
        <p className="text-[13px]">
          <span className="text-muted-foreground">Slug </span>
          <code className="font-mono text-xs">{draft.slug}</code>
          <span className="text-muted-foreground"> — never changes: it is the served name.</span>
        </p>
      ) : (
        <Field>
          <Label htmlFor={slugId}>Slug</Label>
          <Input
            id={slugId}
            value={draft.slug}
            maxLength={100}
            placeholder="e.g. rogo-qwen3-8-flash"
            autoComplete="off"
            spellCheck={false}
            className="font-mono text-[13px]"
            aria-invalid={problems.slug === undefined ? undefined : true}
            aria-describedby={`${slugId}-hint`}
            onChange={(event) => {
              onChange({ ...draft, slug: event.target.value });
            }}
          />
          <Hint id={`${slugId}-hint`} problem={problems.slug}>
            Names the preset on the provider. Never changes once added.
          </Hint>
          <p className="text-[13px]">
            <span className="text-muted-foreground">Served name </span>
            <code className="font-mono text-xs">
              {presetServedName(slug === '' ? '<slug>' : slug)}
            </code>
          </p>
        </Field>
      )}

      <fieldset className="flex flex-col gap-2" aria-describedby={`${idPrefix}-chain-hint`}>
        <legend className="mb-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">
          Chain
        </legend>
        <ChainList
          models={draft.models}
          onChange={(models) => {
            onChange({ ...draft, models });
          }}
        />
        <Discovery
          searchRef={searchRef}
          provider={provider}
          chosen={draft.models}
          verb={(servedName) => `Add ${servedName} to the chain`}
          pickHint={
            full
              ? `The chain is full: ${String(CHAIN_LIMIT)} models.`
              : 'Pick a model to add it to the chain.'
          }
          typeInstead="Type a model id below."
          whenUnavailable={
            <TypedModel
              idPrefix={idPrefix}
              full={full}
              onAdd={(model) => {
                onChange({ ...draft, models: addToChain(draft.models, model) });
              }}
            />
          }
          onPick={(model) => {
            onChange({ ...draft, models: addToChain(draft.models, model.servedName) });
            onPicked?.(model);
          }}
        />
        <Hint id={`${idPrefix}-chain-hint`} problem={problems.chain}>
          {`The first is the model asked for; the rest are what ${kindName} falls back to, in order. One to ${String(CHAIN_LIMIT)} models.`}
        </Hint>
      </fieldset>

      <Field>
        <Label htmlFor={parametersId}>Preset parameters (JSON)</Label>
        <Textarea
          id={parametersId}
          rows={3}
          value={draft.parameters}
          placeholder='{ "temperature": 0.2 }'
          spellCheck={false}
          className="font-mono text-xs leading-5"
          aria-invalid={problems.parameters === undefined ? undefined : true}
          aria-describedby={`${parametersId}-hint`}
          onChange={(event) => {
            onChange({ ...draft, parameters: event.target.value });
          }}
        />
        <Hint id={`${parametersId}-hint`} problem={problems.parameters}>
          Sent with the chain: temperature, provider routing and the like. Never model or models:
          those are the chain.
        </Hint>
      </Field>
    </div>
  );
}
