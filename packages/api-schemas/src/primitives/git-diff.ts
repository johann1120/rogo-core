// Split a complete --no-renames git diff without changing a character. `paths` is the matching
// --name-only -z result in git's order, so quoted/spaced/non-ASCII paths need no second parser.
// If the path count does not match, retain null paths; keep any preamble separately.
export function gitDiffSections(
  diff: string,
  paths: readonly string[],
): { path: string | null; content: string }[] {
  const starts = [...diff.matchAll(/^diff --git /gm)].map((match) => match.index);
  if (starts.length === 0) return [{ path: null, content: diff }];
  const sections: { path: string | null; content: string }[] = [];
  const first = starts[0] ?? 0;
  if (first > 0) sections.push({ path: null, content: diff.slice(0, first) });
  for (const [i, start] of starts.entries()) {
    const content = diff.slice(start, starts.at(i + 1) ?? diff.length);
    sections.push({ path: paths.length === starts.length ? (paths.at(i) ?? null) : null, content });
  }
  return sections;
}

// The base-side lines each hunk of one file's diff section replaces, 1-based and inclusive:
// `@@ -12,3 +12,4 @@` is [12, 14]. A pure insertion (`-12,0`) touches the line it follows, [12, 12];
// a new file (`-0,0`) touches nothing on the base side.
export function gitDiffHunkRanges(section: string): [number, number][] {
  const ranges: [number, number][] = [];
  for (const line of section.split('\n')) {
    if (!line.startsWith('@@ -')) continue;
    const [startText = '', countText] = (line.slice(4).split(' ')[0] ?? '').split(',');
    const start = Number(startText);
    const count = countText === undefined ? 1 : Number(countText);
    if (!Number.isInteger(start) || !Number.isInteger(count) || start === 0) continue;
    ranges.push([start, start + Math.max(count, 1) - 1]);
  }
  return ranges;
}
