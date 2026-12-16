// How a tool result reaches a model (_plans/cr-assist-tool-limits.md, Phase 1). Zod-free
// (eslint.config.js).
//
// A harness saves a result over its own inline cap to a file and hands the model the path
// (Claude Code: about 25k tokens). Sent compact, that file is one line, and Read and Grep cannot
// page it. So a result over `TOOL_RESULT_INLINE_CHARS` serialized goes indented, one field per
// line; a smaller one stays compact, so no call pays tokens for whitespace it does not need.
// One long string is still one line: a read tool pages such a field with `pageText`.

/**
 * The serialized length past which a result is sent indented. Under the harness's cap with
 * room to spare (JSON runs about three characters a token), so nothing that is saved to a file
 * arrives on one line.
 */
export const TOOL_RESULT_INLINE_CHARS = 50_000;

/**
 * `value` as a tool result's text: `JSON.stringify(value)`, or, when that is longer than
 * `TOOL_RESULT_INLINE_CHARS`, `JSON.stringify(value, null, 1)` (one field per line). Parsing
 * either gives the same value.
 */
export function toolResultText(value: unknown): string {
  const compact = JSON.stringify(value);
  if (compact.length <= TOOL_RESULT_INLINE_CHARS) return compact;
  return JSON.stringify(value, null, 1);
}

/** The most characters of one string field a paged read returns at once. */
export const TEXT_PAGE_CHARS = 40_000;

/** One page of a long string. */
export interface TextPage {
  // The page's characters.
  text: string;
  // Where the page starts, in UTF-16 code units into the whole.
  offset: number;
  // Where the next page starts; null when this page reaches the end.
  nextOffset: number | null;
  // The whole string's length.
  total: number;
}

/**
 * The page of `text` that starts at `offset` (clamped to `[0, text.length]`, floored) and holds at
 * most `size` code units (at least 1). A page never ends between the two halves of a surrogate
 * pair: it keeps one unit fewer instead. Concatenating the pages from offset 0, each next read at
 * the last page's `nextOffset`, gives `text` exactly.
 */
export function pageText(text: string, offset = 0, size = TEXT_PAGE_CHARS): TextPage {
  const total = text.length;
  const start = Math.min(Math.max(0, Math.floor(Number.isFinite(offset) ? offset : 0)), total);
  const room = Math.max(1, Math.floor(Number.isFinite(size) ? size : TEXT_PAGE_CHARS));
  let end = Math.min(start + room, total);
  // A code point past U+FFFF starting at the page's last unit is a pair the end would split.
  if (end < total && end - start > 1 && (text.codePointAt(end - 1) ?? 0) > 65_535) end -= 1;
  return {
    text: text.slice(start, end),
    offset: start,
    nextOffset: end < total ? end : null,
    total,
  };
}
