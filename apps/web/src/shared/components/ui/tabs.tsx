'use client';

// A row of tabs, each picking which panel shows — VS Code's bottom panel
// (Terminal / Debug Console), the CR page's plan panel. The ARIA tabs
// pattern: a `tablist` of `tab`s, one tab stop (roving tabIndex on the
// selected tab), Left/Right move AND select (wrapping), Home/End go to the
// ends, and each tab names the `tabpanel` it controls by id. The panel itself
// is the caller's: render `<TabPanel>` for the selected tab only.
//
// `selected` may be null — a panel put away shows its tabs, none of them
// selected; the tab stop is then the one `selected` would be (`focusTab`).

import type { ComponentProps, KeyboardEvent, ReactNode } from 'react';

import { cn } from '@/shared/lib/utils';

export interface TabItem<V extends string> {
  readonly value: V;
  readonly label: ReactNode;
}

// The id of a tab and of the panel it controls, from the list's `idBase`.
export function tabId(idBase: string, value: string): string {
  return `${idBase}-tab-${value}`;
}
export function tabPanelId(idBase: string, value: string): string {
  return `${idBase}-panel-${value}`;
}

// Which tab each key moves to from the one at `at` of `n`.
const KEY_TO = new Map<string, (at: number, n: number) => number>([
  ['ArrowRight', (at, n) => (at + 1) % n],
  ['ArrowLeft', (at, n) => (at - 1 + n) % n],
  ['Home', () => 0],
  ['End', (_at, n) => n - 1],
]);

type ListName = { readonly 'aria-label': string } | { readonly 'aria-labelledby': string };

function Tabs<V extends string>({
  items,
  selected,
  focusTab,
  onSelect,
  idBase,
  className,
  ...props
}: Omit<ComponentProps<'div'>, 'onSelect' | 'children'> &
  ListName & {
    readonly items: readonly TabItem<V>[];
    /** The tab whose panel shows; null when no panel shows. */
    readonly selected: V | null;
    /** The tab stop when `selected` is null; the first tab when absent. */
    readonly focusTab?: V;
    readonly onSelect: (value: V) => void;
    /** Prefix of the tabs' and panels' ids, unique on the page. */
    readonly idBase: string;
  }) {
  const stop = selected ?? focusTab ?? items.at(0)?.value;

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const at = items.findIndex((item) => item.value === stop);
    const to = KEY_TO.get(event.key)?.(Math.max(at, 0), items.length);
    if (to === undefined) return;
    event.preventDefault();
    const next = items.at(to);
    if (next === undefined) return;
    onSelect(next.value);
    event.currentTarget.parentElement
      ?.querySelectorAll<HTMLElement>('[role="tab"]')
      .item(to)
      .focus();
  };

  return (
    <div
      role="tablist"
      data-slot="tabs"
      className={cn('flex min-w-0 items-center gap-1 overflow-x-auto', className)}
      {...props}
    >
      {items.map((item) => {
        const isSelected = item.value === selected;
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            id={tabId(idBase, item.value)}
            aria-selected={isSelected}
            aria-controls={isSelected ? tabPanelId(idBase, item.value) : undefined}
            tabIndex={item.value === stop ? 0 : -1}
            data-slot="tab"
            data-testid={`${idBase}-tab-${item.value}`}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-sm px-2 py-0.5 text-xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 aria-selected:bg-muted aria-selected:font-medium aria-selected:text-foreground"
            onKeyDown={handleKeyDown}
            onClick={() => {
              onSelect(item.value);
            }}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

// The selected tab's panel, labelled by its tab.
function TabPanel({
  idBase,
  value,
  className,
  ...props
}: ComponentProps<'div'> & { readonly idBase: string; readonly value: string }) {
  return (
    <div
      role="tabpanel"
      id={tabPanelId(idBase, value)}
      aria-labelledby={tabId(idBase, value)}
      data-slot="tab-panel"
      className={cn('outline-none', className)}
      {...props}
    />
  );
}

export { TabPanel, Tabs };
