'use client';

// A list of records in folding sections, drawn as a treegrid: a sticky header
// row, then each section's heading (with its count, a fold and an action such
// as "+ New bug") and its rows — tree rows indented by level, a muted context
// row, a footer row ("+ Add epic to I-3") that spans the grid. Generic over the
// row type: the caller says what each cell shows (`renderCell`), the list
// owns the layout, the marks and the keyboard. An empty section is not drawn.
//
// Columns drop out as the list narrows (the pane opens, a small window). The
// list is a size container (`@container/list`); a column's `priority` (1 goes
// first … 5 last; none = always shown) hides its cells below that level's
// width with a literal container-query class, and every row's grid template
// switches with them, so no empty track is left behind. The templates are
// computed during render from `columns` and set as CSS variables on the list
// (`--cols-0` … `--cols-5`); the row's literal classes pick one per width.
// Nothing measures the layout.
//
// The keyboard: a treegrid whose rows take focus (one tab stop, the roving
// row). On a focused row ↑↓ and j/k move the cursor over the visible rows in
// order (`onCursorChange`), Enter opens it (`onOpen`). The cursor is the
// caller's (it may drive j/k globally too, with `visibleRowKeys`); one effect
// follows it — scrolling its row into view, and moving focus to it when focus
// was on another row. A click on a row opens it, unless it landed on a
// control inside the row (a status picker, a ⋯ menu, a link).

import {
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useRef,
} from 'react';

import { Button } from '@/shared/components/ui/button';
import { ChevronRightIcon } from '@/shared/components/ui/icons';
import { cn } from '@/shared/lib/utils';

export type ColumnPriority = 1 | 2 | 3 | 4 | 5;

export interface GroupedListColumn {
  readonly id: string;
  readonly header: ReactNode;
  /** A grid track: `'7.5rem'`, `'minmax(12rem,1fr)'`. */
  readonly width: string;
  /** Which narrowing drops it: 1 first … 5 last. None: it always shows (Title, Status). */
  readonly priority?: ColumnPriority;
  readonly align?: 'start' | 'end';
}

export interface GroupedListRow<T> {
  /** The record's identity (a work item id), never an index. */
  readonly key: string;
  /** Tree depth, 0 at the section's root. */
  readonly level: number;
  readonly row: T;
  /** Shown only for its children (an Initiative for its matching Epics): muted. */
  readonly context?: boolean;
  /** A line under a tree ("+ Add epic to I-3"): spans the grid, is not a stop for the cursor. */
  readonly footer?: boolean;
  /** For a row with children: whether they are shown (`aria-expanded`). */
  readonly expanded?: boolean;
}

export interface GroupedListSection<T> {
  readonly id: string;
  readonly title: string;
  readonly count: number;
  readonly collapsed: boolean;
  readonly onToggle: () => void;
  /** At the heading's end: "+ New bug". */
  readonly action?: ReactNode;
  /** Given even while collapsed; a section with no rows is not drawn. */
  readonly rows: readonly GroupedListRow<T>[];
}

export interface GroupedListProps<T> {
  /** The treegrid's accessible name: "Work items". */
  readonly label: string;
  readonly columns: readonly GroupedListColumn[];
  readonly sections: readonly GroupedListSection<T>[];
  readonly renderCell: (row: T, columnId: string) => ReactNode;
  /** What a footer row shows. */
  readonly renderFooter?: (row: T) => ReactNode;
  /** A row's accessible name. */
  readonly rowLabel: (row: T) => string;
  /** The row open in the pane. */
  readonly selectedKey?: string | null;
  /** The keyboard's row. */
  readonly cursorKey?: string | null;
  /** A row to highlight briefly (just created). */
  readonly flashKey?: string | null;
  readonly onOpen: (key: string) => void;
  readonly onCursorChange: (key: string) => void;
  /** Shown under the header when no section has a row. */
  readonly empty?: ReactNode;
  readonly className?: string;
}

// ── Column dropping ─────────────────────────────────────────────────────────
// Literal classes only: Tailwind cannot see a class built from a variable. A
// priority's width is the list width below which it goes, narrowest last so
// it wins (Tailwind sorts `@max-*` widest first).

const PRIORITIES: readonly ColumnPriority[] = [1, 2, 3, 4, 5];

const HIDE_BELOW = new Map<ColumnPriority, string>([
  [1, '@max-[1100px]/list:hidden'],
  [2, '@max-[920px]/list:hidden'],
  [3, '@max-[700px]/list:hidden'],
  [4, '@max-[520px]/list:hidden'],
  [5, '@max-[400px]/list:hidden'],
]);

const ROW_GRID =
  'grid grid-cols-(--cols-0) @max-[1100px]/list:grid-cols-(--cols-1) @max-[920px]/list:grid-cols-(--cols-2) @max-[700px]/list:grid-cols-(--cols-3) @max-[520px]/list:grid-cols-(--cols-4) @max-[400px]/list:grid-cols-(--cols-5)';

/** The grid template left once the columns of `dropped` and lower priorities are gone. */
function template(columns: readonly GroupedListColumn[], dropped: number): string {
  return columns
    .filter((column) => column.priority === undefined || column.priority > dropped)
    .map((column) => column.width)
    .join(' ');
}

/** `--cols-0` (every column) … `--cols-5` (only the columns with no priority). */
export function columnTemplates(columns: readonly GroupedListColumn[]): CSSProperties {
  return Object.fromEntries([
    ['--cols-0', template(columns, 0)],
    ...PRIORITIES.map((priority) => [`--cols-${String(priority)}`, template(columns, priority)]),
  ]) as CSSProperties;
}

function cellClass(column: GroupedListColumn): string {
  return cn(
    'flex min-w-0 items-center gap-1.5',
    column.priority === undefined ? null : HIDE_BELOW.get(column.priority),
    column.align === 'end' && 'justify-end text-right',
  );
}

// ── Rows and the keyboard ───────────────────────────────────────────────────

/** The keys the cursor moves over, in order: the rows of open sections, footers left out. */
export function visibleRowKeys(
  sections: readonly Pick<GroupedListSection<unknown>, 'collapsed' | 'rows'>[],
): string[] {
  return sections
    .filter((section) => !section.collapsed)
    .flatMap((section) => section.rows.filter((row) => row.footer !== true).map((row) => row.key));
}

/**
 * The key one step from `from` in `keys`, held at the ends. From nowhere (no
 * cursor, or one no longer visible) down starts at the first row, up at the last.
 */
export function stepRowKey(
  keys: readonly string[],
  from: string | null | undefined,
  step: 1 | -1,
): string | undefined {
  const index = from === null || from === undefined ? -1 : keys.indexOf(from);
  if (index === -1) return step === 1 ? keys.at(0) : keys.at(-1);
  return keys.at(Math.max(0, Math.min(keys.length - 1, index + step)));
}

const STEP = new Map<string, 1 | -1>([
  ['ArrowDown', 1],
  ['j', 1],
  ['ArrowUp', -1],
  ['k', -1],
]);

const ROW_SLOT = 'grouped-list-row';

// A click that lands on one of these inside a row is the control's, not the row's.
const CONTROLS =
  'button, a, input, textarea, select, label, [role="button"], [role="link"], [role="option"], [role="menuitem"], [role="combobox"], [data-slot="popover"]';

function findRow(grid: HTMLElement, key: string): HTMLElement | undefined {
  return [...grid.querySelectorAll<HTMLElement>(`[data-slot="${ROW_SLOT}"]`)].find(
    (row) => row.dataset['rowKey'] === key,
  );
}

const FLASH_FROM = 'color-mix(in oklab, var(--color-accent) 22%, transparent)';

// The tree's guide line, at the centre of the parent row's fold button.
const TREE_GUIDE =
  'before:absolute before:inset-y-0 before:left-[calc(var(--lvl)*1.375rem-0.825rem)] before:border-l before:border-border';
const TREE_GUIDE_END =
  'before:absolute before:top-0 before:h-1/2 before:left-[calc(var(--lvl)*1.375rem-0.825rem)] before:border-l before:border-border';

function levelStyle(level: number): CSSProperties {
  return { '--lvl': String(level) } as CSSProperties;
}

// ── The grid's parts ────────────────────────────────────────────────────────
// Divs with explicit roles, not a <table>: every row is its own CSS grid, and a
// table's semantics do not reliably survive a display change. The rows that
// hold records take focus (the roving row); cells, headers and section rows are
// never focus stops — their controls are. So the two suppressions are made
// once, here, rather than on every element.

function RowGroup(props: ComponentProps<'div'>) {
  // biome-ignore lint/a11y/useSemanticElements: a treegrid of CSS-grid rows; see "The grid's parts"
  return <div role="rowgroup" {...props} />;
}

function GridRow(props: ComponentProps<'div'>) {
  // biome-ignore lint/a11y/useSemanticElements: a treegrid of CSS-grid rows; see "The grid's parts"
  // biome-ignore lint/a11y/useFocusableInteractive: only a record's row is a focus stop, and it passes tabIndex
  return <div role="row" {...props} />;
}

function GridCell(props: ComponentProps<'div'>) {
  // biome-ignore lint/a11y/useSemanticElements: a treegrid of CSS-grid rows; see "The grid's parts"
  // biome-ignore lint/a11y/useFocusableInteractive: focus goes to the row, or to a control inside the cell
  return <div role="gridcell" {...props} />;
}

function ColumnHeader(props: ComponentProps<'div'>) {
  // biome-ignore lint/a11y/useSemanticElements: a treegrid of CSS-grid rows; see "The grid's parts"
  // biome-ignore lint/a11y/useFocusableInteractive: headers are labels here, not sort controls
  return <div role="columnheader" {...props} />;
}

export function GroupedList<T>({
  label,
  columns,
  sections,
  renderCell,
  renderFooter,
  rowLabel,
  selectedKey,
  cursorKey,
  flashKey,
  onOpen,
  onCursorChange,
  empty,
  className,
}: GroupedListProps<T>) {
  const gridRef = useRef<HTMLDivElement>(null);

  const shown = sections.filter((section) => section.rows.length > 0);
  const keys = visibleRowKeys(shown);
  const visible = (key: string | null | undefined): key is string =>
    key !== null && key !== undefined && keys.includes(key);
  // The one row Tab lands on: the cursor's, else the open one's, else the first.
  const tabStop = [cursorKey, selectedKey].find(visible) ?? keys.at(0);

  // Follow the cursor, wherever it was moved from: bring its row into view,
  // and take focus to it if focus was on another row (not on a control).
  useEffect(() => {
    const grid = gridRef.current;
    if (grid === null || cursorKey === null || cursorKey === undefined) return;
    const row = findRow(grid, cursorKey);
    if (row === undefined) return;
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active !== row &&
      active.dataset['slot'] === ROW_SLOT &&
      grid.contains(active)
    ) {
      row.focus({ preventScroll: true });
    }
    // jsdom has no scrollIntoView.
    if (typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' });
  }, [cursorKey]);

  // A just-created row flashes the accent and fades to whatever it is.
  useEffect(() => {
    const grid = gridRef.current;
    if (grid === null || flashKey === null || flashKey === undefined) return;
    const row = findRow(grid, flashKey);
    if (row === undefined || typeof row.animate !== 'function') return;
    if (
      typeof globalThis.matchMedia === 'function' &&
      globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }
    const animation = row.animate([{ backgroundColor: FLASH_FROM, offset: 0 }], {
      duration: 1600,
      easing: 'ease-out',
    });
    return () => {
      animation.cancel();
    };
  }, [flashKey]);

  const handleRowClick = (event: MouseEvent<HTMLDivElement>, key: string) => {
    if (event.target instanceof Element) {
      const control = event.target.closest(CONTROLS);
      if (control !== null && event.currentTarget.contains(control)) return;
    }
    if (key !== cursorKey) onCursorChange(key);
    onOpen(key);
  };

  const handleRowKeyDown = (event: KeyboardEvent<HTMLDivElement>, key: string) => {
    // A control inside the row keeps its own keys.
    if (event.target !== event.currentTarget) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    const step = STEP.get(event.key);
    if (step !== undefined) {
      event.preventDefault();
      const next = stepRowKey(keys, key, step);
      if (next !== undefined && next !== cursorKey) onCursorChange(next);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      onOpen(key);
    }
  };

  const renderRow = (entry: GroupedListRow<T>) => {
    if (entry.footer === true) {
      return (
        <GridRow
          key={entry.key}
          data-slot="grouped-list-footer"
          aria-level={entry.level + 2}
          className={cn(ROW_GRID, 'min-h-[1.875rem] items-center gap-3 border-t pr-2 pl-3')}
          style={levelStyle(entry.level)}
        >
          <GridCell
            className={cn(
              'relative col-span-full flex min-w-0 items-center self-stretch pl-[calc(var(--lvl)*1.375rem)]',
              entry.level > 0 && TREE_GUIDE_END,
            )}
          >
            {renderFooter?.(entry.row)}
          </GridCell>
        </GridRow>
      );
    }

    const selected = entry.key === selectedKey;
    const cursor = entry.key === cursorKey;
    const flash = entry.key === flashKey;
    return (
      <GridRow
        key={entry.key}
        data-slot={ROW_SLOT}
        data-row-key={entry.key}
        data-selected={selected ? true : undefined}
        data-cursor={cursor ? true : undefined}
        data-context={entry.context === true ? true : undefined}
        data-flash={flash ? true : undefined}
        aria-level={entry.level + 2}
        aria-selected={selected}
        aria-expanded={entry.expanded}
        aria-label={rowLabel(entry.row)}
        tabIndex={entry.key === tabStop ? 0 : -1}
        className={cn(
          ROW_GRID,
          'min-h-[2.125rem] scroll-mt-9 scroll-mb-2 items-center gap-3 border-t pr-2 pl-3 outline-none hover:bg-muted/45 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset',
          selected && 'bg-accent/10 hover:bg-accent/15',
          cursor && !selected && 'ring-1 ring-accent/40 ring-inset',
          entry.context === true && 'text-muted-foreground',
        )}
        style={levelStyle(entry.level)}
        onClick={(event) => {
          handleRowClick(event, entry.key);
        }}
        onKeyDown={(event) => {
          handleRowKeyDown(event, entry.key);
        }}
      >
        {columns.map((column, index) => (
          <GridCell
            key={column.id}
            data-column={column.id}
            className={cn(
              cellClass(column),
              index === 0 && 'relative gap-2 self-stretch pl-[calc(var(--lvl)*1.375rem)]',
              index === 0 && entry.level > 0 && TREE_GUIDE,
            )}
          >
            {renderCell(entry.row, column.id)}
          </GridCell>
        ))}
      </GridRow>
    );
  };

  return (
    <div
      ref={gridRef}
      role="treegrid"
      aria-label={label}
      data-slot="grouped-list"
      className={cn('@container/list relative min-h-0 overflow-auto pb-10 text-[13px]', className)}
      style={columnTemplates(columns)}
    >
      <GridRow
        data-slot="grouped-list-header"
        className={cn(
          ROW_GRID,
          'sticky top-0 z-10 min-h-[1.875rem] items-center gap-3 bg-card pr-2 pl-3 text-xs font-medium text-muted-foreground shadow-[0_1px_0_var(--color-border)]',
        )}
      >
        {columns.map((column) => (
          <ColumnHeader key={column.id} data-column={column.id} className={cellClass(column)}>
            {column.header}
          </ColumnHeader>
        ))}
      </GridRow>

      {shown.length === 0 && empty !== undefined ? (
        <GridRow data-slot="grouped-list-empty">
          <GridCell>{empty}</GridCell>
        </GridRow>
      ) : null}

      {shown.map((section) => (
        <RowGroup key={section.id} data-slot="grouped-list-section">
          <GridRow
            aria-level={1}
            aria-expanded={!section.collapsed}
            aria-label={section.title}
            className="flex min-h-[2.125rem] items-center border-t bg-muted/40 pr-2 pl-3 font-semibold"
          >
            <GridCell className="flex min-w-0 flex-1 items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-expanded={!section.collapsed}
                aria-label={`${section.collapsed ? 'Show' : 'Hide'} ${section.title}`}
                className="size-4.5 rounded-sm text-muted-foreground hover:text-foreground"
                onClick={section.onToggle}
              >
                <ChevronRightIcon
                  className={cn(
                    'transition-transform motion-reduce:transition-none',
                    !section.collapsed && 'rotate-90',
                  )}
                />
              </Button>
              <span className="truncate">{section.title}</span>
              <span className="font-normal text-muted-foreground tabular-nums">
                {section.count}
              </span>
              {section.action === undefined ? null : (
                <span className="ml-auto flex shrink-0 items-center font-medium">
                  {section.action}
                </span>
              )}
            </GridCell>
          </GridRow>
          {section.collapsed ? null : section.rows.map((entry) => renderRow(entry))}
        </RowGroup>
      ))}
    </div>
  );
}
