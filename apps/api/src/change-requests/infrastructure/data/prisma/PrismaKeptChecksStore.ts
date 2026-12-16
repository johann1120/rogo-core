// A CR's kept quick-check run (developer-loop-speed-and-judge-convergence 2.2), on its row:
// `change_requests.metadata.keptChecks`. Written with one jsonb update, so another metadata key
// written meanwhile (areas, a stop claim) is never lost to a read-modify-write.

import type { PrismaClient } from '@prisma/client';

import { type KeptChecks, parseKeptChecks } from '../../../core/domain/check-fingerprint.js';
import type { IKeptChecksStore } from '../../../core/ports/KeptChecksStore.port.js';

// The metadata key; the update below names it literally (`'{keptChecks}'`).
const KEY = 'keptChecks';

export class PrismaKeptChecksStore implements IKeptChecksStore {
  constructor(private readonly prisma: PrismaClient) {}

  async read(changeRequestId: string): Promise<KeptChecks | null> {
    const row = await this.prisma.changeRequest.findUnique({
      where: { id: changeRequestId },
      select: { metadata: true },
    });
    const metadata = row?.metadata;
    if (metadata === null || metadata === undefined || typeof metadata !== 'object') return null;
    if (Array.isArray(metadata)) return null;
    return parseKeptChecks(new Map(Object.entries(metadata)).get(KEY));
  }

  async keep(changeRequestId: string, kept: KeptChecks): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE change_requests.change_requests
      SET metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), '{keptChecks}', ${JSON.stringify(kept)}::jsonb, true)
      WHERE id = ${changeRequestId}::uuid
    `;
  }
}
