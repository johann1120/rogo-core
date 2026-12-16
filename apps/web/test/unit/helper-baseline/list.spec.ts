// List joining in the web, as each copy answers today (Phase 0, step 0.1 of
// _plans/one-citation-reader-and-shared-helpers.md; how a row works and how it changes later:
// ./baseline.ts). Phase 5.6 moved them onto `@rogo/api-schemas/primitives` `listOf` ("a, b and c");
// a deleted copy's row calls `listOf` with that site's own form (the serial comma of `clauses`
// from three items, of `landedWords` from two; `repositoryNames` keeps its word for none). Kept:
// `stepHeadline.ts:join` (commas only, no conjunction: no primitive is that).
//
// The lists: none, one, two, three and four items, empty items, non-ASCII items, items holding a
// comma, an `and`, spaces or a CRLF.
//
// Not rows here: two-part sentences joined with `' and '` (`areasModel.ts:answerQuestion`,
// `attentionWords.ts:railNote`, `CodeReviewPanel.tsx:verdictOf`, `EpicPlanView.tsx`), which join
// at most two fixed clauses, not a list; `WaitsNote.tsx:WaitsForLinks`, which interleaves the same
// words with links as React nodes; `dispatchWords.ts:waitsForList`, which calls `listOf`; and the
// plain `join(', ')`s, which no primitive replaces.

import { countOf, listOf } from '@rogo/api-schemas/primitives';
import { describe, expect, it } from 'vitest';

import { landedWords } from '../../../src/dispatch/components/dispatchWords';
import { repositoryNames } from '../../../src/work-tracking/features/work-items/paneIntakes';
import { baseline, type Cases, cut, site } from './baseline';

const LISTS: Cases<readonly string[]> = {
  empty: [],
  one: ['CR-5'],
  two: ['CR-5', 'CR-9'],
  three: ['CR-5', 'CR-9', 'B-7'],
  four: ['CR-5', 'CR-9', 'B-7', 'E-3'],
  oneEmpty: [''],
  emptyStrings: ['', ''],
  nonAscii: ['Риски', 'ü', '日本'],
  commaInside: ['a, b', 'c'],
  andInside: ['a and b', 'c'],
  spaces: [' a ', 'b '],
  crlfItem: ['line\r\none', 'b'],
};

const SRC = 'apps/web/src';
// A deleted "a, b and c" copy: `listOf` as it is.
const listOfAt = (id: string) => site(id, LISTS, (items) => listOf(items));

const CLAUSES = `${SRC}/change-requests/features/cr-intake/rework-words.ts:clauses`;
const HEADLINE_JOIN = `${SRC}/change-requests/components/cr-detail/stepHeadline.ts:join`;
const LOOK_ONLY = `${SRC}/change-requests/components/cr-detail/ActivityDetailPanel.tsx:lookOnlyWriteLine`;

const headlineJoin = cut<(parts: readonly (string | null)[]) => string | null>(HEADLINE_JOIN);

interface LookOnlyWrite {
  readonly paths: readonly string[];
  readonly indexMoved: boolean;
  readonly headMoved: boolean;
}
const lookOnlyWriteLine = cut<(line: { ranOn: string; lookOnlyWrite?: LookOnlyWrite }) => string>(
  LOOK_ONLY,
  { countOf, listOf },
);

// What a look-only step's run wrote, as the clauses the line lists.
const WRITES: Cases<LookOnlyWrite | undefined> = {
  none: undefined,
  nothing: { paths: [], indexMoved: false, headMoved: false },
  oneFile: { paths: ['a.ts'], indexMoved: false, headMoved: false },
  twoFiles: { paths: ['a.ts', 'b.ts'], indexMoved: false, headMoved: false },
  staged: { paths: [], indexMoved: true, headMoved: false },
  committed: { paths: [], indexMoved: false, headMoved: true },
  fileAndStaged: { paths: ['a.ts'], indexMoved: true, headMoved: false },
  allThree: { paths: ['a.ts', 'b.ts'], indexMoved: true, headMoved: true },
};

// `landedWords` over one landed commit per item, each its own change request numbered by the item:
// "CR-5 landed, CR-9 landed, and B-7 landed". Items that repeat are one change request.
const REPOSITORY = '00000000-0000-4000-8000-000000000001';
function landedOf(items: readonly string[]): string {
  const finding = {
    kind: 'landed',
    changeRequest: { repositoryId: REPOSITORY },
    landed: items.map((item, i) => ({
      repositoryId: REPOSITORY,
      sha: `sha${String(i)}`,
      at: '2026-10-29T00:00:00.000Z',
      subject: 'a commit',
      changeRequest: { id: `cr-${String(i)}`, displayNumber: item },
      functionalAreas: [],
    })),
  } as unknown as Parameters<typeof landedWords>[0];
  return landedWords(finding, {
    functionalAreaName: (_repositoryId, functionalAreaId) => functionalAreaId,
    repositoryName: () => 'rogo-mvp',
  });
}

const table = baseline('list', [
  listOfAt(`${SRC}/work-tracking/features/work-items/PaneProperties.tsx:listWords`),
  // "its repositories" for none.
  site(`${SRC}/work-tracking/features/work-items/paneIntakes.ts:repositoryNames`, LISTS, (items) =>
    repositoryNames(items),
  ),
  listOfAt(`${SRC}/dispatch/components/dispatchWords.ts:listWords`),
  // A serial comma from two items: `listOf(…, { serialComma: 'always' })`.
  site(`${SRC}/dispatch/components/dispatchWords.ts:landedWords`, LISTS, (items) =>
    landedOf(items),
  ),
  listOfAt(`${SRC}/dispatch/features/in-flight/areasModel.ts:listWords`),
  listOfAt(`${SRC}/dispatch/features/in-flight/attentionWords.ts:listed`),
  listOfAt(`${SRC}/change-requests/components/ChangeRequestsSection.tsx:listWords`),
  listOfAt(`${SRC}/change-requests/components/OrderDialog.tsx:listWords`),
  listOfAt(`${SRC}/change-requests/components/cr-detail/RedoHistory.tsx:listWords`),
  listOfAt(`${SRC}/change-requests/features/cr-intake/rework-words.ts:listWords`),
  // "a and b" for two, a serial comma from three: `listOf(…, { serialComma: true })`.
  site(CLAUSES, LISTS, (items) => listOf(items, 'and', { serialComma: true })),
  // Commas only, empty parts dropped, null for none.
  site(HEADLINE_JOIN, LISTS, (items) => headlineJoin(items)),
  // The clauses of a look-only step's write, joined inline ("changed 2 files, staged and …").
  site(LOOK_ONLY, WRITES, (write) =>
    lookOnlyWriteLine(
      write === undefined ? { ranOn: 'codex' } : { ranOn: 'codex', lookOnlyWrite: write },
    ),
  ),
]);

describe('list: every copy as it answers today', () => {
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
