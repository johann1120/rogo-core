// The Dashboard from the browser (_plans/initiatives-and-epics/detailed-design-stage3.md,
// 6c, 6d and chunk 5): the one read (`GET /api/in-flight`), the nav badge's
// count (`GET /api/in-flight/count`), the Functional areas view's two reads
// (`/areas`, `/areas/answer`), an action done where it is seen (Start, a
// `post` action), and the customer's room.
//
// The room is held, not just joined: the nav badge and the Dashboard both
// listen to `in-flight:<customerId>` on the one socket, and a `leave` from
// whichever unmounts first would take the other out of the room with it. So
// every holder joins (a second join is harmless on the server) and only the
// last one to let go leaves.

import type {
  InFlightAreaAnswer,
  InFlightAreas,
  InFlightCapabilityAnswer,
  InFlightCount,
  InFlightDone,
  InFlightView,
} from '@rogo/api-schemas';
import type { Socket } from 'socket.io-client';
import { type PostOptions, startRequest } from '../../change-requests/lib/startRequest';
import { type BrowserApi, browserFetch } from '../../shared/lib/browserApi';
import {
  joinRefused,
  onRoomRefused,
  type RoomJoinAck,
  roomRejoin,
} from '../../shared/lib/roomRefusal';

interface Envelope<T> {
  data: T;
}

// The customer's, or with a product (_plans/customer-product-picker.md,
// Phase 5) that product's of it.
function customerParams(customerId: string, productId: string | null): URLSearchParams {
  const params = new URLSearchParams({ customerId });
  if (productId !== null) params.set('productId', productId);
  return params;
}

function inFlightPath(
  customerId: string,
  done: InFlightDone | null,
  productId: string | null,
): string {
  const params = customerParams(customerId, productId);
  if (done !== null) params.set('done', done);
  return `/api/in-flight?${params.toString()}`;
}

export async function fetchInFlight(
  api: BrowserApi,
  customerId: string,
  done: InFlightDone | null,
  productId: string | null = null,
): Promise<InFlightView> {
  const envelope = await browserFetch<Envelope<InFlightView>>(
    api,
    inFlightPath(customerId, done, productId),
  );
  return envelope.data;
}

export async function fetchInFlightCount(
  api: BrowserApi,
  customerId: string,
): Promise<InFlightCount> {
  const envelope = await browserFetch<Envelope<InFlightCount>>(
    api,
    `/api/in-flight/count?customerId=${encodeURIComponent(customerId)}`,
  );
  return envelope.data;
}

function withDone(params: URLSearchParams, done: InFlightDone | null): string {
  if (done !== null) params.set('done', done);
  return params.toString();
}

/** A repository's code map with the work touching each area; no repository: the first with a map. */
export async function fetchInFlightAreas(
  api: BrowserApi,
  query: {
    customerId: string;
    productId?: string | null;
    repositoryId: string | null;
    done: InFlightDone | null;
  },
): Promise<InFlightAreas> {
  const params = customerParams(query.customerId, query.productId ?? null);
  if (query.repositoryId !== null) params.set('repositoryId', query.repositoryId);
  const envelope = await browserFetch<Envelope<InFlightAreas>>(
    api,
    `/api/in-flight/areas?${withDone(params, query.done)}`,
  );
  return envelope.data;
}

/** What touches an area and everything under it; no area: the whole repository. */
export async function fetchInFlightAreaAnswer(
  api: BrowserApi,
  query: {
    customerId: string;
    productId?: string | null;
    repositoryId: string;
    areaId: string | null;
    done: InFlightDone | null;
  },
): Promise<InFlightAreaAnswer> {
  const params = customerParams(query.customerId, query.productId ?? null);
  params.set('repositoryId', query.repositoryId);
  if (query.areaId !== null) params.set('areaId', query.areaId);
  const envelope = await browserFetch<Envelope<InFlightAreaAnswer>>(
    api,
    `/api/in-flight/areas/answer?${withDone(params, query.done)}`,
  );
  return envelope.data;
}

/** What touches every member of a capability and everything under one, in every repository. */
export async function fetchInFlightCapabilityAnswer(
  api: BrowserApi,
  query: {
    customerId: string;
    productId?: string | null;
    capabilityId: string;
    done: InFlightDone | null;
  },
): Promise<InFlightCapabilityAnswer> {
  const params = customerParams(query.customerId, query.productId ?? null);
  params.set('capabilityId', query.capabilityId);
  const envelope = await browserFetch<Envelope<InFlightCapabilityAnswer>>(
    api,
    `/api/in-flight/areas/capability?${withDone(params, query.done)}`,
  );
  return envelope.data;
}

/**
 * A `post` action's call, as the api built its href (Start: `/api/change-requests/:id/start`);
 * `anyway` repeats a Start as Start anyway.
 */
export async function postInFlightAction(
  api: BrowserApi,
  href: string,
  options: PostOptions = {},
): Promise<void> {
  // Start anyway repeats a Start the api warned of (Phase 5, 5.3): `startRequest` says where.
  const { path, body } = startRequest(href, options);
  await browserFetch<unknown>(api, path, { method: 'POST', body: JSON.stringify(body) });
}

// ── The customer's room ─────────────────────────────────────────────────────

export const IN_FLIGHT_CHANGED = 'in-flight.changed';

const holders = new Map<string, number>();

export interface InFlightRoomHold {
  enter(): void;
  release(): void;
}

export interface InFlightRoomListener {
  joined?: () => void;
  refused?: () => void;
}

/**
 * Hold `in-flight:<customerId>` for one holder; the last one out leaves it. The holder calls
 * `enter` on every reconnect. `joined` runs once the api says the socket is in the room: what
 * changed before then reached nobody, so a holder reads again. A join the api refuses, and a
 * delivery it refuses later, run `refused` and join again a bounded number of times.
 */
export function followInFlightRoom(
  socket: Socket,
  customerId: string,
  on: InFlightRoomListener = {},
): InFlightRoomHold {
  let released = false;
  const join = (): void => {
    if (!released) socket.emit('join:in-flight', { customerId }, acked);
  };
  const rejoin = roomRejoin(join);
  const acked = (ack?: RoomJoinAck): void => {
    if (released) return;
    if (joinRefused(ack)) {
      on.refused?.();
      rejoin.refused();
      return;
    }
    rejoin.joined();
    on.joined?.();
  };
  const stopRefused = onRoomRefused(socket, `in-flight:${customerId}`, () => {
    if (released) return;
    on.refused?.();
    rejoin.joined();
    join();
  });
  holders.set(customerId, (holders.get(customerId) ?? 0) + 1);
  if (socket.connected) join();
  return {
    enter: join,
    release: () => {
      if (released) return;
      released = true;
      rejoin.stop();
      stopRefused();
      const left = (holders.get(customerId) ?? 1) - 1;
      if (left > 0) {
        holders.set(customerId, left);
        return;
      }
      holders.delete(customerId);
      socket.emit('leave:in-flight', { customerId });
    },
  };
}
