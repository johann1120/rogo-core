// The reviewed rate snapshot (CR-14), read-only: the rows `pnpm prices:refresh` wrote and a
// reviewer approved, as this process loaded them. An invalid or missing file answers no rows
// and `valid: false`, so a subscription request on it stays unpriced, never free.

import type { SnapshotRateRow } from '../domain/model-rates.js';

export interface RatesSnapshotRead {
  readonly valid: boolean;
  readonly rows: readonly SnapshotRateRow[];
}

export interface IRatesSnapshot {
  read(): RatesSnapshotRead;
}
