// A park's facts (_plans/jev/jev-pilots-implementation.md 4.1): read through the ports the
// snapshot reads too (`core/decide/park-triage/facts.ts`), so a triage and the page derive the
// same park; the blocked change requests, for the boot backstop, in one query here.

import type { PrismaClient } from '@prisma/client';

import { readLastTurns, readParkFacts } from '../../../core/decide/park-triage/facts.js';
import type { IParkFacts, ParkFacts } from '../../../core/decide/ports/ParkFacts.port.js';
import { statusOf } from '../../../core/state/index.js';
import { storedCrProjections } from './stored-cr-projections.js';

export class PrismaParkFacts implements IParkFacts {
  constructor(private readonly prisma: PrismaClient) {}

  of(changeRequestId: string): Promise<ParkFacts | null> {
    return readParkFacts(changeRequestId);
  }

  lastTurns(activityRecordId: string, limit: number): Promise<string[]> {
    return readLastTurns(activityRecordId, limit);
  }

  async blocked(): Promise<string[]> {
    const projections = await storedCrProjections(this.prisma);
    return projections.flatMap(({ state }) => (statusOf(state) === 'blocked' ? [state.crId] : []));
  }
}
