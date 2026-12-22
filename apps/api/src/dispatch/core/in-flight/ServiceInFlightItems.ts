import type { InFlightDone, InFlightItem } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { InFlightItems } from '../ports/InFlightItems.port.js';
// Published read of the existing service; never a second activity query or cache.
export class ServiceInFlightItems implements InFlightItems {
  constructor(
    private readonly service: {
      items(
        customerId: string,
        options: { done: InFlightDone },
        viewer: Viewer,
      ): Promise<InFlightItem[]>;
    },
  ) {}
  of(customerId: string, options: { done: InFlightDone }, viewer: Viewer): Promise<InFlightItem[]> {
    return this.service.items(customerId, options, viewer);
  }
}
