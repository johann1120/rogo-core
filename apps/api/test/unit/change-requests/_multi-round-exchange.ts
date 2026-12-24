import type {
  FindingRelevance,
  FindingResponse,
  ReviseFileChangesInput,
  SubmitCodeReviewInput,
  SubmitFileChangesInput,
} from '@rogo/api-schemas';

import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { findingOrigin } from '../../../src/change-requests/core/review-protocol/finding-projection.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';

type ReviewPayload = Omit<SubmitCodeReviewInput, 'findings'> & {
  findings: (SubmitCodeReviewInput['findings'][number] & { relevance?: FindingRelevance })[];
};
type RevisePayload = ReviseFileChangesInput & { responses: FindingResponse[] };

export const EXCHANGE_FILES = {
  clear: 'src/questions/clear.ts',
  change: 'src/questions/change.ts',
  scroll: 'src/questions/scroll.ts',
  spec: 'src/questions/scroll.spec.ts',
  unrelated: 'src/settings/theme.ts',
} as const;

export const EXCHANGE_OBLIGATION = 'req.scrolling#1';
export const EXCHANGE_PRODUCER = 'developer@phase-1';
export const EXCHANGE_BASE_RECORD = 'record-developer-1';
export const EXCHANGE_REVIEW_RECORD = 'record-review-1';
export const EXCHANGE_FINDING = findingOrigin(EXCHANGE_REVIEW_RECORD, 'f1');

const CONFORMANCE: NonNullable<SubmitFileChangesInput['documentConformance']> = [
  {
    documentId: 'req.scrolling',
    status: 'holds',
    items: [
      {
        n: 1,
        status: 'holds',
        locator: `${EXCHANGE_FILES.spec} — Clear returns the list to the top`,
      },
    ],
  },
];

const STEPS: NonNullable<SubmitFileChangesInput['steps']> = [
  { step: 'S1', status: 'done' },
  { step: 'S2', status: 'done' },
];

export const DEVELOPER_ROUND_1: SubmitFileChangesInput = {
  summary: ['Clear now returns the question list to the top.'],
  fileChanges: [
    {
      filePath: EXCHANGE_FILES.clear,
      operation: 'modify',
      isTest: false,
      summary: ['Clear resets the scroll position after it empties the answers.'],
    },
    {
      filePath: EXCHANGE_FILES.spec,
      operation: 'create',
      isTest: true,
      summary: ['Covers the scroll position after Clear.'],
    },
  ],
  steps: STEPS,
  documentConformance: CONFORMANCE,
};

export const DEVELOPER_ROUND_1_READY: SubmitFileChangesInput = {
  ...DEVELOPER_ROUND_1,
  readyCheck: [
    {
      ref: EXCHANGE_OBLIGATION,
      outcome: 'confirmed',
      proof: `${EXCHANGE_FILES.spec} — Clear returns the list to the top`,
    },
  ],
};

export const REVIEWER_ROUND_1: ReviewPayload = {
  verdict: 'revise',
  summary: ['Clear resets scrolling, but an ordinary question change leaves the list scrolled.'],
  suppressedNitCount: 0,
  documentConformance: [],
  upstreamConformance: [
    {
      documentId: 'req.scrolling',
      obligationId: EXCHANGE_OBLIGATION,
      activityType: EXCHANGE_PRODUCER,
      assessment: 'disputed',
      reason: 'Only Clear resets the scroll position; changing the question does not.',
    },
  ],
  findings: [
    {
      id: 'f1',
      file: EXCHANGE_FILES.clear,
      line: 14,
      quote: 'list.scrollTop = 0;',
      finding: ['Changing the question leaves the list scrolled; only Clear resets it.'],
      category: 'correctness',
      severity: 'blocking',
      verification: 'test_fails',
      evidence: ['unit: a question change keeps scrollTop at 240'],
      obligationId: EXCHANGE_OBLIGATION,
      activityType: EXCHANGE_PRODUCER,
      toHold: 'Every question change returns the list to the top, with a test.',
      target: EXCHANGE_FILES.clear,
      relevance: {
        basis: 'obligation',
        source: EXCHANGE_OBLIGATION,
        path: 'Changing the question in the questionnaire',
        failure: 'The list stays scrolled to the previous question.',
        impact: 'The person does not see the start of the new question.',
        evidence: [`${EXCHANGE_FILES.clear}:14`],
      },
    },
  ],
};

export const EXCHANGE_FAILED_LIST: FailedEntry[] = [
  {
    source: 'reviewer',
    reviewer: 'code_review_l2',
    producer: EXCHANGE_PRODUCER,
    obligationId: EXCHANGE_OBLIGATION,
    ledgerDigest: null,
    deliveryRecordId: EXCHANGE_BASE_RECORD,
    reason: 'Only Clear resets the scroll position; changing the question does not.',
    problem: 'Changing the question leaves the list scrolled; only Clear resets it.',
    toHold: 'Every question change returns the list to the top, with a test.',
    anchor: `${EXCHANGE_FILES.clear}:14`,
    findingId: 'f1',
    origin: EXCHANGE_FINDING,
    target: EXCHANGE_FILES.clear,
  },
];

const BASE_REF = {
  recordId: EXCHANGE_BASE_RECORD,
  digest: payloadDigest(DEVELOPER_ROUND_1_READY),
};

const SHARED_FIX_PARTS = [EXCHANGE_FILES.scroll, EXCHANGE_FILES.clear, EXCHANGE_FILES.change];

export const DEVELOPER_ROUND_2: RevisePayload = {
  base: BASE_REF,
  edits: [
    {
      op: 'insert',
      part: EXCHANGE_FILES.scroll,
      value: {
        filePath: EXCHANGE_FILES.scroll,
        operation: 'create',
        isTest: false,
        summary: ['One helper returns the list to the top.'],
      },
    },
    {
      op: 'replace',
      part: EXCHANGE_FILES.clear,
      value: {
        filePath: EXCHANGE_FILES.clear,
        operation: 'modify',
        isTest: false,
        summary: ['Clear calls the shared helper.'],
      },
    },
    {
      op: 'insert',
      part: EXCHANGE_FILES.change,
      value: {
        filePath: EXCHANGE_FILES.change,
        operation: 'modify',
        isTest: false,
        summary: ['A question change calls the shared helper.'],
      },
    },
    {
      op: 'replace',
      part: EXCHANGE_FILES.spec,
      value: {
        filePath: EXCHANGE_FILES.spec,
        operation: 'create',
        isTest: true,
        summary: ['Covers the scroll position after Clear and after a question change.'],
      },
    },
  ],
  fixes: [...SHARED_FIX_PARTS, EXCHANGE_FILES.spec].map((part) => ({
    part,
    entries: [EXCHANGE_FINDING.id],
    reason: 'The shared helper is what makes every question change reset the list.',
  })),
  responses: [
    {
      id: EXCHANGE_FINDING.id,
      status: 'fixed',
      proof: `${EXCHANGE_FILES.spec} — a question change returns the list to the top`,
      parts: [...SHARED_FIX_PARTS, EXCHANGE_FILES.spec],
    },
  ],
  summary: ['Clear and every question change return the question list to the top.'],
  steps: STEPS,
};

export const DEVELOPER_ROUND_2_READY: RevisePayload = {
  ...DEVELOPER_ROUND_2,
  readyCheck: [
    {
      ref: 'response-1',
      outcome: 'confirmed',
      proof: `${EXCHANGE_FILES.spec} — a question change returns the list to the top`,
    },
    ...[...SHARED_FIX_PARTS, EXCHANGE_FILES.spec].map((part) => ({
      ref: part,
      outcome: 'confirmed' as const,
      proof: `${part} fixes ${EXCHANGE_FINDING.id}`,
    })),
  ],
};

export const REVIEWER_ROUND_2: ReviewPayload = {
  verdict: 'approve',
  summary: ['Clear and a question change both return the list to the top.'],
  suppressedNitCount: 0,
  documentConformance: [],
  findings: [],
  upstreamConformance: [
    {
      documentId: 'req.scrolling',
      obligationId: EXCHANGE_OBLIGATION,
      activityType: EXCHANGE_PRODUCER,
      assessment: 'confirmed',
      reason: 'The shared helper runs on Clear and on every question change.',
      locator: `${EXCHANGE_FILES.spec} — a question change returns the list to the top`,
    },
  ],
  closedRows: [
    {
      id: EXCHANGE_FINDING.id,
      status: 'closed',
      evidence: [`${EXCHANGE_FILES.change}:9`, `${EXCHANGE_FILES.scroll}:3`],
    },
  ],
};

export interface ExchangeSubmit {
  role: 'developer' | 'reviewer';
  round: number;
  turn: 'submit' | 'ready';
  payload: unknown;
}

export const EXCHANGE_TODAY: readonly ExchangeSubmit[] = [
  { role: 'developer', round: 1, turn: 'submit', payload: DEVELOPER_ROUND_1 },
  { role: 'developer', round: 1, turn: 'ready', payload: DEVELOPER_ROUND_1_READY },
  { role: 'reviewer', round: 1, turn: 'submit', payload: REVIEWER_ROUND_1 },
  { role: 'developer', round: 2, turn: 'submit', payload: DEVELOPER_ROUND_2 },
  { role: 'developer', round: 2, turn: 'ready', payload: DEVELOPER_ROUND_2_READY },
  { role: 'reviewer', round: 2, turn: 'submit', payload: REVIEWER_ROUND_2 },
];

/*
 * Counting method (the one phase 5 compares with):
 *   fields     every leaf value (string, number, boolean) of a payload the model sends, counted
 *              per submit. A value the schema defaults and the model may omit still counts when
 *              the fixture sends it.
 *   repeated   the leaves of a submit whose path and value the same role already sent earlier in
 *              this exchange: the same answer written again.
 *   handoffs   the submits a role makes: each is one model turn that ends in a tool call Rogo
 *              judges.
 */
export interface ExchangeBurden {
  fields: number;
  repeated: number;
  handoffs: number;
}

function leavesOf(value: unknown, path: string, out: string[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      leavesOf(item, `${path}[${String(index)}]`, out);
    });
    return;
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) leavesOf(item, `${path}.${key}`, out);
    return;
  }
  if (value !== undefined && value !== null) out.push(`${path}=${JSON.stringify(value)}`);
}

export function burdenOf(
  exchange: readonly ExchangeSubmit[],
  role: ExchangeSubmit['role'],
): ExchangeBurden {
  const seen = new Set<string>();
  let fields = 0;
  let repeated = 0;
  let handoffs = 0;
  for (const submit of exchange) {
    if (submit.role !== role) continue;
    handoffs += 1;
    const leaves: string[] = [];
    leavesOf(submit.payload, '', leaves);
    fields += leaves.length;
    repeated += leaves.filter((leaf) => seen.has(leaf)).length;
    for (const leaf of leaves) seen.add(leaf);
  }
  return { fields, repeated, handoffs };
}
