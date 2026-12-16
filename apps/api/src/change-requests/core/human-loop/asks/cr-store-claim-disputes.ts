// Verifier disputes through the CR store (one-cr-store 7.4): `IClaimDisputes`, as every caller uses
// it, over `ICrStore` — each ask's dispute one `disputeRecorded` on its change request's document,
// read back by the review bench (`pnpm review:bench -- --disputes`, `index.disputes()`). A witness:
// never throws; a dispute that cannot be recorded is a warning (the ask is on the log as well,
// `claim_verifier.dispute_asked`). A second record of the same ask is the first one's.

import type { CrViewDispute } from '@rogo/api-schemas';
import type { Logger } from 'pino';

import { CrChangeRefusedError } from '../../domain/cr-store/apply.js';
import type { ClaimDispute, IClaimDisputes } from '../../ports/ClaimDisputes.port.js';
import { CrStaleVersionError, type ICrStore } from '../../ports/CrStore.port.js';

const ATTEMPTS = 8;

export class CrStoreClaimDisputes implements IClaimDisputes {
  constructor(
    private readonly store: () => ICrStore,
    private readonly logger: Pick<Logger, 'warn'>,
  ) {}

  async record(dispute: ClaimDispute): Promise<void> {
    const { changeRequestId, ...entry } = dispute;
    try {
      for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
        const read = await this.store().read(changeRequestId);
        if (read === null) throw new Error(`no CR store row for ${changeRequestId}`);
        if (read.view.disputes?.some((one) => one.askId === dispute.askId) === true) return;
        try {
          await this.store().apply(
            changeRequestId,
            {
              generation: read.generation,
              version: read.version,
              opId: `dispute:${dispute.askId}`,
            },
            {
              kind: 'disputeRecorded',
              dispute: entry as unknown as CrViewDispute,
            },
          );
          return;
        } catch (error) {
          if (error instanceof CrStaleVersionError && attempt < ATTEMPTS) continue;
          if (error instanceof CrChangeRefusedError) return;
          throw error;
        }
      }
    } catch (error) {
      this.logger.warn(
        { err: error, askId: dispute.askId, changeRequestId },
        'claim_verifier.dispute_unrecorded',
      );
    }
  }
}
