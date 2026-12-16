import type { CustomerReleaseAnswer } from '../../../../change-requests/core/ports/CustomerReleaseAnswers.port.js';
import type { ChangeHistory } from '../../../../change-requests/core/ports/FinishedActivities.port.js';
import { type InFlightSnapshot, ProductProgress } from '../../product-progress/ProductProgress.js';

export class FakeRequestProgress extends ProductProgress {
  constructor(
    readonly snapshot: InFlightSnapshot = { items: [], holding: false, unreadable: [] },
    readonly changes = new Map<string, ChangeHistory>(),
    readonly answers = new Map<string, CustomerReleaseAnswer>(),
  ) {
    super({
      inFlight: () => Promise.resolve(snapshot),
      finished: () => ({ of: () => Promise.resolve(structuredClone(changes)) }),
      releases: () => ({ releasedOf: () => Promise.resolve(structuredClone(answers)) }),
    });
  }
}
