// Cutting DISPLAY prose to the room a file gives it (pipeline-efficiency #1c).
//
// A cap on prose that is only shown — the release plan's summary in the plan file,
// a step's note — used to be enforced by refusing the submission, and a
// 2-character overrun (502/500) cost the model a full regeneration. Such prose
// is now kept as sent, up to the field's real ceiling, and cut where it is
// written: at the last sentence (or list entry) that fits, with a visible
// marker, so a reader knows there was more.
//
// Only for prose nobody reads as data. A field a gate or a later step reads —
// ids, anchors, paths, a conformance reason — keeps refusing, with its cap in
// the advertised schema.
//
// Pure.

// What a cut leaves at its end. Visible on purpose: a cut that looks like a
// finished sentence is a silent loss.
export const CUT_MARKER = ' […]';

// `.`, `!` or `?`, optionally closed by a quote or bracket, then whitespace or
// the end. An abbreviation (`e.g. `) matches too; the floor below keeps that
// from costing much.
const SENTENCE_END = /[.!?]["'”’)\]]*(?=\s|$)/g;

// A boundary that keeps less than this share of the room loses more than a
// word cut would; take the word cut instead.
const MIN_KEPT_SHARE = 0.5;

// `text` cut to at most `max` characters, marker included. Unchanged when it
// fits. `entryEnds` are extra offsets to cut at (the end of each list entry in
// a joined text); sentence ends are always boundaries.
export function cutProse(text: string, max: number, entryEnds: readonly number[] = []): string {
  if (text.length <= max) return text;
  const room = max - CUT_MARKER.length;
  if (room <= 0) return text.slice(0, Math.max(0, max));

  const boundary = lastBoundary(text, room, entryEnds);
  if (boundary !== null && boundary >= room * MIN_KEPT_SHARE) {
    return `${text.slice(0, boundary).trimEnd()}${CUT_MARKER}`;
  }
  // No sentence fits, or the last one leaves most of the room empty: cut at the
  // last word that fits, else mid-word.
  const head = text.slice(0, room);
  const endsOnWord = /\s/.test(text.charAt(room));
  const space = head.search(/\s\S*$/);
  const kept = endsOnWord || space <= 0 ? head : head.slice(0, space);
  return `${kept.trimEnd()}${CUT_MARKER}`;
}

// A list of facts joined into one string (`separator`) and cut to `max`,
// preferring to drop whole entries: every entry's end is a boundary.
export function cutJoined(entries: readonly string[], max: number, separator = ' '): string {
  const ends: number[] = [];
  let offset = 0;
  entries.forEach((entry, index) => {
    offset += entry.length;
    ends.push(offset);
    if (index < entries.length - 1) offset += separator.length;
  });
  return cutProse(entries.join(separator), max, ends);
}

function lastBoundary(text: string, room: number, entryEnds: readonly number[]): number | null {
  let best: number | null = null;
  for (const match of text.matchAll(SENTENCE_END)) {
    const end = match.index + match[0].length;
    if (end > room) break;
    best = end;
  }
  for (const end of entryEnds) {
    if (end > 0 && end <= room && (best === null || end > best)) best = end;
  }
  return best;
}
