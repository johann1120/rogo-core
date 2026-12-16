// in-session-doer-validation 1.6, 10.1 — every gate finding names its obligation ids: the ledger
// rule's findings carry the obligations they caught onto `GateFinding.obligationIds`, a refusal
// carries their union, and the `submit.rejected` line carries them bounded. And the pure
// builders of the delivery's facts: the ready turn's, a judge round's, a verdict's attestation
// counts.

import { SUBMIT_OBLIGATION_IDS_MAX } from '@rogo/audit-events';
import { describe, expect, it } from 'vitest';

import {
  gateFindingsOf,
  obligationIdsOf,
} from '../../../src/change-requests/core/structured-contract/gate-findings.js';
import {
  ledgerFindingObligationIds,
  refusalOf,
} from '../../../src/change-requests/core/structured-contract/obligations.js';
import type { Consolidation } from '../../../src/change-requests/core/structured-contract/panel/disposition.js';
import {
  attestationCountsOf,
  obligationJudgedOf,
  readyCheckCompletedOf,
  rejectionFactsOf,
} from '../../../src/change-requests/core/structured-contract/validation-audit.js';
import {
  emptyValidationRecord,
  type JudgedEntry,
  withExchangeDropped,
  withReadyQuestions,
  withResults,
  withRound,
} from '../../../src/change-requests/core/structured-contract/validation-record.js';
import type { ObligationLedgerFinding } from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';

const OWED = (id: string) => ({ id, level: 'must' as const, text: 'It holds.' });
const ROW = (obligationId?: string) => ({
  activityType: 'solution_architect',
  documentId: 'rule.a',
  ...(obligationId !== undefined && { obligationId }),
});

describe('ledgerFindingObligationIds', () => {
  it.each<[string, ObligationLedgerFinding, string[]]>([
    [
      'doc_rows_missing',
      { rule: 'doc_rows_missing', entries: [{ id: 'rule.a', owed: [OWED('rule.a#1')] }] },
      ['rule.a#1'],
    ],
    [
      'obligation_answer_missing',
      { rule: 'obligation_answer_missing', owed: [OWED('rule.a#2')] },
      ['rule.a#2'],
    ],
    [
      'obligation_must_not_followed',
      { rule: 'obligation_must_not_followed', ids: ['rule.a#1'] },
      ['rule.a#1'],
    ],
    [
      'citation_line_out_of_range',
      {
        rule: 'citation_line_out_of_range',
        items: [{ id: 'rule.a#3', locator: 'src/a.ts:90', line: 90, lineCount: 12 }],
      },
      ['rule.a#3'],
    ],
    [
      'quote_line_mismatch',
      {
        rule: 'quote_line_mismatch',
        items: [{ id: 'rule.a#4', locator: 'src/a.ts:3 — x', line: 3, actual: 'y' }],
      },
      ['rule.a#4'],
    ],
    // A row answered as a whole is named by its document — not an obligation.
    [
      'citation_section_missing',
      {
        rule: 'citation_section_missing',
        items: [
          { id: 'rule.a', locator: 'design.md#nowhere', sections: ['design#approach'] },
          { id: 'rule.b#1', locator: 'design.md#nowhere', sections: [] },
        ],
      },
      ['rule.b#1'],
    ],
    [
      'attestation_unknown',
      { rule: 'attestation_unknown', rows: [ROW('rule.a#1'), ROW()], known: [] },
      ['rule.a#1'],
    ],
    [
      'attestation_missing',
      {
        rule: 'attestation_missing',
        rows: [ROW()],
        owed: [
          {
            activityType: 'solution_architect',
            id: 'rule.a#5',
            documentId: 'rule.a',
            level: 'must',
            text: 'x',
          },
        ],
      },
      ['rule.a#5'],
    ],
    [
      'attestation_locator_unresolved',
      {
        rule: 'attestation_locator_unresolved',
        rows: [{ ...ROW('rule.a#6'), locator: 'src/gone.ts' }],
      },
      ['rule.a#6'],
    ],
    [
      'verdict_must_send_back',
      {
        rule: 'verdict_must_send_back',
        verdict: 'approve',
        ids: ['rule.a#1'],
        allowed: ['reject'],
      },
      ['rule.a#1'],
    ],
    [
      'blocking_finding_not_disputed',
      { rule: 'blocking_finding_not_disputed', findings: [{ id: 'c1', obligationId: 'rule.a#7' }] },
      ['rule.a#7'],
    ],
    // About documents, findings, or an item the list does not have: none.
    ['doc_unknown_id', { rule: 'doc_unknown_id', ids: ['rule.zz'], known: ['rule.a'] }, []],
    ['doc_reason_missing', { rule: 'doc_reason_missing', documentIds: ['rule.a'] }, []],
    ['obligation_unknown_item', { rule: 'obligation_unknown_item', ids: ['rule.a#99'] }, []],
    [
      'attestation_ledger_mismatch',
      { rule: 'attestation_ledger_mismatch', producers: ['developer'] },
      [],
    ],
    ['blocking_finding_off_list', { rule: 'blocking_finding_off_list', findingIds: ['c2'] }, []],
  ])('%s', (_rule, finding, ids) => {
    expect(ledgerFindingObligationIds(finding)).toEqual(ids);
  });
});

describe('a refusal names the obligations of every finding', () => {
  it('gateFindingsOf carries them per finding, each once, and a finding naming none carries none', () => {
    const findings = gateFindingsOf(
      [
        { rule: 'obligation_must_not_followed', ids: ['rule.a#1', 'rule.a#1'] },
        { rule: 'doc_reason_missing', documentIds: ['rule.a'] },
      ] satisfies ObligationLedgerFinding[],
      (finding) => finding.rule,
      ledgerFindingObligationIds,
    );
    expect(findings).toEqual([
      {
        code: 'obligation_must_not_followed',
        reason: 'obligation_must_not_followed',
        obligationIds: ['rule.a#1'],
      },
      { code: 'doc_reason_missing', reason: 'doc_reason_missing' },
    ]);
  });

  it('refusalOf unions them across findings, in the order first seen; absent when none', () => {
    const refusal = refusalOf('fix it', [
      { code: 'a', reason: 'x', obligationIds: ['rule.b#1', 'rule.a#1'] },
      { code: 'b', reason: 'y' },
      { code: 'c', reason: 'z', obligationIds: ['rule.a#1', 'rule.a#2'] },
    ]);
    expect(refusal).toEqual({
      reason: 'fix it',
      codes: ['a', 'b', 'c'],
      obligationIds: ['rule.b#1', 'rule.a#1', 'rule.a#2'],
    });
    expect(refusalOf('no', [{ code: 'gate_refused', reason: 'no' }])).toEqual({
      reason: 'no',
      codes: ['gate_refused'],
    });
    expect(obligationIdsOf([])).toEqual([]);
  });

  it('the line carries at most SUBMIT_OBLIGATION_IDS_MAX ids, and says how many there were', () => {
    const ids = Array.from({ length: 70 }, (_, i) => `rule.a#${String(i + 1)}`);
    const facts = rejectionFactsOf({ codes: ['quote_line_mismatch'], obligationIds: ids });
    expect(facts.obligationIds).toHaveLength(SUBMIT_OBLIGATION_IDS_MAX);
    expect(facts).toMatchObject({ codes: ['quote_line_mismatch'], obligationIdsTotal: 70 });
    expect(rejectionFactsOf({ codes: ['x'], obligationIds: ['rule.a#1'] })).toEqual({
      codes: ['x'],
      obligationIds: ['rule.a#1'],
    });
    expect(rejectionFactsOf({})).toEqual({});
  });
});

// ── The delivery's facts ─────────────────────────────────────────────────────

const AT = '2026-10-16T10:00:00.000Z';

function judged(
  round: number,
  obligationId: string,
  result: JudgedEntry['result'],
  over: Partial<JudgedEntry> = {},
): JudgedEntry {
  return {
    round,
    obligationId,
    documentId: obligationId.slice(0, obligationId.indexOf('#')),
    level: 'must',
    locator: 'src/a.ts',
    workDigest: `digest-${obligationId}`,
    result,
    at: AT,
    ...over,
  };
}

describe('readyCheckCompletedOf', () => {
  it('counts distinct items over every turn, the musts among them, and a ref asked twice once', () => {
    let record = withReadyQuestions(
      emptyValidationRecord('r1'),
      [
        { ref: 'rule.a#1', obligationId: 'rule.a#1', level: 'must' },
        { ref: 'rule.a#2', level: 'explain' },
      ],
      AT,
    );
    record = withReadyQuestions(
      record,
      [{ ref: 'rule.a#1', obligationId: 'rule.a#1', level: 'must' }, { ref: 'c1' }],
      AT,
    );
    const fact = readyCheckCompletedOf('design@1', record, {
      readyCheck: [
        { ref: 'rule.a#1', outcome: 'confirmed', proof: 'p' },
        { ref: 'rule.a#1', outcome: 'changed', proof: 'p' },
        { ref: 'c1', outcome: 'confirmed', proof: 'p' },
        { ref: 'stray', outcome: 'changed', proof: 'p' },
        { ref: '', outcome: 'changed', proof: 'not one' },
      ],
    });
    expect(fact).toEqual({
      contractId: 'design@1',
      turns: 2,
      asked: 3,
      mustAsked: 1,
      confirmed: 1,
      changed: 1,
      unanswered: 1,
      changedRefs: ['rule.a#1'],
    });
  });

  it('is null for a run that was never asked, and counts every item unanswered without readyCheck', () => {
    expect(readyCheckCompletedOf('x', emptyValidationRecord('r1'), {})).toBeNull();
    const record = withReadyQuestions(emptyValidationRecord('r1'), [{ ref: 'T1' }], AT);
    expect(readyCheckCompletedOf('x', record, { readyCheck: 'no' })).toMatchObject({
      asked: 1,
      unanswered: 1,
      changed: 0,
    });
  });
});

describe('obligationJudgedOf', () => {
  it('a dropped call keeps its call and bound, and with the answer delivered unchanged the doer did nothing', () => {
    let record = withRound(emptyValidationRecord('r1'), {
      round: 1,
      startedAt: AT,
      finishedAt: AT,
      calls: 2,
      asked: [],
    });
    record = withResults(record, [
      judged(1, 'rule.a#1', 'contradicts', { call: 'contradicts' }),
      judged(1, 'rule.a#2', 'not_checked', { reason: 'timeout' }),
      judged(1, 'rule.a#3', 'supports', { call: 'supports' }),
    ]);
    record = withExchangeDropped(record, 1, 'runner');
    const delivered = [
      {
        obligation: {
          id: 'rule.a#1',
          documentId: 'rule.a',
          n: 1,
          text: 't',
          level: 'must' as const,
          evidence: 'cite_file' as const,
          digest: 'd',
        },
        item: { n: 1, status: 'holds' as const, locator: 'src/a.ts' },
        workDigest: 'digest-rule.a#1',
      },
    ];
    expect(obligationJudgedOf('design@1', record, delivered)).toEqual([
      {
        contractId: 'design@1',
        round: 1,
        calls: 2,
        exchange: 'dropped',
        counts: { supports: 1, contradicts: 0, unsupported: 0, notChecked: 1, dropped: 1 },
        supports: ['rule.a#3'],
        contradicts: [],
        unsupported: [],
        notChecked: [{ obligationId: 'rule.a#2', reason: 'timeout' }],
        dropped: [
          { obligationId: 'rule.a#1', call: 'contradicts', bound: 'runner', reply: 'none' },
        ],
      },
    ]);
    // Delivered as another answer, or not delivered as a `must` holds at all: fixed.
    const [moved] = obligationJudgedOf('design@1', record, []);
    expect(moved?.dropped).toEqual([
      { obligationId: 'rule.a#1', call: 'contradicts', bound: 'runner', reply: 'fixed' },
    ]);
    // A contract that answers no obligations: never fixed by its delivery.
    const [unanswering] = obligationJudgedOf('design@1', record);
    expect(unanswering?.dropped[0]?.reply).toBe('none');
  });

  it('a section rewritten under the same locator, judged again, is fixed', () => {
    let record = withRound(emptyValidationRecord('r1'), {
      round: 1,
      startedAt: AT,
      finishedAt: AT,
      calls: 1,
      asked: [],
    });
    record = withRound(record, { round: 2, startedAt: AT, finishedAt: AT, calls: 1, asked: [] });
    record = withResults(record, [
      judged(1, 'rule.a#1', 'contradicts', { call: 'contradicts', excerptDigest: 'before' }),
      judged(2, 'rule.a#1', 'supports', { call: 'supports', excerptDigest: 'after' }),
    ]);
    const [first] = obligationJudgedOf('design@1', record);
    expect(first?.contradicts).toEqual([{ obligationId: 'rule.a#1', reply: 'fixed' }]);
    // Judged again over the same bytes: the doer changed nothing the judge read.
    const same = withResults(
      withRound(emptyValidationRecord('r1'), {
        round: 1,
        startedAt: AT,
        finishedAt: AT,
        calls: 1,
        asked: [],
      }),
      [
        judged(1, 'rule.a#1', 'contradicts', { call: 'contradicts', excerptDigest: 'x' }),
        judged(2, 'rule.a#1', 'contradicts', { call: 'contradicts', excerptDigest: 'x' }),
      ],
    );
    expect(obligationJudgedOf('design@1', same)[0]?.contradicts).toEqual([
      { obligationId: 'rule.a#1', reply: 'none' },
    ]);
  });

  it('keeps each list within its cap, the counts whole', () => {
    const ids = Array.from({ length: 70 }, (_, i) => `rule.a#${String(i + 1)}`);
    const record = withResults(
      withRound(emptyValidationRecord('r1'), {
        round: 1,
        startedAt: AT,
        finishedAt: AT,
        calls: 4,
        asked: [],
      }),
      ids.map((id) => judged(1, id, 'supports')),
    );
    const [fact] = obligationJudgedOf('design@1', record);
    expect(fact?.supports).toHaveLength(50);
    expect(fact?.counts.supports).toBe(70);
  });
});

function dispute(producer: string, obligationId: string) {
  return { producer, obligationId, assessment: 'disputed' as const };
}

describe('attestationCountsOf', () => {
  const rows = [
    {
      obligationId: 'rule.a#1',
      activityType: 'solution_architect',
      assessment: 'confirmed',
      reason: 'src/a.ts:3',
    },
    { obligationId: 'rule.a#2', activityType: 'solution_architect', assessment: 'confirmed' },
    {
      obligationId: 'rule.a#3',
      activityType: 'developer@phase-2',
      assessment: 'confirmed',
      reason: 'x',
    },
    {
      obligationId: 'rule.a#4',
      activityType: 'solution_architect',
      assessment: 'disputed',
      reason: 'no',
    },
  ];

  it('counts confirms, confirms with no reason and disputes; null for a review with no rows', () => {
    expect(attestationCountsOf(rows)).toEqual({
      confirmed: 3,
      confirmedWithoutReason: 1,
      disputed: 1,
    });
    expect(attestationCountsOf([])).toBeNull();
    expect(attestationCountsOf('not rows')).toBeNull();
  });

  it("a consolidator's member disputes it confirms, keyed by producer and obligation", () => {
    const consolidation: Consolidation = {
      members: [
        {
          key: 'm1',
          rejected: false,
          items: [],
          disputes: [dispute('solution_architect', 'rule.a#1')],
          owes: 'blockers',
        },
        {
          key: 'm2',
          rejected: true,
          items: [],
          disputes: [
            dispute('solution_architect', 'rule.a#1'),
            // The consolidator disputes it too: not overruled.
            dispute('solution_architect', 'rule.a#4'),
            // Same id, another producer the consolidator confirms nothing of.
            dispute('release_planner', 'rule.a#3'),
          ],
          owes: 'blockers',
        },
      ],
      itemsOf: () => [],
      attestationsOf: () =>
        rows.map((row) => ({
          producer: row.activityType,
          obligationId: row.obligationId,
          assessment: row.assessment as 'confirmed' | 'disputed',
        })),
    };
    expect(attestationCountsOf(rows, { consolidation, payload: {} })).toEqual({
      confirmed: 3,
      confirmedWithoutReason: 1,
      disputed: 1,
      memberDisputesConfirmed: 2,
    });
  });
});
