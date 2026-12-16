'use client';

// "Fall back to" on the agent form (_plans/llm-provider-design/design.md, D7, R41): the models a
// run moves to, in order, when its own model's provider is rate-limited, down or failing. Added
// one at a time from what passes the rules (`fallbackChoices`), moved up and down, removed. A
// picked model whose family is not stated offers none: a chain stays in the model's family.

import { Button } from '@/shared/components/ui/button';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { ChevronDownIcon, XIcon } from '@/shared/components/ui/icons';
import { Label } from '@/shared/components/ui/label';
import { Select } from '@/shared/components/ui/select';

import { type EntryGroup, type EntryRef, entryWords, moveLink } from './entries';

const HINT =
  'Used, in order, when the model’s provider is rate-limited, down or failing. Stays in the model’s family.';
const FAMILYLESS = 'The model’s family is not stated, so it cannot fail over.';

export function FallbackField({
  family,
  chain,
  choices,
  onChange,
}: {
  readonly family: string | null;
  readonly chain: readonly EntryRef[];
  readonly choices: readonly EntryGroup[];
  readonly onChange: (chain: string[]) => void;
}) {
  const ids = chain.map((ref) => ref.entry.id);
  let placeholder = 'Add a model to fall back to…';
  if (family === null) placeholder = 'None: the family is not stated';
  else if (choices.length === 0) placeholder = `No other ${family} model to add`;

  return (
    <Field>
      <Label htmlFor="new-agent-fallback">Fall back to</Label>
      {chain.length === 0 ? null : (
        <ol aria-label="Fallback models, in order" className="flex flex-col gap-1">
          {chain.map((ref, index) => {
            const words = entryWords(ref);
            return (
              <li
                key={ref.entry.id}
                className="flex items-center gap-1 rounded-md border px-2 py-0.5 text-[13px]"
              >
                <span className="w-5 tabular-nums text-muted-foreground">{index + 1}.</span>
                <span className="min-w-0 flex-1 truncate">{words}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7 text-muted-foreground"
                  aria-label={`Move ${words} up`}
                  disabled={index === 0}
                  onClick={() => {
                    onChange(moveLink(ids, ref.entry.id, -1));
                  }}
                >
                  <ChevronDownIcon className="size-3.5 rotate-180" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7 text-muted-foreground"
                  aria-label={`Move ${words} down`}
                  disabled={index === chain.length - 1}
                  onClick={() => {
                    onChange(moveLink(ids, ref.entry.id, 1));
                  }}
                >
                  <ChevronDownIcon className="size-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7 text-muted-foreground"
                  aria-label={`Remove ${words}`}
                  onClick={() => {
                    onChange(ids.filter((id) => id !== ref.entry.id));
                  }}
                >
                  <XIcon className="size-3.5" />
                </Button>
              </li>
            );
          })}
        </ol>
      )}
      <Select
        id="new-agent-fallback"
        value=""
        disabled={choices.length === 0}
        aria-describedby="new-agent-fallback-hint"
        onChange={(event) => {
          if (event.target.value !== '') onChange([...ids, event.target.value]);
        }}
      >
        <option value="">{placeholder}</option>
        {choices.map(({ provider, entries }) => (
          <optgroup key={provider.id} label={provider.id}>
            {entries.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label}
              </option>
            ))}
          </optgroup>
        ))}
      </Select>
      <FieldHint id="new-agent-fallback-hint">{family === null ? FAMILYLESS : HINT}</FieldHint>
    </Field>
  );
}
