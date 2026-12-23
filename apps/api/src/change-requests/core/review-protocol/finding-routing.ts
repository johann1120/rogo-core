import type { ClosedRow, CrProgressGate, CrProgressPark, FindingResponse } from '@rogo/api-schemas';
import type { FailedEntry } from './failed-list.js';

type Issue = NonNullable<CrProgressPark['finding']>;
type Decision = NonNullable<CrProgressGate['findingDecision']>;
interface FindingWork {
  failedList: FailedEntry[];
  producerDeliveryRecordId?: string | null;
  pendingFindings?: Issue[];
  findingAnswers?: Decision[];
}

export function contestedFindings(
  outstanding: readonly FailedEntry[],
  responses: readonly FindingResponse[],
  answers: readonly { reviewer: string; rows: readonly ClosedRow[] }[],
  deliveryRecordId: string,
): Issue[] {
  const issues: Issue[] = [];
  for (const entry of outstanding) {
    if (entry.source !== 'reviewer' || entry.origin === undefined) continue;
    const { id, predecessor } = entry.origin;
    const response = responses.find((item) => item.id === id || item.id === predecessor);
    if (!response || response.status === 'fixed') continue;
    const decision = answers
      .find((answer) => answer.reviewer === entry.reviewer)
      ?.rows.find((row) => row.id === response.id);
    if (decision?.status !== 'not_closed' || !decision.note?.trim()) continue;
    issues.push({
      findingId: id,
      deliveryRecordId,
      obligationId: entry.obligationId,
      problem: entry.problem ?? entry.reason,
      toHold: entry.toHold ?? '',
      response: response.proof,
      status: response.status,
      reviewerReason: decision.note,
    });
  }
  return issues;
}

export function findingToDecide(work: FindingWork): Issue | undefined {
  if (work.failedList.some((entry) => entry.source === 'verifier')) return undefined;
  return work.pendingFindings?.at(0);
}

export function applyFindingAnswer(work: FindingWork, answer: Decision): 'revise' | 'validators' {
  const issue = findingToDecide(work);
  if (
    issue?.findingId !== answer.findingId ||
    issue.deliveryRecordId !== answer.deliveryRecordId ||
    work.producerDeliveryRecordId !== answer.deliveryRecordId
  )
    throw new Error('Stale finding decision');
  const remaining = work.failedList.filter(
    (entry) => entry.source !== 'reviewer' || entry.origin?.id !== answer.findingId,
  );
  if (remaining.length !== work.failedList.length - 1)
    throw new Error('Finding is not uniquely outstanding');
  if (answer.decision === 'accept_dispute') {
    if (issue.status !== 'disputed')
      throw new Error('Resolve the dependency before requesting repair');
    work.failedList = remaining;
  }
  work.pendingFindings = work.pendingFindings?.slice(1) ?? [];
  work.findingAnswers = [...(work.findingAnswers ?? []), answer];
  return work.failedList.length === 0 ? 'validators' : 'revise';
}
