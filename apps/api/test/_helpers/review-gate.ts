// A design gate's records for the cycle brief's specs (design-review-convergence 8.7): the opening
// design, a round of design reviews, the doer's revision — real `solution_design@1` and
// `design_review@1` outputs, read through the real contracts — and the cycle brief a run at a
// given step key is given. Register the activity contracts before use. The doer's revision keeps a
// `replies` entry: a delivery stored before the review threads went (5.4) still reads.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Obligation } from '@rogo/api-schemas';

import type { ActivityRecordRow } from '../../src/change-requests/core/domain/activity-record.js';
import { renderCycleBrief } from '../../src/change-requests/core/review-protocol/cycle-brief.js';
import { protocolRunState } from '../../src/change-requests/core/review-protocol/history.js';
import { protocolContractLookup } from '../../src/change-requests/core/structured-contract/protocol-lookup.js';
import { ledgerDigestOf } from '../../src/governance/core/obligation-ledger/ledger.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures');
const ARCHITECT = JSON.parse(
  readFileSync(path.join(FIXTURES, 'prior-outputs/cr-3/solution_architect.json'), 'utf8'),
) as { payload: Record<string, unknown> };
const DESIGN = ARCHITECT.payload;
export const CR = 'cr-1';
export const SECTION = 'risks#risk-register';
export const ARCHITECT_TYPE = 'solution_architect';
export const L2 = 'design_review_l2';
export const OPS = 'design_review_ops';

// ── the gate's records ──────────────────────────────────────────────────────

export function obligation(documentId: string, n: number, level: Obligation['level']): Obligation {
  return {
    id: `${documentId}#${String(n)}`,
    documentId,
    n,
    text: `Item ${String(n)} of ${documentId}.`,
    level,
    evidence: 'cite_file',
    digest:
      `${documentId.replaceAll(/[^a-z]/g, '')}00000000`.slice(0, 8 - String(n).length) + String(n),
  };
}

const OBLIGATIONS = [
  obligation('arch.layering', 1, 'must'),
  obligation('arch.layering', 2, 'explain'),
  obligation('check.side-effects', 2, 'must'),
  obligation('std.naming', 1, 'guideline'),
];
const LEDGER = { digest: ledgerDigestOf(OBLIGATIONS), obligations: OBLIGATIONS };
const ANSWERS = [
  {
    documentId: 'arch.layering',
    status: 'holds',
    locator: 'server/invoices/getting-paid/routes.ts',
    items: [
      { n: 1, status: 'holds', locator: 'server/invoices/getting-paid/routes.ts' },
      { n: 2, status: 'not_followed', reason: 'The read stays in the route for now.' },
    ],
  },
  {
    documentId: 'check.side-effects',
    status: 'holds',
    locator: 'server/invoices/store.ts',
    items: [{ n: 2, status: 'holds', locator: 'server/invoices/store.ts' }],
  },
];

// A compact design: the three alternatives its schema asks for, one decision — what the decisions
// section renders.
export function designOutput(extra: Record<string, unknown> = {}): Record<string, unknown> {
  const alternatives = DESIGN['alternatives'] as unknown[];
  const decisions = DESIGN['decisions'] as unknown[];
  return {
    contractId: 'solution_design@1',
    payload: {
      ...DESIGN,
      alternatives: alternatives.slice(0, 3),
      decisions: decisions.slice(0, 1),
      ...extra,
    },
    obligationLedger: LEDGER,
    documentConformance: ANSWERS,
  };
}

function attest(obligationId: string, assessment: 'confirmed' | 'disputed') {
  return {
    documentId: obligationId.split('#')[0],
    obligationId,
    activityType: ARCHITECT_TYPE,
    assessment,
    ...(assessment === 'disputed' && { reason: 'Not by a key.' }),
  };
}

export function reviewOutput(extra: Record<string, unknown>): Record<string, unknown> {
  return {
    contractId: 'design_review@1',
    payload: { verdict: 'revise', revisionId: 1, comments: [], ...extra },
  };
}

const MUST_FIX = {
  id: 'c1',
  doc: 'risks.md',
  sectionId: SECTION,
  comment: ['The retry writes the row twice.'],
  kind: 'must_fix',
  obligationId: 'check.side-effects#2',
  toHold: 'Name the idempotency key the retry writes under.',
};

export class Gate {
  readonly records: ActivityRecordRow[] = [];
  private at = Date.parse('2026-10-15T10:00:00.000Z');

  add(id: string, activityType: string, stepKey: string, outputData: Record<string, unknown>) {
    this.at += 60_000;
    this.records.push({
      id,
      changeRequestId: CR,
      phaseId: null,
      activityType,
      agentId: 'agent-1',
      status: 'success',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: { stepKey },
      outputData,
      errorMessage: null,
      correlationId: null,
      startedAt: new Date(this.at),
      completedAt: new Date(this.at),
      createdAt: new Date(this.at),
      updatedAt: new Date(this.at),
    });
    return this;
  }

  // Round 1: the opening design, then L2's must_fix on check.side-effects#2 and OPS confirming it.
  static roundOne(): Gate {
    return new Gate()
      .add('r1', ARCHITECT_TYPE, 'default-cr-2--solution_architect/cycle-1', designOutput())
      .add(
        'r2',
        L2,
        'default-cr-3--design_review_l2/cycle-1',
        reviewOutput({
          comments: [MUST_FIX],
          upstreamConformance: [
            attest('arch.layering#1', 'confirmed'),
            attest('arch.layering#2', 'confirmed'),
            attest('check.side-effects#2', 'disputed'),
          ],
        }),
      )
      .add(
        'r3',
        OPS,
        'default-cr-3--design_review_ops/cycle-1',
        reviewOutput({
          verdict: 'approve',
          upstreamConformance: [
            attest('arch.layering#1', 'confirmed'),
            attest('check.side-effects#2', 'confirmed'),
          ],
        }),
      );
  }

  // The doer's round-2 revision: the risk register changed, nothing else — with a past delivery's
  // reply to the retired thread T1, which still parses and is read by nothing.
  withRevision(): this {
    const risks = DESIGN['risks'] as Record<string, unknown>[];
    return this.add(
      'r4',
      ARCHITECT_TYPE,
      'default-cr-3--solution_architect/cycle-2',
      designOutput({
        risks: risks.map((risk, i) =>
          i === 0 ? { ...risk, mitigation: 'Writes under the payment id as its key.' } : risk,
        ),
        replies: [{ threadId: 'T1', kind: 'fixed', anchor: SECTION }],
      }),
    );
  }
}

export function briefFor(
  gate: Gate,
  activityType: string,
  stepKey: string,
  side: 'doer' | 'reviewer',
) {
  const state = protocolRunState({
    changeRequestId: CR,
    stepKey,
    activityType,
    activityRecordId: 'record-run',
    side,
    submittedBy: 'agent',
    records: gate.records,
    lookup: protocolContractLookup,
  });
  return {
    brief: renderCycleBrief({
      side,
      run: state.gate.run,
      round: state.gate.round,
      deliveries: state.deliveries,
    }),
  };
}

export const DOER_KEY = 'default-cr-3--solution_architect/cycle-2';
export const L2_KEY = 'default-cr-3--design_review_l2/cycle-2';
