'use client';

// A list of actions — New, a row's ⋯, the pane's ⋯ — usually inside a
// `Popover`. The ARIA menu pattern: the arrow keys move focus (wrapping),
// Home/End jump, Enter/Space pick (each item is a real `<button>`, so that
// part is the platform's). One tab stop, the checked item or else the first,
// which also takes focus when the menu mounts: a menu opens to be used from
// the keyboard at once.
//
// Items are data, not children, so the menu knows its own order for the keys
// and can wrap a heading's items in a labelled group without the caller
// nesting anything. A heading starts a group that runs to the next separator
// or heading.

import {
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
} from 'react';

import { CheckMark } from '@/shared/components/ui/checkbox';
import { Kbd } from '@/shared/components/ui/kbd';
import { cn } from '@/shared/lib/utils';

export interface MenuItem {
  readonly kind?: 'item';
  /** What `onSelect` is called with; also the item's key. */
  readonly id: string;
  readonly label: ReactNode;
  readonly icon?: ReactNode;
  /** A line under the label saying what the item does. */
  readonly description?: ReactNode;
  /** The shortcut that does the same thing, shown as a `Kbd`. */
  readonly kbd?: string;
  /** Set (true or false) for an item that is a choice: it renders as `menuitemcheckbox`. */
  readonly checked?: boolean;
  readonly danger?: boolean;
  readonly disabled?: boolean;
}

export type MenuEntry =
  | MenuItem
  | { readonly kind: 'separator'; readonly id: string }
  | { readonly kind: 'heading'; readonly id: string; readonly label: ReactNode };

type Heading = Extract<MenuEntry, { kind: 'heading' }>;

// The entries as rendered: loose items and separators, and a heading with the
// items under it.
type Block =
  | { readonly kind: 'entry'; readonly entry: MenuItem | Extract<MenuEntry, { kind: 'separator' }> }
  | { readonly kind: 'group'; readonly heading: Heading; readonly items: MenuItem[] };

function toBlocks(entries: readonly MenuEntry[]): Block[] {
  const blocks: Block[] = [];
  let group: MenuItem[] | null = null;
  for (const entry of entries) {
    if (entry.kind === 'heading') {
      group = [];
      blocks.push({ kind: 'group', heading: entry, items: group });
    } else if (entry.kind === 'separator') {
      group = null;
      blocks.push({ kind: 'entry', entry });
    } else if (group === null) {
      blocks.push({ kind: 'entry', entry });
    } else {
      group.push(entry);
    }
  }
  return blocks;
}

const ITEM = 'menu-item';

function Menu({
  items,
  onSelect,
  className,
  ...props
}: Omit<ComponentProps<'div'>, 'onSelect' | 'children'> & {
  readonly items: readonly MenuEntry[];
  readonly onSelect: (id: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const baseId = useId();
  const enabled = items.filter(
    (entry): entry is MenuItem =>
      entry.kind !== 'separator' && entry.kind !== 'heading' && entry.disabled !== true,
  );
  const initial = (enabled.find((item) => item.checked === true) ?? enabled.at(0))?.id;

  // Focus the initial item once the menu is on screen. A passive effect runs
  // after every layout effect of the same commit, so inside a `Popover` the
  // popover is already shown (a hidden element cannot take focus).
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[data-initial="true"]')?.focus();
  }, []);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = [
      ...event.currentTarget.querySelectorAll<HTMLElement>(`[data-slot="${ITEM}"]:not(:disabled)`),
    ];
    if (buttons.length === 0) return;
    const focused = document.activeElement;
    const current = focused instanceof HTMLElement ? buttons.indexOf(focused) : -1;
    let next: number;
    switch (event.key) {
      case 'ArrowDown': {
        next = (current + 1) % buttons.length;
        break;
      }
      case 'ArrowUp': {
        next = current <= 0 ? buttons.length - 1 : current - 1;
        break;
      }
      case 'Home': {
        next = 0;
        break;
      }
      case 'End': {
        next = buttons.length - 1;
        break;
      }
      default: {
        return;
      }
    }
    // The keys the menu moves by are the menu's: a list behind it must not
    // move its own selection too.
    event.preventDefault();
    event.stopPropagation();
    buttons.at(next)?.focus();
  };

  const renderItem = (item: MenuItem) => (
    <button
      key={item.id}
      type="button"
      {...(item.checked === undefined
        ? { role: 'menuitem' }
        : { role: 'menuitemcheckbox', 'aria-checked': item.checked })}
      data-slot={ITEM}
      data-initial={item.id === initial}
      tabIndex={item.id === initial ? 0 : -1}
      disabled={item.disabled}
      className={cn(
        'flex w-full items-start gap-2 rounded-sm px-2 py-1.5 text-left text-[13px] outline-none hover:bg-muted focus:bg-muted disabled:pointer-events-none disabled:opacity-50',
        item.danger === true && 'text-destructive',
      )}
      onClick={() => {
        onSelect(item.id);
      }}
    >
      {item.icon === undefined ? null : (
        <span className="inline-flex h-5 shrink-0 items-center">{item.icon}</span>
      )}
      <span className="flex min-w-0 flex-1 flex-col leading-5">
        <span>{item.label}</span>
        {item.description === undefined ? null : (
          <span className="text-xs leading-4 text-muted-foreground">{item.description}</span>
        )}
      </span>
      {item.kbd === undefined ? null : <Kbd className="mt-0.5">{item.kbd}</Kbd>}
      {item.checked === true ? <CheckMark className="mt-0.75 text-foreground" /> : null}
    </button>
  );

  return (
    <div
      ref={ref}
      role="menu"
      tabIndex={-1}
      data-slot="menu"
      className={cn('flex flex-col p-1 outline-none', className)}
      onKeyDown={handleKeyDown}
      {...props}
    >
      {toBlocks(items).map((block) => {
        if (block.kind === 'group') {
          const headingId = `${baseId}-${block.heading.id}`;
          return (
            // biome-ignore lint/a11y/useSemanticElements: a menu's group is role="group" (ARIA menu pattern); a <fieldset> is a form control group
            <div key={block.heading.id} role="group" aria-labelledby={headingId}>
              <div
                id={headingId}
                className="px-2 pt-2 pb-1.5 text-xs font-semibold text-muted-foreground"
              >
                {block.heading.label}
              </div>
              {block.items.map((item) => renderItem(item))}
            </div>
          );
        }
        if (block.entry.kind === 'separator') {
          return <hr key={block.entry.id} className="-mx-1 my-1" />;
        }
        return renderItem(block.entry);
      })}
    </div>
  );
}

export { Menu };
