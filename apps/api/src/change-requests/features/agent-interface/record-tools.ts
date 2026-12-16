import type { crRecordInputSchema, crTrySubmitInputSchema } from '@rogo/api-schemas';
import { pageText } from '@rogo/api-schemas/primitives';
import type { z } from 'zod';
import type { ToolCaller } from '../../../shared/core/domain/actor.js';
import { scrubSecrets } from '../../../shared/core/domain/secret-scrub.js';
import { HttpError, notFound } from '../../../shared/features/_shared/httpErrors.js';
import {
  diagnosisRecord,
  RecordDiagnosisRefused,
  tryRecordSubmission,
} from '../../core/agent-interface/record-diagnostics.js';
import { CrPartRefused, readCrPart } from '../../core/deliverables/cr-parts.js';

async function recordOf(changeRequestId: string, activityRecordId: string) {
  try {
    return await diagnosisRecord(changeRequestId, activityRecordId);
  } catch (error) {
    if (error instanceof RecordDiagnosisRefused) throw notFound('ActivityRecord', activityRecordId);
    throw error;
  }
}

// Page the scrubbed serialized record, rather than silently dropping a part of a large record. With
// `part` (model-step-tools 5.1), one part of the record read by its owner (`readCrPart`); without
// it, the whole record of `activityRecordId`, as before.
export async function crRecord(_caller: ToolCaller, input: z.infer<typeof crRecordInputSchema>) {
  const part = input.part ?? 'record';
  const id = input.id ?? input.activityRecordId;
  if (part === 'record' && id === undefined)
    throw new HttpError(400, 'RECORD_REQUIRED', 'Name the record: `activityRecordId` or `id`.');
  if (part === 'record' && id !== undefined) await recordOf(input.changeRequestId, id);
  let answer: unknown;
  try {
    answer = await readCrPart({
      changeRequestId: input.changeRequestId,
      part,
      ...(id !== undefined && { id }),
    });
  } catch (error) {
    if (error instanceof CrPartRefused) throw new HttpError(404, 'PART_UNAVAILABLE', error.message);
    throw error;
  }
  const text = scrubSecrets(JSON.stringify(answer, null, 2));
  const recordId = id !== undefined && RECORD_PARTS.has(part) ? id : null;
  const named = id === undefined ? part : `${part} ${id}`;
  return {
    says:
      part === 'record'
        ? `${String((answer as { activityType?: unknown }).activityType)}: its whole record, delivered payload, carried base and decoded refusal; read on with offset when nextOffset is present.`
        : `The change request's ${named}; read on with offset when nextOffset is present.`,
    changeRequestId: input.changeRequestId,
    activityRecordId: recordId,
    part,
    record: pageText(text, input.offset),
  };
}

// The parts whose `id` is a record's.
const RECORD_PARTS: ReadonlySet<string> = new Set(['record', 'delivery', 'verdict', 'round_diff']);

export async function crTrySubmit(
  _caller: ToolCaller,
  input: z.infer<typeof crTrySubmitInputSchema>,
) {
  const record = await recordOf(input.changeRequestId, input.activityRecordId);
  let verdict: Awaited<ReturnType<typeof tryRecordSubmission>>;
  try {
    verdict = await tryRecordSubmission(record, input.candidate);
  } catch (error) {
    if (error instanceof RecordDiagnosisRefused)
      throw new HttpError(409, 'RECORD_UNAVAILABLE', error.message);
    throw error;
  }
  const safe: unknown = JSON.parse(scrubSecrets(JSON.stringify(verdict)));
  return {
    says:
      verdict.kind === 'accepted'
        ? 'The real submit checks accept this candidate. Nothing was saved.'
        : 'The real submit checks refuse this candidate. Nothing was saved.',
    changeRequestId: input.changeRequestId,
    activityRecordId: record.id,
    verdict: safe,
  };
}
