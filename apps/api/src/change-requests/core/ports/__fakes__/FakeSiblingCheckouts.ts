import path from 'node:path';

import type { SiblingCheckouts, SiblingDir, SiblingPin } from '../SiblingCheckouts.port.js';

export class FakeSiblingCheckouts implements SiblingCheckouts {
  readonly prepared: { changeRequestId: string; pins: readonly SiblingPin[] }[] = [];
  readonly released: string[] = [];
  private readonly held = new Map<string, readonly SiblingDir[]>();
  private failures = 0;

  constructor(private readonly base = '/fake/data/worktrees/cr-siblings') {}

  failNext(times = 1): void {
    this.failures = times;
  }

  dirsOf(changeRequestId: string): readonly SiblingDir[] {
    return this.held.get(changeRequestId) ?? [];
  }

  prepare(
    changeRequestId: string,
    pins: readonly SiblingPin[],
  ): Promise<{ readonly dirs: readonly SiblingDir[] }> {
    this.prepared.push({ changeRequestId, pins });
    if (this.failures > 0) {
      this.failures -= 1;
      return Promise.reject(new Error('no clone'));
    }
    const dirs = pins.map(({ repositoryId }) => ({
      repositoryId,
      path: path.join(this.base, changeRequestId, repositoryId),
    }));
    this.held.set(changeRequestId, dirs);
    return Promise.resolve({ dirs });
  }

  release(changeRequestId: string): Promise<void> {
    this.released.push(changeRequestId);
    this.held.delete(changeRequestId);
    return Promise.resolve();
  }
}
