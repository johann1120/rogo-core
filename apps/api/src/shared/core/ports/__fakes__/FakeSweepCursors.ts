import type { ISweepCursors } from '../SweepCursors.port.js';

export class FakeSweepCursors implements ISweepCursors {
  private readonly rows = new Map<string, string>();

  get(key: string): Promise<string | null> {
    return Promise.resolve(this.rows.get(key) ?? null);
  }

  set(key: string, value: string): Promise<void> {
    this.rows.set(key, value);
    return Promise.resolve();
  }
}
