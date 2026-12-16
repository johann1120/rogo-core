// In-memory IFlightRecorder for the route/unit suites. A real bounded ring
// buffer (so the live-pull endpoint's get() is exercised faithfully), plus a
// `dumps` log so a test can assert WHICH triggers flushed and WHAT they carried
// without scraping pino. No infra.

import type {
  FlightRecorderEntry,
  IFlightRecorder,
} from '../../../../platform/core/ports/FlightRecorder.port.js';

export interface RecordedDump {
  correlationId: string;
  reason: string;
  entries: FlightRecorderEntry[];
}

export class FakeFlightRecorder implements IFlightRecorder {
  private readonly buffers = new Map<string, FlightRecorderEntry[]>();
  public readonly dumps: RecordedDump[] = [];

  constructor(private readonly capacity = 500) {}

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
    this.dumps.push({ correlationId, reason, entries: [...buffer] });
  }

  get(correlationId: string): FlightRecorderEntry[] {
    const buffer = this.buffers.get(correlationId);
    return buffer ? [...buffer] : [];
  }
}
