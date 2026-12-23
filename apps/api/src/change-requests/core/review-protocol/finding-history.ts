import {
  type CrFindingDecision,
  crFindingDecisionSchema,
  type FindingHistoryRow,
  findingRelevanceSchema,
} from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import { readDelivery } from '../doer-reviewer/delivery.js';
import { closedRowsIn } from './closed-row-read.js';
import { settlesFinding } from './finding-decisions.js';
import { validFindingOrigin } from './finding-projection.js';
import { responsesIn } from './finding-responses.js';

interface HistoryRecord {
  id: string;
  activityType: string;
  inputData?: unknown;
  outputData: unknown;
}
type Rows = Map<string, FindingHistoryRow>;

function operatorAnswer(rows: Rows, answer: CrFindingDecision) {
  const row = rows.get(answer.findingId);
  if (!row || row.operator || row.responseRecordId !== answer.deliveryRecordId) return;
  row.operator = answer;
  row.status = answer.decision === 'accept_dispute' ? 'accepted_dispute' : 'require_fix';
  row.owner = answer.decision === 'accept_dispute' ? null : 'doer';
}

function inputAnswers(input: unknown) {
  const params = isRecord(input) ? input['parameters'] : null;
  return isRecord(params)
    ? (crFindingDecisionSchema.array().safeParse(params['findingAnswers']).data ?? [])
    : [];
}

function reply(rows: Rows, record: HistoryRecord) {
  for (const response of responsesIn(record.outputData)) {
    const row = rows.get(response.id);
    if (row?.owner == null) continue;
    row.response = response;
    row.responseRecordId = record.id;
    row.status = response.status;
    row.owner = 'reviewer';
  }
}

function decisions(rows: Rows, record: HistoryRecord, payload: unknown) {
  const answers = closedRowsIn(payload);
  for (const decision of answers) {
    const row = rows.get(decision.id);
    if (row?.reviewer !== record.activityType || row.owner === null) continue;
    if (answers.filter((item) => item.id === row.id).length !== 1) continue;
    if (!settlesFinding(decision) && decision.status !== 'not_closed') continue;
    row.decision = decision;
    row.decisionRecordId = record.id;
    row.status = decision.status;
    row.owner = settlesFinding(decision) ? null : 'doer';
  }
}

function proofsOf(payload: unknown) {
  const proof = new Map<string, FindingHistoryRow['relevance']>();
  if (!isRecord(payload)) return proof;
  const raw = payload['comments'] ?? payload['findings'];
  if (Array.isArray(raw))
    for (const item of raw as unknown[]) {
      if (isRecord(item) && typeof item['id'] === 'string')
        proof.set(item['id'], findingRelevanceSchema.safeParse(item['relevance']).data);
    }
  return proof;
}

function carryDecision(rows: Rows, row: FindingHistoryRow) {
  if (row.predecessor === undefined) return;
  const prior = rows.get(row.predecessor);
  if (prior?.reviewer !== row.reviewer || prior.obligationId !== row.obligationId) return;
  prior.owner = null;
  if (!prior.decision) prior.status = 'superseded';
  if (prior.response?.status === 'blocked' || prior.response?.status === 'disputed') {
    row.response = prior.response;
    row.responseRecordId = prior.responseRecordId;
    row.decision = prior.decision;
    row.decisionRecordId = prior.decisionRecordId;
    row.owner = 'person';
    row.status = prior.response.status;
  }
}

function projectReview(
  rows: Rows,
  record: HistoryRecord,
  delivery: Extract<ReturnType<typeof readDelivery>, { side: 'reviewer' }>,
) {
  const payload = delivery.read.payloads.stored;
  decisions(rows, record, payload);
  const proof = proofsOf(payload);
  for (const item of delivery.failedList ?? []) {
    if (
      item.source !== 'reviewer' ||
      item.reviewer !== record.activityType ||
      !item.origin ||
      !validFindingOrigin(item) ||
      item.origin.recordId !== record.id
    )
      continue;
    const { id, recordId, findingId, predecessor, reopens } = item.origin;
    const row: FindingHistoryRow = {
      id,
      recordId,
      findingId,
      predecessor,
      reopens,
      reviewer: item.reviewer,
      producer: item.producer,
      obligationId: item.obligationId,
      anchor: item.anchor ?? undefined,
      files: item.files,
      problem: item.problem ?? item.reason,
      toHold: item.toHold ?? '',
      status: 'open',
      owner: 'doer',
      relevance: proof.get(findingId),
    };
    carryDecision(rows, row);
    rows.set(id, row);
  }
}

export function findingHistoryOf(
  records: readonly HistoryRecord[],
  answers: readonly CrFindingDecision[] = [],
): FindingHistoryRow[] {
  const rows: Rows = new Map();
  for (const record of records) {
    const delivery = readDelivery(record.outputData);
    if (delivery.run.findingProtocol !== 2) continue;
    for (const answer of inputAnswers(record.inputData)) operatorAnswer(rows, answer);
    if (delivery.side === 'doer') reply(rows, record);
    else projectReview(rows, record, delivery);
  }
  for (const answer of answers) operatorAnswer(rows, answer);
  return [...rows.values()];
}
