// Who reported or created something (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 2): a work item's Reporter and "Created by", later a CR's `createdBy`.
//
// A reporter is free text on purpose — a person, or a system such as a
// postmortem or a code review — so `PersonInput` is an `Input` whose
// suggestions (the signed-in user, people seen before) come through a
// `datalist` and never limit what can be typed. `Person` shows one: an email
// reads as its local part, with the full address on hover.

import { type ComponentProps, useId } from 'react';

import { Input } from '@/shared/components/ui/input';

type PersonInputProps = Omit<
  ComponentProps<typeof Input>,
  'value' | 'onChange' | 'list' | 'type' | 'variant'
> & {
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** Offered while typing; anything else can still be typed. */
  readonly suggestions?: readonly string[];
};

export function PersonInput({
  value,
  onChange,
  suggestions = [],
  placeholder = 'A person, or a system such as a postmortem',
  ...props
}: PersonInputProps) {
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

const EMAIL = /^([^\s@]+)@[^\s@]+$/;

export function Person({
  value,
  className,
}: {
  /** A reporter or creator as stored: a name, an email, or a system's words. */
  readonly value: string | null | undefined;
  readonly className?: string;
}) {
  const text = value?.trim() ?? '';
  if (text === '') return null;
  const local = EMAIL.exec(text)?.[1];
  if (local === undefined) return <span className={className}>{text}</span>;
  return (
    <span className={className} title={text}>
      {local}
    </span>
  );
}
