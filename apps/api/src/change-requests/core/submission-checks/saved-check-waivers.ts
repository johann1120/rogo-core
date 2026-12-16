// A saved waiver is applicable only after the existing candidate-bound control was consumed.
import type { CrCheckWaiver } from '@rogo/api-schemas';
import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import { readDoerDelivery } from '../doer-reviewer/delivery.js';
import { sameSubmission } from '../domain/cr-store/apply-submission.js';
import type { UpstreamDelivery } from '../domain/prior-output.js';
import { findCrStore } from '../ports/CrStore.port.js';

export async function applicableSavedCheckWaivers(
  crId: string,
  source: UpstreamDelivery | undefined,
): Promise<ReadonlySet<string>> {
  const applicable = new Set<string>();
  const store = findCrStore();
  if (source === undefined || store === undefined) return applicable;
  const attempt = await store.attempts.get(source.recordId);
  if (attempt?.changeRequestId !== crId) return applicable;
  const delivery = readDoerDelivery(source.output);
  const view = await store.read(crId);
  for (const check of delivery.checks) {
    const binding = check.waiverBinding;
    const waiver = check.waiver;
    if (
      binding === undefined ||
      waiver?.checkId !== check.checkId ||
      binding.recordId !== source.recordId ||
      binding.attemptNumber !== attempt.attemptNumber ||
      binding.contractId !== delivery.contractId ||
      binding.candidateDigest !== sha256(canonicalJson(delivery.payload))
    )
      continue;
    const candidate = view?.view.submissionChecks?.find((entry) => sameSubmission(entry, binding));
    if (
      candidate?.accepted === true &&
      candidate.waivers.some(
        (grant) =>
          grant.id === waiver.id &&
          grant.checkId === check.checkId &&
          grant.evidenceId === waiver.evidenceId &&
          grant.consumedAt !== null &&
          sameGrant(grant, waiver),
      )
    )
      applicable.add(waiver.id);
  }
  return applicable;
}

function sameGrant(actual: CrCheckWaiver, saved: CrCheckWaiver): boolean {
  return (
    canonicalJson({ ...actual, consumedAt: null }) === canonicalJson({ ...saved, consumedAt: null })
  );
}
