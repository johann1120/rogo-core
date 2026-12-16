// Read only explicit saved references. A missing, foreign or unreadable receipt remains
// unavailable in the shared projection; this reader never chooses a replacement attempt.
import { readDelivery, type SavedCompletionView, savedCompletionOf } from '@rogo/api-schemas';
import type { UpstreamReads } from '../domain/prior-output.js';
import type { ICrAttempts } from '../ports/CrStore.port.js';

export async function savedCompletionForRecord(
  record: { changeRequestId: string; outputData: unknown },
  attempts?: Pick<ICrAttempts, 'get'>,
): Promise<SavedCompletionView> {
  const references = readDelivery(record.outputData).completion?.externalSourceAssessments ?? [];
  if (attempts === undefined || references.length === 0)
    return savedCompletionOf(record.outputData);
  const ids = [...new Set(references.map((reference) => reference.recordId))];
  const loaded = await Promise.allSettled(ids.map((id) => attempts.get(id)));
  const outputs = new Map<string, unknown>();
  for (const result of loaded) {
    if (result.status !== 'fulfilled' || result.value?.changeRequestId !== record.changeRequestId)
      continue;
    outputs.set(result.value.id, result.value.outputData);
  }
  return savedCompletionOf(record.outputData, outputs);
}

// Only the producer ids handed to this run and its own durable draft are exposed.
export async function savedCompletionForRun(
  changeRequestId: string,
  activityRecordId: string,
  upstream: UpstreamReads | undefined,
  attempts?: Pick<ICrAttempts, 'get'>,
  current?: { id: string; changeRequestId: string; outputData: unknown },
): Promise<{
  savedCompletion?: readonly { label: string; recordId: string; view: SavedCompletionView }[];
}> {
  const deliveries = new Map<string, unknown>([
    ...[...(upstream?.deliveries.values() ?? [])].map(
      (delivery) => [delivery.recordId, delivery.output] as const,
    ),
    ...(upstream?.acceptedPhases?.phases ?? []).map(
      (delivery) => [delivery.recordId, delivery.output] as const,
    ),
    ...(upstream?.aggregate?.phases ?? []).map(
      (delivery) => [delivery.recordId, delivery.output] as const,
    ),
    ...(upstream?.aggregate?.fix == null
      ? []
      : [[upstream.aggregate.fix.recordId, upstream.aggregate.fix.output] as const]),
  ]);
  // The gatherer has already loaded modern run records. Reading saved facts must not add
  // an own-attempt query to legacy runs or require a new persistence capability.
  if (
    current?.id === activityRecordId &&
    current.changeRequestId === changeRequestId &&
    current.outputData != null
  )
    deliveries.set(current.id, current.outputData);
  const savedCompletion = await Promise.all(
    [...deliveries].map(async ([id, outputData]) => ({
      recordId: id,
      label: id === activityRecordId ? 'This attempt’s saved record' : `Producer record ${id}`,
      view: await savedCompletionForRecord({ changeRequestId, outputData }, attempts),
    })),
  );
  const available = savedCompletion.filter((entry) => entry.view.state !== 'absent');
  return available.length === 0 ? {} : { savedCompletion: available };
}
