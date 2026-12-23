// The design gate of `gateCycle.ts` with the round's failed list (obligation-list-review-and-
// scoped-revision 2.2): cycle 1's round rejected the design — L3 and the security re-run disputed
// `#10`, the security re-run also disputed an obligation on the release plan's list, the
// verification failed, and a person sent it back with a comment. The whole list is on the revised
// design's record (`inputData.failedList`); each reviewer's own disputes are on its output.

import type { ActivityRecordRow, CrSnapshot } from '../../../lib/snapshotTypes';
import {
  CYCLE_ONE,
  designTwo,
  gateSnapshot,
  L3,
  l3One,
  l3Two,
  OBLIGATION,
  PRODUCER,
  SECURITY,
  securityRerun,
  securityTwo,
} from './gateCycle';

export const L3_REASON = 'A compose service is added.';
export const L3_TO_HOLD = 'The harness adds no service to docker-compose.yml.';
export const SECURITY_REASON = 'The rollback deletes data.';
export const UPSTREAM_REASON = 'The plan never names the migration.';
export const VERIFY_OUTPUT = 'FAIL src/harness.spec.ts > launches\n  expected 0 services, got 1';
export const PERSON_COMMENT = 'Say who rotates the key.';

export const l3Entry = {
  source: 'reviewer',
  reviewer: L3,
  producer: PRODUCER,
  obligationId: OBLIGATION,
  ledgerDigest: 'feedfacefeedface',
  deliveryRecordId: 'rec-design-1',
  reason: L3_REASON,
  toHold: L3_TO_HOLD,
  anchor: 'docker-compose.yml',
  findingId: 'c1',
} as const;

export const securityEntry = {
  source: 'reviewer',
  reviewer: SECURITY,
  producer: PRODUCER,
  obligationId: OBLIGATION,
  ledgerDigest: 'feedfacefeedface',
  deliveryRecordId: 'rec-design-1',
  reason: SECURITY_REASON,
  toHold: null,
  anchor: null,
  findingId: null,
} as const;

// The same reviewer on another producer's list: handed to this doer, its answers untouched.
export const upstreamEntry = {
  source: 'reviewer',
  reviewer: SECURITY,
  producer: 'release_planner',
  obligationId: 'plan.migration#1',
  ledgerDigest: null,
  deliveryRecordId: null,
  reason: UPSTREAM_REASON,
  toHold: null,
  anchor: null,
  findingId: null,
} as const;

export const verifierEntry = {
  source: 'verifier',
  reviewer: 'local_verification',
  recordId: 'rec-verify-1',
  output: VERIFY_OUTPUT,
  files: ['src/harness.spec.ts'],
} as const;

export const personEntry = {
  source: 'person',
  reviewer: SECURITY,
  recordId: 'rec-person-1',
  comment: PERSON_COMMENT,
  anchor: null,
  toHold: null,
} as const;

export const ROUND_ONE = [l3Entry, securityEntry, upstreamEntry, verifierEntry, personEntry];

/** The rejecting reviewers of cycle 1 with their own disputes stamped on their output. */
export function stamped(records: readonly ActivityRecordRow[]): ActivityRecordRow[] {
  return records.map((r) => {
    if (r.id === l3One.id) {
      return { ...r, outputData: { ...r.outputData, failedList: [l3Entry] } };
    }
    if (r.id === securityRerun.id) {
      return {
        ...r,
        outputData: { ...r.outputData, failedList: [securityEntry, upstreamEntry] },
      };
    }
    return r;
  });
}

/** The revised design, handed the round's whole list. */
export const designTwoHanded: ActivityRecordRow = {
  ...designTwo,
  inputData: { parameters: { cycle: 2 }, failedList: ROUND_ONE },
};

/**
 * The gate with the failed list: cycle 1's reviewers stamped, and — unless `revised` is false —
 * the revised design carrying the round's whole list, with cycle 2's approvals.
 */
export function failedSnapshot(revised = true): CrSnapshot {
  return gateSnapshot({
    crActivityRecords: [
      ...stamped(CYCLE_ONE),
      ...(revised ? [designTwoHanded, l3Two, securityTwo] : []),
    ],
  });
}

export function siblingSnapshot(revised: boolean): CrSnapshot {
  const snapshot = failedSnapshot(revised);
  const entries = ['a', 'b'].map((findingId) => ({
    ...l3Entry,
    findingId,
    origin: {
      id: `finding:${l3One.id}:${findingId}`,
      protocol: 2 as const,
      recordId: l3One.id,
      findingId,
    },
    problem: 'Problem ' + findingId,
    toHold: 'Condition ' + findingId,
  }));
  return {
    ...snapshot,
    crActivityRecords: snapshot.crActivityRecords.map((record) => {
      if (record.id === l3One.id)
        return { ...record, outputData: { ...record.outputData, failedList: entries } };
      if (record.id === designTwoHanded.id)
        return { ...record, inputData: { ...record.inputData, failedList: entries } };
      return record;
    }),
    gateCheckpoints: [
      {
        runId: null,
        phaseId: null,
        gateStepId: 'gate',
        producer: PRODUCER,
        checkpoints: [],
        findingHistory: entries.map((entry) => ({
          ...entry.origin,
          producer: PRODUCER,
          reviewer: L3,
          problem: entry.problem,
          toHold: entry.toHold,
          obligationId: OBLIGATION,
          ...(entry.findingId === 'a'
            ? {
                status: 'closed' as const,
                owner: null,
                response: {
                  id: entry.origin.id,
                  status: 'fixed' as const,
                  parts: ['overview'],
                  proof: 'guarded at entry',
                },
                decision: {
                  id: entry.origin.id,
                  status: 'closed' as const,
                  evidence: ['handler:3'],
                },
              }
            : { status: 'disputed' as const, owner: 'person' as const }),
        })),
      },
    ],
  };
}
