// A row of value+label cells (`3 files`, `1 test file`) with a fixed gap and
// no separator glyph — no middle-dots, no pipes — and no pill/chip chrome
// around any cell. Plain numbers read as facts; dressing them up as chips
// makes them compete with the actual status pills on the same row.

import type { ReactNode } from 'react';

import { cn } from '@/shared/lib/utils';

export interface NumberItem {
  readonly value: ReactNode;
  readonly label: string;
  readonly tone?: string | undefined;
}

export function Numbers({ items }: { readonly items: readonly NumberItem[] }) {
  if (items.length === 0) return null;
  return (
    <div data-testid="numbers" className="flex flex-wrap items-baseline gap-4">
      {items.map((item, i) => (
        // Index-derived keys: `items` is a fixed, ordered, non-reorderable
        // list per render (same precedent as `Highlights` in stepPanelKit.tsx).
        // biome-ignore lint/suspicious/noArrayIndexKey: items are a fixed, ordered list per render — position is their identity
        <span key={i} className="flex items-baseline gap-1">
          <span className={cn('tabular-nums', item.tone)}>{item.value}</span>
          <span className="text-muted-foreground">{item.label}</span>
        </span>
      ))}
    </div>
  );
}
