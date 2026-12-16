// Singleton Socket.io client. Auth0 access token (or 'bypass' when
// AUTH_BYPASS is on) goes through the handshake `auth` field; the API
// middleware reuses the same JWT/bypass path as Express.
//
// `auth` is a callback, not a value: socket.io evaluates it on every
// (re)connection attempt, so a token minted after the first connect is what
// the next handshake carries. A fixed `{ token }` pinned the first token for
// the life of the tab, and every reconnect after it expired was rejected —
// silently, since nothing handled `connect_error`. Hidden in dev by
// AUTH_BYPASS; real in prod.
//
// `apiUrl` is the api as the BROWSER reaches it, handed down by the server
// (`useBrowserApi().apiUrl`, or the page's `apiUrl` prop) — never read from
// `env` here: this module runs in the browser, where `process.env` holds
// nothing, and `env` is server-only (_plans/image-oriented-deploy.md Phase 2).
// The first call decides the URL for the tab's one socket; every caller is
// handed the same one by the same layout.

import { io, type Socket } from 'socket.io-client';

let cached: Socket | null = null;
let latestToken = '';

export function setSocketToken(accessToken: string): void {
  latestToken = accessToken;
}

export function getSocket(apiUrl: string, accessToken: string): Socket {
  setSocketToken(accessToken);
  if (cached) return cached;
  cached = io(apiUrl, {
    path: '/socket.io',
    transports: ['websocket', 'polling'],
    auth: (cb) => {
      cb({ token: latestToken });
    },
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    reconnectionAttempts: Infinity,
    withCredentials: true,
  });
  return cached;
}

export function disposeSocket(): void {
  if (cached) {
    cached.disconnect();
    cached = null;
  }
}
