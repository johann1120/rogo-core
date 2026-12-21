import type { SiteEvent } from '@rogo/site-api';

export interface PlaceEvent {
  customerId: string;
  productId: string | null;
  projectIds: readonly string[] | null;
  personId?: string;
  permission?: 'work.control';
  event: SiteEvent;
}

export interface PlaceEvents {
  raise(event: PlaceEvent): void;
}

export interface PlaceEventsRead {
  events: (PlaceEvent & { cursor: string })[];
  cursor: string;
  reread: boolean;
}

export type PlaceEventListener = (event: PlaceEvent, cursor: string) => void;

export interface PlaceEventFeed {
  cursor(): string;
  after(cursor: string | null): PlaceEventsRead;
  listen(listener: PlaceEventListener): () => void;
}

let raising: PlaceEvents | undefined;
let feed: PlaceEventFeed | undefined;

export function registerPlaceEvents(port: PlaceEvents & PlaceEventFeed): void {
  raising = port;
  feed = port;
}

export function getPlaceEvents(): PlaceEvents {
  if (!raising) throw new Error('PlaceEvents not wired');
  return raising;
}

export function getPlaceEventFeed(): PlaceEventFeed {
  if (!feed) throw new Error('PlaceEventFeed not wired');
  return feed;
}

export function resetPlaceEvents(): void {
  raising = undefined;
  feed = undefined;
}
