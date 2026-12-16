// Pure text transforms behind the markdown toolbar. Every function takes the
// textarea's (value, selection) and returns the next one — no DOM, no React,
// so the editing rules are unit-testable on their own.

export interface Selection {
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

function lineStartAt(value: string, index: number): number {
  return value.lastIndexOf('\n', Math.max(0, index - 1)) + 1;
}

function lineEndAt(value: string, index: number): number {
  const next = value.indexOf('\n', index);
  return next === -1 ? value.length : next;
}

// `**bold**`, `_italic_`, `` `code` ``. Toggles: wrapping an already-wrapped
// run unwraps it, whether the markers sit inside or just outside the selection.
export function toggleWrap(sel: Selection, marker: string): Selection {
  const { value, start, end } = sel;
  const before = value.slice(0, start);
  const inner = value.slice(start, end);
  const after = value.slice(end);
  const width = marker.length;

  if (inner.length >= 2 * width && inner.startsWith(marker) && inner.endsWith(marker)) {
    const stripped = inner.slice(width, -width);
    return { value: before + stripped + after, start, end: start + stripped.length };
  }
  if (before.endsWith(marker) && after.startsWith(marker)) {
    return {
      value: before.slice(0, -width) + inner + after.slice(width),
      start: start - width,
      end: end - width,
    };
  }
  return {
    value: `${before}${marker}${inner}${marker}${after}`,
    start: start + width,
    end: start + width + inner.length,
  };
}

// `## `, `- `, `> ` — applied to every line the selection touches, removed
// again if all of them already carry it.
export function togglePrefix(sel: Selection, prefix: string): Selection {
  const { value, start, end } = sel;
  const from = lineStartAt(value, start);
  const to = lineEndAt(value, end);
  const lines = value.slice(from, to).split('\n');
  const present = lines.every((line) => line.startsWith(prefix));
  const next = lines
    .map((line) => (present ? line.slice(prefix.length) : prefix + line))
    .join('\n');
  return {
    value: value.slice(0, from) + next + value.slice(to),
    start: from,
    end: from + next.length,
  };
}

const ORDERED_ITEM = /^\d+\.\s/;

export function toggleOrdered(sel: Selection): Selection {
  const { value, start, end } = sel;
  const from = lineStartAt(value, start);
  const to = lineEndAt(value, end);
  const lines = value.slice(from, to).split('\n');
  const present = lines.every((line) => ORDERED_ITEM.test(line));
  const next = lines
    .map((line, i) => (present ? line.replace(ORDERED_ITEM, '') : `${String(i + 1)}. ${line}`))
    .join('\n');
  return {
    value: value.slice(0, from) + next + value.slice(to),
    start: from,
    end: from + next.length,
  };
}

// Leaves the caret on the `url` placeholder so the next keystroke replaces it.
export function insertLink(sel: Selection): Selection {
  const { value, start, end } = sel;
  const text = value.slice(start, end) || 'text';
  const snippet = `[${text}](url)`;
  const urlAt = start + text.length + 3;
  return {
    value: value.slice(0, start) + snippet + value.slice(end),
    start: urlAt,
    end: urlAt + 3,
  };
}

const LIST_ITEM = /^(\s*)([-*+>]|\d+\.)(\s+)/;

// Enter inside a list carries the bullet down; Enter on an empty item ends the
// list instead of stacking another empty bullet. Returns null when the caret
// isn't in a list — the browser's own Enter then applies.
export function continueList(sel: Selection): Selection | null {
  const { value, start, end } = sel;
  if (start !== end) return null;
  const from = lineStartAt(value, start);
  const line = value.slice(from, start);
  const match = LIST_ITEM.exec(line);
  if (!match) return null;

  const [full, indent, bullet, space] = match;
  if (indent === undefined || bullet === undefined || space === undefined) return null;
  if (line.length === full.length) {
    return { value: value.slice(0, from) + value.slice(start), start: from, end: from };
  }
  const nextBullet = /^\d+\.$/.test(bullet)
    ? `${String(Number.parseInt(bullet, 10) + 1)}.`
    : bullet;
  const inserted = `\n${indent}${nextBullet}${space}`;
  return {
    value: value.slice(0, start) + inserted + value.slice(start),
    start: start + inserted.length,
    end: start + inserted.length,
  };
}
