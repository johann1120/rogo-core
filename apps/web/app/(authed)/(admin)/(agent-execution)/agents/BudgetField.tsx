'use client';

// "USD limit per run" on the agent form (_plans/llm-provider-design/design.md, D9, R44): the live
// spend at which a metered run is stopped. Only a keyed provider bills, so the form asks for one
// only when the picked model or a model it falls back to is on a keyed provider; the api refuses
// a ceiling on an agent nothing of which is billed.

import type { Provider } from '@rogo/api-schemas';
import { readBudget } from '@/agent-execution/lib/agents';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';

import type { EntryGroup, EntryRef } from './entries';

const HINT =
  'Stops a run that spends past it — a guard against a runaway run, set high: a run stopped part-way costs more to start again.';

/** Whether anything the agent may run on bills: the picked entry or a link of its chain. */
export function billed(
  groups: readonly EntryGroup[],
  picked: string,
  chain: readonly EntryRef[],
): boolean {
  const provider: Provider | undefined = groups.find((group) =>
    group.entries.some((entry) => entry.id === picked),
  )?.provider;
  return (provider?.keyed ?? false) || chain.some((ref) => ref.provider.keyed);
}

/**
 * What the form sends for the ceiling: the number typed; `null` when a template's own ceiling
 * was cleared (empty is none, and absent would be the template's); nothing otherwise, which is
 * the template's — none for every dsh template.
 */
export function budgetToSend(
  asked: boolean,
  text: string,
  templateUsd: number | null,
): { maxBudgetUsd?: number | null } {
  if (!asked) return {};
  const read = readBudget(text);
  if (!read.ok) return {};
  if (read.usd !== null) return { maxBudgetUsd: read.usd };
  return templateUsd === null ? {} : { maxBudgetUsd: null };
}

export function BudgetField({
  text,
  onChange,
}: {
  readonly text: string;
  readonly onChange: (text: string) => void;
}) {
  const read = readBudget(text);
  return (
    <Field>
      <Label htmlFor="new-agent-budget">USD limit per run</Label>
      <Input
        id="new-agent-budget"
        inputMode="decimal"
        value={text}
        placeholder="none"
        autoComplete="off"
        aria-invalid={read.ok ? undefined : true}
        aria-describedby="new-agent-budget-hint"
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      <FieldHint id="new-agent-budget-hint" tone={read.ok ? 'muted' : 'error'}>
        {read.ok ? HINT : read.problem}
      </FieldHint>
    </Field>
  );
}
