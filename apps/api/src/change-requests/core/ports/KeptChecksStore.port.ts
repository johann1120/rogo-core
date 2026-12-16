// Where a CR's kept quick-check run lives (developer-loop-speed-and-judge-convergence 2.2): with the
// change request, so it survives a worker restart. One per CR — its worktree's latest passed run;
// the fingerprint it is kept under names the worktree, so a recreated worktree never matches it,
// and a later pass replaces it.

import type { KeptChecks } from '../domain/check-fingerprint.js';

export interface IKeptChecksStore {
  /** The CR's kept run; null when none is kept, or what is kept does not parse. */
  read(changeRequestId: string): Promise<KeptChecks | null>;
  /** Keeps this run, in place of the one kept before. */
  keep(changeRequestId: string, kept: KeptChecks): Promise<void>;
}

let _impl: IKeptChecksStore | undefined;

export function registerKeptChecksStore(impl: IKeptChecksStore): void {
  _impl = impl;
}

/** The store, or undefined where none is wired: then nothing is kept and every run runs. */
export function findKeptChecksStore(): IKeptChecksStore | undefined {
  return _impl;
}

export function resetKeptChecksStore(): void {
  _impl = undefined;
}

/** In memory: tests, and a stack without a database. */
export class InMemoryKeptChecksStore implements IKeptChecksStore {
  readonly kept = new Map<string, KeptChecks>();

  read(changeRequestId: string): Promise<KeptChecks | null> {
    return Promise.resolve(this.kept.get(changeRequestId) ?? null);
  }

  keep(changeRequestId: string, kept: KeptChecks): Promise<void> {
    this.kept.set(changeRequestId, kept);
    return Promise.resolve();
  }
}
