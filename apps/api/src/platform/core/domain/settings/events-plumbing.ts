// Settings owned by the `events-plumbing` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.

import { defineSetting } from './setting.js';

// Read per request (`features/change-requests/snapshot.ts`), so a change applies at once.
export const EVENTS_REPLAY_MAX_AGE_HOURS = defineSetting({
  key: 'events-plumbing.eventsReplayMaxAgeHours',
  owner: 'events-plumbing',
  formerly: ['live-updates.eventsReplayMaxAgeHours'],
  kind: 'integer',
  description:
    "How far back, in hours, a change request's event replay may reach; a request for anything " +
    'older is refused.',
  default: 24,
  min: 1,
  scopes: ['global'],
  effect: 'live',
  env: 'EVENTS_REPLAY_MAX_AGE_HOURS',
});

export const SOCKETIO_PING_INTERVAL_MS = defineSetting({
  key: 'events-plumbing.pingIntervalMs',
  owner: 'events-plumbing',
  formerly: ['live-updates.pingIntervalMs'],
  kind: 'integer',
  description:
    'How often, in milliseconds, the live-update connection (Socket.io) pings each browser to ' +
    'keep it alive.',
  default: 25_000,
  min: 1,
  scopes: ['global'],
  effect: 'restart',
  env: 'SOCKETIO_PING_INTERVAL_MS',
});

export const SOCKETIO_PING_TIMEOUT_MS = defineSetting({
  key: 'events-plumbing.pingTimeoutMs',
  owner: 'events-plumbing',
  formerly: ['live-updates.pingTimeoutMs'],
  kind: 'integer',
  description:
    'How long, in milliseconds, a browser may leave a ping unanswered before its live-update ' +
    'connection is dropped.',
  default: 20_000,
  min: 1,
  scopes: ['global'],
  effect: 'restart',
  env: 'SOCKETIO_PING_TIMEOUT_MS',
});
