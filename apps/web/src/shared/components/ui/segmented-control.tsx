'use client';

// A short set of exclusive choices shown side by side — the kind of a new work
// item, a Request's type, Write/Preview. A radio group, so it is one tab stop:
// Tab lands on the chosen option, the arrow keys move AND choose (the radio
// pattern), and a screen reader hears "radio, 2 of 4". Each option is a
// `<button role="radio">` rather than a native radio, whose box the design
// does not want and which cannot carry an icon beside its label.

import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps, KeyboardEvent, ReactNode } from 'react';

import { cn } from '@/shared/lib/utils';

const segmentVariants = cva(
  'inline-flex items-center gap-1.5 whitespace-nowrap rounded-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-checked:bg-card aria-checked:text-foreground aria-checked:shadow-xs',
  {
    variants: {
      size: {
        default: 'h-7 px-2.5 text-[13px]',
        sm: 'h-6 px-2 text-xs',
      },
    },
    defaultVariants: { size: 'default' },
  },
);

export interface SegmentedOption<V extends string> {
  readonly value: V;
  readonly label: ReactNode;
  readonly icon?: ReactNode;
  readonly disabled?: boolean;
}

// A radio group needs a name: one of the two ARIA ways to give it is required.
type GroupName = { readonly 'aria-label': string } | { readonly 'aria-labelledby': string };

// How far each arrow key moves the choice; any other key is not ours.
const STEP: ReadonlyMap<string, number> = new Map([
  ['ArrowRight', 1],
  ['ArrowDown', 1],
  ['ArrowLeft', -1],
  ['ArrowUp', -1],
]);

function SegmentedControl<V extends string>({
  options,
  value,
  onValueChange,
  size,
  className,
  ...props
}: Omit<ComponentProps<'div'>, 'onChange' | 'children' | 'defaultValue'> &
  VariantProps<typeof segmentVariants> &
  GroupName & {
    readonly options: readonly SegmentedOption<V>[];
    readonly value: V;
    readonly onValueChange: (value: V) => void;
  }) {
  const enabled = options.filter((option) => option.disabled !== true);
  // The one tab stop: the chosen option, or the first that can be chosen.
  const tabStop = enabled.some((option) => option.value === value) ? value : enabled.at(0)?.value;

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = STEP.get(event.key);
    if (step === undefined || enabled.length === 0) return;
    event.preventDefault();
    const current = enabled.findIndex((option) => option.value === value);
    // Nothing chosen yet: → starts at the first option, ← at the last.
    const from = current === -1 && step < 0 ? 0 : current;
    const next = enabled.at((from + step + enabled.length) % enabled.length);
    if (next === undefined) return;
    onValueChange(next.value);
    // The radios render in `enabled` order among themselves, so the n-th
    // enabled radio in the DOM is `next`.
    const radios = event.currentTarget.parentElement?.querySelectorAll<HTMLElement>(
      '[role="radio"]:not(:disabled)',
    );
    radios?.item(enabled.indexOf(next)).focus();
  };

  return (
    <div
      role="radiogroup"
      data-slot="segmented-control"
      className={cn(
        'inline-flex max-w-full gap-0.5 overflow-x-auto rounded-md bg-muted p-0.5',
        className,
      )}
      {...props}
    >
      {options.map((option) => (
        // biome-ignore lint/a11y/useSemanticElements: a native radio cannot draw a segment with an icon; role="radio" buttons in a role="radiogroup" is the ARIA radio pattern
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          tabIndex={option.value === tabStop ? 0 : -1}
          disabled={option.disabled}
          className={segmentVariants({ size })}
          onKeyDown={handleKeyDown}
          onClick={() => {
            onValueChange(option.value);
          }}
        >
          {option.icon}
          {option.label}
        </button>
      ))}
    </div>
  );
}

export { SegmentedControl, segmentVariants };
