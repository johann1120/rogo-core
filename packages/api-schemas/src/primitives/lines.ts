// Line helpers shared by the api, the web and the editor bridge
// (_plans/one-citation-reader-and-shared-helpers.md, Phase 2): one rule for what a line is, so a
// `path:3` citation names the same line for every reader. Zod-free (eslint.config.js).

/**
 * `text` as its lines, without their line breaks.
 *
 * - A line break is `\n` or `\r\n`; a lone `\r` is not one and stays in its line.
 * - A trailing line break ends the last line and starts no new one: `'a\nb\n'` is `['a', 'b']`,
 *   `'a\n\n'` is `['a', '']`, `'\n'` is `['']`.
 * - `''` is `[]`: an empty text has no lines.
 */
export function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/**
 * Lines `start` to `end` of `source` (`splitLines` of it when a text), 1-based and inclusive:
 * `lineWindow(text, 3, 5)` is the third, fourth and fifth lines. `end` defaults to `start`.
 *
 * Clamped: `start` below 1 reads from line 1, `end` past the last line reads to the last line.
 * `[]` when nothing is left — `start` past the last line, `start > end`, a text with no lines, or
 * a NaN bound. A fractional `start` is rounded up and a fractional `end` down.
 */
export function lineWindow(
  source: string | readonly string[],
  start: number,
  end: number = start,
): string[] {
  if (Number.isNaN(start) || Number.isNaN(end)) return [];
  const lines = typeof source === 'string' ? splitLines(source) : source;
  const from = Math.max(1, Math.ceil(start));
  const to = Math.min(lines.length, Math.floor(end));
  return from > to ? [] : lines.slice(from - 1, to);
}
