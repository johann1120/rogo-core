'use client';

// A search box over a list — the one picker every picker and filter menu is
// built from. Groups under headings, a `depth` per option for trees, single
// or multiple choice, and the keyboard: typing filters, ↑↓ move the
// highlight, Enter picks. Esc is not handled here: inside a `Popover` the
// browser closes the panel.
//
// The ARIA combobox pattern with the list always shown: focus stays in the
// input (`role="combobox"`), and `aria-activedescendant` names the
// highlighted option, so a screen reader follows the highlight without focus
// leaving the text. The options are `role="option"` rows carrying
// `aria-selected`; with multiple choice each row draws a checkbox, but the
// row is the control — there is no second input inside it.
//
// The highlight is kept as an option's value, not an index, so it stays on
// the same option while the list changes under it; the visible list, its
// order for the keys and the highlighted row are all computed during render
// from the options, the query and that value.
//
// A deep tree can fold its lower rows (`collapsedUnder`): while the search is
// empty they wait behind a "Show N more" disclosure where they would start —
// a `Button` with `aria-expanded`, reached with Tab (the arrows walk the
// options only) — and any search reaches them like every other row. A
// selected row is never folded, nor one picked or unpicked since the list
// opened, so nothing vanishes from under the pointer.

import {
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';

import { Button } from '@/shared/components/ui/button';
import { CheckboxIndicator, CheckMark } from '@/shared/components/ui/checkbox';
import { ChevronRightIcon } from '@/shared/components/ui/icons';
import { cn } from '@/shared/lib/utils';

export interface ComboboxOption {
  readonly value: string;
  readonly label: string;
  /** A second line of text, shown muted beside the label and matched by search. */
  readonly description?: string;
  /**
   * Shown before `description`, but only while a search filters the list: what the row sits
   * under (its parents' path, a product's customer), which the tree shows already and a search
   * may hide.
   */
  readonly context?: string;
  /**
   * The `value` of the option this one is folded under while the search is empty (a tree's third
   * level under its second). The fold opens behind a "Show N more" disclosure drawn where its
   * first option would be; a search finds a folded option like any other.
   */
  readonly collapsedUnder?: string;
  /** The heading this option sits under; groups keep the order they first appear in. */
  readonly group?: string;
  /** Indent level in a tree, 0 at the root. */
  readonly depth?: number;
  readonly disabled?: boolean;
  /** Extra text search matches that the row does not show (a parent's name, an id). */
  readonly keywords?: readonly string[];
  /** Drawn before the label. */
  readonly icon?: ReactNode;
  /** Drawn at the row's end, muted: a count, an id, a status. */
  readonly aside?: ReactNode;
  /**
   * The option's accessible name, when the row's text is not it: an `aside`
   * or a `description` is read as part of the name otherwise.
   */
  readonly accessibleName?: string;
}

type Choice =
  | {
      readonly multiple?: false;
      readonly value: string | null;
      /** The option picked; the caller usually closes the popover. */
      readonly onValueChange: (value: string) => void;
    }
  | {
      readonly multiple: true;
      readonly value: readonly string[];
      /** The whole selection after the pick: the option toggled, a new one added at the end. */
      readonly onValueChange: (value: string[]) => void;
    };

export type ComboboxProps = Choice & {
  readonly options: readonly ComboboxOption[];
  readonly placeholder?: string;
  /** The accessible name of the search box and the list; defaults to the placeholder. */
  readonly label?: string;
  /** Shown when nothing matches the search, or there are no options. */
  readonly emptyText?: ReactNode;
  /** A line under the list: what the choice means, a way to add one. */
  readonly footer?: ReactNode;
  /** Focus the search box on mount (default): a picker opens to be typed into. */
  readonly autoFocus?: boolean;
  /**
   * The search text as it changes, for a caller that searches elsewhere (a
   * server). With it the caller answers the search: the options are shown as
   * given, not filtered again here.
   */
  readonly onQueryChange?: (query: string) => void;
  /** The search box's id, for a `Label` that names the field it is part of. */
  readonly id?: string;
  readonly className?: string;
};

interface Section {
  readonly group: string | undefined;
  readonly options: ComboboxOption[];
}

/** The options folded under one option, as the list stands now. */
interface Fold {
  /** The `value` of the option it sits under. */
  readonly under: string;
  /** Where its disclosure is drawn: before this option. */
  readonly first: ComboboxOption;
  /** How many are folded away now. */
  hidden: number;
  /** How many closing it would fold away: those not kept in sight. */
  foldable: number;
}

/** What the list draws: an option, or a fold's disclosure. */
type Row = { readonly option: ComboboxOption } | { readonly fold: Fold };

// Counts an option into the fold it sits under, starting that fold — and its disclosure's row —
// at the first option met.
function countIn(
  folds: Map<string, Fold>,
  rows: Row[],
  under: string,
  option: ComboboxOption,
  state: { readonly folded: boolean; readonly kept: boolean },
): void {
  let fold = folds.get(under);
  if (fold === undefined) {
    fold = { under, first: option, hidden: 0, foldable: 0 };
    folds.set(under, fold);
    rows.push({ fold });
  }
  if (state.folded) fold.hidden += 1;
  if (!state.kept) fold.foldable += 1;
}

/**
 * The folds of a list and the rows it draws. Nothing folds during a search, an open fold folds
 * nothing, and an option kept in sight (selected, or picked or unpicked since the list opened)
 * never folds. A fold's disclosure goes before its first option, folded or not.
 */
function foldList(
  listed: readonly ComboboxOption[],
  searching: boolean,
  opened: ReadonlySet<string>,
  kept: ReadonlySet<string>,
): { readonly rows: Row[]; readonly shown: ComboboxOption[] } {
  const isFolded = (option: ComboboxOption) =>
    !searching &&
    option.collapsedUnder !== undefined &&
    !opened.has(option.collapsedUnder) &&
    !kept.has(option.value);
  const folds = new Map<string, Fold>();
  const rows: Row[] = [];
  for (const option of listed) {
    const under = searching ? undefined : option.collapsedUnder;
    if (under !== undefined) {
      countIn(folds, rows, under, option, {
        folded: isFolded(option),
        kept: kept.has(option.value),
      });
    }
    if (!isFolded(option)) rows.push({ option });
  }
  return {
    // A fold whose every option is kept in sight has nothing to fold: no disclosure.
    rows: rows.filter((row) => !('fold' in row) || row.fold.foldable > 0),
    shown: listed.filter((option) => !isFolded(option)),
  };
}

/** The muted text beside an option's label: its context while searching, then its description. */
function describe(option: ComboboxOption, searching: boolean): string {
  return [searching ? option.context : undefined, option.description]
    .filter((text) => text !== undefined && text !== '')
    .join(' · ');
}

function matches(option: ComboboxOption, needle: string): boolean {
  return [option.label, option.description ?? '', ...(option.keywords ?? [])].some((text) =>
    text.toLowerCase().includes(needle),
  );
}

function toSections(options: readonly ComboboxOption[]): Section[] {
  const sections: Section[] = [];
  for (const option of options) {
    let section = sections.find((s) => s.group === option.group);
    if (section === undefined) {
      section = { group: option.group, options: [] };
      sections.push(section);
    }
    section.options.push(option);
  }
  return sections;
}

/** Scroll the list just enough to show the option row with this id. */
function reveal(list: HTMLElement | null, id: string): void {
  if (list === null) return;
  const row = [...list.querySelectorAll<HTMLElement>('[role="option"]')].find((el) => el.id === id);
  if (row === undefined) return;
  if (row.offsetTop < list.scrollTop) {
    list.scrollTop = row.offsetTop;
  } else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) {
    list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
  }
}

function SearchIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      className="size-3.5 shrink-0 text-muted-foreground"
    >
      <circle cx="7" cy="7" r="4.25" />
      <path d="m10.25 10.25 3.25 3.25" />
    </svg>
  );
}

// A fold's disclosure: "Show N more" while closed, "Show fewer" while open. A
// button among the rows, so Tab reaches it; a pointer press leaves focus in
// the search box, as a row's does.
function FoldDisclosure({
  fold,
  open,
  parent,
  listId,
  onToggle,
}: {
  readonly fold: Fold;
  readonly open: boolean;
  /** The label of the option it sits under, when listed. */
  readonly parent: string | undefined;
  readonly listId: string;
  readonly onToggle: () => void;
}) {
  const text = open ? 'Show fewer' : `Show ${String(fold.hidden)} more`;
  return (
    <div
      className="py-0.5"
      style={{ paddingInlineStart: `${String(0.125 + (fold.first.depth ?? 0))}rem` }}
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-expanded={open}
        aria-controls={listId}
        // Its name says which fold: the row it opens under.
        aria-label={parent === undefined ? undefined : `${text} under ${parent}`}
        className="h-6 gap-1 px-1.5 text-xs font-normal text-muted-foreground hover:text-foreground"
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        onClick={onToggle}
      >
        <ChevronRightIcon className={cn('transition-transform', open && 'rotate-90')} />
        {text}
      </Button>
    </div>
  );
}

function Combobox(props: ComboboxProps) {
  const {
    options,
    placeholder = 'Filter',
    label,
    emptyText = 'Nothing matches.',
    footer,
    autoFocus = true,
    onQueryChange,
    id,
    className,
  } = props;
  const baseId = useId();
  const listId = `${baseId}-list`;
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState<string | null>(null);
  // The folds opened, by the value they sit under; and every option picked or
  // unpicked since the list opened, kept in sight.
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());

  let selected: readonly string[] = [];
  if (props.multiple === true) selected = props.value;
  else if (props.value !== null) selected = [props.value];

  const needle = query.trim().toLowerCase();
  const sections = toSections(
    needle === '' || onQueryChange !== undefined
      ? options
      : options.filter((option) => matches(option, needle)),
  );
  const searching = needle !== '';
  const kept = new Set([...selected, ...touched]);
  const drawn = sections.map((section) => ({
    group: section.group,
    ...foldList(section.options, searching, opened, kept),
  }));
  const labels = new Map(options.map((option) => [option.value, option.label]));

  const ordered = drawn.flatMap((section) => section.shown);
  const pickable = ordered.filter((option) => option.disabled !== true);
  // What Enter would pick: the option the person moved to, else — before any
  // search — a single choice's current value, else the first.
  const active =
    pickable.find((option) => option.value === highlight) ??
    (needle === '' && props.multiple !== true
      ? pickable.find((option) => option.value === props.value)
      : undefined) ??
    pickable.at(0);
  const position = new Map(ordered.map((option, index) => [option, index]));
  const optionId = (option: ComboboxOption) => `${baseId}-o${String(position.get(option) ?? -1)}`;

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  const pick = (option: ComboboxOption) => {
    if (option.disabled === true) return;
    setTouched((was) => new Set(was).add(option.value));
    if (props.multiple === true) {
      props.onValueChange(
        selected.includes(option.value)
          ? selected.filter((value) => value !== option.value)
          : [...selected, option.value],
      );
    } else {
      props.onValueChange(option.value);
    }
  };

  const move = (step: 1 | -1) => {
    if (active === undefined) return;
    const index = pickable.indexOf(active) + step;
    const next = pickable.at(Math.max(0, Math.min(index, pickable.length - 1)));
    if (next === undefined) return;
    setHighlight(next.value);
    reveal(listRef.current, optionId(next));
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Enter that ends an IME composition is the input method's, not a pick.
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      move(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Enter') {
      // Never the surrounding form's submit.
      event.preventDefault();
      if (active !== undefined) pick(active);
    }
  };

  const name = label ?? placeholder;

  const renderOption = (option: ComboboxOption) => {
    const isSelected = selected.includes(option.value);
    const description = describe(option, searching);
    const hasDescription = description !== '';
    return (
      // Pointer only: the keyboard reaches options through the input
      // (`aria-activedescendant`), so a row is never focused itself.
      // biome-ignore lint/a11y/useKeyWithClickEvents: the search box's onKeyDown picks the highlighted option
      <div // eslint-disable-line jsx-a11y/click-events-have-key-events -- as above
        key={option.value}
        id={optionId(option)}
        role="option"
        aria-label={option.accessibleName}
        aria-selected={isSelected}
        aria-disabled={option.disabled}
        tabIndex={-1}
        data-active={option === active}
        className="flex min-w-0 cursor-pointer items-center gap-2 rounded-sm py-1.5 pr-2 data-[active=true]:bg-muted aria-disabled:cursor-default aria-disabled:opacity-50"
        style={{ paddingInlineStart: `${String(0.5 + (option.depth ?? 0))}rem` }}
        onPointerMove={() => {
          if (option.disabled !== true && option.value !== highlight) setHighlight(option.value);
        }}
        onMouseDown={(event) => {
          // Keep focus in the search box.
          event.preventDefault();
        }}
        onClick={() => {
          pick(option);
        }}
      >
        {/* A disabled row is a note (a repository with no code map), not a choice. */}
        {props.multiple === true && option.disabled !== true ? (
          <CheckboxIndicator checked={isSelected} />
        ) : null}
        {option.icon}
        <span
          className={cn(
            'whitespace-nowrap',
            !hasDescription && 'min-w-0 flex-1 overflow-hidden text-ellipsis',
          )}
        >
          {option.label}
        </span>
        {hasDescription ? (
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {description}
          </span>
        ) : null}
        {option.aside === undefined ? null : (
          <span className="ml-auto whitespace-nowrap text-xs text-muted-foreground">
            {option.aside}
          </span>
        )}
        {props.multiple !== true && isSelected ? <CheckMark className="ml-1" /> : null}
      </div>
    );
  };

  const toggle = (under: string) => {
    const next = new Set(opened);
    if (!next.delete(under)) next.add(under);
    setOpened(next);
  };

  // A section's rows, each fold's disclosure before its first option.
  const renderRows = (rows: readonly Row[]) =>
    rows.map((row) =>
      'fold' in row ? (
        <FoldDisclosure
          key={`fold:${row.fold.under}`}
          fold={row.fold}
          open={opened.has(row.fold.under)}
          parent={labels.get(row.fold.under)}
          listId={listId}
          onToggle={() => {
            toggle(row.fold.under);
          }}
        />
      ) : (
        renderOption(row.option)
      ),
    );

  return (
    <div data-slot="combobox" className={cn('flex flex-col text-[13px]', className)}>
      <div className="flex items-center gap-2 border-b px-2.5 py-2">
        <SearchIcon />
        <input
          ref={inputRef}
          id={id}
          type="text"
          role="combobox"
          aria-label={name}
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active === undefined ? undefined : optionId(active)}
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          value={query}
          className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
          onChange={(event) => {
            setQuery(event.target.value);
            onQueryChange?.(event.target.value);
            // A new search starts the highlight at its first match.
            setHighlight(null);
          }}
          onKeyDown={handleKeyDown}
        />
      </div>
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label={name}
        aria-multiselectable={props.multiple === true ? true : undefined}
        className={cn('relative max-h-68 overflow-auto', ordered.length > 0 && 'p-1')}
      >
        {drawn.map((section, index) => {
          if (section.group === undefined) {
            return <Fragment key="ungrouped">{renderRows(section.rows)}</Fragment>;
          }
          const headingId = `${baseId}-g${String(index)}`;
          return (
            // biome-ignore lint/a11y/useSemanticElements: a listbox's group is role="group" (ARIA listbox pattern); a <fieldset> is a form control group
            <div key={`group:${section.group}`} role="group" aria-labelledby={headingId}>
              <div
                id={headingId}
                className="px-2 pt-2 pb-1 text-xs font-semibold text-muted-foreground"
              >
                {section.group}
              </div>
              {renderRows(section.rows)}
            </div>
          );
        })}
      </div>
      {ordered.length === 0 ? (
        <p role="status" className="px-3 py-3 text-muted-foreground">
          {emptyText}
        </p>
      ) : null}
      {footer === undefined ? null : (
        <div className="border-t px-2.5 py-2 text-xs text-muted-foreground">{footer}</div>
      )}
    </div>
  );
}

export { Combobox };
