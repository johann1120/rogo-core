// What the obligation ledger shows (obligation-readability Phase 2): each row's title and body, the
// applicability filter and its counts, the rows that start open, and a document answered not
// applicable as a whole folded to one line. Pure: rows built by hand.

import type { Obligation } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  applicabilityCounts,
  filterRows,
  type LedgerAnswer,
  type LedgerRow,
  ledgerLines,
  needsAttention,
  obligationTitle,
} from './obligationLedgerModel';

function obligation(id: string, over: Partial<Obligation> = {}): Obligation {
  const [documentId = id, n = '1'] = id.split('#');
  return {
    id,
    documentId,
    n: Number(n),
    text: `Rule ${id}.`,
    level: 'must',
    evidence: 'cite_file',
    digest: '00000000',
    ...over,
  };
}

function answer(status: string, fromDocument: boolean, reason?: string): LedgerAnswer {
  return { status, fromDocument, verified: null, ...(reason !== undefined && { reason }) };
}

function row(
  id: string,
  ledgerAnswer: LedgerAnswer | null,
  over: Partial<LedgerRow> = {},
): LedgerRow {
  const item = obligation(id);
  return {
    id,
    documentId: item.documentId,
    obligation: item,
    ...obligationTitle(item),
    severity: null,
    evidence: 'cite_file',
    answer: ledgerAnswer,
    verdicts: new Map(),
    memberVerdicts: new Map(),
    findings: new Map(),
    codeCheck: null,
    judge: null,
    answerCarriedFrom: null,
    disputed: false,
    confirmed: false,
    ...over,
  };
}

const NONE: ReadonlySet<string> = new Set();
const NA = (reason?: string) => answer('not_applicable', true, reason);

const ids = (shown: LedgerRow[]) => shown.map((r) => r.id);

const kinds = (lines: ReturnType<typeof ledgerLines>) =>
  lines.map((line) => (line.kind === 'row' ? line.row.id : `fold:${line.documentId}`));

// A row whose obligation carries its document's title and file
// (conversation-windows-and-detail-level 5.3), answered not applicable by its document.
const carrying = (id: string) =>
  row(id, NA(), {
    obligation: obligation(id, {
      documentTitle: 'Queues',
      documentPath: '_rogo/architecture/queue.md',
    }),
  });

// A pre-ledger row: a document, never an item of one.
const pre = (id: string) =>
  row(id, NA(), { documentId: 'arch.a', obligation: null, title: null, body: null });

describe('obligationTitle', () => {
  it('takes the stamped title, the body split from the text', () => {
    expect(
      obligationTitle(
        obligation('arch.x#1', {
          text: '**Readiness is decided once.** Read `ready`.',
          title: 'Readiness is decided once',
        }),
      ),
    ).toEqual({ title: 'Readiness is decided once', body: 'Read `ready`.' });
  });

  it('splits a record stored before titles as the extractor does', () => {
    expect(
      obligationTitle(obligation('arch.x#2', { text: '**Out of date** means: behind.' })),
    ).toEqual({
      title: 'Out of date',
      body: '**Out of date** means: behind.',
    });
  });

  it("keeps a rule's whole text as its body under its document's title", () => {
    expect(
      obligationTitle(
        obligation('rule.logger#1', { text: '**Never.** Call the logger.', title: 'Logger only' }),
      ),
    ).toEqual({ title: 'Logger only', body: '**Never.** Call the logger.' });
  });
});

describe('the applicability filter', () => {
  const rows = [
    row('arch.q#1', NA()),
    row('std.s#1', answer('waived', true)),
    row('check.c#1', answer('holds', false)),
    row('check.c#2', answer('not_applicable', false)),
    row('rule.r#1', null),
    row('arch.g#1', null, { obligation: obligation('arch.g#1', { level: 'guideline' }) }),
  ];

  it('counts not applicable the own answer and the document row’s; waived and unanswered apply', () => {
    expect(applicabilityCounts(rows)).toEqual({ applicable: 4, notApplicable: 2, all: 6 });
  });

  it('shows each filter its rows, a disputed or failed row under every one', () => {
    expect(ids(filterRows(rows, 'applicable', NONE))).toEqual([
      'std.s#1',
      'check.c#1',
      'rule.r#1',
      'arch.g#1',
    ]);
    expect(ids(filterRows(rows, 'not_applicable', NONE))).toEqual(['arch.q#1', 'check.c#2']);
    expect(ids(filterRows(rows, 'all', NONE))).toHaveLength(6);
    const disputed = rows.map((r) => (r.id === 'arch.q#1' ? { ...r, disputed: true } : r));
    const failed = new Set(['check.c#1']);
    expect(ids(filterRows(disputed, 'applicable', failed))).toContain('arch.q#1');
    expect(ids(filterRows(disputed, 'not_applicable', failed))).toEqual([
      'arch.q#1',
      'check.c#1',
      'check.c#2',
    ]);
  });

  it('opens a disputed, failed or unanswered row; a guideline with no answer stays closed', () => {
    expect(needsAttention(row('a#1', null), NONE)).toBe(true);
    expect(needsAttention(row('a#1', answer('holds', false), { disputed: true }), NONE)).toBe(true);
    expect(needsAttention(row('a#1', answer('holds', false)), new Set(['a#1']))).toBe(true);
    expect(needsAttention(row('a#1', answer('holds', false)), NONE)).toBe(false);
    expect(
      needsAttention(
        row('a#1', null, { obligation: obligation('a#1', { level: 'guideline' }) }),
        NONE,
      ),
    ).toBe(false);
  });
});

describe('ledgerLines — a document not applicable as a whole, folded', () => {
  it('folds its rows to one line where the first stood, with the reason and the items in list order', () => {
    const lines = ledgerLines(
      [
        row('check.c#1', answer('holds', false)),
        row('arch.q#2', NA('No queue.')),
        row('arch.q#1', NA('No queue.')),
        row('std.s#1', answer('holds', false)),
        row('arch.q#3', NA('No queue.')),
      ],
      NONE,
    );
    expect(kinds(lines)).toEqual(['check.c#1', 'fold:arch.q', 'std.s#1']);
    const fold = lines[1];
    if (fold?.kind !== 'fold') throw new Error('not a fold');
    expect(fold.rows.map((r) => r.id)).toEqual(['arch.q#1', 'arch.q#2', 'arch.q#3']);
    expect(fold.reason).toBe('No queue.');
  });

  it('never folds a waiver, an item’s own not applicable, or a lone item', () => {
    expect(
      kinds(
        ledgerLines(
          [
            row('std.s#1', answer('waived', true)),
            row('std.s#2', answer('waived', true)),
            row('check.c#1', answer('not_applicable', false)),
            row('check.c#2', answer('not_applicable', false)),
            row('arch.one#1', NA()),
          ],
          NONE,
        ),
      ),
    ).toEqual(['std.s#1', 'std.s#2', 'check.c#1', 'check.c#2', 'arch.one#1']);
  });

  it('keeps a disputed or failed item a row of its own, folding the rest', () => {
    const rows = [
      row('arch.q#2', NA(), { disputed: true }),
      row('arch.q#1', NA()),
      row('arch.q#3', NA()),
      row('arch.q#4', NA()),
    ];
    expect(kinds(ledgerLines(rows, new Set(['arch.q#4'])))).toEqual([
      'arch.q#2',
      'fold:arch.q',
      'arch.q#4',
    ]);
    // One item left to fold: a row, not a fold of one.
    expect(kinds(ledgerLines(rows.slice(0, 3), new Set(['arch.q#3'])))).toEqual([
      'arch.q#2',
      'arch.q#1',
      'arch.q#3',
    ]);
  });

  // conversation-windows-and-detail-level 5.3: the fold names its document's file, as its
  // obligations carry it; a row reads its own off `row.obligation`.
  it("names the document's file and title as its obligations carry them", () => {
    const [fold] = ledgerLines([carrying('arch.q#1'), carrying('arch.q#2')], NONE);
    if (fold?.kind !== 'fold') throw new Error('not a fold');
    expect(fold.documentPath).toBe('_rogo/architecture/queue.md');
    expect(fold.documentTitle).toBe('Queues');
    expect(fold.rows.map((r) => r.obligation?.documentPath)).toEqual([
      '_rogo/architecture/queue.md',
      '_rogo/architecture/queue.md',
    ]);
  });

  it('names no file for a record stored before obligations carried it', () => {
    const [fold] = ledgerLines([row('arch.q#1', NA()), row('arch.q#2', NA())], NONE);
    if (fold?.kind !== 'fold') throw new Error('not a fold');
    expect(fold.documentPath).toBeNull();
    expect(fold.rows.map((r) => r.obligation?.documentPath)).toEqual([undefined, undefined]);
  });

  it('never folds a pre-ledger row', () => {
    // Even two of one document id.
    expect(kinds(ledgerLines([pre('arch.a'), pre('arch.a-again')], NONE))).toEqual([
      'arch.a',
      'arch.a-again',
    ]);
  });
});
