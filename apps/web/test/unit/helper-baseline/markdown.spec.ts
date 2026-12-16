// Markdown parsing in the web, as each copy reads one fixed set of documents today (Phase 0, step
// 0.1 of _plans/one-citation-reader-and-shared-helpers.md; how a row works and how it changes
// later: ./baseline.ts). Phase 5.6 moved the heading readers onto
// `@rogo/api-schemas/primitives` `headings(md, { levels })` (fences of ``` or ~~~, a closing `#` run
// stripped, CRLF-safe), `sectionRange` and the fence rule (`fenceOpening` / `closesFence`); each
// copy kept its own levels and is still a row, run with the helpers it now calls.
//
// The documents: empty, a `#` title alone, levels 2–7, ``` and ~~~ fences (closed by their own
// character, unclosed, indented), CRLF, a trailing newline, non-ASCII headings, a closing `#` run,
// no space or a tab after the hashes, an indented heading, an empty heading, a backticked path
// heading, a table, lists and a quote.
//

import {
  closesFence,
  fenceOpening,
  headings,
  lineWindow,
  sectionRange,
  splitLines,
} from '@rogo/api-schemas/primitives';
import { describe, expect, it } from 'vitest';

import { baseline, type Cases, cut, site } from './baseline';

const DOCUMENTS: Cases<string> = {
  empty: '',
  titleOnly: '# Title',
  levels:
    '# Title\n\nintro\n\n## Goals\ngoal text\n\n### Detail\nmore\n\n#### Four\n\n##### Five\n\n###### Six\n\n####### Seven\n',
  backtickFence: '## Before\n```ts\n## not a heading\n```\n## After\n',
  tildeFence: '## Before\n~~~\n## not a heading\n~~~\n## After\n',
  tildeInsideBacktick: '## Before\n```\n~~~\n## still inside\n```\n## After\n',
  unclosedFence: '## Before\n```\n## inside to the end\n',
  indentedFence: '## Before\n   ```\n## inside\n   ```\n## After\n',
  crlf: '# Title\r\n\r\n## Install\r\nrun it\r\n\r\n### Sub\r\ntext\r\n```\r\n## fenced\r\n```\r\n## Last\r\n',
  trailingNewline: '## Only\n',
  nonAscii: '## Риски — ü 日本\nтекст\n\n### Детали\nü\n',
  closingHashes: '## Install ##\nbody\n### Sub ###\n',
  noSpace: '##NoSpace\nbody\n',
  tabAfterHashes: '##\tTabbed\nbody\n',
  indentedHeading: '   ## Indented\nbody\n',
  emptyHeading: '## \n## Real\nbody\n',
  backtickPathHeading: '## Steps\n### `src/a.ts`\nchange it\n### Notes\ntext\n',
  table: '## Table\n| a | b |\n|---|:-:|\n| 1 | 2 |\n| x |\n',
  listsAndQuote: '- one\n  - nested\n* two\n1. first\n> quoted\n> more\n---\nafter\n',
};

const PARSE_BLOCKS = 'apps/web/src/shared/components/ui/markdown.tsx:parseBlocks';
const DIALOG_HEADINGS =
  'apps/web/src/change-requests/components/cr-detail/kit/DocumentDialog.tsx:headingsOf';
const PLAN_SECTIONS =
  'apps/web/src/change-requests/components/cr-detail/planning/PhasePlannerPanel.tsx:splitSections';
const PLAN_SUBSECTIONS =
  'apps/web/src/change-requests/components/cr-detail/planning/PhasePlannerPanel.tsx:splitSubsections';
const REDLINE_TABLE =
  'apps/web/src/change-requests/components/design-review/RedlineView.tsx:parseMarkdownTable';

const parseBlocks = cut<(source: string) => unknown>(PARSE_BLOCKS, {
  closesFence,
  fenceOpening,
  headings,
  splitLines,
});
const headingsOf = cut<(content: string) => string[]>(DIALOG_HEADINGS, { headingsIn: headings });
const PLANNER = { headings, lineWindow, sectionRange, splitLines };
const splitSections = cut<(content: string) => unknown>(PLAN_SECTIONS, PLANNER);
const splitSubsections = cut<(body: string) => unknown>(PLAN_SUBSECTIONS, PLANNER);
const parseMarkdownTable = cut<(text: string) => string[][]>(REDLINE_TABLE);

const table = baseline('markdown', [
  // `<Markdown>`'s block reader: fences and headings 1–6 by the shared rule, lists, tables, quotes,
  // rules.
  site(PARSE_BLOCKS, DOCUMENTS, (md) => parseBlocks(md)),
  // The dialog's rail: `##` headings only.
  site(DIALOG_HEADINGS, DOCUMENTS, (md) => headingsOf(md)),
  // A phase plan split into its `##` sections, then each section at `###` (a backticked path is a
  // file row).
  site(PLAN_SECTIONS, DOCUMENTS, (md) => splitSections(md)),
  site(PLAN_SUBSECTIONS, DOCUMENTS, (md) => splitSubsections(md)),
  // A redline's pipe table: rows of trimmed cells, the divider row dropped.
  site(REDLINE_TABLE, DOCUMENTS, (md) => parseMarkdownTable(md)),
]);

describe('markdown: every copy as it answers today', () => {
  it('stores exactly the sites of the table, each once', () => {
    expect(table.storedIds()).toEqual(table.ids());
  });

  for (const row of table.sites) {
    it(row.id, async () => {
      const { now, stored } = await table.outputs(row);
      expect(now).toEqual(stored);
    });
  }
});
