// The revision counter, in Postgres: one atomic `UPDATE … SET revision =
// revision + 1 RETURNING revision` (which also moves `@updatedAt`, so the
// snapshot's watermark follows), then the `cr.changed` publish. Neither step
// may fail the caller's write — see the port.

import type { PrismaClient } from '@prisma/client';
import { correlationStore, getLogger } from '../../../../logger.js';
import { getEventPublisher } from '../../../../shared/core/ports/EventPublisher.port.js';
import type { CrChangedData, CrChangeReason } from '../../../core/domain/workflow.js';
import type { ICrChangeNotifier } from '../../../core/ports/CrChangeNotifier.port.js';

// Prisma's "record to update not found" — the CR is gone; nothing to say.
function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2025'
  );
}

export class PrismaCrChangeNotifier implements ICrChangeNotifier {
  constructor(private readonly prisma: PrismaClient) {}

  async bump(crId: string, reason: CrChangeReason, phaseId?: string): Promise<number | null> {
    let revision: number;
    try {
      const row = await this.prisma.changeRequest.update({
        where: { id: crId },
        data: { revision: { increment: 1 } },
        select: { revision: true },
      });
      revision = row.revision;
    } catch (error) {
      if (isNotFound(error)) {
        getLogger().debug({ changeRequestId: crId, reason }, 'cr_change.bump.unknown_cr');
      } else {
        getLogger().warn({ changeRequestId: crId, reason, err: error }, 'cr_change.bump.failed');
      }
      return null;
    }

    const data: CrChangedData = { revision, reason };
    try {
      await getEventPublisher().publish({
        type: 'cr.changed',
        correlationId: correlationStore.getStore()?.correlationId ?? '',
        changeRequestId: crId,
        ...(phaseId !== undefined && { phaseId }),
        occurredAt: new Date().toISOString(),
        data: data as unknown as Record<string, unknown>,
      });
    } catch (error) {
      // The row moved; the poll will see it even though the push was lost.
      getLogger().warn(
        { changeRequestId: crId, reason, revision, err: error },
        'cr_change.publish.failed',
      );
    }
    return revision;
  }
}
