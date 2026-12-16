// A run at obligation granularity (design-review-convergence 7.9, 7.10), for the obligation
// checks, the coverage gauge and the rebuild over a fixture record. Two design cycles on one
// solution architect chain, a security lens, one developer per phase and a code review:
//
//   sa-1   lists chk.retry#1, #2 (must), std.api#1 (explain), ref.notes#1 (guideline); answers all
//   dr-1   confirms chk.retry#1, std.api#1, DISPUTES chk.retry#2 — its must_fix names it; asks a
//          question no obligation covers
//   sa-2   the same list plus chk.retry#3 (must), answered
//   dr-2   confirms chk.retry#1 and #2 (chk.retry#2 is RESOLVED), DISPUTES std.api#1 (disputed at
//          seal); never attests chk.retry#3 (UNATTESTED)
//   sec    attests sa-2 under a digest sa-2 never stamped (LEDGER MISMATCH); keeps a must_fix
//          naming no obligation (OFF LIST), and had one refused for it
//   dev-1  phase 1: lists rule.log#1 (must, answered by its row alone) and std.api#1 (explain,
//          UNANSWERED); changes a billing file a path-scoped document reaches
//   dev-2  phase 2: no list; changes a web file nothing reaches (UNCOVERED)
//   cr-1   attests dev-1's list; a minor finding on no obligation
//
// The intake classified billing (primary, reached by chk.retry's area scope) and notifications
// (touched, reached by nothing).

import type { RecordView } from '../../../src/run-insights/core/run-analysis/checks/record-view.js';
import { attemptOf, viewOf } from './views.js';

type Row = Record<string, unknown>;

export const SA_DIGEST = 'aaaaaaaaaaaaaaaa';
export const SA2_DIGEST = 'bbbbbbbbbbbbbbbb';
export const DEV_DIGEST = 'dddddddddddddddd';
export const WRONG_DIGEST = 'cccccccccccccccc';

function obligation(id: string, level: string): Row {
  const [documentId = id, n = '1'] = id.split('#');
  return {
    id,
    documentId,
    n: Number(n),
    text: `${id} text`,
    level,
    evidence: 'cite_file',
    digest: '01234567',
  };
}

function ledger(digest: string, ids: [string, string][]): Row {
  return { digest, obligations: ids.map(([id, level]) => obligation(id, level)) };
}

function holds(documentId: string, items: number[]): Row {
  return {
    documentId,
    status: 'holds',
    locator: 'design/design.md',
    verified: 'checked',
    severity: 'blocking',
    ...(items.length > 0 && {
      items: items.map((n) => ({ n, status: 'holds', locator: 'design/design.md' })),
    }),
  };
}

function attest(producer: string, obligationId: string, assessment: string, reason?: string): Row {
  return {
    activityType: producer,
    documentId: obligationId.slice(0, obligationId.lastIndexOf('#')),
    obligationId,
    assessment,
    ...(reason !== undefined && { reason }),
  };
}

function delivered(scopes: [string, Row][]): Row {
  return {
    profileDigest: 'p',
    mode: 'pinned',
    delivered: scopes.map(([id]) => ({
      id,
      digest: 'd',
      severity: 'blocking',
      evidence: 'cite_file',
      delivery: 'inline',
    })),
    truncated: [],
    scopes: scopes.map(([id, scope]) => ({
      id,
      functionalAreas: [],
      paths: [],
      excludePaths: [],
      ...scope,
    })),
  };
}

// A fresh object each time: a spec may change one view's delivery without touching another's.
function saScopes(): Row {
  return delivered([
    ['chk.retry', { functionalAreas: ['billing'] }],
    ['std.api', {}],
    ['ref.notes', {}],
  ]);
}

const SA_LIST: [string, string][] = [
  ['chk.retry#1', 'must'],
  ['chk.retry#2', 'must'],
  ['std.api#1', 'explain'],
  ['ref.notes#1', 'guideline'],
];

export function obligationView(): RecordView {
  return viewOf({
    attempts: [
      attemptOf(
        {
          activityType: 'request_intake',
          activityRecordId: 'intake',
          outputData: {
            areas: [
              { area: 'billing', role: 'primary' },
              { area: 'notifications', role: 'touched' },
            ],
          },
        },
        0,
        2,
      ),
      attemptOf(
        {
          activityType: 'solution_architect',
          activityRecordId: 'sa-1',
          documentsDelivered: saScopes(),
          outputData: {
            obligationLedger: ledger(SA_DIGEST, SA_LIST),
            documentConformance: [holds('chk.retry', [1, 2]), holds('std.api', [])],
          },
        },
        10,
        5,
      ),
      attemptOf(
        {
          activityType: 'design_review_l1',
          activityRecordId: 'dr-1',
          outputData: {
            upstreamConformance: [
              attest('solution_architect', 'chk.retry#1', 'confirmed'),
              attest('solution_architect', 'chk.retry#2', 'disputed', 'the retry has no bound'),
              attest('solution_architect', 'std.api#1', 'confirmed'),
            ],
            attestedLedgers: { solution_architect: SA_DIGEST },
            payload: {
              comments: [
                { id: 'c1', kind: 'must_fix', obligationId: 'chk.retry#2', comment: ['Bound it.'] },
                { id: 'c2', kind: 'question', comment: ['Is the webhook signed?'] },
              ],
            },
          },
        },
        20,
        5,
      ),
      attemptOf(
        {
          activityType: 'solution_architect',
          activityRecordId: 'sa-2',
          documentsDelivered: saScopes(),
          outputData: {
            obligationLedger: ledger(SA2_DIGEST, [...SA_LIST, ['chk.retry#3', 'must']]),
            documentConformance: [holds('chk.retry', [1, 2, 3]), holds('std.api', [])],
          },
        },
        30,
        5,
      ),
      attemptOf(
        {
          activityType: 'design_review_l1',
          activityRecordId: 'dr-2',
          outputData: {
            upstreamConformance: [
              attest('solution_architect', 'chk.retry#1', 'confirmed'),
              attest('solution_architect', 'chk.retry#2', 'confirmed'),
              attest(
                'solution_architect',
                'std.api#1',
                'disputed',
                'the error shape is not the standard one',
              ),
            ],
            attestedLedgers: { solution_architect: SA2_DIGEST },
            payload: {
              comments: [
                {
                  id: 'c1',
                  kind: 'must_fix',
                  obligationId: 'std.api#1',
                  comment: ['Use the shape.'],
                },
              ],
            },
          },
        },
        40,
        5,
      ),
      attemptOf(
        {
          activityType: 'design_review_security',
          activityRecordId: 'sec',
          submitRejections: [
            { kind: 'gate', issues: [], codes: ['blocking_finding_off_list'] },
            { kind: 'schema', issues: [], codes: ['invalid_type'] },
          ],
          outputData: {
            upstreamConformance: [],
            attestedLedgers: { solution_architect: WRONG_DIGEST },
            payload: {
              comments: [{ id: 'c1', kind: 'must_fix', comment: ['Sign the webhook.'] }],
            },
          },
        },
        41,
        5,
      ),
      attemptOf(
        {
          activityType: 'developer',
          activityRecordId: 'dev-1',
          phaseId: 'p1',
          documentsDelivered: delivered([
            ['rule.log', { paths: ['apps/api/src/billing'] }],
            ['std.api', {}],
          ]),
          // A prose developer's record: its change list is the record's own (`code_change`).
          outputData: {
            shape: 'code_change',
            obligationLedger: ledger(DEV_DIGEST, [
              ['rule.log#1', 'must'],
              ['std.api#1', 'explain'],
            ]),
            documentConformance: [holds('rule.log', [])],
            fileChanges: [{ filePath: 'apps/api/src/billing/charge.ts', operation: 'modify' }],
            touchedAreas: ['billing'],
          },
        },
        50,
        5,
      ),
      attemptOf(
        {
          activityType: 'code_review_l1',
          activityRecordId: 'cr-1',
          phaseId: 'p1',
          outputData: {
            upstreamConformance: [
              attest('developer', 'rule.log#1', 'confirmed'),
              attest('developer', 'std.api#1', 'confirmed'),
            ],
            attestedLedgers: { developer: DEV_DIGEST },
            payload: {
              findings: [
                {
                  id: 'f1',
                  file: 'apps/api/src/billing/charge.ts',
                  severity: 'minor',
                  finding: ['The name says nothing.'],
                },
              ],
            },
          },
        },
        56,
        3,
      ),
      attemptOf(
        {
          activityType: 'developer',
          activityRecordId: 'dev-2',
          phaseId: 'p2',
          outputData: {
            shape: 'code_change',
            fileChanges: [{ filePath: 'apps/web/src/billing/Pay.tsx', operation: 'create' }],
            touchedAreas: ['web'],
          },
        },
        60,
        5,
      ),
    ],
  });
}
