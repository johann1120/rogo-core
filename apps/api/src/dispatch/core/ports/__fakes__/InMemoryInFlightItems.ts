import type { InFlightDone, InFlightItem } from '@rogo/api-schemas';
import type { InFlightItems } from '../InFlightItems.port.js';
export class InMemoryInFlightItems implements InFlightItems {
  private readonly rows = new Map<string, InFlightItem[]>();
  set(customerId: string, done: InFlightDone, items: InFlightItem[]): void {
    this.rows.set(JSON.stringify([customerId, done]), structuredClone(items));
  }
  of(customerId: string, options: { done: InFlightDone }): Promise<InFlightItem[]> {
    return Promise.resolve(
      structuredClone(this.rows.get(JSON.stringify([customerId, options.done])) ?? []),
    );
  }
}
