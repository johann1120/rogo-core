// Reading run records (_plans/cr-retro/run-analysis-service.md, 3.3). Imported only by the Run
// Analysis Service (rule.run-record-read-only-by-analysis).

import type { StoredPart } from '../domain/part.js';
import type { StoredRecord } from '../domain/records.js';

export interface RunRecordReader {
  record(recordId: string): Promise<StoredRecord | null>;
  part(digest: string): Promise<StoredPart | null>;
  // The parts named, in no particular order; unknown digests are left out.
  parts(digests: readonly string[]): Promise<StoredPart[]>;
}
