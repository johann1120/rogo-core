'use client';

// What an edited record shows once it has changes: "Unsaved changes",
// Discard changes, and Save with its key hint. Saving is explicit, so this is
// the only place a draft leaves the screen.
//
// It renders only what it is given: the caller shows it when the draft is
// dirty, wires ⌘S (`useShortcuts`) and asks before leaving (`useUnsavedGuard`).
// While `saving`, both buttons hold still so a second click cannot race the
// first save.

import type { ComponentProps } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Kbd } from '@/shared/components/ui/kbd';
import { useModKeyLabel } from '@/shared/hooks/useShortcuts';
import { cn } from '@/shared/lib/utils';

export function SaveBar({
  onSave,
  onDiscard,
  saving = false,
  className,
  ...props
}: {
  readonly onSave: () => void;
  readonly onDiscard: () => void;
  readonly saving?: boolean;
} & Omit<ComponentProps<'div'>, 'children'>) {
  const mod = useModKeyLabel();

  return (
    <div
      data-slot="save-bar"
      className={cn('inline-flex flex-wrap items-center gap-2', className)}
      {...props}
    >
      <span className="text-muted-foreground text-xs">Unsaved changes</span>
      <Button type="button" variant="outline" size="sm" disabled={saving} onClick={onDiscard}>
        Discard changes
      </Button>
      {/* The key cap is for the eye; `aria-keyshortcuts` says it to a screen
          reader, and keeps the button's name "Save". */}
      <Button
        type="button"
        size="sm"
        disabled={saving}
        aria-keyshortcuts={mod === '⌘' ? 'Meta+S' : 'Control+S'}
        onClick={onSave}
      >
        {saving ? 'Saving…' : 'Save'}
        {/* On the ink button the key cap takes the button's own colours. */}
        <Kbd
          aria-hidden="true"
          className="border-current/35 bg-transparent text-current opacity-70"
        >
          {mod === '⌘' ? '⌘S' : `${mod} S`}
        </Kbd>
      </Button>
    </div>
  );
}
