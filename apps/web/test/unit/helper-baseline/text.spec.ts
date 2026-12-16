// Truncation, one-lining and first lines in the web, as each copy answers today (Phase 0, step 0.1
// of _plans/one-citation-reader-and-shared-helpers.md; how a row works and how it changes later:
// ./baseline.ts). Phase 5.6 moves these onto `@rogo/api-schemas/primitives` (`truncate`, `oneLine`,
// `firstLine`): a deleted copy's row then calls the shared helper with that site's bound.
//
// The input set is one list of names, sized by each site's own bound (`max`): empty, exactly `max`
// and one either side, far past it, CRLF, a trailing newline, blank leading lines, whitespace runs,
// non-ASCII (`Риски — ü 日本`) and a surrogate pair at the cut. Every char-truncating copy in the web
// has a constant bound, so `max <= 0` is only reachable at `firstWords`, whose word count is a
// parameter: its rows carry `maxZero` and `maxNegative`.
//
// Not rows here, and why:
// - `stepState.ts:shortSha`, `RedoPreview.tsx:shortSha`, `deploymentWords.ts` and the inline
//   `sha.slice(0, 7)`s, `CarriedFromPill.tsx:shortRecordId`: identifier shorteners, not text cuts;
//   no primitive replaces them.
// - `clientTelemetry.ts:reportRenderError` and `ClientHealthReporter.tsx` (a stack cut to 4000
//   inline): only reachable through a network beacon; the same cut is pinned at
//   `serverLog.ts:serializeError`.
// - `obligationTitles.ts:wasCutFrom`: reads the `…` the api's cut leaves on a stored title; it cuts
//   nothing.

import { collapseWhitespace, truncate } from '@rogo/api-schemas/primitives';
import { describe, expect, it } from 'vitest';

import { attachmentMarkdown } from '../../../src/work-tracking/components/attachments/attachmentsClient';
import { summaryLine } from '../../../src/work-tracking/features/work-items/proposalFields';
import { baseline, type Cases, cut, site } from './baseline';

interface TextCase {
  readonly text: string;
  readonly max: number;
}

const NON_ASCII = 'Риски — ü 日本';

// The fixed set, sized by a site's bound.
function textCases(max: number): Cases<TextCase> {
  const at = (text: string): TextCase => ({ text, max });
  return {
    empty: at(''),
    short: at('a short line'),
    maxMinusOne: at('x'.repeat(max - 1)),
    exactlyMax: at('x'.repeat(max)),
    maxPlusOne: at('x'.repeat(max + 1)),
    long: at(`${'x'.repeat(max * 2)} the end`),
    crlf: at('first line\r\nsecond line\r\n'),
    trailingNewline: at('one line\n'),
    leadingBlankLines: at('\n  \n\tfirst words\nsecond line'),
    whitespaceRuns: at('  spaced \t\t out \n\n words  '),
    markdownHeading: at(`## ${NON_ASCII}\nbody`),
    nonAscii: at(NON_ASCII),
    nonAsciiAtCut: at(`${'x'.repeat(max - 3)}${NON_ASCII}`),
    surrogateAtCut: at(`${'x'.repeat(max - 1)}😀tail`),
    surrogateBeforeCut: at(`${'x'.repeat(max - 2)}😀tail`),
  };
}

// The same names for a copy that counts words, with its count as `max`.
interface WordCase {
  readonly note: string | null;
  readonly count?: number;
}

const words = (n: number): string =>
  Array.from({ length: n }, (_, i) => `w${String(i + 1)}`).join(' ');

const WORD_CASES: Cases<WordCase> = {
  null: { note: null },
  empty: { note: '' },
  blank: { note: ' \r\n\t ' },
  short: { note: 'read what changed' },
  maxMinusOne: { note: words(5) },
  exactlyMax: { note: words(6) },
  maxPlusOne: { note: words(7) },
  long: { note: words(40) },
  crlf: { note: 'w1 w2\r\nw3 w4\r\nw5 w6 w7' },
  trailingNewline: { note: `${words(6)}\n` },
  whitespaceRuns: { note: '  w1 \t\t w2 \n\n w3  ' },
  nonAscii: { note: `${NON_ASCII} a b c d` },
  countGiven: { note: words(4), count: 3 },
  maxZero: { note: words(3), count: 0 },
  maxZeroEmpty: { note: '', count: 0 },
  maxNegative: { note: words(3), count: -1 },
};

const STEP_HEADLINE = 'apps/web/src/change-requests/components/cr-detail/stepHeadline.ts:truncated';
const CONFLICT_LABEL =
  'apps/web/src/change-requests/components/cr-detail/base-conflict/conflictAssist.ts:labelOf';
const TOOL_INPUT = 'apps/web/src/agent-execution/components/agent-session/rows.tsx:formatInput';
const LOG_MESSAGE = 'apps/web/src/platform/lib/serverLog.ts:bounded';
const LOG_STACK = 'apps/web/src/platform/lib/serverLog.ts:serializeError';
const BODY_EXCERPT = 'apps/web/src/shared/lib/apiClient.ts:refusalOf';
const FIRST_WORDS = 'apps/web/src/change-requests/components/ComesAfter.tsx:firstWords';

const labelOf = cut<(item: { key: string; path: string; startLine: number | null }) => string>(
  CONFLICT_LABEL,
  { truncate },
);
const formatInput = cut<(input: Record<string, unknown>) => string>(TOOL_INPUT, { truncate });
const serializeError = cut<(error: Error) => unknown>(LOG_STACK);
const refusalOf = cut<(res: Response, correlationId: string) => Promise<unknown>>(BODY_EXCERPT, {
  truncate,
});
const firstWords = cut<(note: string | null, count?: number) => string>(FIRST_WORDS, {
  collapseWhitespace,
});

const table = baseline('text', [
  // HEADLINE_MAX = 80: the `…` counts inside the bound. The copy is gone (5.6): `truncate`.
  site(STEP_HEADLINE, textCases(80), (c) => truncate(c.text, 80)),
  // LABEL_MAX = 120 over `${key} — ${path}`: with an empty path the label is the text plus ` — `,
  // so the cases are sized to land the label on the bound.
  site(CONFLICT_LABEL, textCases(120 - ' — '.length), (c) =>
    labelOf({ key: c.text, path: '', startLine: null }),
  ),
  // 4000 through `truncate` (5.6; it was a `\n…` past the bound); a lone string argument reads as
  // itself.
  site(TOOL_INPUT, textCases(4000), (c) => formatInput({ command: c.text })),
  // MAX_MSG_CHARS = 8000, marked `… [N more]` inside it. The copy is gone (5.6; it marked
  // `… [cut N chars]` past the bound): `truncate` noting.
  site(LOG_MESSAGE, textCases(8000), (c) => truncate(c.text, 8000, { noting: true })),
  // MAX_STACK_CHARS = 4000, cut without a marker.
  site(LOG_STACK, textCases(4000), (c) => {
    const error = new Error('the message');
    error.stack = c.text;
    return serializeError(error);
  }),
  // BODY_EXCERPT_CHARS = 500 of a non-envelope body, trimmed first, then `truncate` (5.6; it was a
  // marker-less slice).
  site(BODY_EXCERPT, textCases(500), (c) =>
    refusalOf(new Response(c.text, { status: 502, statusText: 'Bad Gateway' }), 'corr_baseline'),
  ),
  // The default count is 6 words.
  site(FIRST_WORDS, WORD_CASES, (c) =>
    c.count === undefined ? firstWords(c.note) : firstWords(c.note, c.count),
  ),
  // Brackets and line breaks become spaces, then `truncate` to 200. Mockup titles stay on one line.
  site(
    'apps/web/src/work-tracking/components/attachments/attachmentsClient.ts:attachmentMarkdown',
    textCases(200),
    (c) => attachmentMarkdown({ id: 'att-1', filename: c.text }),
  ),
  // `firstLine` of the description (5.6); unbounded, so the cases take a nominal 80.
  site(
    'apps/web/src/work-tracking/features/work-items/proposalFields.ts:summaryLine',
    textCases(80),
    (c) =>
      summaryLine({ draft: { description: c.text } } as unknown as Parameters<
        typeof summaryLine
      >[0]),
  ),
]);

describe('text: every copy as it answers today', () => {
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
