import { randomUUID } from 'node:crypto';
import type {
  PlaceEvent,
  PlaceEventFeed,
  PlaceEventListener,
  PlaceEvents,
  PlaceEventsRead,
} from '../ports/PlaceEvents.port.js';

export const PLACE_EVENTS_KEPT = 2000;

interface Options {
  kept?: number;
  epoch?: string;
  warn?: (message: string, fields: Record<string, unknown>) => void;
}

export class PlaceEventHub implements PlaceEvents, PlaceEventFeed {
  private readonly epoch: string;
  private readonly kept: number;
  private readonly events: PlaceEvent[] = [];
  private readonly listeners = new Set<PlaceEventListener>();
  private first = 1;

  constructor(private readonly options: Options = {}) {
    this.epoch = options.epoch ?? randomUUID();
    this.kept = options.kept ?? PLACE_EVENTS_KEPT;
  }

  private get last(): number {
    return this.first + this.events.length - 1;
  }

  private at(seq: number): string {
    return `${this.epoch}.${String(seq)}`;
  }

  cursor(): string {
    return this.at(this.last);
  }

  raise(event: PlaceEvent): void {
    this.events.push({ ...event, event: { ...event.event } });
    if (this.events.length > this.kept) {
      this.events.shift();
      this.first += 1;
    }
    const cursor = this.cursor();
    for (const listener of this.listeners) {
      try {
        listener(event, cursor);
      } catch (error) {
        this.options.warn?.('place_events.listener_failed', { err: error });
      }
    }
  }

  after(cursor: string | null): PlaceEventsRead {
    const now = this.cursor();
    if (cursor === null) return { events: [], cursor: now, reread: false };
    const seq = this.seqOf(cursor);
    if (seq === null || seq < this.first - 1 || seq > this.last)
      return { events: [], cursor: now, reread: true };
    return {
      events: this.events
        .slice(seq - this.first + 1)
        .map((event, index) => ({ ...event, cursor: this.at(seq + index + 1) })),
      cursor: now,
      reread: false,
    };
  }

  listen(listener: PlaceEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private seqOf(cursor: string): number | null {
    const cut = cursor.lastIndexOf('.');
    if (cut === -1 || cursor.slice(0, cut) !== this.epoch) return null;
    const text = cursor.slice(cut + 1);
    if (!/^\d{1,15}$/.test(text)) return null;
    return Number(text);
  }
}
