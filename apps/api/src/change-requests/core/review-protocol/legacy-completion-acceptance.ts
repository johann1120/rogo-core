// Compatibility for an applied closer control written before bound acceptance existed.
// Its missing attempt/assessment identity stays unknown; no modern grant is fabricated.
import type { CrProgressState } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import type { LegacyAcceptedCompletion } from '../doer-reviewer/completion-settlements.js';
import { readDelivery, readDoerDelivery } from '../doer-reviewer/delivery.js';
import type { UpstreamDelivery, UpstreamReads } from '../domain/prior-output.js';
import { pipelineOf } from '../state/pipeline.js';

export function legacyAcceptedCompletions(
  state: CrProgressState,
  controlId: string,
  payload: unknown,
  upstream: UpstreamReads | undefined,
): LegacyAcceptedCompletion[] {
  if (
    !isRecord(payload) ||
    typeof payload['by'] !== 'string' ||
    typeof payload['reason'] !== 'string'
  )
    return [];
  const sources = new Map<string, Map<string, UpstreamDelivery>>();
  const all = [
    ...(upstream?.aggregate?.phases ?? []),
    ...(upstream?.acceptedPhases?.phases ?? []),
    ...[...(upstream?.deliveries.values() ?? [])].flatMap((entry) => {
      const phaseId = readDoerDelivery(entry.output).identity.phaseId;
      return phaseId === null ? [] : [{ ...entry, phaseId }];
    }),
  ];
  for (const entry of all) {
    const records = sources.get(entry.phaseId) ?? new Map<string, UpstreamDelivery>();
    records.set(entry.recordId, entry);
    sources.set(entry.phaseId, records);
  }
  const result: LegacyAcceptedCompletion[] = [];
  for (const placement of pipelineOf(state).steps) {
    if (placement.phaseId === null) continue;
    const step = new Map(Object.entries(state.steps)).get(placement.key);
    if (step?.status !== 'success' || step.overrideRef?.id !== controlId) continue;
    const candidates = sources.get(placement.phaseId);
    if (candidates?.size !== 1) continue;
    const source = [...candidates.values()][0];
    if (source === undefined) continue;
    const part = readDelivery(source.output).completion;
    if (
      part === null ||
      part?.assessments.some((entry) => entry.binding.generation !== null) === true
    )
      continue;
    result.push({
      legacyControl: {
        controlId,
        actor: payload['by'],
        reason: payload['reason'],
        phaseId: placement.phaseId,
        sourceRecordId: source.recordId,
        targetAttempt: null,
      },
    });
  }
  return result;
}
