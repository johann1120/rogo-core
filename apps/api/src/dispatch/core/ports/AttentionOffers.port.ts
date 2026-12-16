// What a change request in flight is offered (_plans/next-actions.md 6.1): the offers of the
// subject its attention waits on — its park, ticket or ask — for the Dashboard's buttons. The
// Dispatcher's in-flight view reads it; the composition root wires it over the next-actions
// feature, so dispatch imports no change-requests code.

import type { ActionOffer, InFlightChangeRequest } from '@rogo/api-schemas';

export interface AttentionOffers {
  offersOf(item: InFlightChangeRequest): Promise<readonly ActionOffer[]>;
}
