import { randomUUID } from 'node:crypto';
import { type CrSubmissionBinding, readDoerDelivery } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import { sameSubmission } from '../domain/cr-store/apply-submission.js';
import { CrStaleVersionError, type ICrStore } from '../ports/CrStore.port.js';
import type {
  ISubmissionWaivers,
  SubmissionWaiverOptions,
} from '../ports/SubmissionWaivers.port.js';
import type { StructuredContract } from '../structured-contract/contract.js';
import { type GateRefusal, outputOf } from '../structured-contract/obligations.js';
import { submissionFactsDigest } from '../structured-contract/submission-facts.js';

export class CrStoreSubmissionWaivers implements ISubmissionWaivers {
  constructor(private readonly storeOf: () => ICrStore) {}
  async forCandidate<P, C>(
    contract: Pick<StructuredContract<P, C>, 'id'> & Partial<StructuredContract<P, C>>,
    context: C,
    payload: P,
    options: SubmissionWaiverOptions,
  ): Promise<{
    context: C;
    recordRefusal(refusal: GateRefusal): Promise<void>;
    accepted(): Promise<void>;
  }> {
    const unchanged = {
      context,
      recordRefusal: async () => {
        /* No bound candidate: no refusal evidence can be recorded. */
      },
      accepted: async () => {
        /* No bound candidate: no waiver can be consumed. */
      },
    };
    if (
      options.recordId === undefined ||
      options.mode === undefined ||
      contract.toOutput === undefined ||
      !isRecord(context)
    )
      return unchanged;
    const factsDigest = submissionFactsDigest(context);
    if (factsDigest === null) return unchanged;
    const store = this.storeOf();
    const attempt = await store.attempts.get(options.recordId);
    if (attempt === null) return unchanged;
    const read = await store.read(attempt.changeRequestId);
    if (read === null) return unchanged;
    const binding: CrSubmissionBinding = {
      recordId: attempt.id,
      attemptNumber: attempt.attemptNumber,
      contractId: contract.id,
      candidateDigest: sha256(canonicalJson(payload)),
      factsDigest,
    };
    const current = read.view.submissionChecks?.find((entry) => sameSubmission(entry, binding));
    const waivers = (current?.waivers ?? []).filter((waiver) =>
      options.mode === 'finalize'
        ? current?.accepted === true && waiver.consumedAt !== null
        : waiver.consumedAt === null,
    );
    const judged = {
      ...context,
      submissionWaivers: waivers,
      submissionWaiverBinding: binding,
    } as C;
    const consume = async (accepted: boolean) => {
      if (options.mode !== 'live' || waivers.length === 0) return;
      const now = await store.read(attempt.changeRequestId);
      if (now === null) throw new Error('The waiver’s change request is gone.');
      await store.apply(
        attempt.changeRequestId,
        {
          generation: now.generation,
          version: now.version,
          opId: `submission-waivers-consumed:${sha256(canonicalJson(waivers.map((waiver) => waiver.id)))}`,
        },
        {
          kind: 'checkWaiversConsumed',
          binding,
          waiverIds: waivers.map((waiver) => waiver.id),
          accepted,
          at: new Date().toISOString(),
        },
      );
    };
    return {
      context: judged,
      async recordRefusal(refusal) {
        const output = outputOf(contract as StructuredContract<P, C>, payload, judged);
        const checks = readDoerDelivery(output).checks.filter((check) =>
          check.items.some((item) => item.outcome === 'flagged'),
        );
        const checkIds = checks.map((check) => check.checkId);
        if (checks.length > 0)
          refusal.checks = checks.map((check) => ({
            checkId: check.checkId,
            codes: [...check.codes],
          }));
        if (options.mode !== 'live') return;
        await consume(false);
        for (let retries = 0; retries < 3; retries += 1) {
          const now = await store.read(attempt.changeRequestId);
          if (now?.generation !== read.generation) return;
          try {
            await store.apply(
              attempt.changeRequestId,
              {
                generation: now.generation,
                version: now.version,
                opId: `submission-observed:${attempt.id}:${randomUUID()}`,
              },
              {
                kind: 'submissionObserved',
                binding,
                checkIds,
                at: new Date().toISOString(),
              },
            );
            return;
          } catch (error) {
            if (!(error instanceof CrStaleVersionError)) throw error;
          }
        }
        throw new Error(
          'The refused submission changed repeatedly while its checks were recorded.',
        );
      },
      async accepted() {
        await consume(true);
      },
    };
  }
}
