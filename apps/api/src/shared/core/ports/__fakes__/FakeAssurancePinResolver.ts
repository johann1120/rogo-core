import type { AssuranceLevel } from '../../../../change-requests/core/domain/assurance-level.js';
import { isAssuranceLevel } from '../../../../change-requests/core/domain/assurance-level.js';
import type { IAssurancePinResolver } from '../../../../change-requests/core/ports/AssurancePinResolver.port.js';

import type { InMemoryStore } from './store.js';

// Most specific wins: change_request > repository > nothing pinned. A value
// outside {1,2,3} counts as unpinned at that scope and the walk continues —
// same degradation the Prisma resolver applies to a stray row.
export class FakeAssurancePinResolver implements IAssurancePinResolver {
  constructor(private readonly store: InMemoryStore) {}

  async resolve(changeRequestId: string): Promise<AssuranceLevel | null> {
    const cr = this.store.changeRequests.get(changeRequestId);
    if (!cr) throw new Error(`ChangeRequest ${changeRequestId} not found`);
    // A missing repository row is not an error here: the repo scope simply
    // has no pin to offer. Only the CR itself must exist — being asked about
    // a change request that does not exist IS a wiring bug.
    const repo = this.store.repositories.get(cr.repositoryId);

    for (const pin of [cr.assuranceLevelPin, repo?.assuranceLevelPin]) {
      if (pin === undefined || pin === null) continue;
      if (isAssuranceLevel(pin)) return pin;
    }

    return null;
  }
}
