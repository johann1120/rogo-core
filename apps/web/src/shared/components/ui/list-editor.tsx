'use client';

// A list written one line per item — a work item's "Done when", later a
// change request's requirements. Enter starts the next line (splitting at the
// caret), Backspace on an empty line removes it, ↑/↓ at the ends of a line
// move between lines, and a pasted block of lines becomes that many items.
// The last row is always an empty one, "Add another", so there is always
// somewhere to type.
//
// The value is ONE string, the items joined by `\n`, with blank lines left
// out — so a blank line exists only while it is being typed. The rows hold
// that in-between state (and a stable id per row, the key and the focus
// target). They follow the value: when the value is not what these rows
// produce (Discard, a kind switch, a reload), the rows are rebuilt from it
// during render — a derivation, not an effect copying props into state.
//
// Focus moves in the key handler itself: `flushSync` commits the new row,
// then it is focused. Each row is a one-row textarea that grows with its text
// (`field-sizing: content`), so a long item wraps instead of scrolling away.

import { type ComponentProps, type KeyboardEvent, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import { cn } from '@/shared/lib/utils';

interface Row {
  readonly id: number;
  readonly text: string;
}

interface Rows {
  readonly rows: readonly Row[];
  readonly nextId: number;
}

function isBlank(text: string): boolean {
  return text.trim() === '';
}

// The value these rows stand for: each item trimmed, blank ones dropped.
export function serializeLines(rows: readonly { readonly text: string }[]): string {
  return rows
    .map((r) => r.text.trim())
    .filter((t) => t !== '')
    .join('\n');
}

function withTrailingBlank(rows: readonly Row[], nextId: number): Rows {
  if (rows.at(-1)?.text === '') return { rows, nextId };
  return { rows: [...rows, { id: nextId, text: '' }], nextId: nextId + 1 };
}

function fromValue(value: string, nextId: number): Rows {
  const lines = value.split('\n').filter((line) => !isBlank(line));
  return withTrailingBlank(
    lines.map((text, i) => ({ id: nextId + i, text })),
    nextId + lines.length,
  );
}

type Caret = 'start' | 'end';

export function ListEditor({
  id,
  value,
  onChange,
  placeholder,
  itemLabel = 'Item',
  className,
  ...props
}: {
  // The first line's id, for the `Label` that names the list.
  readonly id?: string;
  readonly value: string;
  readonly onChange: (next: string) => void;
  // Shown on the first line while the list is empty.
  readonly placeholder?: string;
  // Each line's name to a screen reader: "Criterion 1", "Criterion 2"…
  readonly itemLabel?: string;
} & Omit<ComponentProps<'fieldset'>, 'id' | 'onChange' | 'children' | 'defaultValue'>) {
  const [state, setState] = useState(() => fromValue(value, 0));
  const inputs = useRef(new Map<number, HTMLTextAreaElement>());

  const current = value === serializeLines(state.rows) ? state : fromValue(value, state.nextId);
  const { rows } = current;

  const focusRow = (rowId: number | undefined, caret: Caret): void => {
    const el = rowId === undefined ? undefined : inputs.current.get(rowId);
    if (el === undefined) return;
    el.focus();
    const at = caret === 'start' ? 0 : el.value.length;
    el.setSelectionRange(at, at);
  };

  const commit = (next: readonly Row[], nextId: number): void => {
    const normalized = withTrailingBlank(next, nextId);
    setState(normalized);
    const out = serializeLines(normalized.rows);
    if (out !== value) onChange(out);
  };

  // Commit, render it now, then put the caret in `rowId`.
  const commitAndFocus = (next: readonly Row[], nextId: number, rowId: number, caret: Caret) => {
    flushSync(() => {
      commit(next, nextId);
    });
    focusRow(rowId, caret);
  };

  const onText = (i: number, text: string): void => {
    const [first = '', ...more] = text.split(/\r?\n/);
    const edited = rows.map((r, j) => (j === i ? { ...r, text: first } : r));
    if (more.length === 0) {
      commit(edited, current.nextId);
      return;
    }
    // A paste of several lines: one row each, the caret after the last.
    const added = more.map((t, k) => ({ id: current.nextId + k, text: t }));
    const next = [...edited.slice(0, i + 1), ...added, ...edited.slice(i + 1)];
    commitAndFocus(next, current.nextId + added.length, current.nextId + added.length - 1, 'end');
  };

  const onEnter = (i: number, el: HTMLTextAreaElement): void => {
    const row = rows.at(i);
    if (row === undefined || isBlank(row.text)) return;
    const before = row.text.slice(0, el.selectionStart);
    const after = row.text.slice(el.selectionEnd);
    const below = rows.at(i + 1);
    // At the end of a line with an empty one below: that one is the next line.
    if (after === '' && below !== undefined && isBlank(below.text)) {
      focusRow(below.id, 'start');
      return;
    }
    const split = { id: current.nextId, text: after };
    const next = [...rows.slice(0, i), { ...row, text: before }, split, ...rows.slice(i + 1)];
    commitAndFocus(next, current.nextId + 1, split.id, 'start');
  };

  const onBackspace = (i: number): boolean => {
    const row = rows.at(i);
    const above = i > 0 ? rows.at(i - 1) : undefined;
    if (row?.text !== '' || above === undefined) return false;
    // The last row is the "Add another" line: step off it, it stays.
    if (i === rows.length - 1) {
      focusRow(above.id, 'end');
      return true;
    }
    commitAndFocus(
      rows.filter((r) => r.id !== row.id),
      current.nextId,
      above.id,
      'end',
    );
    return true;
  };

  const onKeyDown = (i: number, e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
    const el = e.currentTarget;
    if (e.key === 'Enter') {
      // Never a newline inside an item: lines ARE the items.
      e.preventDefault();
      onEnter(i, el);
    } else if (e.key === 'Backspace') {
      if (onBackspace(i)) e.preventDefault();
    } else if (e.key === 'ArrowUp' && i > 0 && el.selectionEnd === 0) {
      e.preventDefault();
      focusRow(rows.at(i - 1)?.id, 'end');
    } else if (
      e.key === 'ArrowDown' &&
      i < rows.length - 1 &&
      el.selectionStart === el.value.length
    ) {
      e.preventDefault();
      focusRow(rows.at(i + 1)?.id, 'end');
    }
  };

  // A blank line left behind is tidied away; the value never had it.
  const onBlur = (rowId: number): void => {
    const i = rows.findIndex((r) => r.id === rowId);
    const row = rows.at(i);
    if (i === -1 || row === undefined || i === rows.length - 1 || !isBlank(row.text)) return;
    commit(
      rows.filter((r) => r.id !== rowId),
      current.nextId,
    );
  };

  return (
    // A fieldset: the lines are one group of controls, named by the caller's
    // `aria-labelledby` (the Label's id).
    <fieldset
      data-slot="list-editor"
      className={cn(
        'flex min-w-0 flex-col rounded-md border bg-card py-1 transition-colors focus-within:ring-2 focus-within:ring-ring/50',
        className,
      )}
      {...props}
    >
      {rows.map((row, i) => {
        const last = i === rows.length - 1;
        // Only the empty last line carries a prompt: the list's own on the
        // first line, "Add another" after that.
        const prompt = i === 0 ? placeholder : 'Add another';
        return (
          <div key={row.id} className="flex items-start gap-2.5 px-3">
            <span
              aria-hidden="true"
              className={cn(
                'mt-3 size-1.5 flex-none rounded-sm border-[1.5px] border-muted-foreground/80',
                last && 'border-dashed opacity-60',
              )}
            />
            <textarea
              ref={(el) => {
                if (el === null) return;
                inputs.current.set(row.id, el);
                return () => {
                  inputs.current.delete(row.id);
                };
              }}
              id={i === 0 ? id : undefined}
              rows={1}
              value={row.text}
              placeholder={last ? prompt : undefined}
              aria-label={`${itemLabel} ${String(i + 1)}`}
              className="field-sizing-content block min-h-[1.875rem] min-w-0 flex-1 resize-none bg-transparent py-[5px] text-sm leading-5 outline-none placeholder:text-muted-foreground"
              onChange={(e) => {
                onText(i, e.target.value);
              }}
              onKeyDown={(e) => {
                onKeyDown(i, e);
              }}
              onBlur={() => {
                onBlur(row.id);
              }}
            />
          </div>
        );
      })}
    </fieldset>
  );
}
