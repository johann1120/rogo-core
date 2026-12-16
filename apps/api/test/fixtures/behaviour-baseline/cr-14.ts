// CR-14's detailed-design gate as it was recorded (README.md, "cr-14/"): rogo-mvp's own change
// request, three rounds at L3, the doer revising after a send-back. What the legacy-path specs
// read — the doer's two deliveries and the review between them, each as its contract's stored
// schema reads it, and the records a gate's history holds — built by the real contracts. None of
// these deliveries carries a `claims` field: they are the stored shape every later phase of
// verified-review-cycle must keep reading.
//
// The doer's list is the rig-independent part not recorded beside the deliveries: the documents
// CR-14's detail answered, compiled from `obligation-baseline/rogo-mvp` (every id CR-14 names is
// there), each ledger built by `obligationLedgerFor`.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the fixture folder */

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { ObligationLedger } from '@rogo/api-schemas';

import type { DetailedDesignGateContext } from '../../../src/change-requests/core/activities/detailed-design/gate.js';
import { detailedDesignContract } from '../../../src/change-requests/core/activities/detailed-design/index.js';
import type { SubmitDetailedDesignInput } from '../../../src/change-requests/core/activities/detailed-design/schema.js';
import { amendDelivery } from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import { unwrapPriorOutput } from '../../../src/change-requests/core/domain/prior-output.js';
import { getStructuredContract } from '../../../src/change-requests/core/structured-contract/index.js';
import { compileDocumentIndexFromFiles } from '../../../src/governance/core/document-driven-governance/compile.js';
import { obligationLedgerFor } from '../../../src/governance/core/obligation-ledger/ledger.js';
import { FIXTURES_DIR, readFixtureJson } from './pinned.js';

export const DETAIL_CONTRACT_ID = 'detailed_design@1';
export const REVIEW_CONTRACT_ID = 'detailed_design_review@1';
export const REVIEWER = 'detailed_design_review_l3';
export const PRODUCER = 'detailed_design';

// The step keys CR-14 ran them under: the detail's opening step, then the gate step.
export const STEP = {
  detail1: 'default-cr-4--detailed_design/cycle-1',
  review1: `default-cr-5--${REVIEWER}/cycle-1`,
  detail2: 'default-cr-5--detailed_design/cycle-2',
  review2: `default-cr-5--${REVIEWER}/cycle-2`,
} as const;

export const RECORD = {
  detail1: 'cr14-detailed-design-c1',
  review1: 'cr14-detailed-review-c1',
  detail2: 'cr14-detailed-design-c2',
  review2: 'cr14-detailed-review-c2',
} as const;

type RecordedName =
  | 'detailed_design.cycle-1'
  | 'detailed_design.cycle-2'
  | 'detailed_design_review_l3.cycle-1';

// Each file is read and parsed once per spec file; every caller gets its own deep copy, so a spec
// that edits what it was handed changes nothing another test reads.
const recordedFiles = new Map<RecordedName, Record<string, unknown>>();

/** One recorded `result.json`, as committed. */
export function recorded(name: RecordedName): Record<string, unknown> {
  let parsed = recordedFiles.get(name);
  if (parsed === undefined) {
    parsed = readFixtureJson(`behaviour-baseline/cr-14/${name}.result.json`);
    recordedFiles.set(name, parsed);
  }
  return structuredClone(parsed);
}

/** A stored detailed design, as its contract reads it: its lossless repairs, its stored schema. */
export function storedDetail(raw: Record<string, unknown>): SubmitDetailedDesignInput {
  const contract = detailedDesignContract;
  return (contract.storedSchema ?? contract.schema).parse(
    contract.normalise?.(raw, detailGateContext()) ?? raw,
  );
}

/** A stored detailed-design review, as a gate's history reads it: its stored schema. */
export function storedReview(raw: Record<string, unknown>): Record<string, unknown> {
  const contract = getStructuredContract(REVIEW_CONTRACT_ID);
  return (contract.storedSchema ?? contract.schema).parse(raw) as Record<string, unknown>;
}

// What `toOutput` and `render` read of a detailed design's gate context: the documents (the list
// handed in, or none) and the high-level view (none — CR-14's is not recorded here).
export function detailGateContext(
  ledger: ObligationLedger | null = null,
  over: Partial<DetailedDesignGateContext> = {},
): DetailedDesignGateContext {
  return {
    triage: { depth: 'full', requiredAnalyses: [] },
    highLevel: null,
    requirementIds: [],
    listing: null,
    fileExists: null,
    documents: {
      profile: null,
      ...(ledger !== null && { ledger }),
      pathExists: null,
      acceptedDecisionIds: [],
    },
    areaIndex: {
      format: 'none',
      areas: [],
      definitions: [],
      hubs: [],
      warnings: [],
      errors: [],
      hierarchyErrors: [],
    },
    ...over,
  };
}

// `obligation-baseline/rogo-mvp` compiled once per spec file: it never changes, and compiling its
// documents on every call was most of what the specs reading CR-14 spent.
let documentIndex: ReturnType<typeof compileDocumentIndexFromFiles> | undefined;

function obligationBaselineIndex(): ReturnType<typeof compileDocumentIndexFromFiles> {
  if (documentIndex !== undefined) return documentIndex;
  const root = path.join(FIXTURES_DIR, 'obligation-baseline', 'rogo-mvp');
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.md'))
    .map((file) => `_rogo/${file.split(path.sep).join('/')}`)
    .toSorted((a, b) => a.localeCompare(b));
  documentIndex = compileDocumentIndexFromFiles(files, (file) =>
    Promise.resolve(readFileSync(path.join(root, file.slice('_rogo/'.length)), 'utf8')),
  );
  return documentIndex;
}

/** The doer's list over the documents a delivery answered, from `obligation-baseline/rogo-mvp`. */
export async function answeredLedger(
  payload: SubmitDetailedDesignInput,
): Promise<ObligationLedger> {
  const index = await obligationBaselineIndex();
  const answered = new Set(payload.documentConformance.map((row) => row.documentId));
  return obligationLedgerFor(index.documents.filter((doc) => answered.has(doc.id)));
}

/**
 * The detail's stored output (`toOutput`, in the delivery layout since plan-review-on-the-shared-
 * doer-reviewer-base 2.6), its list stamped on it as the obligation step stamps it — under its
 * `obligations` part, through the record's writer.
 */
export function detailOutput(
  payload: SubmitDetailedDesignInput,
  ledger: ObligationLedger | null,
): Record<string, unknown> {
  const output = detailedDesignContract.toOutput(payload, detailGateContext(ledger));
  return ledger === null ? output : amendDelivery(output, { obligations: { ledger } });
}

/** The detail as a later step's prior outputs hold it. */
export function detailPrior(
  payload: SubmitDetailedDesignInput,
  ledger: ObligationLedger | null,
): Record<string, unknown> {
  return unwrapPriorOutput(detailOutput(payload, ledger));
}

let at = Date.parse('2026-11-02T10:00:00.000Z');

/** A gate record as the activity record repository holds it. */
export function gateRecord(
  id: string,
  activityType: string,
  inputData: Record<string, unknown>,
  outputData: Record<string, unknown> | null,
): ActivityRecordRow {
  at += 60_000;
  return {
    id,
    changeRequestId: 'cr-14',
    phaseId: null,
    activityType,
    agentId: 'agent-1',
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData,
    outputData,
    errorMessage: null,
    correlationId: null,
    startedAt: new Date(at),
    completedAt: new Date(at),
    createdAt: new Date(at),
    updatedAt: new Date(at),
  };
}
