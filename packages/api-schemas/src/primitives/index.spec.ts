// The `@rogo/api-schemas/primitives` barrel (_plans/one-citation-reader-and-shared-helpers.md,
// 2.1): the names it exports. A rename or a removal here breaks every importer of the subpath.

import { describe, expect, it } from 'vitest';
import * as primitives from './index.js';

describe('@rogo/api-schemas/primitives', () => {
  it('exports the shared helpers and nothing else', () => {
    expect(Object.keys(primitives).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'andMore',
      'closesFence',
      'collapseWhitespace',
      'countOf',
      'dirOf',
      'errorMessage',
      'escapeRegex',
      'fenceOpening',
      'firstLine',
      'formatDuration',
      'gitDiffHunkRanges',
      'gitDiffSections',
      'headings',
      'isRecord',
      'isRogoRecord',
      'isUnder',
      'jsonEqual',
      'lineWindow',
      'listOf',
      'normalizeRepoPath',
      'oneLine',
      'pageText',
      'quoted',
      'rpcErrorText',
      'sectionRange',
      'sectionSlug',
      'slug',
      'splitFrontmatter',
      'splitLines',
      'tail',
      'TEXT_PAGE_CHARS',
      'TOOL_RESULT_INLINE_CHARS',
      'toolResultText',
      'truncate',
    ]);
  });
});
