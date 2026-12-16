// The CR document a rule takes and returns, and the refusal a rule throws
// (_plans/one-cr-store.md, 3.2) — apart from `apply.ts`, so the rules kept in a file of their own
// (`apply-records.ts`) and the registry that lists them share them without importing each other.

import type { CrView } from '@rogo/api-schemas';

import type { CrChange } from './changes.js';

// The document and the generation it is written under: the generation lives beside the document,
// in its row, and only `recoveryStarted` moves it.
export interface CrDocument {
  readonly view: CrView;
  readonly generation: number;
}

export class CrChangeRefusedError extends Error {
  constructor(
    readonly change: CrChange['kind'],
    why: string,
  ) {
    super(`${change} refused: ${why}`);
    this.name = 'CrChangeRefusedError';
  }
}
