'use client';

import type { Agent } from '@rogo/api-schemas';

import { FieldHint } from '@/shared/components/ui/field';
import { Select } from '@/shared/components/ui/select';

export interface AgentSelectEmptyOption {
  readonly value: string;
  readonly label: string;
}

// A flat list of agent names, sorted. Nothing else: the name is already
// computed from the agent's own attributes (harness, who starts the session,
// model, effort), so it says what the agent runs on without a second column
// of prose beside it and without `<optgroup>` headings re-sorting the same
// facts into buckets. The hint beneath says what picking the selected one
// means.
export function AgentSelect({
  id,
  agents,
  value,
  onChange,
  emptyOption,
  ...selectProps
}: {
  readonly id: string;
  readonly agents: readonly Agent[];
  readonly value: string;
  readonly onChange: (agentId: string) => void;
  readonly emptyOption?: AgentSelectEmptyOption;
} & Omit<React.ComponentProps<typeof Select>, 'id' | 'value' | 'onChange' | 'children' | 'ref'>) {
  const sorted = agents.toSorted((a, b) => a.name.localeCompare(b.name));
  const selected = sorted.find((a) => a.id === value);

  return (
    <>
      <Select
        id={id}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        {...selectProps}
      >
        {emptyOption && <option value={emptyOption.value}>{emptyOption.label}</option>}
        {sorted.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </Select>
      <FieldHint>{selected?.description ?? emptyOption?.label ?? ''}</FieldHint>
    </>
  );
}
