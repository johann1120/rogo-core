import type { IActivityHeartbeat } from '../../../../change-requests/core/ports/ActivityHeartbeat.port.js';

// Records every beat so a test can assert a long run kept the activity alive.
export class FakeActivityHeartbeat implements IActivityHeartbeat {
  readonly beats: unknown[] = [];

  beat(details?: unknown): void {
    this.beats.push(details);
  }
}
