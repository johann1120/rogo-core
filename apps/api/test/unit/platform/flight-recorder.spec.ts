// B3 — the real in-memory flight recorder: ring-buffer cap, defensive-copy
// reads, and the no-op guards. dump() emits to pino (not asserted here — its
// trigger wiring is covered in the bridge + route specs).

import { describe, expect, it } from 'vitest';

import { InMemoryFlightRecorder } from '../../../src/platform/infrastructure/observability/InMemoryFlightRecorder.js';

describe('InMemoryFlightRecorder', () => {
  it('keeps only the last `capacity` breadcrumbs per correlationId', () => {
    const recorder = new InMemoryFlightRecorder(3);
    for (let i = 0; i < 5; i += 1) {
      recorder.record('c1', 'relay.event', { seq: i });
    }
    const entries = recorder.get('c1');
    expect(entries).toHaveLength(3);
    expect(entries.map((e) => e.data['seq'])).toEqual([2, 3, 4]);
  });

  it('isolates buffers by correlationId', () => {
    const recorder = new InMemoryFlightRecorder(10);
    recorder.record('a', 'x');
    recorder.record('b', 'y');
    recorder.record('b', 'z');
    expect(recorder.get('a')).toHaveLength(1);
    expect(recorder.get('b')).toHaveLength(2);
    expect(recorder.get('missing')).toEqual([]);
  });

  it('is a no-op for an undefined correlationId', () => {
    const recorder = new InMemoryFlightRecorder(10);
    recorder.record(undefined, 'x');
    recorder.dump(undefined, 'reason');
    expect(recorder.get('')).toEqual([]);
  });

  it('returns a detached copy — mutating it cannot corrupt the live buffer', () => {
    const recorder = new InMemoryFlightRecorder(10);
    recorder.record('c', 'x');
    const first = recorder.get('c');
    first.length = 0;
    expect(recorder.get('c')).toHaveLength(1);
  });
});
