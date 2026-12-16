// B2 — server-visible client state. The browser POSTs errors and state-
// divergence beacons here; we log them under the request's correlationId (the
// client sends `x-correlation-id`) so client-side problems land in Loki next to
// server logs and are reachable by `pnpm logs corr` / `pnpm logs diagnose`.
//
// The body is an untrusted source: each field is secret-scrubbed and bounded, at most
// MAX_FIELDS of them, and a browser's `crId` is logged as `changeRequestId` like every other
// line about a change request (_plans/run-logging/run-logging-and-error-handling.md, 0.6, 14.4).

import { type Router as ExpressRouter, type Request, type Response, Router } from 'express';
import { correlationStore, getLogger } from '../../../logger.js';
import { failureEvidence } from '../../../shared/core/domain/failure-evidence.js';
import { getFlightRecorder } from '../../core/ports/FlightRecorder.port.js';

export const clientEventsRouter: ExpressRouter = Router();

const MAX_FIELDS = 30;
const MAX_FIELD_CHARS = 2048;
const MAX_EVENT_CHARS = 120;

// One field of the browser's data: a string scrubbed and bounded; any other value kept when its
// JSON fits, else its JSON bounded.
function clientValue(value: unknown): unknown {
  if (typeof value === 'string') return failureEvidence(value, MAX_FIELD_CHARS) ?? value;
  if (value === null || typeof value !== 'object') return value;
  const json = JSON.stringify(value);
  return json.length <= MAX_FIELD_CHARS ? value : failureEvidence(json, MAX_FIELD_CHARS);
}

export function clientFields(data: Record<string, unknown>): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data).slice(0, MAX_FIELDS)) {
    fields[key === 'crId' ? 'changeRequestId' : key] = clientValue(value);
  }
  return fields;
}

interface ClientEventBody {
  event?: unknown;
  data?: unknown;
  level?: unknown;
}

clientEventsRouter.post('/', (req: Request, res: Response): void => {
  const body = (req.body ?? {}) as ClientEventBody;
  const event =
    typeof body.event === 'string' && body.event !== ''
      ? body.event.slice(0, MAX_EVENT_CHARS)
      : 'client.event';
  const data =
    typeof body.data === 'object' && body.data !== null
      ? (body.data as Record<string, unknown>)
      : {};

  const fields = { ...clientFields(data), source: 'web' };
  if (body.level === 'error') {
    getLogger().error(fields, event);
    // B3 — a client-reported browser error is a flight-recorder trigger: flush
    // the buffer for this correlationId (the client sends the same
    // x-correlation-id the server recorded its breadcrumbs under), so a UI bug
    // makes the whole session trail durable in Loki, not just the one beacon.
    const correlationId = correlationStore.getStore()?.correlationId;
    getFlightRecorder().dump(correlationId, `client_error:${event}`);
  } else {
    getLogger().warn(fields, event);
  }
  // 204: telemetry is fire-and-forget; the client never blocks on the body.
  res.status(204).end();
});
