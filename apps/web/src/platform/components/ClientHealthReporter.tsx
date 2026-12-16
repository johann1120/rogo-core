'use client';

// The client's own dead-man's switch.
//
// The incident this encodes: Next's dev server rejected the HMR websocket
// upgrade for every Origin but its own, and that rejection happens *inside*
// `hydrate()`. The bundle downloaded, the server render painted, and then the
// client was simply never alive — no effects, no socket, no client-side
// navigation. Every page said `○ reconnecting…` forever and every link was a
// full page load. The server logged NOTHING, because the only telemetry we had
// (`reportClientEvent` in useLiveCrSnapshot) is itself called from an effect,
// and effects are exactly what a dead hydration never runs. The whole failure
// was invisible to `pnpm logs`.
//
// So the two reporters here deliberately live OUTSIDE React:
//
// 1. `window.error` / `unhandledrejection` handlers, installed at MODULE scope
//    — i.e. when the chunk is evaluated, which happens before `hydrate()` runs.
//    An exception thrown during hydration is caught by these; a React error
//    boundary cannot catch it, because the boundary is not mounted yet.
// 2. A hydration watchdog, also armed at module scope. The effect below is the
//    only thing that disarms it, so "React never came alive" becomes a real
//    `client.hydration.timeout` log line instead of silence.
//
// The token: beacons post to an authenticated endpoint, but at module scope
// there are no props — React has not rendered. The server therefore stamps the
// same page-minted token the rest of the tree already receives onto a DOM node,
// where plain DOM code can read it pre-hydration. No new exposure: this token
// is already in the RSC payload as a prop to every live component.
//
// The api URL travels the same way, for the same reason: it is the server's
// value (`env.apiUrl`, BROWSER_API_URL, read at render time), and this module
// runs in the browser, where `process.env` holds nothing — reading `env` here
// would beacon to the fallback `localhost:4500` (_plans/image-oriented-deploy.md
// Phase 2). `env` is server-only; importing it from here fails the build.

import { useEffect } from 'react';

import { installActionTracking } from '../../shared/lib/correlation';
import { rememberClientTelemetryTarget, reportClientEvent } from '../lib/clientTelemetry';

const TOKEN_ATTR = 'data-rogo-client-token';
const API_URL_ATTR = 'data-rogo-client-api-url';
// Generous: a cold dev compile can push first paint out a long way, and a
// false "hydration never happened" is worse than a late true one.
const HYDRATION_DEADLINE_MS = 20_000;
// One page's worth of noise is plenty; a loop must not DoS the log pipeline.
const MAX_BEACONS = 20;

let armed = false;
let hydrated = false;
let sent = 0;

function token(): string {
  return document.querySelector(`[${TOKEN_ATTR}]`)?.getAttribute(TOKEN_ATTR) ?? '';
}

function apiUrl(): string | null {
  return document.querySelector(`[${API_URL_ATTR}]`)?.getAttribute(API_URL_ATTR) ?? null;
}

function beacon(event: string, data: Record<string, unknown>): void {
  if (sent >= MAX_BEACONS) return;
  // No stamped URL (the node is not in the page): nowhere it is known to
  // reach, so nothing is sent rather than a guess.
  const url = apiUrl();
  if (url === null) return;
  sent += 1;
  reportClientEvent(url, token(), event, { ...data, url: location.pathname }, { level: 'error' });
}

// Module scope — runs on chunk evaluation, before `hydrate()`.
function arm(): void {
  // `'use client'` still runs this module on the SERVER during SSR, where
  // there is no window. TS's DOM lib types `globalThis.window` as always
  // present, so the check has to be a runtime one it cannot narrow away.
  if (armed || !('window' in globalThis)) return;
  armed = true;
  // The person's gestures mint the action ids every request carries (17.1). Installed here, at
  // module scope, so the first click before hydration is seen too.
  installActionTracking();

  globalThis.addEventListener('error', (e) => {
    // Resource load failures (a chunk that 404s) surface here with no `error`
    // and a non-window target — worth reporting, they break hydration too.
    const target = e.target as { tagName?: string; src?: string } | null;
    if (e.error === null || e.error === undefined) {
      if (target?.tagName === undefined) return;
      beacon('client.resource.error', { tagName: target.tagName, src: target.src ?? null });
      return;
    }
    const err = e.error as Error;
    beacon('client.window.error', { message: err.message, stack: err.stack?.slice(0, 4000) });
  });

  globalThis.addEventListener('unhandledrejection', (e) => {
    const reason = e.reason as Error | undefined;
    beacon('client.unhandledrejection', {
      message: reason?.message ?? String(e.reason),
      stack: reason?.stack?.slice(0, 4000) ?? null,
    });
  });

  setTimeout(() => {
    if (hydrated) return;
    beacon('client.hydration.timeout', {
      afterMs: HYDRATION_DEADLINE_MS,
      // The single most useful discriminator we have: a page whose bundle
      // never arrived looks nothing like one whose hydrate() threw.
      readyState: document.readyState,
      scripts: document.querySelectorAll('script[src]').length,
    });
  }, HYDRATION_DEADLINE_MS);
}

arm();

export function ClientHealthReporter({
  apiUrl,
  accessToken,
}: {
  readonly apiUrl: string;
  readonly accessToken: string;
}) {
  // Reaching this effect IS the definition of "the client is alive".
  useEffect(() => {
    hydrated = true;
  }, []);
  // What an error boundary reports to, kept past a root boundary replacing the document.
  useEffect(() => {
    rememberClientTelemetryTarget({ apiUrl, accessToken });
  }, [apiUrl, accessToken]);
  return <span hidden {...{ [TOKEN_ATTR]: accessToken, [API_URL_ATTR]: apiUrl }} />;
}
