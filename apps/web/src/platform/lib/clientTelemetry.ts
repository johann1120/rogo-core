// B2 — ship browser errors + state-divergence beacons to the server so client
// bugs become searchable server logs (POST /api/client-events → pino → Loki).
// Best-effort and non-throwing: telemetry must never break the UI. `keepalive`
// lets the request survive a page unload.
//
// A beacon carries the current action's correlation id (17.1, `shared/lib/correlation.ts`), so
// the failure a click caused is logged under the same id as that click's api requests.

import { currentCorrelationId } from '../../shared/lib/correlation';

export interface ClientTelemetryTarget {
  readonly apiUrl: string;
  readonly accessToken: string;
}

// The last api URL and token the page handed over (`ClientHealthReporter`). Kept at module scope
// because the root error boundary (`app/global-error.tsx`) replaces the whole document: the
// stamped DOM node and every provider are gone by the time it reports.
let rememberedTarget: ClientTelemetryTarget | null = null;

export function rememberClientTelemetryTarget(target: ClientTelemetryTarget): void {
  if (target.apiUrl !== '') rememberedTarget = target;
}

export function clientTelemetryTarget(): ClientTelemetryTarget | null {
  return rememberedTarget;
}

export function reportClientEvent(
  apiUrl: string,
  accessToken: string,
  event: string,
  data?: Record<string, unknown>,
  opts?: { level?: 'warn' | 'error'; correlationId?: string },
): void {
  try {
    const correlationId = opts?.correlationId ?? currentCorrelationId();
    void fetch(`${apiUrl}/api/client-events`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-correlation-id': correlationId,
        Authorization: `Bearer ${accessToken}`,
      },
      credentials: 'include',
      keepalive: true,
      body: JSON.stringify({
        event,
        data: data ?? {},
        ...(opts?.level !== undefined && { level: opts.level }),
      }),
    }).catch(() => {
      // best-effort: a failed beacon must never surface to the user
    });
  } catch {
    // crypto/fetch unavailable — no-op
  }
}

const STACK_CHARS = 4000;

// A render error an error boundary caught, as one `client.render.error` beacon at error level
// (17.2). `boundary` names the boundary (`change_request`, `authed`, `global`). Returns whether a
// beacon was sent: with no known api URL there is nowhere to send it.
export function reportRenderError(
  boundary: string,
  error: Error & { readonly digest?: string },
  target: ClientTelemetryTarget | null = rememberedTarget,
): boolean {
  if (target === null) return false;
  reportClientEvent(
    target.apiUrl,
    target.accessToken,
    'client.render.error',
    {
      boundary,
      name: error.name,
      message: error.message,
      ...(error.digest !== undefined && { digest: error.digest }),
      stack: error.stack?.slice(0, STACK_CHARS) ?? null,
      url: 'location' in globalThis ? globalThis.location.pathname : null,
    },
    { level: 'error' },
  );
  return true;
}
