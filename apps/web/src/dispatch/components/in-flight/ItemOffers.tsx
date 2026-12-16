'use client';

// A change request's offers on the Dashboard (_plans/next-actions.md 6.3, 8.1): its cause's
// subject's — its park's, ticket's, ask's, pause's or the change request's own — rendered by
// `<OfferedActions>` and sent through the one act route. Null when it carries none.

import type { ActionOffer } from '@rogo/api-schemas';

import { OfferedActions } from '@/shared/components/ui/offered-actions';
import { useOptionalBrowserApi } from '@/shared/lib/browserApi';
import { actOn } from '@/shared/lib/nextActionsClient';

export function ItemOffers({
  offers,
  onDone,
}: {
  readonly offers: readonly ActionOffer[] | undefined;
  readonly onDone?: (() => void) | undefined;
}) {
  const api = useOptionalBrowserApi();
  if (api === null || offers === undefined || offers.length === 0) return null;
  return (
    <OfferedActions
      offers={offers}
      onAct={(offer, args) => actOn(api, offer, args)}
      {...(onDone === undefined ? {} : { onDone })}
    />
  );
}
