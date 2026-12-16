// B3 — the concrete in-memory flight recorder. A bounded ring buffer per
// correlationId; breadcrumbs stay in memory (zero Loki cost) until a trigger
// flushes the buffer to pino as one structured `flight_recorder.dump`.
//
// dump() emits via getLogger(), so it picks up whatever ALS correlation frame
// the caller is in (the bridge calls dump inside runCorrelated, the route inside
// the request frame) — the dump line therefore carries the same correlationId
// label and is reachable by `pnpm logs corr` / `pnpm logs diagnose`.

import { getLogger } from '../../../logger.js';
import type { FlightRecorderEntry, IFlightRecorder } from '../../core/ports/FlightRecorder.port.js';

export class InMemoryFlightRecorder implements IFlightRecorder {
  // correlationId → its bounded breadcrumb ring (oldest first).
  private readonly buffers = new Map<string, FlightRecorderEntry[]>();

  // capacity is INJECTED (resolved from env in wiring), never read here, so the
  // recorder stays unit-testable with a tiny buffer.
  constructor(private readonly capacity: number) {}

  record(
    correlationId: string | undefined,
    kind: string,
    data: Record<string, unknown> = {},
  ): void {
    if (!correlationId) return;
    let buffer = this.buffers.get(correlationId);
    if (!buffer) {
      buffer = [];
      this.buffers.set(correlationId, buffer);
    }
    buffer.push({ at: new Date().toISOString(), kind, data });
    if (buffer.length > this.capacity) {
      buffer.splice(0, buffer.length - this.capacity);
    }
  }

  dump(correlationId: string | undefined, reason: string): void {
    if (!correlationId) return;
    const buffer = this.buffers.get(correlationId);
    if (!buffer || buffer.length === 0) return;
    // ONE wide line — the durable slice that survives the in-memory buffer dying
    // with the process. Entries are a copy so a concurrent record() can't mutate
    // mid-serialize.
    getLogger().warn(
      {
        flightRecorder: true,
        reason,
        correlationId,
        entryCount: buffer.length,
        entries: [...buffer],
      },
      'flight_recorder.dump',
    );
  }

  get(correlationId: string): FlightRecorderEntry[] {
    const buffer = this.buffers.get(correlationId);
    return buffer ? [...buffer] : [];
  }
}
