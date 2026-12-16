'use client';

// The list of a merge conflict's conflicts (_plans/merge-conflict-with-main.md 4.4), grouped by
// file in the merge's order, each with where it sits and its state — Claude proposing, Claude
// proposed what, decided as what. Clicking one opens it in the pane.

import type { BaseConflictItemView, BaseConflictView } from '@rogo/api-schemas';

import { Button } from '@/shared/components/ui/button';
import { cn } from '@/shared/lib/utils';

import { itemStateWords } from './baseConflictWords';

function byFile(items: readonly BaseConflictItemView[]): [string, BaseConflictItemView[]][] {
  const files = new Map<string, BaseConflictItemView[]>();
  for (const item of items) files.set(item.path, [...(files.get(item.path) ?? []), item]);
  return [...files];
}

export function ConflictList({
  view,
  selectedId,
  onSelect,
}: {
  readonly view: BaseConflictView;
  readonly selectedId: string | null;
  readonly onSelect: (itemId: string) => void;
}) {
  return (
    <nav aria-label="Conflicts" className="flex flex-col gap-4 p-4" data-testid="conflict-list">
      {byFile(view.items).map(([path, items]) => (
        <section key={path} className="flex flex-col gap-1">
          <h2 className="break-all font-mono text-xs text-muted-foreground">{path}</h2>
          <ul className="flex flex-col gap-1">
            {items.map((item) => {
              const selected = item.id === selectedId;
              return (
                <li key={item.id}>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-current={selected ? 'true' : undefined}
                    data-testid={`conflict-row-${item.key}`}
                    className={cn(
                      'h-auto w-full flex-col items-start gap-0.5 px-3 py-2 text-left',
                      selected && 'bg-muted',
                    )}
                    onClick={() => {
                      onSelect(item.id);
                    }}
                  >
                    <span className="text-sm font-medium">
                      {item.key}
                      {item.startLine === null
                        ? ' · whole file'
                        : ` · line ${String(item.startLine)}`}
                    </span>
                    <span
                      className={cn(
                        'text-xs',
                        item.decision === null ? 'text-muted-foreground' : 'text-success',
                      )}
                    >
                      {itemStateWords(item, view)}
                    </span>
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </nav>
  );
}
