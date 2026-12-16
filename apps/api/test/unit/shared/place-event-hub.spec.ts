import { describe, expect, it } from 'vitest';
import { PlaceEventHub } from '../../../src/shared/core/place-events/PlaceEventHub.js';
import type { PlaceEvent } from '../../../src/shared/core/ports/PlaceEvents.port.js';

const changed = (id: string): PlaceEvent => ({
  customerId: 'c1',
  productId: null,
  projectIds: ['p1'],
  event: { type: 'request.changed', id },
});

describe('the place event hub', () => {
  it('returns what was raised after a cursor, in order, and nothing to a first read', () => {
    const hub = new PlaceEventHub({ epoch: 'e' });
    const start = hub.after(null);
    expect(start).toEqual({ events: [], cursor: 'e.0', reread: false });
    hub.raise(changed('a'));
    hub.raise(changed('b'));
    const read = hub.after(start.cursor);
    expect(read.events.map((event) => event.event)).toEqual([
      { type: 'request.changed', id: 'a' },
      { type: 'request.changed', id: 'b' },
    ]);
    expect(read.cursor).toBe('e.2');
    expect(hub.after('e.1').events).toHaveLength(1);
    expect(hub.after(read.cursor)).toEqual({ events: [], cursor: 'e.2', reread: false });
  });

  it('tells a cursor that is too old, from another start or not a cursor to re-read', () => {
    const hub = new PlaceEventHub({ epoch: 'e', kept: 2 });
    for (const id of ['a', 'b', 'c', 'd']) hub.raise(changed(id));
    expect(hub.after('e.2').events.map((event) => event.event)).toEqual([
      { type: 'request.changed', id: 'c' },
      { type: 'request.changed', id: 'd' },
    ]);
    for (const cursor of ['e.1', 'e.0', 'other.4', 'e.9', 'nope', 'e.-1', 'e.1e3'])
      expect(hub.after(cursor)).toEqual({ events: [], cursor: 'e.4', reread: true });
  });

  it('tells each listener with the cursor, until it leaves, and survives one that throws', () => {
    const warned: string[] = [];
    const hub = new PlaceEventHub({ epoch: 'e', warn: (message) => warned.push(message) });
    const heard: string[] = [];
    hub.listen(() => {
      throw new Error('broken');
    });
    const leave = hub.listen((event, cursor) => heard.push(`${event.event.type}@${cursor}`));
    hub.raise(changed('a'));
    leave();
    hub.raise(changed('b'));
    expect(heard).toEqual(['request.changed@e.1']);
    expect(warned).toEqual(['place_events.listener_failed', 'place_events.listener_failed']);
  });

  it('keeps its own copy of an event', () => {
    const hub = new PlaceEventHub({ epoch: 'e' });
    const event = changed('a');
    hub.raise(event);
    (event.event as { id: string }).id = 'changed';
    expect(hub.after('e.0').events[0]?.event).toEqual({ type: 'request.changed', id: 'a' });
  });
});
