// The sections a citation's `#fragment` can name, read from the file's own content
// (_plans/one-citation-reader-and-shared-helpers.md, 3.3), and the one rule that matches a cited
// name to them. A rendered document's sections are no longer declared by hand beside it: whatever
// the bytes hold is what can be cited, so the gate and the judge read the same list.
//
//   markdown (.md .markdown .mdx)   every level 2–6 ATX heading outside a fence (`headings`); the
//                                   `#` title is the document's name, not a section of it
//   YAML (.yaml .yml)               every mapping in a sequence that has an `id`, named by the id
//                                   path from the root (`P1`, `P1.S5`); a bare child id (`S5`) is
//                                   not a section — it is ambiguous across phases
//   anything else                   none
//
// Matching is by `sectionSlug` (Unicode-aware, so `Риски` is a word), and a name two sections share
// is ambiguous — refused, never resolved to the first.

import { type Heading, headings, sectionRange, sectionSlug } from '@rogo/api-schemas/primitives';
import { isMap, isScalar, isSeq, LineCounter, parseDocument, type YAMLMap } from 'yaml';

import type { NameMatch, Section, SectionMatch, WrittenFile } from './types.js';

const MARKDOWN_EXTENSIONS: ReadonlySet<string> = new Set(['md', 'markdown', 'mdx']);
const YAML_EXTENSIONS: ReadonlySet<string> = new Set(['yaml', 'yml']);
// What a markdown section heading is: level 2 to 6.
const SECTION_MIN_LEVEL = 2;
// How a heading chain is written in a citation, and in `Section.qualified`.
const CHAIN_SEPARATOR = ' > ';
// How a YAML id path is joined.
const ID_SEPARATOR = '.';

/**
 * The sections of `content`, read as the file `path` names by its extension, in document order.
 *
 * - Markdown: every level 2–6 heading with text (`headings`: fences, frontmatter and CRLF handled),
 *   spanning from its line to the line before the next heading of its level or higher
 *   (`sectionRange`, given the heading itself, so two headings of one text keep their own
 *   ranges). `qualified` is the enclosing level 2–6 headings' texts and its own, joined by ` > `.
 * - YAML: every mapping that is an item of a sequence and has a scalar `id`, named by the ids of
 *   its enclosing such mappings and its own, joined by `.`; its lines are the mapping's. A YAML
 *   parse error is not thrown: whatever the parser recovered is read.
 * - Any other extension: `[]`.
 */
export function sectionsOf(path: string, content: string): Section[] {
  const extension = extensionOf(path);
  if (MARKDOWN_EXTENSIONS.has(extension)) return markdownSections(content);
  if (YAML_EXTENSIONS.has(extension)) return yamlSections(content);
  return [];
}

/**
 * The section `wanted` names among `sections`, by `sectionSlug`:
 *
 * - `wanted` with ` > ` (`Outer > Inner`) names a section whose `qualified` chain ends in those
 *   headings, each compared by slug; it may also name a section whose own name has that slug.
 * - Otherwise, a section whose `name` has `wanted`'s slug.
 * - An empty slug matches nothing.
 *
 * One hit: `{ section }`. None: `{ missing }`, every section's `qualified`. Two or more:
 * `{ ambiguous }`, each candidate, so the doer can be told to cite one by its line.
 */
export function matchSection(wanted: string, sections: readonly Section[]): SectionMatch {
  const key = sectionSlug(wanted);
  const chain = wanted.includes(CHAIN_SEPARATOR) ? wanted.split(CHAIN_SEPARATOR) : null;
  const hits = sections.filter(
    (section) =>
      (key !== '' && sectionSlug(section.name) === key) ||
      (chain !== null && chainEndsWith(section.qualified, chain)),
  );
  const [only] = hits;
  if (only !== undefined && hits.length === 1) return { section: only };
  if (hits.length > 1) return { ambiguous: hits };
  return { missing: sections.map((section) => section.qualified) };
}

/**
 * `matchSection`'s rule over plain names — a written file's declared section names, a plan's part
 * keys: the names with `wanted`'s `sectionSlug` (an empty one matches nothing). One: `{ name }`,
 * as written in `names`. None: `{ missing: names }`. Two or more entries, even of one text:
 * `{ ambiguous }`.
 */
export function matchName(wanted: string, names: readonly string[]): NameMatch {
  const key = sectionSlug(wanted);
  const hits = key === '' ? [] : names.filter((name) => sectionSlug(name) === key);
  const [only] = hits;
  if (only !== undefined && hits.length === 1) return { name: only };
  if (hits.length > 1) return { ambiguous: hits };
  return { missing: [...names] };
}

/**
 * What a written file can be cited by after `#`: its sections' `qualified` names, read from its
 * content when it has some; otherwise the names its renderer declares; otherwise none.
 */
export function sectionNamesOf(file: WrittenFile): readonly string[] {
  if (file.content !== undefined) {
    return sectionsOf(file.path, file.content).map((section) => section.qualified);
  }
  return file.sections ?? [];
}

/**
 * `markdown` with every heading below level 2 that repeats a level-2 section's name — by
 * `sectionSlug`, so the citation rule would find two — renamed `<enclosing section> — <its text>`
 * (model-step-tools 2.3). A rendered document's own `##` sections are what a citation of the name
 * means; a narrative the model wrote under one of them (`### Functional areas` inside
 * `## Approach`) keeps its words and loses the clash, so `#Functional areas` names one section and
 * the narrative's is cited as `Approach — Functional areas`. Headings inside fences, the `#` title
 * and a level-2 heading are left as written. The renderer, the one owner of the document's
 * headings, calls it on what it wrote; nothing is refused.
 */
export function qualifyRepeatedHeadings(markdown: string): string {
  const found = headings(markdown);
  const sectionSlugs = new Set(
    found.filter((heading) => heading.level === 2).map((heading) => sectionSlug(heading.text)),
  );
  const renamed = new Map<number, string>();
  let enclosing: string | null = null;
  for (const heading of found) {
    if (heading.level <= 2) {
      enclosing = heading.level === 2 ? heading.text : null;
      continue;
    }
    const key = sectionSlug(heading.text);
    if (enclosing === null || key === '' || !sectionSlugs.has(key)) continue;
    renamed.set(heading.line, `${'#'.repeat(heading.level)} ${enclosing} — ${heading.text}`);
  }
  if (renamed.size === 0) return markdown;
  return markdown
    .split('\n')
    .map((line, index) => renamed.get(index + 1) ?? line)
    .join('\n');
}

// ── markdown ─────────────────────────────────────────────────────────────────

function markdownSections(content: string): Section[] {
  const sections: Section[] = [];
  // The headings enclosing the current one, every level, so a `#` title between two `##` ends the
  // first one's chain.
  const chain: Heading[] = [];
  for (const heading of headings(content)) {
    while ((chain.at(-1)?.level ?? 0) >= heading.level) chain.pop();
    chain.push(heading);
    if (heading.level < SECTION_MIN_LEVEL || heading.text === '') continue;
    const range = sectionRange(content, heading);
    sections.push({
      name: heading.text,
      qualified: chain
        .filter((enclosing) => enclosing.level >= SECTION_MIN_LEVEL && enclosing.text !== '')
        .map((enclosing) => enclosing.text)
        .join(CHAIN_SEPARATOR),
      level: heading.level,
      startLine: heading.line,
      endLine: range?.end ?? heading.line,
    });
  }
  return sections;
}

// Whether `qualified`'s last headings are `chain`'s, each compared by slug.
function chainEndsWith(qualified: string, chain: readonly string[]): boolean {
  const have = qualified.split(CHAIN_SEPARATOR);
  if (chain.length > have.length) return false;
  const offset = have.length - chain.length;
  return chain.every((wanted, index) => {
    const key = sectionSlug(wanted);
    return key !== '' && key === sectionSlug(have[offset + index] ?? '');
  });
}

// ── YAML ─────────────────────────────────────────────────────────────────────

function yamlSections(content: string): Section[] {
  const lineCounter = new LineCounter();
  const document = parseDocument(content, { lineCounter });
  const lineAt = (offset: number): number => Math.max(1, lineCounter.linePos(offset).line);
  const sections: Section[] = [];
  const visit = (node: unknown, ids: readonly string[], inSequence: boolean): void => {
    if (isSeq(node)) {
      for (const item of node.items) visit(item, ids, true);
      return;
    }
    if (!isMap(node)) return;
    const id = inSequence ? idOf(node) : null;
    const path = id === null ? ids : [...ids, id];
    if (id !== null && node.range) {
      const [start, valueEnd] = node.range;
      const name = path.join(ID_SEPARATOR);
      sections.push({
        name,
        qualified: name,
        level: path.length,
        startLine: lineAt(start),
        endLine: lineAt(Math.max(start, valueEnd - 1)),
      });
    }
    for (const pair of node.items) visit(pair.value, path, false);
  };
  visit(document.contents, [], false);
  return sections;
}

// A mapping's `id`, when it is a string or a number with text; null otherwise.
function idOf(map: YAMLMap): string | null {
  const id = map.get('id', true);
  if (!isScalar(id)) return null;
  const value = id.value;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  return text === '' ? null : text;
}

// The lowercased extension of a path's last segment; `''` for none.
function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}
