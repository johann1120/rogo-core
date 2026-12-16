// Test HTTP servers bound to 127.0.0.1 before the caller gets them, so supertest never listens on
// its own. supertest listens itself (`listen(0)`, all addresses, `[::]:<ephemeral>`) whenever the
// server — or bare Express app — it is handed has no address yet, requests `127.0.0.1:<that
// port>`, and closes that server after each request. macOS lets `[::]:P` bind while another
// process holds `127.0.0.1:P` (agy, VS Code's server, Tailscale, OrbStack all sit in the
// ephemeral range), and the request then reaches that process: "Client sent an HTTP request to an
// HTTPS server", a 401/403 or an HTML page from a server that is not ours, or a hang. That was the
// random-victim integration flake — one request in thousands, caught by a probe on 2026-10-06.
//
// `listen(0, '127.0.0.1')` alone does not prevent it: Node looks the host up — even an IP literal
// — and binds a tick later, and vitest goes from a sync `beforeEach` into the test body without
// that tick, so a test's first request found no address every time. For this one call the lookup
// answers at once, which makes the bind synchronous; an address still missing afterwards is a
// loud error, never a flake.

import dns from 'node:dns';
import { createServer, type RequestListener, type Server } from 'node:http';

const open: Server[] = [];

// A lookup that answers at once with the IPv4 literal it was given, in the shape the caller asked
// for (`all: true` wants a list).
function immediate(
  host: string,
  options: unknown,
  callback?: (error: null, address: unknown, family?: number) => void,
): void {
  const done = typeof options === 'function' ? options : callback;
  const all = typeof options === 'object' && options !== null && 'all' in options;
  if (all) done?.(null, [{ address: host, family: 4 }]);
  else done?.(null, host, 4);
}

function bindNow(server: Server): void {
  const lookup = dns.lookup;
  dns.lookup = immediate as unknown as typeof dns.lookup;
  try {
    server.listen(0, '127.0.0.1');
  } finally {
    dns.lookup = lookup;
  }
  const address = server.address();
  if (address === null || typeof address === 'string' || address.address !== '127.0.0.1') {
    throw new Error(
      `the test server did not bind 127.0.0.1 synchronously (${JSON.stringify(address)}): supertest would listen on all addresses and reach other processes`,
    );
  }
}

// A server for `handler` (an Express app), listening on 127.0.0.1 already. Closed by
// closeLoopbackServers().
export function onLoopback(handler: RequestListener): Server {
  const server = createServer(handler);
  bindNow(server);
  open.push(server);
  return server;
}

export function closeLoopbackServers(): void {
  for (const server of open.splice(0)) server.close();
}
