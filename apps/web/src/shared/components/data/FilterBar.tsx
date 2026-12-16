'use client';

// A list's toolbar: the search box, the filter menus the page hands it (as
// children, usually `FilterMenu`s), "Reset" while anything differs from the
// defaults, and the count on the right ("19 of 26 work items").
//
// `/` anywhere on the page focuses the search (`useShortcuts`, so it is not
// taken from someone typing in another field). Enter in it calls
// `onSubmitSearch` with the text, so a page can open the item whose number
// was typed. The bar owns no filter state: what is searched, what is on and
// what "the defaults" are belong to the page (usually its URL).

import { type ReactNode, useRef } from 'react';

import { Button } from '@/shared/components/ui/button';
import { SearchIcon } from '@/shared/components/ui/icons';
import { Input } from '@/shared/components/ui/input';
import { Kbd } from '@/shared/components/ui/kbd';
import { useShortcuts } from '@/shared/hooks/useShortcuts';
import { cn } from '@/shared/lib/utils';

export interface FilterBarProps {
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  /** Enter in the search box, with its text: open a number, say. */
  readonly onSubmitSearch?: (query: string) => void;
  /** Whether anything differs from the defaults; "Reset" shows only then. */
  readonly canReset: boolean;
  readonly onReset: () => void;
  /** The tally on the right, as the page words it: "19 of 26 work items". */
  readonly count: ReactNode;
  /** The filter menus. */
  readonly children?: ReactNode;
  /** The search box's accessible name. */
  readonly searchLabel?: string;
  readonly searchPlaceholder?: string;
  readonly className?: string;
}

export function FilterBar({
  query,
  onQueryChange,
  onSubmitSearch,
  canReset,
  onReset,
  count,
  children,
  searchLabel = 'Search',
  searchPlaceholder = 'Search titles, or type a number',
  className,
}: FilterBarProps) {
  const searchRef = useRef<HTMLInputElement>(null);

  useShortcuts({
    '/': () => {
      searchRef.current?.focus();
    },
  });

  return (
    <div data-slot="filter-bar" className={cn('flex flex-wrap items-center gap-1.5', className)}>
      <div className="relative w-full sm:w-68">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={searchRef}
          type="search"
          aria-label={searchLabel}
          aria-keyshortcuts="/"
          placeholder={searchPlaceholder}
          autoComplete="off"
          spellCheck={false}
          value={query}
          className="h-8 pr-8 pl-8 text-[13px]"
          onChange={(event) => {
            onQueryChange(event.target.value);
          }}
          onKeyDown={(event) => {
            // Enter that ends an IME composition is the input method's.
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            if (onSubmitSearch === undefined) return;
            event.preventDefault();
            onSubmitSearch(event.currentTarget.value);
          }}
        />
        {/* The hint makes way for the browser's own clear button once there is text. */}
        {query === '' ? (
          <Kbd
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2"
          >
            /
          </Kbd>
        ) : null}
      </div>
      {children}
      {canReset ? (
        <Button type="button" variant="link" size="sm" className="h-8 px-1.5" onClick={onReset}>
          Reset
        </Button>
      ) : null}
      <span
        role="status"
        className="ml-auto whitespace-nowrap text-xs text-muted-foreground tabular-nums"
      >
        {count}
      </span>
    </div>
  );
}
