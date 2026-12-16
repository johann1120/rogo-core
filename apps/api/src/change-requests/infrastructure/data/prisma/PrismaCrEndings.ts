// The signal watch reads status, PR and ending time from one canonical checkpoint,
// including the sweep's terminal candidates when it missed an event.

import type { PrismaClient } from '@prisma/client';

import type { CrEndingRow } from '../../../core/agent-interface/signals.js';
import type { CrProgressProjection } from '../../../core/ports/CrStateReader.port.js';
import { statusOf } from '../../../core/state/index.js';
import { storedCrProjection, storedCrProjections } from './stored-cr-projections.js';

function toRow({ state, updatedAt }: CrProgressProjection): CrEndingRow {
  return {
    changeRequestId: state.crId,
    status: statusOf(state),
    prUrl: state.delivery.pr?.url ?? null,
    updatedAt: new Date(state.lifecycle.kind === 'terminal' ? state.lifecycle.at : updatedAt),
  };
}

export class PrismaCrEndings {
  constructor(private readonly prisma: PrismaClient) {}

  async of(changeRequestId: string): Promise<CrEndingRow | null> {
    const projection = await storedCrProjection(this.prisma, changeRequestId);
    return projection === null ? null : toRow(projection);
  }

  async since(since: Date, limit: number): Promise<CrEndingRow[]> {
    const projections = await storedCrProjections(this.prisma);
    return projections
      .filter(
        ({ state }) => state.lifecycle.kind === 'terminal' && new Date(state.lifecycle.at) >= since,
      )
      .map((projection) => toRow(projection))
      .toSorted(
        (a, b) =>
          a.updatedAt.getTime() - b.updatedAt.getTime() ||
          a.changeRequestId.localeCompare(b.changeRequestId),
      )
      .slice(0, limit);
  }
}
