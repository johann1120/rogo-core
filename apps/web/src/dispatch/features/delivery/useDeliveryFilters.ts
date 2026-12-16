'use client';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import {
  DEFAULT_VIEW,
  type FlightFilters,
  readView,
  viewInUrl,
  viewParams,
} from '@/dispatch/lib/flightFilters';
import { usePreference } from '@/shared/hooks/usePreference';
import { useUrlState } from '@/shared/hooks/useUrlState';
export function useDeliveryFilters() {
  const params = useSearchParams(),
    url = useUrlState();
  const preference = usePreference('delivery.filters');
  const [edited, setEdited] = useState<FlightFilters | null>(null),
    [oldUrl, setOldUrl] = useState(params.toString());
  if (oldUrl !== params.toString()) {
    setOldUrl(params.toString());
    setEdited(null);
  }
  const remembered: FlightFilters = {
    ...DEFAULT_VIEW,
    q: preference.value.search,
    states: preference.value.states.filter(
      (state): state is FlightFilters['states'][number] => state !== 'held',
    ),
  };
  const filters = edited ?? (viewInUrl(params) ? readView(params) : remembered);
  const without = params.has('without')
    ? params.get('without') === '1'
    : preference.value.withoutChangeRequests;
  const change = (next: FlightFilters): void => {
    setEdited(next);
    preference.setValue((current) => ({ ...current, search: next.q, states: [...next.states] }));
    url.set(viewParams(next), { shallow: true });
  };
  const setWithout = (enabled: boolean): void => {
    preference.setValue((current) => ({ ...current, withoutChangeRequests: enabled }));
    url.set({ without: enabled ? '1' : null }, { shallow: true });
  };
  const reset = (): void => {
    const next = { ...DEFAULT_VIEW, mode: filters.mode };
    setEdited(next);
    preference.setValue({ search: '', states: [...next.states], withoutChangeRequests: false });
    url.set({ ...viewParams(next), without: null }, { shallow: true });
  };
  return { filters, without, change, setWithout, reset };
}
