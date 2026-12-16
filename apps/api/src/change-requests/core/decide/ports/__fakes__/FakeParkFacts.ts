// A park's facts in memory: by default read through the registered ports (`park-triage/facts.ts`),
// as production does, so a spec on the integration harness triages a park from the store's rows;
// the blocked list from the change requests the registered service lists. A spec may instead set
// one change request's facts, or the blocked list, outright.

import { getChangeRequestService } from '../../../ports/ChangeRequestService.port.js';
import { readLastTurns, readParkFacts } from '../../park-triage/facts.js';
import type { IParkFacts, ParkFacts } from '../ParkFacts.port.js';

export class FakeParkFacts implements IParkFacts {
  readonly facts = new Map<string, ParkFacts>();
  readonly turns = new Map<string, string[]>();
  blockedIds: string[] | null = null;

  async of(changeRequestId: string): Promise<ParkFacts | null> {
    return this.facts.get(changeRequestId) ?? (await readParkFacts(changeRequestId));
  }

  async lastTurns(activityRecordId: string, limit: number): Promise<string[]> {
    const set = this.turns.get(activityRecordId);
    if (set !== undefined) return set.slice(-limit);
    return readLastTurns(activityRecordId, limit);
  }

  async blocked(): Promise<string[]> {
    if (this.blockedIds !== null) return [...this.blockedIds];
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await getChangeRequestService().list({
        limit: 100,
        ...(cursor !== undefined && { cursor }),
      });
      ids.push(...page.data.filter((cr) => cr.status === 'blocked').map((cr) => cr.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    return ids;
  }
}
