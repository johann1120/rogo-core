import type { CustomerReleaseAnswer } from '../../../../change-requests/core/ports/CustomerReleaseAnswers.port.js';
import type { ChangeHistory } from '../../../../change-requests/core/ports/FinishedActivities.port.js';
import type { ChangedAreas } from '../../../../change-requests/core/ports/PipelineView.port.js';
import { type InFlightSnapshot, ProductProgress } from '../../product-progress/ProductProgress.js';

export class FakeRequestProgress extends ProductProgress {
  constructor(
    readonly snapshot: InFlightSnapshot = { items: [], holding: false, unreadable: [] },
    readonly changes = new Map<string, ChangeHistory>(),
    readonly answers = new Map<string, CustomerReleaseAnswer>(),
    readonly areaFacts = new Map<string, ChangedAreas>(),
    readonly repositoryProjects: readonly { id: string; projectId: string }[] = [],
  ) {
    super({
      inFlight: () => Promise.resolve(snapshot),
      finished: () => ({ of: () => Promise.resolve(structuredClone(changes)) }),
      releases: () => ({ releasedOf: () => Promise.resolve(structuredClone(answers)) }),
      changedAreas: (ids) =>
        Promise.resolve(
          new Map(
            ids.flatMap((id) => {
              const found = areaFacts.get(id);
              return found ? [[id, structuredClone(found)] as const] : [];
            }),
          ),
        ),
      repositories: () => Promise.resolve(structuredClone(repositoryProjects)),
    });
  }
}
