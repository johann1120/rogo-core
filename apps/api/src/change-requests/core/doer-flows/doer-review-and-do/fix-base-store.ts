import { z } from 'zod';
import type { WorktreeSnapshot } from '../../../../shared/core/ports/GitService.port.js';
import { getCrEvidence, type ICrEvidence } from '../../ports/CrEvidence.port.js';
import { CrProjectionConflictError } from '../../ports/CrStateProjection.port.js';
import { getCrStore } from '../../ports/CrStore.port.js';

const KIND = 'review_fix_base';

const fixBaseSchema = z.strictObject({
  deliveryId: z.string().min(1),
  head: z.string().min(1),
  tree: z.string().min(1),
  index: z.string().min(1),
  work: z.string().min(1),
});

export interface FixBase extends WorktreeSnapshot {
  readonly deliveryId: string;
  readonly work: string;
}

export interface FixBaseStore {
  held(deliveryId: string): Promise<FixBase | null>;
  save(base: FixBase): Promise<FixBase>;
}

function keyOf(deliveryId: string) {
  return `review-fix-base:${deliveryId}`;
}

export function fixBaseStore(
  changeRequestId: string,
  generation: number,
  evidence: ICrEvidence = getCrEvidence(),
): FixBaseStore {
  const held = async (deliveryId: string) => {
    const saved = await evidence.findByKey(changeRequestId, generation, keyOf(deliveryId));
    return saved === null ? null : fixBaseSchema.parse(saved.payload);
  };
  return {
    held,
    async save(base) {
      try {
        await evidence.save({
          changeRequestId,
          generation,
          key: keyOf(base.deliveryId),
          kind: KIND,
          payload: { ...base },
        });
        return base;
      } catch (error) {
        const first =
          error instanceof CrProjectionConflictError ? await held(base.deliveryId) : null;
        if (first === null) throw error;
        return first;
      }
    },
  };
}

export async function fixBaseStoreFor(changeRequestId: string): Promise<FixBaseStore> {
  const read = await getCrStore().read(changeRequestId);
  if (read === null) throw new Error('Missing change request for the fix base');
  return fixBaseStore(changeRequestId, read.generation);
}
