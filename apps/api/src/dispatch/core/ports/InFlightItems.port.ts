import type { InFlightDone, InFlightItem } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
export interface InFlightItems {
  of(customerId: string, options: { done: InFlightDone }, viewer: Viewer): Promise<InFlightItem[]>;
}
let implementation: InFlightItems | undefined;
export function registerInFlightItems(port: InFlightItems) {
  implementation = port;
}
export function getInFlightItems(): InFlightItems {
  if (!implementation) throw new Error('InFlightItems not wired');
  return implementation;
}
export function resetInFlightItems() {
  implementation = undefined;
}
