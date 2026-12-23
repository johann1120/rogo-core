// verified-review-cycle 5.5 — the reviewer's brief for round N+1: the per-part diff N→N+1 as a
// section of its own, paged (page 1 inline, pages 2..P one file in the run's step folder); one row
// per finding of the reviewer's last verdict that reached the doer, which its submit must answer
// in `closedRows`; and the parts open for review — the changed ones, and the ones whose cited code
// changed (a claim verdict's reads, a changed file). Round 1 is unchanged: no checkpoint brief.

import { beforeAll, describe, expect, it } from 'vitest';
import { designReviewProtocol } from '../../../../src/change-requests/core/activities/design-review/review-protocol.js';
import { registerActivityContracts } from '../../../../src/change-requests/core/activities/index.js';
import { isReviewableChange } from '../../../../src/change-requests/core/domain/worktree-path-policy.js';
import type { AdaptedDelivery } from '../../../../src/change-requests/core/review-protocol/adapter.js';
import {
  CHECKPOINT_BRIEF_LIMITS,
  deliveredTreesOf,
  renderCheckpointBrief,
} from '../../../../src/change-requests/core/review-protocol/checkpoint-brief.js';
import {
  closedRowsIn,
  owedClosedRowsOf,
  owedRowFor,
} from '../../../../src/change-requests/core/review-protocol/closed-rows.js';
import { concernKey } from '../../../../src/change-requests/core/review-protocol/concern-key.js';
import { renderCycleBrief } from '../../../../src/change-requests/core/review-protocol/cycle-brief.js';
import type {
  ProtocolAttestation,
  ReviewerRef,
} from '../../../../src/change-requests/core/review-protocol/deliveries.js';
import type { FailedEntry } from '../../../../src/change-requests/core/review-protocol/failed-list.js';
import { findingOrigin } from '../../../../src/change-requests/core/review-protocol/finding-projection.js';
import { protocolRunState } from '../../../../src/change-requests/core/review-protocol/history.js';
import {
  protocolGateFindings,
  reviewProtocolRule,
} from '../../../../src/change-requests/core/review-protocol/rule.js';
import { protocolContractLookup } from '../../../../src/change-requests/core/structured-contract/protocol-lookup.js';

import { ARCHITECT_TYPE, CR, Gate, L2, L2_KEY } from '../../../_helpers/review-gate.js';
import { detail, doerDelivery, row, SUBJECT } from './_checkpoints.js';
import { attestation, must } from './_entries.js';

beforeAll(() => {
  registerActivityContracts();
});

const REVIEWER = 'detailed_design_review_l2';
const RUN: ReviewerRef = { activityType: REVIEWER, memberKey: null };
const PAGES = '_rogo/change-requests/CR-1-x/steps/s/cycle-2/checkpoint-diff.md';

function review(
  id: string,
  activityType: string,
  attestations: ProtocolAttestation[],
  outputData: Record<string, unknown> = {},
): AdaptedDelivery {
  return {
    record: row(id, activityType, outputData),
    contract: { readPayload: (raw) => raw, reviewProtocol: { side: 'reviewer' } as never },
    payload: {},
    entry: {
      side: 'reviewer',
      author: { activityType, memberKey: null },
      findings: [],
      attestations,
    },
    members: [],
  };
}

function verdict(claimId: string, reads: { path: string; digest: string }[]) {
  return {
    claimId,
    verdict: 'holds',
    evidence: [],
    method: 'reading',
    verifier: null,
    inputsDigest: 'a'.repeat(32),
    claimDigest: 'b'.repeat(32),
    reads,
  };
}

function entry(
  reviewer: string,
  obligationId: string,
  target: string,
): Extract<FailedEntry, { source: 'reviewer' }> {
  return {
    source: 'reviewer',
    reviewer,
    producer: 'detailed_design',
    obligationId,
    ledgerDigest: null,
    deliveryRecordId: 'dd-1',
    reason: `Disputed ${obligationId}.`,
    toHold: `Name \`${target}\` right.`,
    anchor: null,
    findingId: 'c1',
    target,
  };
}

// A revise: the doer's round-2 delivery, handed the round-1 failed list.
function revise(
  id: string,
  payload: Record<string, unknown>,
  failedList: FailedEntry[],
  outputData: Record<string, unknown> = {},
): AdaptedDelivery {
  const delivery = doerDelivery(id, payload, outputData);
  return { ...delivery, record: { ...delivery.record, inputData: { failedList } } };
}

const BIG = (letter: string) => `${letter.repeat(6000)}\n`;

// Round 1: the design, L2 disputing two obligations on two parts (and L3 one of its own); round 2:
// the revise changing three narrative sub-parts, each bigger than a page holds beside its before.
function gate(citedPath = 'src/b.ts'): AdaptedDelivery[] {
  const before = detail({
    narrative: `### Side effects\n${BIG('a')}\n### Observability\n${BIG('b')}\n### Rollback\n${BIG('c')}`,
  });
  const after = detail({
    narrative: `### Side effects\n${BIG('s')}\n### Observability\n${BIG('o')}\n### Rollback\n${BIG('r')}`,
  });
  return [
    doerDelivery('dd-1', before, {
      claimVerdicts: [
        verdict('k1', [{ path: SUBJECT, digest: 'd1' }]),
        verdict('k2', [{ path: citedPath, digest: 'e1' }]),
      ],
    }),
    review('rv-1', REVIEWER, [
      attestation('check.side-effects#1', 'disputed', 'detailed_design'),
      attestation('check.observability#2', 'disputed', 'detailed_design'),
    ]),
    revise(
      'dd-2',
      after,
      [
        entry(REVIEWER, 'check.side-effects#1', 'narrative side-effects'),
        entry(REVIEWER, 'check.observability#2', 'narrative observability'),
        entry('detailed_design_review_l3', 'check.rollback#1', 'narrative rollback'),
      ],
      {
        claimVerdicts: [
          // k1's subject changed between the checkpoints; k2's file did not.
          verdict('k1', [{ path: SUBJECT, digest: 'd2' }]),
          verdict('k2', [{ path: citedPath, digest: 'e1' }]),
        ],
      },
    ),
  ];
}

describe('the checkpoint brief (5.5)', () => {
  it('reopens a cited authored governance file while omitting a proven generated export', () => {
    const authored = '_rogo/architecture/run.md';
    const generated = '_rogo/decisions/dm-23-export.md';
    const proof = { exportedPaths: [generated] };
    const changedFiles = [authored, generated].filter((file) => isReviewableChange(file, proof));
    const brief = renderCheckpointBrief({
      run: RUN,
      round: 2,
      deliveries: gate(authored),
      changedFiles,
    });
    expect(brief?.open.find((part) => part.part === 'claim k2')).toEqual({
      part: 'claim k2',
      reason: 'cited_code_changed',
      files: [authored],
    });
    const other = renderCheckpointBrief({
      run: RUN,
      round: 2,
      deliveries: gate(generated),
      changedFiles,
    });
    expect(other?.open.find((part) => part.part === 'claim k2')).toBeUndefined();
  });
  it('round 2: the paged per-part diff, one row per finding, the parts open for review', () => {
    const brief = must(
      renderCheckpointBrief({ run: RUN, round: 2, deliveries: gate(), pagesPath: PAGES }) ??
        undefined,
    );
    // One row per finding of THIS reviewer's last verdict that reached the doer — L3's is not its.
    expect(brief.rows.map((r) => r.id)).toEqual([
      concernKey(
        { producer: 'detailed_design', obligationId: 'check.side-effects#1' },
        'narrative side-effects',
      ),
      concernKey(
        { producer: 'detailed_design', obligationId: 'check.observability#2' },
        'narrative observability',
      ),
    ]);
    expect(brief.text).toContain('### Findings to answer (2 rows)');
    for (const r of brief.rows) {
      expect(brief.text).toContain(
        `- \`${r.id}\` — \`${r.obligationId}\` (detailed_design) on \`${String(r.target)}\``,
      );
    }
    // Open: the three changed sub-parts, and claim k1 — unchanged, but the file its verdict read
    // changed between the checkpoints. k2's did not.
    expect(brief.open).toEqual([
      { part: 'narrative side-effects', reason: 'changed' },
      { part: 'narrative observability', reason: 'changed' },
      { part: 'narrative rollback', reason: 'changed' },
      { part: 'claim k1', reason: 'cited_code_changed', files: [SUBJECT] },
    ]);
    expect(brief.text).toContain(
      `- \`claim k1\` — unchanged, but code it cites changed: \`${SUBJECT}\``,
    );
    // Paged: three blocks, each over half a page — page 1 inline, pages 2 and 3 in the file.
    expect(brief.pageCount).toBe(3);
    expect(brief.text).toContain('### The diff — page 1 of 3');
    expect(brief.text).toContain(`pages 2–3 are in \`${PAGES}\``);
    expect(brief.text).toContain('#### `narrative side-effects` — changed');
    expect(brief.text).not.toContain('#### `narrative observability`');
    const pages = must(brief.pages ?? undefined);
    expect(pages).toContain('## Page 2 of 3');
    expect(pages).toContain('#### `narrative observability` — changed');
    expect(pages).toContain('## Page 3 of 3');
    expect(pages).toContain('#### `narrative rollback` — changed');
    // Before and after, each value cut at its bound.
    expect(pages).toContain('Before:');
    expect(pages).toContain('After:');
    expect(pages).toContain('more characters — the whole part is in the delivered documents');
    expect(brief.text.length).toBeLessThan(CHECKPOINT_BRIEF_LIMITS.pageChars + 4000);
  });

  it('a changed file the caller names opens the claim that read it', () => {
    const brief = must(
      renderCheckpointBrief({
        run: RUN,
        round: 2,
        deliveries: gate(),
        changedFiles: ['src/b.ts'],
      }) ?? undefined,
    );
    expect(brief.open.find((part) => part.part === 'claim k2')).toEqual({
      part: 'claim k2',
      reason: 'cited_code_changed',
      files: ['src/b.ts'],
    });
    // No pages path: page 1 only, the rest named.
    expect(brief.pages).toBeNull();
    expect(brief.text).toContain('only page 1 could be given');
    expect(brief.text).toContain('`narrative rollback` — changed');
  });

  it('round 1 → no checkpoint brief, and the cycle brief is as it was', () => {
    const [first] = gate();
    const deliveries = [must(first)];
    expect(renderCheckpointBrief({ run: RUN, round: 1, deliveries })).toBeNull();
    expect(owedClosedRowsOf(deliveries, RUN, 1)).toBeNull();
    const brief = renderCycleBrief({ side: 'reviewer', run: RUN, round: 1, deliveries });
    expect(brief?.checkpointBrief).toBeUndefined();
  });

  it('keeps sibling origins through a check-only delivery and binds them to the original review', () => {
    const siblings = ['c:1', 'c:2'].map((findingId) => ({
      ...entry(REVIEWER, 'check.side-effects#1', 'narrative side-effects'),
      findingId,
      origin: findingOrigin('rv-1', findingId),
    }));
    const deliveries = [
      ...gate().slice(0, 2),
      revise('dd-2', detail({}), siblings),
      revise('dd-3', detail({}), []),
    ];
    const brief = renderCheckpointBrief({ deliveries, run: RUN, round: 4, findingProtocol: 2 });
    expect(brief?.text).toContain('does not replace a full recheck');
    for (const item of siblings) expect(brief?.text).toContain(item.origin.id);
    const rows = owedClosedRowsOf(deliveries, RUN, 4) ?? [];
    expect(rows.map((row) => row.id)).toEqual(siblings.map((item) => item.origin.id));
    expect(owedRowFor(decodeURIComponent(must(rows.at(0)).id), rows)).toBeUndefined();
    const next = owedClosedRowsOf(
      [...deliveries, review('rv-2', REVIEWER, []), revise('dd-4', detail({}), siblings.slice(1))],
      RUN,
      5,
    );
    expect(next).toEqual([
      expect.objectContaining({
        id: must(siblings.at(1)).origin.id,
        raisedBy: { recordId: 'rv-1', round: 1 },
      }),
    ]);
  });

  it('a delivery handed no failed list (a redo) lapses the rows before it', () => {
    const redone = doerDelivery('dd-3', detail({ summary: ['Redone.'] }));
    expect(owedClosedRowsOf([...gate(), redone], RUN, 2)).toEqual([]);
    const brief = must(
      renderCheckpointBrief({ run: RUN, round: 2, deliveries: [...gate(), redone] }) ?? undefined,
    );
    expect(brief.text).not.toContain('### Findings to answer');
    expect(brief.open.map((part) => part.part)).toContain('summary');
  });

  it('a reviewer new to the gate owes no row and gets no checkpoint brief', () => {
    const run = { activityType: 'detailed_design_review_l3', memberKey: null };
    expect(owedClosedRowsOf(gate(), run, 2)).toBeNull();
    expect(renderCheckpointBrief({ run, round: 2, deliveries: gate() })).toBeNull();
  });

  it('the delivered trees are what the caller diffs, for a worktree-writing doer only', () => {
    const deliveries = gate();
    expect(deliveredTreesOf({ run: RUN, round: 2, deliveries })).toBeNull();
    const [d1, r1, d2] = deliveries;
    const tree = (delivery: AdaptedDelivery | undefined, sha: string): AdaptedDelivery => {
      const one = must(delivery);
      return {
        ...one,
        record: { ...one.record, outputData: { ...one.record.outputData, deliveredTree: sha } },
      };
    };
    expect(
      deliveredTreesOf({
        run: RUN,
        round: 2,
        deliveries: [tree(d1, 't1'), must(r1), tree(d2, 't2')],
      }),
    ).toEqual({ from: 't1', to: 't2' });
  });
});

// ── the rule ─────────────────────────────────────────────────────────────────

describe('the closed rows (5.5)', () => {
  const rows = owedClosedRowsOf(gate(), RUN, 2) ?? [];
  const first = must(rows.at(0));
  const second = must(rows.at(1));
  const context = { submittedBy: 'agent' as const, run: RUN, round: 2, owedRows: rows };
  const judge = (
    closedRows: { id: string; status: 'closed' | 'not_closed'; evidence: string[] }[],
  ) => reviewProtocolRule({ context, reviewer: { findings: [], closedRows } }).map((f) => f.rule);

  it('every owed row answered, closed with evidence → allowed', () => {
    expect(
      judge([
        { id: first.id, status: 'closed', evidence: ['detailed-design#side-effects'] },
        { id: second.id, status: 'not_closed', evidence: [] },
      ]),
    ).toEqual([]);
  });

  it('the readable form of an id names the same row', () => {
    expect(
      judge([
        { id: decodeURIComponent(first.id), status: 'closed', evidence: ['claim:k1'] },
        { id: second.id, status: 'not_closed', evidence: [] },
      ]),
    ).toEqual([]);
  });

  it('a missing row is refused', () => {
    expect(judge([{ id: first.id, status: 'closed', evidence: ['claim:k1'] }])).toEqual([
      'closed_row_missing',
    ]);
  });

  it('an unknown id is refused', () => {
    expect(
      judge([
        { id: first.id, status: 'closed', evidence: ['claim:k1'] },
        { id: second.id, status: 'not_closed', evidence: [] },
        { id: 'detailed_design:check.nope%231@-', status: 'not_closed', evidence: [] },
      ]),
    ).toEqual(['closed_row_unknown']);
  });

  it('closed without evidence is refused', () => {
    expect(
      judge([
        { id: first.id, status: 'closed', evidence: [] },
        { id: second.id, status: 'not_closed', evidence: [] },
      ]),
    ).toEqual(['closed_row_without_evidence']);
  });

  it('round 1 (no rows owed) and a person are not judged', () => {
    const roundOne = { submittedBy: 'agent' as const, run: RUN, round: 1 };
    expect(
      reviewProtocolRule({ context: roundOne, reviewer: { findings: [], closedRows: [] } }),
    ).toEqual([]);
    expect(
      reviewProtocolRule({
        context: { ...context, submittedBy: 'person' },
        reviewer: { findings: [], closedRows: [] },
      }),
    ).toEqual([]);
  });
});

// Through the real records, the real design review contract and its gate context.
function gateWithFailedList(): Gate {
  const gate = Gate.roundOne().withRevision();
  const revision = must(gate.records.at(-1));
  revision.inputData = {
    ...revision.inputData,
    failedList: [
      {
        source: 'reviewer',
        reviewer: L2,
        producer: ARCHITECT_TYPE,
        obligationId: 'check.side-effects#2',
        ledgerDigest: null,
        deliveryRecordId: 'r1',
        reason: 'Not by a key.',
        toHold: 'Name the idempotency key the retry writes under.',
        anchor: 'risks#risk-register',
        findingId: 'c1',
        target: 'risks',
      },
    ],
  };
  return gate;
}

function stateOf(gate: Gate) {
  return protocolRunState({
    changeRequestId: CR,
    stepKey: L2_KEY,
    activityType: L2,
    activityRecordId: 'record-run',
    side: 'reviewer',
    submittedBy: 'agent',
    records: gate.records,
    lookup: protocolContractLookup,
  });
}

describe('a design reviewer’s round-2 submit (5.5)', () => {
  const ID = concernKey(
    { producer: ARCHITECT_TYPE, obligationId: 'check.side-effects#2' },
    'risks',
  );

  it('the gate context owes the row; the brief lists it', () => {
    const state = stateOf(gateWithFailedList());
    expect(state.gate.owedRows?.map((r) => r.id)).toEqual([ID]);
    const brief = renderCycleBrief({
      side: 'reviewer',
      run: state.gate.run,
      round: state.gate.round,
      deliveries: state.deliveries,
    });
    expect(brief?.checkpointBrief?.text).toContain(`- \`${ID}\` — \`check.side-effects#2\``);
  });

  it('a submit without the row, with an unknown id, or closed without evidence is refused', () => {
    const ctx = { reviewProtocol: stateOf(gateWithFailedList()).gate };
    const codes = (closedRows: unknown[]) =>
      protocolGateFindings(
        designReviewProtocol as never,
        {
          verdict: 'approve',
          revisionId: 2,
          comments: [],
          upstreamConformance: [],
          closedRows,
        } as never,
        ctx as never,
      ).map((finding) => finding.code);
    expect(codes([])).toEqual(['closed_row_missing']);
    expect(codes([{ id: 'nope', status: 'not_closed', evidence: [] }])).toEqual([
      'closed_row_missing',
      'closed_row_unknown',
    ]);
    expect(codes([{ id: ID, status: 'closed', evidence: [] }])).toEqual([
      'closed_row_without_evidence',
    ]);
    expect(codes([{ id: ID, status: 'closed', evidence: ['risks#risk-register'] }])).toEqual([]);
  });

  it('closedRowsIn reads a stored payload loosely', () => {
    expect(
      closedRowsIn({ closedRows: [{ id: ID, status: 'closed', evidence: ['x', 3] }, { id: 1 }] }),
    ).toEqual([{ id: ID, status: 'closed', evidence: ['x'] }]);
  });
});
