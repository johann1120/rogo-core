import { isRecord } from '@rogo/api-schemas/primitives';

import { isReviewRevision } from '../structured-contract/review-revision.js';
import { type ActivityOutput, reviewDecisionOf } from './activity-output.js';
import {
  EVIDENCE_STATES,
  type EvidenceState,
  type ReviewEvidenceSummary,
} from './review-evidence.js';
import type { ReviewEvidenceSession, ReviewTurnOutcome, SnapshotReviewTurn } from './snapshot.js';

interface TurnRecord {
  status: string;
  inputData: Record<string, unknown> | null;
  outputData: Record<string, unknown> | null;
}

const STATES = new Set<string>(EVIDENCE_STATES);

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function outcomeOf(record: TurnRecord): ReviewTurnOutcome | null {
  if (record.status !== 'success') return null;
  if (isReviewRevision(record.outputData)) return 'revised';
  const decision = reviewDecisionOf(record.outputData as ActivityOutput | null)?.decision;
  if (decision === undefined) return null;
  return decision === 'approved' ? 'approved' : 'sent_back';
}

export function reviewEvidenceSummaryOf(inputData: unknown): ReviewEvidenceSummary | null {
  const stored = isRecord(inputData) ? inputData['reviewEvidence'] : undefined;
  if (!isRecord(stored) || !STATES.has(text(stored['state']))) return null;
  const source = stored['source'];
  return {
    state: stored['state'] as EvidenceState,
    deliveryId: text(stored['deliveryId']),
    source:
      isRecord(source) && typeof source['head'] === 'string' && typeof source['tree'] === 'string'
        ? {
            head: source['head'],
            tree: source['tree'],
            pins: isRecord(source['pins']) ? (source['pins'] as Record<string, string>) : {},
          }
        : null,
    evidenceId: text(stored['evidenceId']) || null,
    agentSessionId: text(stored['agentSessionId']) || null,
    experiments: typeof stored['experiments'] === 'number' ? stored['experiments'] : 0,
    summary: text(stored['summary']),
  };
}

export function reviewTurnField(
  record: TurnRecord,
  sessionOf: (agentSessionId: string) => ReviewEvidenceSession | null,
): { reviewTurn?: SnapshotReviewTurn } {
  const turn = record.inputData?.['flowTurn'];
  if (!isRecord(turn) || (turn['role'] !== 'review' && turn['role'] !== 'publish')) return {};
  const role = turn['role'];
  const summary = role === 'review' ? reviewEvidenceSummaryOf(record.inputData) : null;
  return {
    reviewTurn: {
      flow: text(turn['flow']),
      turn: typeof turn['turn'] === 'number' ? turn['turn'] : 1,
      role,
      producer: text(turn['producer']),
      reviewer: text(turn['reviewer']),
      outcome: role === 'review' ? outcomeOf(record) : null,
      revisionOf: role === 'publish' ? text(turn['revisionId']) || null : null,
      evidence:
        summary === null
          ? null
          : {
              ...summary,
              session: summary.agentSessionId === null ? null : sessionOf(summary.agentSessionId),
            },
    },
  };
}
