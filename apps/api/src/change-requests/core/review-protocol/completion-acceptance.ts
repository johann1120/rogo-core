// Only applied controls in the CR store grant acceptance. Pending evidence is never a grant.
import type { CrEvidenceRef, CrProgressState } from '@rogo/api-schemas';
import {
  CompletionAuthorizationStaleError,
  completionAuthorizationsIn,
} from '../doer-reviewer/completion-authorizations.js';
import type { AcceptedCompletion } from '../doer-reviewer/completion-settlements.js';
import { readDelivery, readDoerDelivery } from '../doer-reviewer/delivery.js';
import type { UpstreamReads } from '../domain/prior-output.js';
import { findCrStore, type ICrStore } from '../ports/CrStore.port.js';
import { CrStoreEvidence } from '../state/cr-store-evidence.js';
import { legacyAcceptedCompletions } from './legacy-completion-acceptance.js';

export function appliedCompletionEvidenceRefs(
  state: Pick<CrProgressState, 'steps' | 'gates'>,
): CrEvidenceRef[] {
  const references = [
    ...Object.values(state.steps).flatMap((step) =>
      step.status === 'success' && step.overrideRef !== undefined ? [step.overrideRef] : [],
    ),
    ...Object.values(state.gates).flatMap((gate) =>
      gate.outcome === 'overridden' && gate.overrideRef !== null ? [gate.overrideRef] : [],
    ),
  ];
  return [...new Map(references.map((ref) => [ref.id, ref])).values()];
}

export async function acceptedCompletionsForRun(
  crId: string,
  generation: number | undefined,
  upstream?: UpstreamReads,
): Promise<AcceptedCompletion[]> {
  if (generation === undefined) return [];
  const store = findCrStore();
  if (store === undefined) return [];
  const current = await store.read(crId);
  if (current?.view.progress === undefined) return [];
  if (current.generation !== generation) throw new CompletionAuthorizationStaleError();
  const result: AcceptedCompletion[] = [];
  const evidence = new CrStoreEvidence(() => store);
  for (const ref of appliedCompletionEvidenceRefs(current.view.progress.state)) {
    const payload = await evidence.load(crId, ref.id);
    const grants = completionAuthorizationsIn(payload);
    if (grants.length === 0)
      result.push(
        ...legacyAcceptedCompletions(current.view.progress.state, ref.id, payload, upstream),
      );
    for (const authorization of grants) {
      if (authorization.binding.generation !== generation) continue;
      result.push(await acceptedReceiptOf(store, crId, authorization));
    }
  }
  return result;
}

async function acceptedReceiptOf(
  store: ICrStore,
  crId: string,
  authorization: import('@rogo/api-schemas').CompletionAuthorization,
): Promise<AcceptedCompletion> {
  const record = await store.attempts.get(authorization.targetAttempt);
  if (record?.changeRequestId !== crId) throw new CompletionAuthorizationStaleError();
  const part = readDelivery(record.outputData).completion;
  const assessment = part?.assessments.find(
    (entry) =>
      entry.subjectDigest !== undefined && entry.subjectDigest === authorization.subjectDigest,
  );
  if (assessment === undefined) throw new CompletionAuthorizationStaleError();
  for (const source of authorization.binding.deliveryDigests ?? []) {
    const saved = await store.attempts.get(source.recordId);
    if (
      saved?.changeRequestId !== crId ||
      readDoerDelivery(saved.outputData).delivered.payloadDigest !== source.digest
    )
      throw new CompletionAuthorizationStaleError();
  }
  return { assessment, authorization };
}
