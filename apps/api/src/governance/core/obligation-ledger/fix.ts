// `documents:lint --fix` (design-review-convergence Phase 7, 7.1): a bulleted obligation list
// rewritten as a numbered one, in place, so its ids stop being positions. Numbers follow the
// positions the ids already have (1..k), so the fix changes no id. Tags, text and continuation
// lines are kept; the item's indented lines shift by the marker's extra width so nested lists
// and fences stay under their item. Only a list that is bulleted throughout is touched — a mixed
// one is the author's to resolve (the lint says so).
//
// Pure: source text in, source text out (null when there is nothing to fix).

import type { DocumentKind } from '@rogo/api-schemas';
import { splitFrontmatter } from '@rogo/api-schemas/primitives';

import { OBLIGATION_EXTRACTORS } from './extract.js';
import { findSection, listItemsIn } from './items.js';

const BULLET_PREFIX = /^[-*](?=[ \t])/;

export function numberBulletedItems(source: string, kind: DocumentKind): string | null {
  // eslint-disable-next-line security/detect-object-injection -- DocumentKind union key into a literal record
  const heading = OBLIGATION_EXTRACTORS[kind].listSection;
  if (heading === null) return null;
  // Split on `\n` and joined back below, so every line keeps its own ending; the body starts after
  // the frontmatter (`splitFrontmatter`'s line count is the same, `\r\n` or `\n`).
  const lines = source.split('\n');
  const start = splitFrontmatter(source).bodyLine - 1;
  const body = lines.slice(start);
  const range = findSection(body, heading);
  if (range === null) return null;
  const items = listItemsIn(body, range);
  if (items.length === 0 || items.some((item) => item.marker !== 'bulleted')) return null;

  const replaced = new Map<number, string>();
  items.forEach((item, index) => {
    const marker = `${String(index + 1)}.`;
    const shift = ' '.repeat(marker.length - 1);
    for (const lineIndex of item.lines) {
      const line = body.at(lineIndex) ?? '';
      if (lineIndex === item.line) {
        replaced.set(start + lineIndex, line.replace(BULLET_PREFIX, marker));
      } else if (line.trim() !== '' && line !== line.trimStart()) {
        replaced.set(start + lineIndex, `${shift}${line}`);
      }
    }
  });
  const out = lines.map((line, index) => replaced.get(index) ?? line);
  return out.join('\n');
}
