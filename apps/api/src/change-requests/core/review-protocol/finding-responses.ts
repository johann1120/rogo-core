import {
  type FindingResponse,
  findingResponseSchema,
  readDeliveryPayloads,
} from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

export function responsesIn(outputData: unknown): FindingResponse[] {
  const payload = readDeliveryPayloads(outputData, 'doer').payloads.stored;
  if (!isRecord(payload)) return [];
  return findingResponseSchema.array().safeParse(payload['responses']).data ?? [];
}
