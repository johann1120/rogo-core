// Where a Bug was seen (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 2): the environment and, when known, the version deployed there, as
// one line — "production, v1.4.2 (abc123)".
//
// Free text for now: an `Input` with optional suggestions (the environments
// seen before) through a `datalist`. Later it becomes a picker of the
// product's environments that fills in the version deployed there; the value
// keeps this shape, so what is stored today still reads the same then.

import { type ComponentProps, useId } from 'react';

import { Input } from '@/shared/components/ui/input';

type EnvironmentFieldProps = Omit<
  ComponentProps<typeof Input>,
  'value' | 'onChange' | 'list' | 'type' | 'variant'
> & {
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** Offered while typing; anything else can still be typed. */
  readonly suggestions?: readonly string[];
};

export function EnvironmentField({
  value,
  onChange,
  suggestions = [],
  placeholder = 'production, v1.4.2 (abc123)',
  ...props
}: EnvironmentFieldProps) {
  const listId = useId();
  const offered = [...new Set(suggestions)];
  return (
    <>
      <Input
        variant="ghost"
        type="text"
        autoComplete="off"
        list={offered.length > 0 ? listId : undefined}
        placeholder={placeholder}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        {...props}
      />
      {offered.length > 0 ? (
        <datalist id={listId}>
          {offered.map((suggestion) => (
            <option key={suggestion} value={suggestion} />
          ))}
        </datalist>
      ) : null}
    </>
  );
}
