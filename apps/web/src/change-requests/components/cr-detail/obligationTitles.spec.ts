// An obligation's title outside the ledger (obligation-readability Phase 3): its stamped title,
// else split from its text; and the CR-wide id → title map the run audit is handed.

import { describe, expect, it } from 'vitest';

import { phase, record, snapshot } from '../../../shared/lib/__fixtures__/snapshot';
import {
  foldedBody,
  obligationTextOf,
  obligationTitlesOf,
  snapshotObligationTitles,
} from './obligationTitles';

function ledgerOf(...obligations: { id: string; text: string; title?: string }[]) {
  return {
    digest: 'feedfacefeedface',
    obligations: obligations.map((o, n) => ({
      documentId: o.id.split('#')[0],
      n: n + 1,
      level: 'must',
      evidence: 'quote_line',
      digest: 'dddddddd',
      ...o,
    })),
  };
}

describe('obligationTextOf', () => {
  it('takes a stamped title equal to the split one and splits the body off the label', () => {
    expect(
      obligationTextOf({
        text: '**Readiness is decided once.** In `readiness.ts`.',
        title: 'Readiness is decided once',
      }),
    ).toEqual({ title: 'Readiness is decided once', body: 'In `readiness.ts`.' });
  });

  it("keeps the whole text as the body under a document's title (a rule, an empty list's #1)", () => {
    expect(
      obligationTextOf({
        text: '**Readiness is decided once.** In `readiness.ts`.',
        title: 'Ready',
      }),
    ).toEqual({ title: 'Ready', body: '**Readiness is decided once.** In `readiness.ts`.' });
  });

  it('splits a record stored before titles from its text', () => {
    expect(obligationTextOf({ text: '**Readiness is decided once.** In `readiness.ts`.' })).toEqual(
      {
        title: 'Readiness is decided once',
        body: 'In `readiness.ts`.',
      },
    );
    expect(obligationTextOf({ text: 'Files are kebab-case.', title: ' ' }).title).toBe(
      'Files are kebab-case',
    );
  });

  it('shows the whole sentence for a title stamped while long ones were cut', () => {
    const text =
      'Every log line goes through getLogger(); audit lines through getAuditLogger() only.';
    expect(
      obligationTextOf({ text, title: 'Every log line goes through getLogger(); audit lines…' })
        .title,
    ).toBe('Every log line goes through getLogger(); audit lines through getAuditLogger() only');
  });
});

describe('foldedBody', () => {
  it('folds a body that says more than the title, never one that repeats it', () => {
    expect(foldedBody('Readiness is decided once', 'In `readiness.ts`.')).toBe(
      'In `readiness.ts`.',
    );
    expect(foldedBody('Files are kebab-case', 'Files are kebab-case.')).toBeNull();
    expect(foldedBody('Anything', '  ')).toBeNull();
    expect(foldedBody(null, null)).toBeNull();
  });
});

describe('the id → title maps', () => {
  it('skips a record without a ledger, and the later record’s wording wins', () => {
    const titles = obligationTitlesOf([
      record({ id: 'a', outputData: { obligationLedger: ledgerOf({ id: 'x#1', text: 'Old.' }) } }),
      record({ id: 'b', outputData: { shape: 'structured' } }),
      record({
        id: 'c',
        outputData: { obligationLedger: ledgerOf({ id: 'x#1', text: 'New.', title: 'New one' }) },
      }),
    ]);
    expect([...titles]).toEqual([['x#1', 'New one']]);
  });

  it('reads every ledger of the snapshot, the phases’ records included', () => {
    const titles = snapshotObligationTitles(
      snapshot({
        crActivityRecords: [
          record({
            id: 'design',
            outputData: {
              obligationLedger: ledgerOf({
                id: 'arch.flow#2',
                text: '**Readiness is decided once.** Here.',
              }),
            },
          }),
        ],
        phases: [
          {
            phase: phase(),
            activityRecords: [
              record({
                id: 'developer',
                phaseId: 'phase-1',
                outputData: {
                  obligationLedger: ledgerOf({
                    id: 'rule.logger-only#1',
                    text: 'Log through the logger.',
                    title: 'Logger only',
                  }),
                },
              }),
            ],
          },
        ],
      }),
    );
    expect(Object.fromEntries(titles)).toEqual({
      'arch.flow#2': 'Readiness is decided once',
      'rule.logger-only#1': 'Logger only',
    });
  });
});
