import type { SweepTimer } from '../SweepRunner.js';

export class FakeSweepTimer implements SweepTimer {
  now = 0;
  private readonly tasks = new Set<{ at: number; every: number; callback: () => void }>();
  repeat(callback: () => void, milliseconds: number): () => void {
    return this.add(callback, milliseconds, milliseconds);
  }
  later(callback: () => void, milliseconds: number): () => void {
    return this.add(callback, milliseconds, 0);
  }
  async advance(milliseconds: number): Promise<void> {
    await this.flush();
    const until = this.now + milliseconds;
    for (;;) {
      const next = [...this.tasks]
        .filter((task) => task.at <= until)
        .toSorted((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      this.now = next.at;
      if (next.every > 0) next.at += next.every;
      else this.tasks.delete(next);
      next.callback();
      await this.flush();
    }
    this.now = until;
    await this.flush();
  }
  private add(callback: () => void, milliseconds: number, every: number): () => void {
    const task = { at: this.now + milliseconds, every, callback };
    this.tasks.add(task);
    return () => {
      this.tasks.delete(task);
    };
  }
  private async flush(): Promise<void> {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  }
}
