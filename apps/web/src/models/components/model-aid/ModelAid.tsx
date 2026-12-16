// The frame around every model aid (_plans/initiatives-and-epics/detailed-design-stage1.md,
// decision 8 and chunk 3b). The model aids; it never drives: what it suggests
// sits beside the fields, each suggestion with its reason, for a person to
// take or ignore.
//
// - `idle` — nothing at all: no answer yet, an empty or failed one, or
//   dismissed. No space is kept for it.
// - `thinking` — a small pulsing dot, no spinner and no words on screen. It
//   takes no height (it floats at the aid's place), so a question that comes
//   back empty never moved the fields below; with reduced motion it holds still.
// - `ready` — the title, the suggestions (`children`) and a dismiss (×).
//
// `layout="block"` is a tinted box with the title above the suggestions
// ("Already in the list?" under a title); `layout="inline"` is one wrapping
// row, title first (the "Suggested" chips under a picker).

import type { ReactNode } from 'react';

import { Button } from '@/shared/components/ui/button';
import { XIcon } from '@/shared/components/ui/icons';
import { cn } from '@/shared/lib/utils';

import type { AidState } from './useAid';

function ModelAid({
  state,
  title,
  onDismiss,
  dismissLabel = 'Dismiss the suggestions',
  thinkingLabel = 'Looking for suggestions',
  layout = 'block',
  className,
  children,
}: {
  readonly state: AidState;
  /** What the suggestions answer: "Already in the list?", "Suggested". */
  readonly title: string;
  readonly onDismiss: () => void;
  /** The dismiss button's accessible name; name the aid when a form has two. */
  readonly dismissLabel?: string;
  /** Said to a screen reader while it thinks. */
  readonly thinkingLabel?: string;
  readonly layout?: 'block' | 'inline';
  readonly className?: string | undefined;
  /** The suggestions, each with its reason. */
  readonly children?: ReactNode;
}) {
  if (state === 'idle') return null;

  if (state === 'thinking') {
    return (
      <div data-slot="model-aid" data-state="thinking" className={cn('relative h-0', className)}>
        <span role="status" className="absolute top-1 left-0 flex">
          <span
            aria-hidden="true"
            data-slot="model-aid-pulse"
            className="size-1.5 animate-pulse rounded-full bg-info/70 motion-reduce:animate-none"
          />
          <span className="sr-only">{thinkingLabel}</span>
        </span>
      </div>
    );
  }

  const dismiss = (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={dismissLabel}
      title="Dismiss"
      className="size-5 shrink-0 rounded-sm text-muted-foreground hover:text-foreground"
      onClick={onDismiss}
    >
      <XIcon className="size-2.75" />
    </Button>
  );

  if (layout === 'inline') {
    return (
      <div
        role="status"
        data-slot="model-aid"
        data-state="ready"
        className={cn('flex flex-wrap items-center gap-1.5 pt-1 pb-0.5', className)}
      >
        <span className="mr-0.5 text-xs text-info">{title}</span>
        {children}
        {dismiss}
      </div>
    );
  }

  return (
    <div
      role="status"
      data-slot="model-aid"
      data-state="ready"
      className={cn(
        'flex flex-col gap-1.5 rounded-md border border-info/22 bg-info/7 px-3 py-2 text-[13px]',
        className,
      )}
    >
      <div className="flex items-center gap-2">
        <span className="flex-1 text-xs text-info">{title}</span>
        {dismiss}
      </div>
      {children}
    </div>
  );
}

export { ModelAid };
