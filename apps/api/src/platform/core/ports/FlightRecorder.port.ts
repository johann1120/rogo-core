// B3 — flight recorder. An in-memory, per-correlationId ring buffer of fine-
// grained breadcrumbs (every relayed AgentSessionEvent, inbound message, SDK
// message kind, HTTP entry/exit). The point is to break the "log nothing vs log
// everything" tradeoff:
//
//   - breadcrumbs are NEVER written to pino on the happy path (zero Loki cost);
//   - on a TRIGGER (a terminal error, a relay/SDK catch, an idle-timeout cancel,
//     a client-reported browser error) the whole buffer for that correlationId
//     is flushed to pino at `warn` as ONE structured `flight_recorder.dump`, so
//     the failing trace's full detail survives in Loki (the 7-day store of
//     record) — the durable slice;
//   - the LIVE buffer can also be pulled (GET /api/debug/flight-recorder/:id)
//     for an AI diagnosing a still-open session before any trigger.
//
// Durability constraint: the ring buffer is in-memory and dies with the process.
// Only the flushed `flight_recorder.dump` is durable. See the plan's B3 note.
//
// A port (DIP) so the bridge/routes depend on the contract, never the concrete
// store, and the unit suites swap in the null object / fake with no real buffer.

export interface FlightRecorderEntry {
  // Wall-clock the breadcrumb was recorded (ISO 8601). Set by the recorder, not
  // the caller, so callers can't lie about ordering.
  at: string;
  // A stable, dotted breadcrumb name (e.g. 'relay.event', 'inbound', 'http',
  // 'sdk.message') so a dump is greppable by an AI.
  kind: string;
  // Curated, serializable detail. Never the raw agent prompt/output — shape and
  // metadata only until E1 (redaction) lands.
  data: Record<string, unknown>;
}

export interface IFlightRecorder {
  // Append one breadcrumb to the correlationId's ring buffer (oldest dropped
  // past the capacity). A no-op when correlationId is undefined/empty.
  record(correlationId: string | undefined, kind: string, data?: Record<string, unknown>): void;
  // Flush the correlationId's buffer to pino at `warn` as one
  // `flight_recorder.dump` line, then leave the buffer in place (a later trigger
  // re-dumps the same+newer breadcrumbs — idempotent enough for diagnosis). A
  // no-op when the buffer is empty / unknown.
  dump(correlationId: string | undefined, reason: string): void;
  // The live buffer for a correlationId, as a defensive copy (oldest first).
  // Empty when unknown. Powers the live-pull debug endpoint.
  get(correlationId: string): FlightRecorderEntry[];
}

// Null Object (Fowler) — the explicit "don't record" collaborator. NOT a config
// fallback: recording is genuinely optional (unit tests that don't care about
// breadcrumbs pass this), so absence is a valid intended state, not a swallowed
// misconfiguration. Callers pass it explicitly; nothing reads env to choose it.
export const nullFlightRecorder: IFlightRecorder = {
  record: () => {
    /* no-op: the "don't record" collaborator */
  },
  dump: () => {
    /* no-op: nothing buffered to flush */
  },
  get: () => [],
};

let _impl: IFlightRecorder | undefined;

export function registerFlightRecorder(impl: IFlightRecorder): void {
  _impl = impl;
}

export function getFlightRecorder(): IFlightRecorder {
  if (!_impl) {
    throw new Error('IFlightRecorder not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetFlightRecorder(): void {
  _impl = undefined;
}
