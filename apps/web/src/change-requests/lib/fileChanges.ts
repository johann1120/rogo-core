// What `/changes` knows about one file, shared between the plan-progress
// items and the implementation/review cards (activity-cards-rework Phases
// 3-5) — one shape, so a `FileRow`/`FileDialog` caller never cares which
// screen is asking.

import { isRogoRecord } from '@rogo/api-schemas/primitives';

export interface FileChangeFacts {
  readonly op?: string;
  readonly additions: number;
  readonly deletions: number;
  readonly diff?: string;
  readonly truncated?: boolean;
}

export interface FileDiffFacts {
  readonly diff: string;
  readonly truncated: boolean;
}

// Rogo's own bookkeeping — a `_rogo` folder at any depth and the legacy root
// `_adf` — is `isRogoRecord`, the one answer the API's `pipelineRecords.ts`
// gives too, so the two sides can never disagree about what counts as a
// pipeline record (_plans/one-citation-reader-and-shared-helpers.md 7.4).
export function isPipelineRecord(relPath: string): boolean {
  return isRogoRecord(relPath);
}
