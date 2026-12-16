import type {
  CrChangedData,
  CrChangeReason,
} from '../../../../change-requests/core/domain/workflow.js';
import type { ICrChangeNotifier } from '../../../../change-requests/core/ports/CrChangeNotifier.port.js';

import type { InMemoryStore } from './store.js';

// Bumps the store row and records the `cr.changed` on `publishedEvents`,
// exactly where the real publisher's events land in tests.
export class FakeCrChangeNotifier implements ICrChangeNotifier {
  constructor(private readonly store: InMemoryStore) {}

  async bump(crId: string, reason: CrChangeReason, phaseId?: string): Promise<number | null> {
    const cr = this.store.changeRequests.get(crId);
    if (!cr) return null;
    const revision = cr.revision + 1;
    this.store.changeRequests.set(crId, { ...cr, revision, updatedAt: new Date() });
    const data: CrChangedData = { revision, reason };
    this.store.publishedEvents.push({
      type: 'cr.changed',
      correlationId: '',
      changeRequestId: crId,
      ...(phaseId !== undefined && { phaseId }),
      occurredAt: new Date().toISOString(),
      data: data as unknown as Record<string, unknown>,
    });
    return revision;
  }
}
